import { XApiError } from "../core/errors.ts";
import type { XHttpEngine } from "../core/http.ts";
import {
  arr,
  extractInstructionsAt,
  obj,
  parseAccountSettings,
  parseEmailPhoneInfo,
  parseMutedKeywords,
  parseTimelineInstructions,
  parseTwoFactorSettings,
  parseUser,
  str,
} from "../core/parsers.ts";
import type {
  AccountFlowResult,
  AccountSettings,
  EmailPhoneInfo,
  MutedKeyword,
  TwoFactorSettings,
  UpdateProfileOptions,
  UpdateSettingsOptions,
} from "../types/account.ts";
import type { Page } from "../types/common.ts";
import type { XUser } from "../types/user.ts";
import type { OnboardingService } from "./onboarding.ts";
import type { UserService } from "./users.ts";

const USER_ID_RE = /^\d{1,25}$/;

export class AccountService {
  constructor(
    private readonly http: XHttpEngine,
    private readonly users: UserService,
    private readonly onboarding: OnboardingService,
  ) {}

  // ---- Profile ----

  async updateProfile(opts: UpdateProfileOptions, accountLabel?: string): Promise<XUser | null> {
    const form: Record<string, string> = {};
    if (opts.name !== undefined) form.name = opts.name;
    if (opts.description !== undefined) form.description = opts.description;
    if (opts.location !== undefined) form.location = opts.location;
    if (opts.url !== undefined) form.url = opts.url;
    if (opts.birthdate) {
      form.birthdate_day = String(opts.birthdate.day);
      form.birthdate_month = String(opts.birthdate.month);
      form.birthdate_year = String(opts.birthdate.year);
      if (opts.birthdate.visibility) form.birthdate_visibility = opts.birthdate.visibility;
      if (opts.birthdate.yearVisibility) form.birthdate_year_visibility = opts.birthdate.yearVisibility;
    }
    if (Object.keys(form).length === 0) {
      throw new XApiError("INVALID_INPUT", "Provide at least one profile field to update");
    }
    const raw = await this.http.rest("POST", "/1.1/account/update_profile.json", {
      form,
      accountLabel,
      referer: "https://x.com/settings/profile",
    });
    return parseUser(raw);
  }

  async updateAvatar(imageBytes: Uint8Array, mimeType = "image/png", accountLabel?: string): Promise<XUser | null> {
    if (imageBytes.byteLength === 0) {
      throw new XApiError("INVALID_INPUT", "Avatar image cannot be empty");
    }
    const form = new FormData();
    form.append("image", new Blob([new Uint8Array(imageBytes)], { type: mimeType }), "avatar");
    const raw = await this.http.rest("POST", "/1.1/account/update_profile_image.json", {
      formData: form,
      accountLabel,
      referer: "https://x.com/settings/profile",
    });
    return parseUser(raw);
  }

  async updateBanner(imageBytes: Uint8Array, mimeType = "image/png", accountLabel?: string): Promise<boolean> {
    if (imageBytes.byteLength === 0) {
      throw new XApiError("INVALID_INPUT", "Banner image cannot be empty");
    }
    const form = new FormData();
    form.append("banner", new Blob([new Uint8Array(imageBytes)], { type: mimeType }), "banner");
    await this.http.rest("POST", "/1.1/account/update_profile_banner.json", {
      formData: form,
      accountLabel,
      referer: "https://x.com/settings/profile",
    });
    return true;
  }

  async removeBanner(accountLabel?: string): Promise<boolean> {
    await this.http.rest("POST", "/1.1/account/remove_profile_banner.json", {
      accountLabel,
      referer: "https://x.com/settings/profile",
    });
    return true;
  }

  // ---- Account Settings, Username & Password ----

  async getSettings(accountLabel?: string): Promise<AccountSettings> {
    const raw = await this.http.rest("GET", "/1.1/account/settings.json", {
      accountLabel,
      referer: "https://x.com/settings/account",
    });
    return parseAccountSettings(raw);
  }

