import { WEB_BEARER } from "../core/constants.ts";
import { XApiError } from "../core/errors.ts";
import type { XHttpEngine } from "../core/http.ts";
import { obj, parseUser, str } from "../core/parsers.ts";
import { generateTotp } from "../core/totp.ts";
import type {
  ContinueLoginOptions,
  LoginOptions,
  LoginResult,
  OnboardingSubtask,
} from "../types/account.ts";
import type {
  AccountRuntimeStatus,
  ExportedAccountCookies,
  XAccountCredentials,
} from "../types/common.ts";
import type { XUser } from "../types/user.ts";
import {
  classifyChallengeType,
  extractSubtaskPrompt,
  isCaptchaSubtask,
  type OnboardingService,
  type OnboardingSession,
} from "./onboarding.ts";

const MAX_AUTO_STEPS = 12;
const LOGIN_CTX_TTL_MS = 15 * 60_000;

interface StoredLoginContext {
  username?: string;
  password?: string;
  totpSecret?: string;
  emailOrPhone?: string;
  label?: string;
  autoRegisterAccount: boolean;
  onChallenge?: LoginOptions["onChallenge"];
  createdAtMs: number;
}

export class AuthService {
  private readonly loginContexts = new Map<string, StoredLoginContext>();

  constructor(
    private readonly http: XHttpEngine,
    private readonly onboarding: OnboardingService,
  ) {}

  private pruneContexts(): void {
    const now = Date.now();
    for (const [id, ctx] of this.loginContexts.entries()) {
      if (now - ctx.createdAtMs > LOGIN_CTX_TTL_MS) {
        this.loginContexts.delete(id);
      }
    }
  }

  generateTotp(secretBase32: string): string {
    return generateTotp(secretBase32);
  }

  importCookies(creds: XAccountCredentials): AccountRuntimeStatus {
    return this.http.addAccount(creds);
  }

  exportCookies(label?: string): ExportedAccountCookies {
    return this.http.exportCookies(label);
  }

  exportAllCookies(): ExportedAccountCookies[] {
    return this.http.exportAllCookies();
  }

  removeAccount(label: string): boolean {
    return this.http.removeAccount(label);
  }

  async logout(accountLabel?: string): Promise<boolean> {
    await this.http.rest("POST", "/1.1/account/logout.json", {
      accountLabel,
      form: { redirect: "true" },
    });
    if (accountLabel) {
      this.http.removeAccount(accountLabel);
    }
    return true;
  }

  private async finalizeLogin(
    session: OnboardingSession,
    autoRegister: boolean,
    label?: string,
  ): Promise<LoginResult> {
    // Ensure ct0 cookie is populated by hitting x.com/home or verify_credentials if needed
    if (!session.cookieJar.get("ct0") && session.cookieJar.get("auth_token")) {
      await this.http.rawFetchWithCookies(
        "https://x.com/home",
        { headers: { "user-agent": this.http.userAgent, accept: "text/html" } },
        session.cookieJar,
        session.proxy,
      ).catch(() => undefined);
    }

    const authToken = session.cookieJar.get("auth_token") ?? "";
    const ct0 = session.cookieJar.get("ct0") ?? "";
    if (!authToken || !ct0) {
      throw new XApiError(
        "AUTH_INVALID",
        "Login flow finished without issuing auth_token and ct0 cookies",
      );
    }

    let user: XUser | null = null;
    try {
      const verifyRes = await this.http.rawFetchWithCookies(
        "https://x.com/i/api/1.1/account/verify_credentials.json",
        {
          headers: {
            authorization: `Bearer ${WEB_BEARER}`,
            "x-csrf-token": ct0,
            "x-twitter-auth-type": "OAuth2Session",
            "x-twitter-active-user": "yes",
            "user-agent": this.http.userAgent,
          },
        },
        session.cookieJar,
        session.proxy,
      );
      if (verifyRes.ok) {
        user = parseUser(await verifyRes.json().catch(() => null));
      }
    } catch {
      user = null;
    }

    let registeredLabel: string | null = null;
    if (autoRegister) {
      const extraCookies: Record<string, string> = {};
      for (const [k, v] of session.cookieJar.entries()) {
        if (k !== "auth_token" && k !== "ct0") extraCookies[k] = v;
      }
      const status = this.http.addAccount({
        label: label ?? user?.handle ?? "login-session",
        authToken,
        ct0: session.cookieJar.get("ct0") ?? ct0,
        proxy: session.proxy,
        userId: user?.id,
        extraCookies: Object.keys(extraCookies).length > 0 ? extraCookies : undefined,
      });
      registeredLabel = status.label;
    }

    this.loginContexts.delete(session.id);
    this.onboarding.deleteSession(session.id);
    return {
      status: "completed",
      authToken,
      ct0: session.cookieJar.get("ct0") ?? ct0,
      user,
      registeredLabel,
    };
  }

