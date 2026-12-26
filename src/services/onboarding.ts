import { randomUUID } from "node:crypto";
import { DEFAULT_SUBTASK_VERSIONS, WEB_BEARER } from "../core/constants.ts";
import { classifyXError, XApiError } from "../core/errors.ts";
import type { XAllowedHost, XHttpEngine } from "../core/http.ts";
import { arr, obj, str } from "../core/parsers.ts";
import type {
  OnboardingChallengeType,
  OnboardingStepResult,
  OnboardingSubtask,
  OnboardingTaskResponse,
} from "../types/account.ts";

const SESSION_TTL_MS = 15 * 60_000;

export interface OnboardingSession {
  id: string;
  flowName: string;
  flowToken: string;
  host: XAllowedHost;
  apiPrefix: string;
  authenticated: boolean;
  accountLabel?: string;
  proxy?: string;
  cookieJar: Map<string, string>;
  guestToken?: string;
  att?: string;
  subtasks: OnboardingSubtask[];
  createdAtMs: number;
  updatedAtMs: number;
}

export interface StartFlowOptions {
  flowName: string;
  inputFlowData?: Record<string, unknown>;
  authenticated?: boolean;
  accountLabel?: string;
  host?: XAllowedHost;
  proxy?: string;
  startLocation?: string;
  referer?: string;
}

export interface SubmitSubtasksOptions {
  sessionId: string;
  subtaskInputs: Record<string, unknown>[];
  referer?: string;
}

export interface BeginVerificationOptions {
  sessionId: string;
  email?: string;
  phone?: string;
  displayName?: string;
  countryCode?: string;
  useVoice?: boolean;
  castleToken?: string;
}

export function isCaptchaSubtask(subtask: OnboardingSubtask): boolean {
  const id = subtask.subtask_id.toLowerCase();
  if (id.includes("arkose") || id.includes("recaptcha") || id.includes("captcha")) return true;
  if ("enter_recaptcha" in subtask || "arkose_challenge" in subtask) return true;
  const webModal = obj(subtask.web_modal);
  if (str(webModal?.url)?.toLowerCase().includes("arkose")) return true;
  const openLink = obj(subtask.open_link);
  if (str(openLink?.link)?.toLowerCase().includes("arkose")) return true;
  return false;
}

export function extractSubtaskPrompt(subtask: OnboardingSubtask): string | null {
  for (const key of [
    "enter_text",
    "enter_password",
    "enter_email",
    "enter_phone",
    "email_verification",
    "phone_verification",
    "settings_list",
    "cta",
  ]) {
    const block = obj(subtask[key]);
    const header = obj(block?.header);
    const primary = str(obj(header?.primary_text)?.text);
    const secondary = str(obj(header?.secondary_text)?.text);
    const desc = str(obj(block?.detail_text)?.text);
    const combined = [primary, secondary, desc].filter(Boolean).join(" — ");
    if (combined) return combined;
  }
  return null;
}

export function classifyChallengeType(subtask: OnboardingSubtask): OnboardingChallengeType {
  if (isCaptchaSubtask(subtask)) return "captcha";
  const id = subtask.subtask_id.toLowerCase();
  if (id.includes("twofactor") || id.includes("two_factor")) return "totp";
  if (id.includes("alternateidentifier") || id.includes("alternate_identifier")) {
    return "alternate_identifier";
  }
  if (id.includes("verification") || id.includes("acid") || id.includes("confirm")) {
    return "verification_code";
  }
  if ("enter_email" in subtask || id.includes("enteremail")) return "email_input";
  if ("enter_phone" in subtask || id.includes("enterphone")) return "phone_input";
  if ("enter_password" in subtask || id.includes("enterpassword")) return "password_input";
  if ("enter_text" in subtask) return "generic_input";
  return "unknown";
}

export class OnboardingService {
  private readonly sessions = new Map<string, OnboardingSession>();

  constructor(private readonly http: XHttpEngine) {}