  async updateSettings(opts: UpdateSettingsOptions, accountLabel?: string): Promise<AccountSettings> {
    const form: Record<string, string> = {};
    for (const [k, v] of Object.entries(opts)) {
      if (v === undefined || v === null) continue;
      form[k] = typeof v === "boolean" ? String(v) : String(v);
    }
    if (Object.keys(form).length === 0) {
      throw new XApiError("INVALID_INPUT", "Provide at least one setting field to update");
    }
    const raw = await this.http.rest("POST", "/1.1/account/settings.json", {
      form,
      accountLabel,
      referer: "https://x.com/settings/your_x_data/account",
    });
    return parseAccountSettings(raw);
  }

  async changeUsername(newUsername: string, accountLabel?: string): Promise<AccountSettings> {
    const clean = newUsername.trim().replace(/^@/, "");
    if (!/^[A-Za-z0-9_]{3,15}$/.test(clean)) {
      throw new XApiError("INVALID_INPUT", "Username must be 3-15 alphanumeric/underscore characters");
    }
    return this.updateSettings({ screen_name: clean }, accountLabel);
  }

  async checkUsernameAvailability(username: string): Promise<unknown> {
    const clean = username.trim().replace(/^@/, "");
    if (!/^[A-Za-z0-9_]{1,15}$/.test(clean)) {
      throw new XApiError("INVALID_INPUT", "Invalid username format");
    }
    return this.http.graphql("screen_nameAvailabilityMutation", {
      username: clean,
      includeSuggestions: true,
    });
  }

  async verifyPassword(password: string, accountLabel?: string): Promise<boolean> {
    if (!password) throw new XApiError("INVALID_INPUT", "Password is required");
    this.http.registerSecret(password);
    const res = await this.http.rest("POST", "/1.1/account/verify_password.json", {
      form: { password },
      accountLabel,
    });
    const r = obj(res);
    return r?.status === "ok" && arr(r.errors).length === 0;
  }

  /**
   * Verified Dec 26, 2026 live X endpoint: POST https://x.com/i/api/i/account/change_password.json
   * Automatically attaches `castle_token` if provided or resolved via `castleTokenProvider`.
   */
  async changePassword(
    opts: {
      currentPassword: string;
      newPassword: string;
      passwordConfirmation?: string;
      castleToken?: string;
    },
    accountLabel?: string,
  ): Promise<unknown> {
    const confirmation = opts.passwordConfirmation ?? opts.newPassword;
    if (!opts.currentPassword || !opts.newPassword) {
      throw new XApiError("INVALID_INPUT", "currentPassword and newPassword are required");
    }
    if (opts.newPassword !== confirmation) {
      throw new XApiError("INVALID_INPUT", "newPassword and passwordConfirmation do not match");
    }
    this.http.registerSecret(opts.currentPassword);
    this.http.registerSecret(opts.newPassword);
    const castleToken = await this.http.resolveCastleToken("change_password", opts.castleToken);
    const form: Record<string, string> = {
      current_password: opts.currentPassword,
      password: opts.newPassword,
      password_confirmation: confirmation,
    };
    if (castleToken) {
      form.castle_token = castleToken;
    }
    return this.http.rest("POST", "/i/api/i/account/change_password.json", {
      rawPath: true,
      accountLabel,
      referer: "https://x.com/settings/password",
      form,
    });
  }

  async checkPasswordStrength(password: string, accountLabel?: string): Promise<unknown> {
    this.http.registerSecret(password);
    return this.http.rest("POST", "/1.1/account/password_strength.json", {
      form: { password },
      accountLabel,
    });
  }

  async getUserData(accountLabel?: string): Promise<unknown> {
    return this.http.rest("GET", "/1.1/account/user_twitter_data.json", { accountLabel });
  }

  async deactivateAccount(password: string, accountLabel?: string): Promise<unknown> {
    if (!password) throw new XApiError("INVALID_INPUT", "Password is required to deactivate account");
    this.http.registerSecret(password);
    return this.http.rest("POST", "/1.1/account/deactivate.json", {
      form: { current_password: password },
      accountLabel,
    });
  }