  private buildInputForSubtask(subtask: OnboardingSubtask, value: string, link = "next_link"): Record<string, unknown> {
    const id = subtask.subtask_id;
    const lower = id.toLowerCase();
    if (lower.includes("enterpassword") || "enter_password" in subtask) {
      return { subtask_id: id, enter_password: { password: value, link } };
    }
    if (lower.includes("enteruseridentifier") || "settings_list" in subtask) {
      return {
        subtask_id: id,
        settings_list: {
          setting_responses: [
            {
              key: "user_identifier",
              response_data: { text_data: { result: value } },
            },
          ],
          link,
        },
      };
    }
    if ("enter_email" in subtask) {
      return { subtask_id: id, enter_email: { email: value, link } };
    }
    if ("enter_phone" in subtask) {
      return { subtask_id: id, enter_phone: { phone_number: value, link } };
    }
    return { subtask_id: id, enter_text: { text: value, link } };
  }

  private async driveLoginLoop(
    session: OnboardingSession,
    opts: {
      username?: string;
      password?: string;
      totpSecret?: string;
      emailOrPhone?: string;
      label?: string;
      autoRegisterAccount: boolean;
      onChallenge?: LoginOptions["onChallenge"];
    },
  ): Promise<LoginResult> {
    for (let step = 0; step < MAX_AUTO_STEPS; step++) {
      if (session.cookieJar.has("auth_token") && session.subtasks.length === 0) {
        return this.finalizeLogin(session, opts.autoRegisterAccount, opts.label);
      }

      const subtask = session.subtasks[0];
      if (!subtask) {
        if (session.cookieJar.has("auth_token")) {
          return this.finalizeLogin(session, opts.autoRegisterAccount, opts.label);
        }
        throw new XApiError("AUTH_INVALID", "Login flow terminated without completing authentication");
      }

      const id = subtask.subtask_id;
      const lower = id.toLowerCase();

      if (isCaptchaSubtask(subtask)) {
        this.loginContexts.delete(session.id);
        return {
          status: "captcha_required",
          sessionId: session.id,
          subtaskId: id,
          message:
            "X requested a CAPTCHA/Arkose challenge. Complete login in a browser and import cookies (authToken + ct0).",
        };
      }

      if (lower.includes("success")) {
        return this.finalizeLogin(session, opts.autoRegisterAccount, opts.label);
      }

      if (lower === "loginjsinstrumentationsubtask") {
        const jsInstUrl =
          str(obj(subtask.js_instrumentation)?.url) ?? "https://x.com/i/js_inst?c_name=ui_metrics";
        const uiMetrics = (await this.http.resolveUiMetrics(jsInstUrl)) ?? "{}";
        session = await this.onboarding.submitSubtasks({
          sessionId: session.id,
          subtaskInputs: [
            { subtask_id: id, js_instrumentation: { response: uiMetrics, link: "next_link" } },
          ],
        });
        continue;
      }

      if (lower === "accountduplicationcheck") {
        session = await this.onboarding.submitSubtasks({
          sessionId: session.id,
          subtaskInputs: [
            {
              subtask_id: id,
              check_logged_in_account: { link: "AccountDuplicationCheck_false" },
            },
          ],
        });
        continue;
      }

      if (lower.includes("enteruseridentifier") && opts.username) {
        session = await this.onboarding.submitSubtasks({
          sessionId: session.id,
          subtaskInputs: [this.buildInputForSubtask(subtask, opts.username)],
        });
        continue;
      }

      if (lower.includes("enterpassword") && opts.password) {
        session = await this.onboarding.submitSubtasks({
          sessionId: session.id,
          subtaskInputs: [this.buildInputForSubtask(subtask, opts.password)],
        });
        continue;
      }

      if ((lower.includes("alternateidentifier") || lower.includes("alternate_identifier")) && opts.emailOrPhone) {
        session = await this.onboarding.submitSubtasks({
          sessionId: session.id,
          subtaskInputs: [this.buildInputForSubtask(subtask, opts.emailOrPhone)],
        });
        continue;
      }

      if ((lower.includes("twofactor") || lower.includes("two_factor")) && opts.totpSecret) {
        const code = generateTotp(opts.totpSecret);
        session = await this.onboarding.submitSubtasks({
          sessionId: session.id,
          subtaskInputs: [this.buildInputForSubtask(subtask, code)],
        });
        continue;
      }

      const challengeType = classifyChallengeType(subtask);
      const prompt = extractSubtaskPrompt(subtask);

      if (opts.onChallenge) {
        const answer = await opts.onChallenge({
          sessionId: session.id,
          subtaskId: id,
          challengeType,
          prompt,
          subtask,
        });
        if (answer !== null && answer.length > 0) {
          session = await this.onboarding.submitSubtasks({
            sessionId: session.id,
            subtaskInputs: [this.buildInputForSubtask(subtask, answer)],
          });
          continue;
        }
      }

      this.loginContexts.set(session.id, {
        ...opts,
        createdAtMs: Date.now(),
      });
      return {
        status: "challenge_required",
        sessionId: session.id,
        subtaskId: id,
        challengeType,
        prompt,
      };
    }

    throw new XApiError("UNKNOWN", "Login flow exceeded maximum automatic steps");
  }