  private pruneExpired(): void {
    const now = Date.now();
    for (const [id, session] of this.sessions.entries()) {
      if (now - session.updatedAtMs > SESSION_TTL_MS) {
        this.sessions.delete(id);
      }
    }
  }

  getSession(sessionId: string): OnboardingSession | null {
    this.pruneExpired();
    const s = this.sessions.get(sessionId.trim()) ?? null;
    return s;
  }

  requireSession(sessionId: string): OnboardingSession {
    const s = this.getSession(sessionId);
    if (!s) {
      throw new XApiError("NOT_FOUND", `Onboarding session not found or expired: ${sessionId}`);
    }
    return s;
  }

  deleteSession(sessionId: string): boolean {
    return this.sessions.delete(sessionId.trim());
  }

  private async ensureSessionBootstrap(session: OnboardingSession): Promise<void> {
    if (session.authenticated) {
      const acc = this.http.getAccountCookie(session.accountLabel);
      session.proxy = session.proxy ?? acc.proxy;
      session.cookieJar.set("ct0", acc.ct0);
      for (const pair of acc.cookie.split(";")) {
        const i = pair.indexOf("=");
        if (i > 0) session.cookieJar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
      }
      return;
    }

    if (!session.guestToken) {
      const res = await this.http.rawFetchWithCookies(
        "https://api.x.com/1.1/guest/activate.json",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${WEB_BEARER}`,
            "user-agent": this.http.userAgent,
          },
        },
        session.cookieJar,
        session.proxy,
      );
      if (!res.ok) {
        throw classifyXError(res.status, [], null, { detail: "guest token activation failed" });
      }
      const data = obj(await res.json().catch(() => null));
      const token = str(data?.guest_token);
      if (!token) {
        throw new XApiError("PARSE_ERROR", "Missing guest_token in onboarding bootstrap");
      }
      session.guestToken = token;
      session.cookieJar.set("gt", token);
    }
  }

  private buildHeaders(session: OnboardingSession, _method: string, _path: string, referer?: string): Record<string, string> {
    const ct0 = session.cookieJar.get("ct0");
    const headers: Record<string, string> = {
      authorization: `Bearer ${WEB_BEARER}`,
      "content-type": "application/json",
      "user-agent": this.http.userAgent,
      accept: "*/*",
      "x-twitter-active-user": "yes",
      "x-twitter-client-language": this.http.language,
      origin: "https://x.com",
      referer: referer ?? "https://x.com/i/flow/login",
      ...this.http.clientHints,
      "sec-fetch-site": session.host === "x.com" ? "same-origin" : "same-site",
      "sec-fetch-mode": "cors",
      "sec-fetch-dest": "empty",
    };
    if (session.att) {
      headers.att = session.att;
    }
    if (session.authenticated) {
      headers["x-twitter-auth-type"] = "OAuth2Session";
      if (ct0) headers["x-csrf-token"] = ct0;
    } else if (session.guestToken) {
      headers["x-guest-token"] = session.guestToken;
      if (ct0) headers["x-csrf-token"] = ct0;
    }
    return headers;
  }

  private captureAtt(res: Response, session: OnboardingSession): void {
    const att = res.headers.get("att")?.trim();
    if (att) {
      session.att = att;
      session.cookieJar.set("att", att);
    }
  }

  private async attachTidIfAvailable(
    session: OnboardingSession,
    headers: Record<string, string>,
    method: string,
    path: string,
  ): Promise<void> {
    try {
      const tx = await this.http.ensureTransaction();
      headers["x-client-transaction-id"] = tx.generate(method, path);
    } catch {
      // Proceed without TID only if home page initialization failed transiently
    }
  }

  private parseTaskResponse(status: number, rawText: string, flowName: string): OnboardingTaskResponse {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
    }

    const root = obj(parsed);
    const errors = arr(root?.errors);
    const codes = errors
      .map((e) => Number(obj(e)?.code))
      .filter((n) => Number.isFinite(n));
    const msgs = errors
      .map((e) => str(obj(e)?.message))
      .filter((m): m is string => Boolean(m));

    if (status === 403 && !root) {
      const isCloudflare = /cloudflare|attention required|sorry, you have been blocked/i.test(rawText);
      throw new XApiError(
        "FORBIDDEN",
        isCloudflare
          ? `X WAF (Cloudflare) blocked direct HTTP access to onboarding flow '${flowName}' on this host/network. Use a browser session cookie (authToken + ct0) or residential proxy.`
          : `X rejected onboarding flow '${flowName}' (HTTP 403).`,
        { httpStatus: 403 },
      );
    }

    if (status >= 400 || (codes.length > 0 && !str(root?.flow_token))) {
      if (codes.includes(366)) {
        throw new XApiError(
          "FORBIDDEN",
          `X rejected onboarding flow '${flowName}' (code 366: ${msgs.join("; ") || "flow is currently not accessible via raw HTTP"}). Use imported browser cookies (authToken + ct0) via /api/auth/cookies if this flow is restricted.`,
          { httpStatus: status, xErrorCodes: codes },
        );
      }
      throw classifyXError(status, codes, null, {
        isGraphQL: false,
        detail: msgs.length > 0 ? this.http.redact(msgs.join("; ")) : undefined,
      });
    }

    const flowToken = str(root?.flow_token);
    if (!flowToken) {
      throw new XApiError("PARSE_ERROR", `Missing flow_token in onboarding response for '${flowName}'`);
    }

    const subtasks = arr(root?.subtasks)
      .map((s) => obj(s))
      .filter((s): s is OnboardingSubtask => Boolean(s && str(s.subtask_id)));

    return {
      flow_token: flowToken,
      status: str(root?.status) ?? undefined,
      subtasks,
    };
  }

  toStepResult(session: OnboardingSession): OnboardingStepResult {
    if (session.subtasks.length === 0) {
      return {
        status: "completed",
        sessionId: session.id,
        flowToken: session.flowToken,
        subtaskId: null,
        subtasks: [],
      };
    }
    const first = session.subtasks[0]!;
    if (isCaptchaSubtask(first)) {
      return {
        status: "captcha_required",
        sessionId: session.id,
        flowToken: session.flowToken,
        subtaskId: first.subtask_id,
        challengeType: "captcha",
        prompt: extractSubtaskPrompt(first) ?? "Complete CAPTCHA verification in a browser session.",
        subtasks: session.subtasks,
      };
    }
    return {
      status: "challenge_required",
      sessionId: session.id,
      flowToken: session.flowToken,
      subtaskId: first.subtask_id,
      challengeType: classifyChallengeType(first),
      prompt: extractSubtaskPrompt(first),
      subtasks: session.subtasks,
    };
  }

  async startFlow(opts: StartFlowOptions): Promise<OnboardingSession> {
    this.pruneExpired();
    const host: XAllowedHost = opts.host ?? (opts.authenticated ? "x.com" : "api.x.com");
    const apiPrefix = host === "x.com" ? "/i/api/1.1" : "/1.1";
    const session: OnboardingSession = {
      id: randomUUID(),
      flowName: opts.flowName,
      flowToken: "",
      host,
      apiPrefix,
      authenticated: Boolean(opts.authenticated),
      accountLabel: opts.accountLabel,
      proxy: opts.proxy,
      cookieJar: new Map<string, string>(),
      subtasks: [],
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
    };

    await this.ensureSessionBootstrap(session);

    const path = `${apiPrefix}/onboarding/task.json`;
    const url = `https://${host}${path}?flow_name=${encodeURIComponent(opts.flowName)}`;
    const headers = this.buildHeaders(session, "POST", path, opts.referer);
    await this.attachTidIfAvailable(session, headers, "POST", path);

    const body = {
      input_flow_data: opts.inputFlowData ?? {
        flow_context: {
          debug_overrides: {},
          start_location: { location: opts.startLocation ?? "splash_screen" },
        },
      },
      subtask_versions: DEFAULT_SUBTASK_VERSIONS,
    };

    const res = await this.http.rawFetchWithCookies(
      url,
      { method: "POST", headers, body: JSON.stringify(body) },
      session.cookieJar,
      session.proxy,
    );
    this.captureAtt(res, session);
    const rawText = await res.text();
    const parsed = this.parseTaskResponse(res.status, rawText, opts.flowName);
    session.flowToken = parsed.flow_token;
    session.subtasks = parsed.subtasks;
    session.updatedAtMs = Date.now();
    this.sessions.set(session.id, session);
    return session;
  }

  async submitSubtasks(opts: SubmitSubtasksOptions): Promise<OnboardingSession> {
    const session = this.requireSession(opts.sessionId);
    const path = `${session.apiPrefix}/onboarding/task.json`;
    const url = `https://${session.host}${path}`;
    const headers = this.buildHeaders(session, "POST", path, opts.referer);
    await this.attachTidIfAvailable(session, headers, "POST", path);

    const payload = {
      flow_token: session.flowToken,
      subtask_inputs: opts.subtaskInputs,
    };

    const res = await this.http.rawFetchWithCookies(
      url,
      { method: "POST", headers, body: JSON.stringify(payload) },
      session.cookieJar,
      session.proxy,
    );
    this.captureAtt(res, session);
    const rawText = await res.text();
    const parsed = this.parseTaskResponse(res.status, rawText, session.flowName);
    session.flowToken = parsed.flow_token;
    session.subtasks = parsed.subtasks;
    session.updatedAtMs = Date.now();
    return session;
  }

  async beginVerification(opts: BeginVerificationOptions): Promise<unknown> {
    const session = this.requireSession(opts.sessionId);
    if (!opts.email && !opts.phone) {
      throw new XApiError("INVALID_INPUT", "Either email or phone is required for begin_verification");
    }
    const path = `${session.apiPrefix}/onboarding/begin_verification.json`;
    const url = `https://${session.host}${path}`;
    const headers = this.buildHeaders(session, "POST", path);
    await this.attachTidIfAvailable(session, headers, "POST", path);

    const castleToken = await this.http.resolveCastleToken("begin_verification", opts.castleToken);
    const body: Record<string, unknown> = { flow_token: session.flowToken };
    if (castleToken) {
      body.castle_token = castleToken;
    }
    if (opts.email) {
      body.email = opts.email.trim();
      if (opts.displayName) body.display_name = opts.displayName;
    }
    if (opts.phone) {
      body.phone = opts.phone.trim();
      if (opts.countryCode) body.sim_country_code = opts.countryCode.toLowerCase();
      if (opts.useVoice !== undefined) body.use_voice = opts.useVoice;
    }

    const res = await this.http.rawFetchWithCookies(
      url,
      { method: "POST", headers, body: JSON.stringify(body) },
      session.cookieJar,
      session.proxy,
    );
    this.captureAtt(res, session);
    if (!res.ok) {
      const errBody = obj(await res.json().catch(() => null));
      const codes = arr(errBody?.errors)
        .map((e) => Number(obj(e)?.code))
        .filter((n) => Number.isFinite(n));
      throw classifyXError(res.status, codes, null, { detail: "begin_verification failed" });
    }
    return res.json().catch(() => ({ ok: true }));
  }

  async getVerificationStatus(params: { email?: string; phone?: string }): Promise<unknown> {
    const query: Record<string, string> = {};
    if (params.email) query.email = params.email.trim();
    if (params.phone) query.phone = params.phone.trim();
    if (Object.keys(query).length === 0) {
      throw new XApiError("INVALID_INPUT", "Provide email or phone to check verification status");
    }
    return this.http.rest("GET", "/1.1/onboarding/verification_status.json", { query });
  }
}