  // ---- Email & Phone (with multi-step confirmation flows) ----

  async getEmailAndPhone(includePendingEmail = true, accountLabel?: string): Promise<EmailPhoneInfo> {
    const raw = await this.http.rest("GET", "/1.1/users/email_phone_info.json", {
      query: includePendingEmail ? { include_pending_email: "true" } : undefined,
      accountLabel,
      referer: "https://x.com/settings/email",
    });
    return parseEmailPhoneInfo(raw);
  }

  async checkEmailAvailable(email: string): Promise<{ valid: boolean; taken: boolean; msg?: string }> {
    const res = obj(
      await this.http.rest("GET", "/1.1/users/email_available.json", {
        query: { email: email.trim() },
      }),
    );
    return {
      valid: Boolean(res?.valid),
      taken: Boolean(res?.taken),
      msg: str(res?.msg) ?? undefined,
    };
  }

  async resendConfirmationEmail(accountLabel?: string): Promise<boolean> {
    await this.http.rest("POST", "/1.1/account/resend_confirmation_email.json", {
      accountLabel,
      referer: "https://x.com/settings/email",
    });
    return true;
  }

  async startChangeEmail(
    opts: { password: string; newEmail: string; castleToken?: string },
    accountLabel?: string,
  ): Promise<AccountFlowResult> {
    if (!opts.password || !opts.newEmail.includes("@")) {
      throw new XApiError("INVALID_INPUT", "Valid password and newEmail are required");
    }
    this.http.registerSecret(opts.password);
    let session = await this.onboarding.startFlow({
      flowName: "add_email",
      authenticated: true,
      accountLabel,
      referer: "https://x.com/settings/email/update",
    });

    for (let i = 0; i < 6 && session.subtasks.length > 0; i++) {
      const sub = session.subtasks[0]!;
      const lower = sub.subtask_id.toLowerCase();
      if (lower.includes("password") || "enter_password" in sub) {
        session = await this.onboarding.submitSubtasks({
          sessionId: session.id,
          subtaskInputs: [
            { subtask_id: sub.subtask_id, enter_password: { password: opts.password, link: "next_link" } },
          ],
        });
        continue;
      }
      if ("enter_email" in sub || lower.includes("enteremail")) {
        await this.onboarding
          .beginVerification({
            sessionId: session.id,
            email: opts.newEmail,
            castleToken: opts.castleToken,
          })
          .catch(() => undefined);
        session = await this.onboarding.submitSubtasks({
          sessionId: session.id,
          subtaskInputs: [
            { subtask_id: sub.subtask_id, enter_email: { email: opts.newEmail, link: "next_link" } },
          ],
        });
        continue;
      }
      break;
    }

    const res = this.onboarding.toStepResult(session);
    return {
      status: res.status,
      sessionId: res.sessionId,
      subtaskId: res.subtaskId,
      challengeType: res.challengeType,
      prompt: res.prompt,
    };
  }

  async confirmChangeEmail(opts: { sessionId: string; code: string }): Promise<AccountFlowResult> {
    const session = this.onboarding.requireSession(opts.sessionId);
    const sub = session.subtasks[0];
    if (!sub) {
      return { status: "completed", sessionId: session.id, subtaskId: null };
    }
    const input =
      "email_verification" in sub
        ? { subtask_id: sub.subtask_id, email_verification: { code: opts.code.trim(), link: "next_link" } }
        : { subtask_id: sub.subtask_id, enter_text: { text: opts.code.trim(), link: "next_link" } };
    const updated = await this.onboarding.submitSubtasks({
      sessionId: session.id,
      subtaskInputs: [input],
    });
    const res = this.onboarding.toStepResult(updated);
    if (res.status === "completed") this.onboarding.deleteSession(session.id);
    return {
      status: res.status,
      sessionId: res.sessionId,
      subtaskId: res.subtaskId,
      challengeType: res.challengeType,
      prompt: res.prompt,
    };
  }