  async login(opts: LoginOptions): Promise<LoginResult> {
    this.pruneContexts();
    const username = opts.username.trim().replace(/^@/, "");
    const password = opts.password;
    if (!username || !password) {
      throw new XApiError("INVALID_INPUT", "Both username and password are required");
    }

    this.http.registerSecret(password);
    this.http.registerSecret(opts.totpSecret);

    let session: OnboardingSession;
    try {
      session = await this.onboarding.startFlow({
        flowName: "login",
        host: "api.x.com",
        proxy: opts.proxy,
        startLocation: "splash_screen",
      });
    } catch (err) {
      // Fallback to x.com/i/api/1.1/onboarding/task.json if api.x.com rejects with 403 WAF
      if (err instanceof XApiError && err.code === "FORBIDDEN") {
        session = await this.onboarding.startFlow({
          flowName: "login",
          host: "x.com",
          proxy: opts.proxy,
          startLocation: "manual_link",
        });
      } else {
        throw err;
      }
    }

    const ctx: StoredLoginContext = {
      username,
      password,
      totpSecret: opts.totpSecret,
      emailOrPhone: opts.emailOrPhone,
      label: opts.label,
      autoRegisterAccount: opts.autoRegisterAccount ?? true,
      onChallenge: opts.onChallenge,
      createdAtMs: Date.now(),
    };
    this.loginContexts.set(session.id, ctx);

    return this.driveLoginLoop(session, ctx);
  }

  async continueLogin(opts: ContinueLoginOptions): Promise<LoginResult> {
    this.pruneContexts();
    const session = this.onboarding.requireSession(opts.sessionId);
    const saved = this.loginContexts.get(session.id);
    const subtask = session.subtasks[0];
    if (!subtask) {
      return this.finalizeLogin(
        session,
        opts.autoRegisterAccount ?? saved?.autoRegisterAccount ?? true,
        opts.label ?? saved?.label,
      );
    }
    this.http.registerSecret(opts.input);
    const updated = await this.onboarding.submitSubtasks({
      sessionId: session.id,
      subtaskInputs: [this.buildInputForSubtask(subtask, opts.input, opts.link ?? "next_link")],
    });
    return this.driveLoginLoop(updated, {
      username: saved?.username,
      password: saved?.password,
      totpSecret: saved?.totpSecret,
      emailOrPhone: saved?.emailOrPhone,
      label: opts.label ?? saved?.label,
      autoRegisterAccount: opts.autoRegisterAccount ?? saved?.autoRegisterAccount ?? true,
      onChallenge: saved?.onChallenge,
    });
  }
}