  async checkPhoneAvailable(
    phoneNumber: string,
    countryCode?: string,
  ): Promise<{ valid: boolean; available: boolean; msg?: string }> {
    const query: Record<string, string> = { raw_phone_number: phoneNumber.trim() };
    if (countryCode) query.country_code = countryCode.toUpperCase();
    const res = obj(await this.http.rest("GET", "/1.1/users/phone_number_available.json", { query }));
    return {
      valid: Boolean(res?.valid),
      available: Boolean(res?.available),
      msg: str(res?.msg) ?? undefined,
    };
  }

  async startChangePhone(
    opts: {
      password: string;
      phoneNumber: string;
      countryCode?: string;
      useVoice?: boolean;
      castleToken?: string;
    },
    accountLabel?: string,
  ): Promise<AccountFlowResult> {
    if (!opts.password || !opts.phoneNumber.trim()) {
      throw new XApiError("INVALID_INPUT", "password and phoneNumber are required");
    }
    this.http.registerSecret(opts.password);
    let session = await this.onboarding.startFlow({
      flowName: "add_phone",
      authenticated: true,
      accountLabel,
      referer: "https://x.com/settings/phone",
    });

    for (let i = 0; i < 6 && session.subtasks.length > 0; i++) {
      const sub = session.subtasks[0]!;
      const lower = sub.subtask_id.toLowerCase();
      if (lower.includes("password") || "enter_password" in sub) {
        session = await this.onboarding.submitSubtasks({
          sessionId: session.id,
          subtaskInputs: [
            { subtask_id: sub.subtask_id, enter_password: { password: opts.password, link: "next_link" } },
          ],
        });
        continue;
      }
      if ("enter_phone" in sub || lower.includes("enterphone")) {
        await this.onboarding
          .beginVerification({
            sessionId: session.id,
            phone: opts.phoneNumber,
            countryCode: opts.countryCode,
            useVoice: opts.useVoice,
            castleToken: opts.castleToken,
          })
          .catch(() => undefined);
        session = await this.onboarding.submitSubtasks({
          sessionId: session.id,
          subtaskInputs: [
            {
              subtask_id: sub.subtask_id,
              enter_phone: {
                phone_number: opts.phoneNumber.trim(),
                country_code: (opts.countryCode ?? "ID").toUpperCase(),
                link: "next_link",
              },
            },
          ],
        });
        continue;
      }
      break;
    }

    const res = this.onboarding.toStepResult(session);
    return {
      status: res.status,
      sessionId: res.sessionId,
      subtaskId: res.subtaskId,
      challengeType: res.challengeType,
      prompt: res.prompt,
    };
  }

  async confirmChangePhone(opts: { sessionId: string; code: string }): Promise<AccountFlowResult> {
    const session = this.onboarding.requireSession(opts.sessionId);
    const sub = session.subtasks[0];
    if (!sub) {
      return { status: "completed", sessionId: session.id, subtaskId: null };
    }
    const input =
      "phone_verification" in sub
        ? { subtask_id: sub.subtask_id, phone_verification: { code: opts.code.trim(), link: "next_link" } }
        : { subtask_id: sub.subtask_id, enter_text: { text: opts.code.trim(), link: "next_link" } };
    const updated = await this.onboarding.submitSubtasks({
      sessionId: session.id,
      subtaskInputs: [input],
    });
    const res = this.onboarding.toStepResult(updated);
    if (res.status === "completed") this.onboarding.deleteSession(session.id);
    return {
      status: res.status,
      sessionId: res.sessionId,
      subtaskId: res.subtaskId,
      challengeType: res.challengeType,
      prompt: res.prompt,
    };
  }

  async deletePhone(phoneNumber: string, accountLabel?: string): Promise<boolean> {
    if (!phoneNumber.trim()) {
      throw new XApiError("INVALID_INPUT", "phoneNumber is required");
    }
    await this.http.rest("POST", "/1.1/device/unregister.json", {
      form: { phone_number: phoneNumber.trim() },
      accountLabel,
      referer: "https://x.com/settings/phone",
    });
    return true;
  }

  async getEmailNotificationSettings(accountLabel?: string): Promise<unknown> {
    return this.http.graphql("ViewerEmailSettings", {}, { accountLabel });
  }

  async updateEmailNotificationSettings(
    settings: Record<string, unknown>,
    accountLabel?: string,
  ): Promise<unknown> {
    return this.http.graphql("WriteEmailNotificationSettings", settings, { accountLabel });
  }

  async getPhoneState(accountLabel?: string): Promise<unknown> {
    return this.http.graphql("ProfileUserPhoneState", {}, { accountLabel });
  }

  // ---- Security, 2FA, Backup Codes, OAuth & Sessions ----

  async getTwoFactorSettings(userId?: string, accountLabel?: string): Promise<TwoFactorSettings> {
    const uid = userId ?? (await this.users.getMyUserId());
    if (!USER_ID_RE.test(uid)) {
      throw new XApiError("INVALID_INPUT", `Invalid userId: ${uid}`);
    }
    const raw = await this.http.rest(
      "GET",
      `/1.1/strato/column/User/${uid}/account-security/twoFactorAuthSettings2`,
      { accountLabel, referer: "https://x.com/settings/account/login_verification" },
    );
    return parseTwoFactorSettings(raw);
  }

  async startEnrollTotp(password: string, accountLabel?: string): Promise<AccountFlowResult> {
    this.http.registerSecret(password);
    let session = await this.onboarding.startFlow({
      flowName: "two-factor-auth-app-enrollment",
      authenticated: true,
      accountLabel,
      referer: "https://x.com/settings/account/login_verification",
    });
    if (session.subtasks[0] && "enter_password" in session.subtasks[0]) {
      session = await this.onboarding.submitSubtasks({
        sessionId: session.id,
        subtaskInputs: [
          { subtask_id: session.subtasks[0].subtask_id, enter_password: { password, link: "next_link" } },
        ],
      });
    }
    const res = this.onboarding.toStepResult(session);
    return {
      status: res.status,
      sessionId: res.sessionId,
      subtaskId: res.subtaskId,
      challengeType: res.challengeType,
      prompt: res.prompt,
      extra: { subtasks: res.subtasks },
    };
  }

  async confirmEnrollTotp(opts: { sessionId: string; code: string }): Promise<AccountFlowResult> {
    const session = this.onboarding.requireSession(opts.sessionId);
    const sub = session.subtasks[0];
    if (!sub) return { status: "completed", sessionId: session.id, subtaskId: null };
    const updated = await this.onboarding.submitSubtasks({
      sessionId: session.id,
      subtaskInputs: [
        { subtask_id: sub.subtask_id, enter_text: { text: opts.code.trim(), link: "next_link" } },
      ],
    });
    const res = this.onboarding.toStepResult(updated);
    if (res.status === "completed") this.onboarding.deleteSession(session.id);
    return {
      status: res.status,
      sessionId: res.sessionId,
      subtaskId: res.subtaskId,
      challengeType: res.challengeType,
      prompt: res.prompt,
    };
  }

  async startUnenrollTwoFactor(
    opts: { method: "Totp" | "Sms" | "U2fSecurityKey"; password: string },
    accountLabel?: string,
  ): Promise<AccountFlowResult> {
    this.http.registerSecret(opts.password);
    let session = await this.onboarding.startFlow({
      flowName: "two-factor-unenrollment",
      authenticated: true,
      accountLabel,
      inputFlowData: {
        flow_context: { debug_overrides: {}, start_location: { location: "settings" } },
        requested_variant: JSON.stringify({ method: opts.method }),
      },
    });
    if (session.subtasks[0] && "enter_password" in session.subtasks[0]) {
      session = await this.onboarding.submitSubtasks({
        sessionId: session.id,
        subtaskInputs: [
          {
            subtask_id: session.subtasks[0].subtask_id,
            enter_password: { password: opts.password, link: "next_link" },
          },
        ],
      });
    }
    const res = this.onboarding.toStepResult(session);
    return {
      status: res.status,
      sessionId: res.sessionId,
      subtaskId: res.subtaskId,
      challengeType: res.challengeType,
      prompt: res.prompt,
    };
  }

  async removeTwoFactorMethod(methodId: string, accountLabel?: string): Promise<boolean> {
    await this.http.rest("POST", "/1.1/account/login_verification/remove_method.json", {
      form: { method_id: methodId.trim() },
      accountLabel,
    });
    return true;
  }

  async getBackupCode(accountLabel?: string): Promise<{ code: string | null; raw: unknown }> {
    const raw = await this.http.rest("GET", "/1.1/account/backup_code.json", { accountLabel });
    return { code: str(obj(raw)?.backup_code), raw };
  }

  async regenerateBackupCode(accountLabel?: string): Promise<{ code: string | null; raw: unknown }> {
    const raw = await this.http.rest("POST", "/1.1/account/backup_code.json", { accountLabel });
    return { code: str(obj(raw)?.backup_code), raw };
  }

  async generateTemporaryPassword(accountLabel?: string): Promise<unknown> {
    return this.http.rest("POST", "/1.1/account/login_verification/temporary_password.json", {
      accountLabel,
    });
  }

  async getOAuthApps(accountLabel?: string): Promise<unknown> {
    return this.http.rest("GET", "/1.1/oauth/list.json", { accountLabel });
  }

  async revokeOAuthApp(token: string, accountLabel?: string): Promise<boolean> {
    await this.http.rest("POST", "/1.1/oauth/revoke.json", {
      form: { token: token.trim() },
      accountLabel,
    });
    return true;
  }

  async revokeAllSessions(accountLabel?: string): Promise<boolean> {
    await this.http.rest("POST", "/i/api/account/sessions/revoke", {
      rawPath: true,
      accountLabel,
    });
    return true;
  }

  // ---- Mutes, Blocks, Muted Keywords & Follow Requests ----

  async getMutedAccountsPage(count = 20, cursor?: string): Promise<Page<XUser>> {
    const data = await this.http.graphql("MutedAccounts", {
      count: Math.max(1, Math.min(100, count)),
      includePromotedContent: false,
      ...(cursor ? { cursor } : {}),
    });
    const instructions = extractInstructionsAt(data, [
      "data",
      "viewer",
      "muting_timeline",
      "timeline",
      "instructions",
    ]);
    const parsed = parseTimelineInstructions(instructions);
    return {
      items: parsed.users,
      nextCursor: parsed.nextCursor,
      prevCursor: parsed.prevCursor,
      hasMore: Boolean(parsed.nextCursor && parsed.users.length > 0),
    };
  }

  async getBlockedAccountsPage(count = 20, cursor?: string): Promise<Page<XUser>> {
    const data = await this.http.graphql("BlockedAccountsAll", {
      count: Math.max(1, Math.min(100, count)),
      includePromotedContent: false,
      ...(cursor ? { cursor } : {}),
    });
    const instructions = extractInstructionsAt(data, [
      "data",
      "viewer",
      "blocking_timeline",
      "timeline",
      "instructions",
    ]);
    const parsed = parseTimelineInstructions(instructions);
    return {
      items: parsed.users,
      nextCursor: parsed.nextCursor,
      prevCursor: parsed.prevCursor,
      hasMore: Boolean(parsed.nextCursor && parsed.users.length > 0),
    };
  }

  async getMutedKeywords(accountLabel?: string): Promise<MutedKeyword[]> {
    const raw = await this.http.rest("GET", "/1.1/mutes/keywords/list.json", { accountLabel });
    return parseMutedKeywords(raw);
  }

  async addMutedKeyword(
    opts: {
      keyword: string;
      muteSurfaces?: ("Notifications" | "HomeTimeline" | "TweetReplies")[];
      muteOptions?: ("exclude_following_accounts")[];
      durationSeconds?: number;
    },
    accountLabel?: string,
  ): Promise<unknown> {
    if (!opts.keyword.trim()) throw new XApiError("INVALID_INPUT", "Keyword cannot be empty");
    const form: Record<string, string> = {
      keyword: opts.keyword.trim(),
      mute_surfaces: (opts.muteSurfaces ?? ["Notifications", "HomeTimeline", "TweetReplies"]).join(","),
    };
    if (opts.muteOptions?.length) form.mute_options = opts.muteOptions.join(",");
    if (opts.durationSeconds !== undefined) form.duration = String(opts.durationSeconds);
    return this.http.rest("POST", "/1.1/mutes/keywords/create.json", { form, accountLabel });
  }

  async updateMutedKeyword(
    opts: { id: string; keyword: string; muteSurfaces?: string[]; durationSeconds?: number },
    accountLabel?: string,
  ): Promise<unknown> {
    const form: Record<string, string> = {
      id: opts.id.trim(),
      keyword: opts.keyword.trim(),
    };
    if (opts.muteSurfaces?.length) form.mute_surfaces = opts.muteSurfaces.join(",");
    if (opts.durationSeconds !== undefined) form.duration = String(opts.durationSeconds);
    return this.http.rest("POST", "/1.1/mutes/keywords/update.json", { form, accountLabel });
  }

  async deleteMutedKeyword(ids: string[], accountLabel?: string): Promise<boolean> {
    const cleaned = ids.map((x) => x.trim()).filter(Boolean);
    if (cleaned.length === 0) throw new XApiError("INVALID_INPUT", "Provide at least one keyword ID");
    await this.http.rest("POST", "/1.1/mutes/keywords/destroy.json", {
      form: { ids: cleaned.join(",") },
      accountLabel,
    });
    return true;
  }

  async getIncomingFollowRequests(cursor?: string, accountLabel?: string): Promise<{ ids: string[]; nextCursor: string | null }> {
    const raw = obj(
      await this.http.rest("GET", "/1.1/friendships/incoming.json", {
        query: { stringify_ids: "true", ...(cursor ? { cursor } : {}) },
        accountLabel,
      }),
    );
    const ids = arr(raw?.ids).filter((x): x is string => typeof x === "string");
    const next = str(raw?.next_cursor_str);
    return { ids, nextCursor: next && next !== "0" ? next : null };
  }

  async acceptFollowRequest(userId: string, accountLabel?: string): Promise<boolean> {
    if (!USER_ID_RE.test(userId.trim())) throw new XApiError("INVALID_INPUT", `Invalid userId: ${userId}`);
    await this.http.rest("POST", "/1.1/friendships/accept.json", {
      form: { user_id: userId.trim() },
      accountLabel,
    });
    return true;
  }

  async denyFollowRequest(userId: string, accountLabel?: string): Promise<boolean> {
    if (!USER_ID_RE.test(userId.trim())) throw new XApiError("INVALID_INPUT", `Invalid userId: ${userId}`);
    await this.http.rest("POST", "/1.1/friendships/deny.json", {
      form: { user_id: userId.trim() },
      accountLabel,
    });
    return true;
  }

  async cancelFollowRequest(userId: string, accountLabel?: string): Promise<boolean> {
    if (!USER_ID_RE.test(userId.trim())) throw new XApiError("INVALID_INPUT", `Invalid userId: ${userId}`);
    await this.http.rest("POST", "/1.1/friendships/cancel.json", {
      form: { user_id: userId.trim() },
      accountLabel,
    });
    return true;
  }

  async removeFollower(userId: string): Promise<boolean> {
    if (!USER_ID_RE.test(userId.trim())) throw new XApiError("INVALID_INPUT", `Invalid userId: ${userId}`);
    const res = await this.http.graphql("RemoveFollower", { target_user_id: userId.trim() });
    return Boolean(obj(obj(res)?.data));
  }
}
