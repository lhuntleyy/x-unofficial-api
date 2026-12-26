import type { XClient } from "../client.ts";
import { XApiError } from "../core/errors.ts";
import { secondsRemaining } from "../core/totp.ts";
import type { BirthdateOptions, UpdateSettingsOptions } from "../types/account.ts";
import type { UploadMediaCategory } from "../types/social.ts";
import type { ReplyControl, XSearchProduct } from "../types/tweet.ts";

export interface RouteMatch {
  params: Record<string, string>;
}

export interface RouteContext {
  client: XClient;
  req: Request;
  url: URL;
  params: Record<string, string>;
}

export interface RouteResponse {
  status?: number;
  data: unknown;
  meta?: Record<string, unknown>;
}

export interface RouteDef {
  method: "GET" | "POST" | "DELETE";
  pattern: string;
  regex: RegExp;
  paramNames: string[];
  summary: string;
  tag: string;
  requiresAuth?: boolean;
  handler: (ctx: RouteContext) => Promise<RouteResponse>;
}

const NUMERIC_ID_RE = /^\d{1,25}$/;
const USERNAME_RE = /^[A-Za-z0-9_]{1,15}$/;
const SEARCH_PRODUCTS: ReadonlySet<string> = new Set(["Top", "Latest", "People", "Photos", "Videos"]);
const REPLY_CONTROLS: ReadonlySet<string> = new Set(["ByInvitation", "Community", "Verified", "Subscribers"]);
const MEDIA_CATEGORIES: ReadonlySet<string> = new Set([
  "tweet_image",
  "tweet_gif",
  "tweet_video",
  "amplify_video",
  "dm_image",
  "dm_gif",
  "dm_video",
]);

function compilePattern(pattern: string): { regex: RegExp; paramNames: string[] } {
  const paramNames: string[] = [];
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/:([A-Za-z0-9_]+)/g, (_, name: string) => {
    paramNames.push(name);
    return "([^/]+)";
  });
  return { regex: new RegExp(`^${escaped}$`), paramNames };
}

function queryInt(url: URL, key: string, fallback: number, min: number, max: number): number {
  const raw = url.searchParams.get(key);
  if (raw === null || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new XApiError("INVALID_INPUT", `Query parameter '${key}' must be an integer between ${min} and ${max}`, {
      fieldErrors: { [key]: `Expected integer ${min}..${max}` },
    });
  }
  return n;
}

function queryStr(url: URL, key: string): string | undefined {
  const v = url.searchParams.get(key)?.trim();
  return v ? v : undefined;
}

function requireParam(params: Record<string, string>, key: string, re?: RegExp, label?: string): string {
  const v = decodeURIComponent(params[key] ?? "").trim();
  if (!v || (re && !re.test(v))) {
    throw new XApiError("INVALID_INPUT", `Invalid path parameter '${label ?? key}'`, {
      fieldErrors: { [key]: `Invalid format` },
    });
  }
  return v;
}

async function readJsonBody(req: Request): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new XApiError("INVALID_INPUT", "Request body must be valid JSON");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new XApiError("INVALID_INPUT", "Request body must be a JSON object");
  }
  return body as Record<string, unknown>;
}

function bodyStr(body: Record<string, unknown>, key: string, required = false): string | undefined {
  const val = body[key];
  if (val === undefined || val === null || (typeof val === "string" && val.trim() === "")) {
    if (required) {
      throw new XApiError("INVALID_INPUT", `Field '${key}' is required`, {
        fieldErrors: { [key]: "Required string" },
      });
    }
    return undefined;
  }
  if (typeof val !== "string") {
    throw new XApiError("INVALID_INPUT", `Field '${key}' must be a string`, {
      fieldErrors: { [key]: "Expected string" },
    });
  }
  return val;
}

function bodyStrArray(body: Record<string, unknown>, key: string): string[] | undefined {
  const val = body[key];
  if (val === undefined || val === null) return undefined;
  if (!Array.isArray(val) || !val.every((x) => typeof x === "string")) {
    throw new XApiError("INVALID_INPUT", `Field '${key}' must be an array of strings`, {
      fieldErrors: { [key]: "Expected string[]" },
    });
  }
  return val;
}

function bodyBool(body: Record<string, unknown>, key: string): boolean | undefined {
  const val = body[key];
  if (val === undefined || val === null) return undefined;
  if (typeof val !== "boolean") {
    throw new XApiError("INVALID_INPUT", `Field '${key}' must be a boolean`, {
      fieldErrors: { [key]: "Expected boolean" },
    });
  }
  return val;
}

function bodyNum(body: Record<string, unknown>, key: string): number | undefined {
  const val = body[key];
  if (val === undefined || val === null) return undefined;
  if (typeof val !== "number" || !Number.isFinite(val)) {
    throw new XApiError("INVALID_INPUT", `Field '${key}' must be a finite number`, {
      fieldErrors: { [key]: "Expected number" },
    });
  }
  return val;
}

function bodyObj(body: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const val = body[key];
  if (val === undefined || val === null) return undefined;
  if (typeof val !== "object" || Array.isArray(val)) {
    throw new XApiError("INVALID_INPUT", `Field '${key}' must be an object`, {
      fieldErrors: { [key]: "Expected object" },
    });
  }
  return val as Record<string, unknown>;
}

async function readImageBytes(req: Request, fieldName: string): Promise<{ bytes: Uint8Array; mimeType: string }> {
  const ct = req.headers.get("content-type") ?? "";
  if (ct.includes("multipart/form-data")) {
    const form = await req.formData();
    const file = form.get(fieldName) ?? form.get("file");
    if (!(file instanceof Blob)) {
      throw new XApiError("INVALID_INPUT", `Multipart field '${fieldName}' or 'file' is required`);
    }
    return {
      bytes: new Uint8Array(await file.arrayBuffer()),
      mimeType: (form.get("mimeType") as string | null)?.trim() || file.type || "image/png",
    };
  }
  const body = await readJsonBody(req);
  const base64 = bodyStr(body, "base64", true)!;
  const mimeType = bodyStr(body, "mimeType") ?? "image/png";
  const cleanB64 = base64.replace(/^data:[^;]+;base64,/, "");
  return { bytes: new Uint8Array(Buffer.from(cleanB64, "base64")), mimeType };
}

function def(
  method: "GET" | "POST" | "DELETE",
  pattern: string,
  tag: string,
  summary: string,
  handler: (ctx: RouteContext) => Promise<RouteResponse>,
  requiresAuth = true,
): RouteDef {
  const { regex, paramNames } = compilePattern(pattern);
  return { method, pattern, regex, paramNames, tag, summary, handler, requiresAuth };
}

export const ROUTES: RouteDef[] = [
  // ---- System ----
  def(
    "GET",
    "/health",
    "System",
    "Health status and configured account summary",
    async ({ client }) => ({ data: client.healthCheck() }),
    false,
  ),
  def(
    "GET",
    "/openapi.json",
    "System",
    "OpenAPI 3.1 schema document",
    async () => ({ data: buildOpenApiSpec() }),
    false,
  ),
  def("GET", "/api/system/rate-limits", "System", "Recorded rate-limit headers", async ({ client }) => ({
    data: client.getRateLimits(),
  })),
  def("GET", "/api/system/accounts", "System", "Account pool runtime status", async ({ client }) => ({
    data: client.getAccountStatuses(),
  })),
  def("POST", "/api/system/sync-endpoints", "System", "Self-sync GraphQL queryIds from X web bundles (x.com / abs.twimg.com)", async ({ client }) => ({
    data: await client.syncEndpoints(true),
  })),

  // ---- Auth & Onboarding ----
  def("POST", "/api/auth/login", "Auth", "Manual login with username + password (+ optional totpSecret/emailOrPhone)", async ({ client, req }) => {
    const body = await readJsonBody(req);
    const res = await client.auth.login({
      username: bodyStr(body, "username", true)!,
      password: bodyStr(body, "password", true)!,
      totpSecret: bodyStr(body, "totpSecret"),
      emailOrPhone: bodyStr(body, "emailOrPhone"),
      label: bodyStr(body, "label"),
      proxy: bodyStr(body, "proxy"),
      autoRegisterAccount: bodyBool(body, "autoRegisterAccount") ?? true,
    });
    return { status: res.status === "completed" ? 200 : 202, data: res };
  }),
  def("POST", "/api/auth/login/confirm", "Auth", "Submit confirmation/2FA/alternate-identifier code for paused login session", async ({ client, req }) => {
    const body = await readJsonBody(req);
    const res = await client.auth.continueLogin({
      sessionId: bodyStr(body, "sessionId", true)!,
      input: bodyStr(body, "input", true)!,
      link: bodyStr(body, "link"),
      label: bodyStr(body, "label"),
      autoRegisterAccount: bodyBool(body, "autoRegisterAccount") ?? true,
    });
    return { status: res.status === "completed" ? 200 : 202, data: res };
  }),
  def("POST", "/api/auth/cookies", "Auth", "Import browser session cookies (authToken + ct0) at runtime", async ({ client, req }) => {
    const body = await readJsonBody(req);
    const status = client.auth.importCookies({
      label: bodyStr(body, "label"),
      authToken: bodyStr(body, "authToken", true)!,
      ct0: bodyStr(body, "ct0", true)!,
      proxy: bodyStr(body, "proxy"),
      userId: bodyStr(body, "userId"),
    });
    return { status: 201, data: status };
  }),
  def("GET", "/api/auth/accounts/:label/cookies", "Auth", "Export current rotated cookies for a registered account", async ({ client, params }) => ({
    data: client.exportCookies(requireParam(params, "label")),
  })),
  def("DELETE", "/api/auth/accounts/:label", "Auth", "Remove a registered account from the pool", async ({ client, params }) => ({
    data: { removed: client.auth.removeAccount(requireParam(params, "label")) },
  })),
  def("POST", "/api/auth/logout", "Auth", "Logout active X session", async ({ client, req }) => {
    const body = await readJsonBody(req).catch(() => ({} as Record<string, unknown>));
    return { data: { loggedOut: await client.auth.logout(bodyStr(body, "label")) } };
  }),
  def("POST", "/api/auth/totp", "Auth", "Generate current RFC 6238 6-digit TOTP 2FA code", async ({ client, req }) => {
    const body = await readJsonBody(req);
    const secret = bodyStr(body, "secret", true)!;
    return {
      data: {
        code: client.auth.generateTotp(secret),
        secondsRemaining: secondsRemaining(),
      },
    };
  }),
  def("POST", "/api/onboarding/start", "Auth", "Start a raw X OCF onboarding flow", async ({ client, req }) => {
    const body = await readJsonBody(req);
    const session = await client.onboarding.startFlow({
      flowName: bodyStr(body, "flowName", true)!,
      inputFlowData: bodyObj(body, "inputFlowData"),
      authenticated: bodyBool(body, "authenticated"),
      accountLabel: bodyStr(body, "accountLabel"),
      proxy: bodyStr(body, "proxy"),
    });
    return { data: client.onboarding.toStepResult(session) };
  }),
  def("POST", "/api/onboarding/submit", "Auth", "Submit subtask_inputs to an active onboarding session", async ({ client, req }) => {
    const body = await readJsonBody(req);
    const rawInputs = body.subtaskInputs;
    if (!Array.isArray(rawInputs)) {
      throw new XApiError("INVALID_INPUT", "Field 'subtaskInputs' must be an array");
    }
    const session = await client.onboarding.submitSubtasks({
      sessionId: bodyStr(body, "sessionId", true)!,
      subtaskInputs: rawInputs.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object" && !Array.isArray(x))),
    });
    return { data: client.onboarding.toStepResult(session) };
  }),

  // ---- Account, Profile, Email, Phone, Password, 2FA, Security ----
  def("POST", "/api/account/profile", "Account", "Update profile (name, bio/description, location, url, birthdate)", async ({ client, req }) => {
    const body = await readJsonBody(req);
    const bdRaw = bodyObj(body, "birthdate");
    let birthdate: BirthdateOptions | undefined;
    if (bdRaw) {
      const day = bdRaw.day;
      const month = bdRaw.month;
      const year = bdRaw.year;
      if (
        typeof day !== "number" || !Number.isInteger(day) || day < 1 || day > 31 ||
        typeof month !== "number" || !Number.isInteger(month) || month < 1 || month > 12 ||
        typeof year !== "number" || !Number.isInteger(year) || year < 1900 || year > 2100
      ) {
        throw new XApiError("INVALID_INPUT", "birthdate requires integer day (1-31), month (1-12), year (1900-2100)", {
          fieldErrors: { birthdate: "Invalid date values" },
        });
      }
      const allowedVis = new Set(["self", "mutualfollow", "followers", "following", "public"]);
      const vis = typeof bdRaw.visibility === "string" ? bdRaw.visibility : undefined;
      const yearVis = typeof bdRaw.yearVisibility === "string" ? bdRaw.yearVisibility : undefined;
      if ((vis && !allowedVis.has(vis)) || (yearVis && !allowedVis.has(yearVis))) {
        throw new XApiError("INVALID_INPUT", "Invalid birthdate visibility value", {
          fieldErrors: { birthdate: "Expected self, mutualfollow, followers, following, or public" },
        });
      }
      birthdate = {
        day,
        month,
        year,
        visibility: vis as BirthdateOptions["visibility"],
        yearVisibility: yearVis as BirthdateOptions["yearVisibility"],
      };
    }
    const user = await client.account.updateProfile({
      name: bodyStr(body, "name"),
      description: bodyStr(body, "description") ?? bodyStr(body, "bio"),
      location: bodyStr(body, "location"),
      url: bodyStr(body, "url"),
      birthdate,
    });
    return { data: user };
  }),
  def("POST", "/api/account/profile/avatar", "Account", "Upload/update profile avatar image", async ({ client, req }) => {
    const { bytes, mimeType } = await readImageBytes(req, "image");
    return { data: await client.account.updateAvatar(bytes, mimeType) };
  }),
  def("POST", "/api/account/profile/banner", "Account", "Upload/update profile banner image", async ({ client, req }) => {
    const { bytes, mimeType } = await readImageBytes(req, "banner");
    return { data: { updated: await client.account.updateBanner(bytes, mimeType) } };
  }),
  def("DELETE", "/api/account/profile/banner", "Account", "Remove profile banner", async ({ client }) => ({
    data: { removed: await client.account.removeBanner() },
  })),
  def("GET", "/api/account/settings", "Account", "Get account settings", async ({ client }) => ({
    data: await client.account.getSettings(),
  })),
  def("POST", "/api/account/settings", "Account", "Update account settings (validated allowlist)", async ({ client, req }) => {
    const body = await readJsonBody(req);
    const allowedStr = new Set(["screen_name", "lang", "country_code", "time_zone"]);
    const allowedBool = new Set([
      "protected",
      "discoverable_by_email",
      "discoverable_by_mobile_phone",
      "display_sensitive_media",
      "nsfw_user",
      "nsfw_admin",
    ]);
    const allowedEnums: Record<string, ReadonlySet<string>> = {
      allow_dms_from: new Set(["all", "following", "verified"]),
      allow_dm_groups_from: new Set(["all", "following"]),
      universal_quality_filtering: new Set(["enabled", "disabled"]),
    };
    const sanitized: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(body)) {
      if (val === undefined) continue;
      if (allowedStr.has(key)) {
        if (typeof val !== "string" || !val.trim()) {
          throw new XApiError("INVALID_INPUT", `Setting '${key}' must be a non-empty string`, {
            fieldErrors: { [key]: "Expected string" },
          });
        }
        sanitized[key] = val.trim();
      } else if (allowedBool.has(key)) {
        if (typeof val !== "boolean") {
          throw new XApiError("INVALID_INPUT", `Setting '${key}' must be a boolean`, {
            fieldErrors: { [key]: "Expected boolean" },
          });
        }
        sanitized[key] = val;
      } else if (allowedEnums[key]) {
        if (typeof val !== "string" || !allowedEnums[key]!.has(val)) {
          throw new XApiError("INVALID_INPUT", `Invalid value for setting '${key}'`, {
            fieldErrors: { [key]: `Expected one of: ${[...allowedEnums[key]!].join(", ")}` },
          });
        }
        sanitized[key] = val;
      } else {
        throw new XApiError("INVALID_INPUT", `Unknown account setting field: '${key}'`, {
          fieldErrors: { [key]: "Unsupported field" },
        });
      }
    }
    return { data: await client.account.updateSettings(sanitized as UpdateSettingsOptions) };
  }),
  def("POST", "/api/account/username", "Account", "Change account username (screen_name)", async ({ client, req }) => {
    const body = await readJsonBody(req);
    return { data: await client.account.changeUsername(bodyStr(body, "username", true)!) };
  }),
  def("GET", "/api/account/username/check", "Account", "Check username availability", async ({ client, url }) => {
    const u = queryStr(url, "username");
    if (!u) throw new XApiError("INVALID_INPUT", "Query parameter 'username' is required");
    return { data: await client.account.checkUsernameAvailability(u) };
  }),
  def("POST", "/api/account/password/verify", "Account", "Verify current password", async ({ client, req }) => {
    const body = await readJsonBody(req);
    return { data: { valid: await client.account.verifyPassword(bodyStr(body, "password", true)!) } };
  }),
  def("POST", "/api/account/password/change", "Account", "Change account password", async ({ client, req }) => {
    const body = await readJsonBody(req);
    return {
      data: await client.account.changePassword({
        currentPassword: bodyStr(body, "currentPassword", true)!,
        newPassword: bodyStr(body, "newPassword", true)!,
        passwordConfirmation: bodyStr(body, "passwordConfirmation"),
        castleToken: bodyStr(body, "castleToken"),
      }),
    };
  }),
  def("POST", "/api/account/password/strength", "Account", "Check password strength", async ({ client, req }) => {
    const body = await readJsonBody(req);
    return { data: await client.account.checkPasswordStrength(bodyStr(body, "password", true)!) };
  }),
  def("GET", "/api/account/email-phone", "Account", "Get current emails (incl. pending) and phone numbers", async ({ client, url }) => ({
    data: await client.account.getEmailAndPhone(url.searchParams.get("includePending") !== "false"),
  })),
  def("GET", "/api/account/email/check", "Account", "Check email availability", async ({ client, url }) => {
    const email = queryStr(url, "email");
    if (!email) throw new XApiError("INVALID_INPUT", "Query parameter 'email' is required");
    return { data: await client.account.checkEmailAvailable(email) };
  }),
  def("POST", "/api/account/email/resend", "Account", "Resend confirmation email", async ({ client }) => ({
    data: { sent: await client.account.resendConfirmationEmail() },
  })),
  def("POST", "/api/account/email/change", "Account", "Start email change/add flow (sends verification code)", async ({ client, req }) => {
    const body = await readJsonBody(req);
    return {
      status: 202,
      data: await client.account.startChangeEmail({
        password: bodyStr(body, "password", true)!,
        newEmail: bodyStr(body, "newEmail", true)!,
        castleToken: bodyStr(body, "castleToken"),
      }),
    };
  }),
  def("POST", "/api/account/email/confirm", "Account", "Confirm email change with verification code", async ({ client, req }) => {
    const body = await readJsonBody(req);
    return {
      data: await client.account.confirmChangeEmail({
        sessionId: bodyStr(body, "sessionId", true)!,
        code: bodyStr(body, "code", true)!,
      }),
    };
  }),
  def("GET", "/api/account/phone/check", "Account", "Check phone number availability", async ({ client, url }) => {
    const phone = queryStr(url, "phone");
    if (!phone) throw new XApiError("INVALID_INPUT", "Query parameter 'phone' is required");
    return { data: await client.account.checkPhoneAvailable(phone, queryStr(url, "countryCode")) };
  }),
  def("POST", "/api/account/phone/change", "Account", "Start phone change/add flow (sends SMS/voice code)", async ({ client, req }) => {
    const body = await readJsonBody(req);
    return {
      status: 202,
      data: await client.account.startChangePhone({
        password: bodyStr(body, "password", true)!,
        phoneNumber: bodyStr(body, "phoneNumber", true)!,
        countryCode: bodyStr(body, "countryCode"),
        useVoice: bodyBool(body, "useVoice"),
        castleToken: bodyStr(body, "castleToken"),
      }),
    };
  }),
  def("POST", "/api/account/phone/confirm", "Account", "Confirm phone change with SMS/voice code", async ({ client, req }) => {
    const body = await readJsonBody(req);
    return {
      data: await client.account.confirmChangePhone({
        sessionId: bodyStr(body, "sessionId", true)!,
        code: bodyStr(body, "code", true)!,
      }),
    };
  }),
  def("DELETE", "/api/account/phone", "Account", "Remove phone number from account", async ({ client, req }) => {
    const body = await readJsonBody(req);
    return { data: { deleted: await client.account.deletePhone(bodyStr(body, "phoneNumber", true)!) } };
  }),
  def("GET", "/api/account/email-notifications", "Account", "Get email notification settings", async ({ client }) => ({
    data: await client.account.getEmailNotificationSettings(),
  })),
  def("POST", "/api/account/email-notifications", "Account", "Update email notification settings", async ({ client, req }) => ({
    data: await client.account.updateEmailNotificationSettings(await readJsonBody(req)),
  })),
  def("GET", "/api/account/2fa", "Account", "Get 2FA security settings", async ({ client, url }) => ({
    data: await client.account.getTwoFactorSettings(queryStr(url, "userId")),
  })),
  def("POST", "/api/account/2fa/enroll", "Account", "Start TOTP 2FA enrollment flow", async ({ client, req }) => {
    const body = await readJsonBody(req);
    return { status: 202, data: await client.account.startEnrollTotp(bodyStr(body, "password", true)!) };
  }),
  def("POST", "/api/account/2fa/enroll/confirm", "Account", "Confirm TOTP 2FA enrollment with 6-digit code", async ({ client, req }) => {
    const body = await readJsonBody(req);
    return {
      data: await client.account.confirmEnrollTotp({
        sessionId: bodyStr(body, "sessionId", true)!,
        code: bodyStr(body, "code", true)!,
      }),
    };
  }),
  def("POST", "/api/account/2fa/unenroll", "Account", "Start 2FA unenrollment flow", async ({ client, req }) => {
    const body = await readJsonBody(req);
    const methodRaw = bodyStr(body, "method", true)!;
    if (methodRaw !== "Totp" && methodRaw !== "Sms" && methodRaw !== "U2fSecurityKey") {
      throw new XApiError("INVALID_INPUT", "method must be Totp, Sms, or U2fSecurityKey");
    }
    return {
      status: 202,
      data: await client.account.startUnenrollTwoFactor({
        method: methodRaw,
        password: bodyStr(body, "password", true)!,
      }),
    };
  }),
  def("DELETE", "/api/account/2fa/method", "Account", "Remove a 2FA method by ID", async ({ client, req }) => {
    const body = await readJsonBody(req);
    return { data: { removed: await client.account.removeTwoFactorMethod(bodyStr(body, "methodId", true)!) } };
  }),
  def("GET", "/api/account/2fa/backup-code", "Account", "Get 2FA backup code", async ({ client }) => ({
    data: await client.account.getBackupCode(),
  })),
  def("POST", "/api/account/2fa/backup-code", "Account", "Regenerate 2FA backup code", async ({ client }) => ({
    data: await client.account.regenerateBackupCode(),
  })),
  def("POST", "/api/account/2fa/temp-password", "Account", "Generate temporary app password", async ({ client }) => ({
    data: await client.account.generateTemporaryPassword(),
  })),
  def("GET", "/api/account/oauth-apps", "Account", "List connected OAuth applications", async ({ client }) => ({
    data: await client.account.getOAuthApps(),
  })),
  def("DELETE", "/api/account/oauth-apps", "Account", "Revoke a connected OAuth application", async ({ client, req }) => {
    const body = await readJsonBody(req);
    return { data: { revoked: await client.account.revokeOAuthApp(bodyStr(body, "token", true)!) } };
  }),
  def("POST", "/api/account/sessions/revoke", "Account", "Revoke all other active sessions", async ({ client }) => ({
    data: { revoked: await client.account.revokeAllSessions() },
  })),
  def("GET", "/api/account/data", "Account", "Get account data summary", async ({ client }) => ({
    data: await client.account.getUserData(),
  })),
  def("POST", "/api/account/deactivate", "Account", "Deactivate account (requires password)", async ({ client, req }) => {
    const body = await readJsonBody(req);
    return { data: await client.account.deactivateAccount(bodyStr(body, "password", true)!) };
  }),
  def("GET", "/api/account/muted", "Account", "List muted accounts", async ({ client, url }) => ({
    data: await client.account.getMutedAccountsPage(queryInt(url, "count", 20, 1, 100), queryStr(url, "cursor")),
  })),
  def("GET", "/api/account/blocked", "Account", "List blocked accounts", async ({ client, url }) => ({
    data: await client.account.getBlockedAccountsPage(queryInt(url, "count", 20, 1, 100), queryStr(url, "cursor")),
  })),
  def("GET", "/api/account/muted-keywords", "Account", "List muted keywords", async ({ client }) => ({
    data: await client.account.getMutedKeywords(),
  })),
  def("POST", "/api/account/muted-keywords", "Account", "Add a muted keyword", async ({ client, req }) => {
    const body = await readJsonBody(req);
    return {
      status: 201,
      data: await client.account.addMutedKeyword({
        keyword: bodyStr(body, "keyword", true)!,
        durationSeconds: bodyNum(body, "durationSeconds"),
      }),
    };
  }),
  def("POST", "/api/account/muted-keywords/:id", "Account", "Update a muted keyword", async ({ client, params, req }) => {
    const body = await readJsonBody(req);
    return {
      data: await client.account.updateMutedKeyword({
        id: requireParam(params, "id"),
        keyword: bodyStr(body, "keyword", true)!,
        muteSurfaces: bodyStrArray(body, "muteSurfaces"),
        durationSeconds: bodyNum(body, "durationSeconds"),
      }),
    };
  }),
  def("DELETE", "/api/account/muted-keywords", "Account", "Delete muted keyword(s)", async ({ client, req }) => {
    const body = await readJsonBody(req);
    const ids = bodyStrArray(body, "ids") ?? [];
    return { data: { deleted: await client.account.deleteMutedKeyword(ids) } };
  }),
  def("GET", "/api/account/follow-requests", "Account", "List incoming follow requests", async ({ client, url }) => ({
    data: await client.account.getIncomingFollowRequests(queryStr(url, "cursor")),
  })),
  def("POST", "/api/account/follow-requests/:userId/accept", "Account", "Accept a follow request", async ({ client, params }) => ({
    data: { accepted: await client.account.acceptFollowRequest(requireParam(params, "userId", NUMERIC_ID_RE)) },
  })),
  def("POST", "/api/account/follow-requests/:userId/deny", "Account", "Deny a follow request", async ({ client, params }) => ({
    data: { denied: await client.account.denyFollowRequest(requireParam(params, "userId", NUMERIC_ID_RE)) },
  })),
  def("POST", "/api/account/follow-requests/:userId/cancel", "Account", "Cancel an outgoing follow request", async ({ client, params }) => ({
    data: { canceled: await client.account.cancelFollowRequest(requireParam(params, "userId", NUMERIC_ID_RE)) },
  })),
  def("DELETE", "/api/account/followers/:userId", "Account", "Soft-remove a follower", async ({ client, params }) => ({
    data: { removed: await client.account.removeFollower(requireParam(params, "userId", NUMERIC_ID_RE)) },
  })),

  // ---- Search ----
  def("GET", "/api/search", "Search", "Search tweets with product, cursor, and time window", async ({ client, url }) => {
    const q = queryStr(url, "q");
    if (!q) {
      throw new XApiError("INVALID_INPUT", "Query parameter 'q' is required", {
        fieldErrors: { q: "Required" },
      });
    }
    const rawProduct = queryStr(url, "product") ?? "Latest";
    if (!SEARCH_PRODUCTS.has(rawProduct)) {
      throw new XApiError("INVALID_INPUT", "Invalid search product", {
        fieldErrors: { product: "Must be Top, Latest, People, Photos, or Videos" },
      });
    }
    const count = queryInt(url, "count", 20, 1, 100);
    const maxPages = queryInt(url, "maxPages", 1, 1, 10);
    const cursor = queryStr(url, "cursor");
    const since = queryStr(url, "since");
    const until = queryStr(url, "until");
    if (since && !Number.isFinite(Date.parse(since))) {
      throw new XApiError("INVALID_INPUT", "Invalid 'since' timestamp", { fieldErrors: { since: "Expected ISO date" } });
    }
    if (until && !Number.isFinite(Date.parse(until))) {
      throw new XApiError("INVALID_INPUT", "Invalid 'until' timestamp", { fieldErrors: { until: "Expected ISO date" } });
    }
    const window = since || until ? { since, until } : undefined;
    if (rawProduct === "People") {
      return { data: await client.search.searchUsersPage(q, count, cursor) };
    }
    const res =
      maxPages > 1
        ? await client.search.search(q, { product: rawProduct as XSearchProduct, count, cursor, window, maxPages })
        : await client.search.searchPage(q, { product: rawProduct as XSearchProduct, count, cursor, window });
    return { data: res };
  }),
  def("GET", "/api/search/typeahead", "Search", "Search autocomplete / typeahead", async ({ client, url }) => {
    const q = queryStr(url, "q");
    if (!q) throw new XApiError("INVALID_INPUT", "Query parameter 'q' is required");
    return { data: await client.search.typeahead(q) };
  }),
  def("GET", "/api/search/users", "Search", "Search user accounts", async ({ client, url }) => {
    const q = queryStr(url, "q");
    if (!q) {
      throw new XApiError("INVALID_INPUT", "Query parameter 'q' is required", { fieldErrors: { q: "Required" } });
    }
    return { data: await client.search.searchUsersPage(q, queryInt(url, "count", 20, 1, 100), queryStr(url, "cursor")) };
  }),

  // ---- Users ----
  def("GET", "/api/me", "Users", "Authenticated viewer profile", async ({ client }) => ({
    data: await client.users.getViewer(),
  })),
  def("GET", "/api/users/by-username/:username", "Users", "Lookup user by screen name", async ({ client, params }) => {
    const username = requireParam(params, "username", USERNAME_RE);
    const user = await client.users.getByScreenName(username);
    if (!user) throw new XApiError("NOT_FOUND", `User @${username} not found`);
    return { data: user };
  }),
  def("GET", "/api/users/batch", "Users", "Lookup multiple users by comma-separated IDs", async ({ client, url }) => {
    const rawIds = queryStr(url, "ids");
    if (!rawIds) {
      throw new XApiError("INVALID_INPUT", "Query parameter 'ids' is required", { fieldErrors: { ids: "Comma-separated user IDs" } });
    }
    const ids = rawIds.split(",").map((s) => s.trim()).filter(Boolean);
    return { data: await client.users.getByIds(ids) };
  }),
  def("GET", "/api/users/:id", "Users", "Lookup user by numeric ID", async ({ client, params }) => {
    const id = requireParam(params, "id", NUMERIC_ID_RE);
    const user = await client.users.getById(id);
    if (!user) throw new XApiError("NOT_FOUND", `User ${id} not found`);
    return { data: user };
  }),
  def("GET", "/api/users/:id/tweets", "Users", "User tweets timeline", async ({ client, params, url }) => ({
    data: await client.users.getTweetsPage(
      requireParam(params, "id", NUMERIC_ID_RE),
      queryInt(url, "count", 20, 1, 100),
      queryStr(url, "cursor"),
    ),
  })),
  def("GET", "/api/users/:id/replies", "Users", "User tweets and replies timeline", async ({ client, params, url }) => ({
    data: await client.users.getTweetsAndRepliesPage(
      requireParam(params, "id", NUMERIC_ID_RE),
      queryInt(url, "count", 20, 1, 100),
      queryStr(url, "cursor"),
    ),
  })),
  def("GET", "/api/users/:id/media", "Users", "User media timeline", async ({ client, params, url }) => ({
    data: await client.users.getMediaPage(
      requireParam(params, "id", NUMERIC_ID_RE),
      queryInt(url, "count", 20, 1, 100),
      queryStr(url, "cursor"),
    ),
  })),
  def("GET", "/api/users/:id/likes", "Users", "User liked tweets", async ({ client, params, url }) => ({
    data: await client.users.getLikesPage(
      requireParam(params, "id", NUMERIC_ID_RE),
      queryInt(url, "count", 20, 1, 100),
      queryStr(url, "cursor"),
    ),
  })),
  def("GET", "/api/users/:id/highlights", "Users", "User highlighted tweets", async ({ client, params, url }) => ({
    data: await client.users.getHighlightsPage(
      requireParam(params, "id", NUMERIC_ID_RE),
      queryInt(url, "count", 20, 1, 100),
      queryStr(url, "cursor"),
    ),
  })),
  def("GET", "/api/users/:id/followers", "Users", "User followers", async ({ client, params, url }) => ({
    data: await client.users.getFollowersPage(
      requireParam(params, "id", NUMERIC_ID_RE),
      queryInt(url, "count", 20, 1, 100),
      queryStr(url, "cursor"),
    ),
  })),
  def("GET", "/api/users/:id/following", "Users", "User following", async ({ client, params, url }) => ({
    data: await client.users.getFollowingPage(
      requireParam(params, "id", NUMERIC_ID_RE),
      queryInt(url, "count", 20, 1, 100),
      queryStr(url, "cursor"),
    ),
  })),
  def("GET", "/api/users/:id/verified-followers", "Users", "User verified followers", async ({ client, params, url }) => ({
    data: await client.users.getBlueVerifiedFollowersPage(
      requireParam(params, "id", NUMERIC_ID_RE),
      queryInt(url, "count", 20, 1, 100),
      queryStr(url, "cursor"),
    ),
  })),
  def("GET", "/api/users/:id/lists/owned", "Lists", "Lists owned by user", async ({ client, params, url }) => ({
    data: await client.lists.getOwnedListsPage(
      requireParam(params, "id", NUMERIC_ID_RE),
      queryInt(url, "count", 100, 1, 100),
      queryStr(url, "cursor"),
    ),
  })),
  def("GET", "/api/users/:id/lists/memberships", "Lists", "Lists user is a member of", async ({ client, params, url }) => ({
    data: await client.lists.getMembershipsPage(
      requireParam(params, "id", NUMERIC_ID_RE),
      queryInt(url, "count", 100, 1, 100),
      queryStr(url, "cursor"),
    ),
  })),
  def("GET", "/api/users/:id/followers-you-know", "Users", "Followers you know", async ({ client, params, url }) => ({
    data: await client.users.getFollowersYouKnowPage(
      requireParam(params, "id", NUMERIC_ID_RE),
      queryInt(url, "count", 20, 1, 100),
      queryStr(url, "cursor"),
    ),
  })),
  def("POST", "/api/users/:id/follow", "Users", "Follow user", async ({ client, params }) => ({
    data: { followed: await client.users.follow(requireParam(params, "id", NUMERIC_ID_RE)) },
  })),
  def("DELETE", "/api/users/:id/follow", "Users", "Unfollow user", async ({ client, params }) => ({
    data: { unfollowed: await client.users.unfollow(requireParam(params, "id", NUMERIC_ID_RE)) },
  })),
  def("POST", "/api/users/:id/mute", "Users", "Mute user", async ({ client, params }) => ({
    data: { muted: await client.users.mute(requireParam(params, "id", NUMERIC_ID_RE)) },
  })),
  def("DELETE", "/api/users/:id/mute", "Users", "Unmute user", async ({ client, params }) => ({
    data: { unmuted: await client.users.unmute(requireParam(params, "id", NUMERIC_ID_RE)) },
  })),
  def("POST", "/api/users/:id/block", "Users", "Block user", async ({ client, params }) => ({
    data: { blocked: await client.users.block(requireParam(params, "id", NUMERIC_ID_RE)) },
  })),
  def("DELETE", "/api/users/:id/block", "Users", "Unblock user", async ({ client, params }) => ({
    data: { unblocked: await client.users.unblock(requireParam(params, "id", NUMERIC_ID_RE)) },
  })),

  // ---- Tweets ----
  def("GET", "/api/tweets/scheduled", "Tweets", "List scheduled tweets", async ({ client }) => ({
    data: await client.tweets.getScheduled(),
  })),
  def("POST", "/api/tweets/scheduled", "Tweets", "Create a scheduled tweet", async ({ client, req }) => {
    const body = await readJsonBody(req);
    const executeAt = typeof body.executeAt === "string" || typeof body.executeAt === "number" ? body.executeAt : "";
    const id = await client.tweets.createScheduled({
      text: bodyStr(body, "text", true)!,
      executeAt,
      mediaIds: bodyStrArray(body, "mediaIds"),
    });
    return { status: 201, data: { id } };
  }),
  def("POST", "/api/tweets/scheduled/:id", "Tweets", "Edit a scheduled tweet", async ({ client, params, req }) => {
    const body = await readJsonBody(req);
    const executeAt = typeof body.executeAt === "string" || typeof body.executeAt === "number" ? body.executeAt : "";
    const id = await client.tweets.editScheduled({
      scheduledTweetId: requireParam(params, "id", NUMERIC_ID_RE),
      text: bodyStr(body, "text", true)!,
      executeAt,
      mediaIds: bodyStrArray(body, "mediaIds"),
    });
    return { data: { id } };
  }),
  def("DELETE", "/api/tweets/scheduled/:id", "Tweets", "Delete a scheduled tweet", async ({ client, params }) => ({
    data: { deleted: await client.tweets.deleteScheduled(requireParam(params, "id", NUMERIC_ID_RE)) },
  })),
  def("POST", "/api/tweets/poll", "Tweets", "Create a poll tweet", async ({ client, req }) => {
    const body = await readJsonBody(req);
    const choices = bodyStrArray(body, "choices") ?? [];
    const created = await client.tweets.createPoll({
      text: bodyStr(body, "text", true)!,
      choices,
      durationMinutes: bodyNum(body, "durationMinutes"),
      replyToTweetId: bodyStr(body, "replyToTweetId"),
      mediaIds: bodyStrArray(body, "mediaIds"),
    });
    return { status: 201, data: created };
  }),
  def("POST", "/api/tweets/:id/poll/vote", "Tweets", "Vote on a poll", async ({ client, params, req }) => {
    const body = await readJsonBody(req);
    const choiceIndex = bodyNum(body, "choiceIndex") as 1 | 2 | 3 | 4 | undefined;
    if (!choiceIndex || choiceIndex < 1 || choiceIndex > 4) {
      throw new XApiError("INVALID_INPUT", "choiceIndex must be 1, 2, 3, or 4");
    }
    const rawCount = bodyNum(body, "choiceCount");
    if (rawCount !== undefined && rawCount !== 2 && rawCount !== 3 && rawCount !== 4) {
      throw new XApiError("INVALID_INPUT", "choiceCount must be 2, 3, or 4");
    }
    return {
      data: await client.tweets.votePoll({
        tweetId: requireParam(params, "id", NUMERIC_ID_RE),
        cardUri: bodyStr(body, "cardUri", true)!,
        choiceIndex,
        choiceCount: rawCount as 2 | 3 | 4 | undefined,
        cardName: bodyStr(body, "cardName"),
      }),
    };
  }),
  def("POST", "/api/tweets/:id/hide-reply", "Tweets", "Hide a reply", async ({ client, params }) => ({
    data: await client.tweets.hideReply(requireParam(params, "id", NUMERIC_ID_RE)),
  })),
  def("DELETE", "/api/tweets/:id/hide-reply", "Tweets", "Unhide a reply", async ({ client, params }) => ({
    data: await client.tweets.unhideReply(requireParam(params, "id", NUMERIC_ID_RE)),
  })),
  def("GET", "/api/tweets/:id/hidden-replies", "Tweets", "Get hidden replies for a tweet", async ({ client, params, url }) => ({
    data: await client.tweets.getHiddenRepliesPage(
      requireParam(params, "id", NUMERIC_ID_RE),
      queryInt(url, "count", 20, 1, 100),
      queryStr(url, "cursor"),
    ),
  })),
  def("GET", "/api/tweets/batch", "Tweets", "Fetch multiple tweets by comma-separated IDs", async ({ client, url }) => {
    const rawIds = queryStr(url, "ids");
    if (!rawIds) {
      throw new XApiError("INVALID_INPUT", "Query parameter 'ids' is required", { fieldErrors: { ids: "Comma-separated tweet IDs" } });
    }
    return { data: await client.tweets.getByIds(rawIds.split(",").map((s) => s.trim()).filter(Boolean)) };
  }),
  def("GET", "/api/tweets/:id/public", "Tweets", "Cookie-free public tweet read via X Guest GraphQL API", async ({ client, params }) => {
    const id = requireParam(params, "id", NUMERIC_ID_RE);
    const tweet = await client.tweets.getPublic(id);
    if (!tweet) throw new XApiError("NOT_FOUND", `Public tweet ${id} not found`);
    return { data: tweet };
  }),
  def("GET", "/api/tweets/:id/thread", "Tweets", "Fetch tweet thread (root, parents, replies)", async ({ client, params, url }) => ({
    data: await client.tweets.getThread(requireParam(params, "id", NUMERIC_ID_RE), queryStr(url, "cursor")),
  })),
  def("GET", "/api/tweets/:id/replies", "Tweets", "Fetch tweet replies", async ({ client, params, url }) => {
    const mode = queryStr(url, "mode") === "search" ? "search" : "detail";
    return {
      data: await client.tweets.getReplies(requireParam(params, "id", NUMERIC_ID_RE), {
        mode,
        count: queryInt(url, "count", 20, 1, 100),
        cursor: queryStr(url, "cursor"),
      }),
    };
  }),
  def("GET", "/api/tweets/:id/favoriters", "Tweets", "Users who liked the tweet", async ({ client, params, url }) => ({
    data: await client.tweets.getFavoritersPage(
      requireParam(params, "id", NUMERIC_ID_RE),
      queryInt(url, "count", 20, 1, 100),
      queryStr(url, "cursor"),
    ),
  })),
  def("GET", "/api/tweets/:id/retweeters", "Tweets", "Users who retweeted the tweet", async ({ client, params, url }) => ({
    data: await client.tweets.getRetweetersPage(
      requireParam(params, "id", NUMERIC_ID_RE),
      queryInt(url, "count", 20, 1, 100),
      queryStr(url, "cursor"),
    ),
  })),
  def("GET", "/api/tweets/:id", "Tweets", "Fetch tweet by ID", async ({ client, params }) => {
    const id = requireParam(params, "id", NUMERIC_ID_RE);
    const tweet = await client.tweets.getById(id);
    if (!tweet) throw new XApiError("NOT_FOUND", `Tweet ${id} not found`);
    return { data: tweet };
  }),
  def("POST", "/api/tweets", "Tweets", "Create tweet / note tweet / reply / quote (supports media-only posts)", async ({ client, req }) => {
    const body = await readJsonBody(req);
    const text = bodyStr(body, "text") ?? "";
    const mediaIds = bodyStrArray(body, "mediaIds");
    if (!text.trim() && !(mediaIds && mediaIds.length > 0)) {
      throw new XApiError("INVALID_INPUT", "Either 'text' or at least one item in 'mediaIds' is required", {
        fieldErrors: { text: "Required if mediaIds is empty" },
      });
    }
    const replyControlRaw = bodyStr(body, "replyControl");
    if (replyControlRaw && !REPLY_CONTROLS.has(replyControlRaw)) {
      throw new XApiError("INVALID_INPUT", "Invalid replyControl value", {
        fieldErrors: { replyControl: "Must be ByInvitation, Community, Verified, or Subscribers" },
      });
    }
    const created = await client.tweets.create({
      text,
      replyToTweetId: bodyStr(body, "replyToTweetId"),
      excludeReplyUserIds: bodyStrArray(body, "excludeReplyUserIds"),
      quoteTweetUrl: bodyStr(body, "quoteTweetUrl"),
      mediaIds,
      possiblySensitive: bodyBool(body, "possiblySensitive"),
      replyControl: replyControlRaw as ReplyControl | undefined,
      noteTweet: bodyBool(body, "noteTweet"),
    });
    return { status: 201, data: created };
  }),
  def("POST", "/api/tweets/:id/reply", "Tweets", "Reply to a tweet", async ({ client, params, req }) => {
    const id = requireParam(params, "id", NUMERIC_ID_RE);
    const body = await readJsonBody(req);
    const text = bodyStr(body, "text", true)!;
    return { status: 201, data: await client.tweets.reply(id, text, { mediaIds: bodyStrArray(body, "mediaIds") }) };
  }),
  def("POST", "/api/tweets/:id/quote", "Tweets", "Quote a tweet", async ({ client, params, req }) => {
    const id = requireParam(params, "id", NUMERIC_ID_RE);
    const body = await readJsonBody(req);
    const text = bodyStr(body, "text", true)!;
    return { status: 201, data: await client.tweets.quote(id, text, { mediaIds: bodyStrArray(body, "mediaIds") }) };
  }),
  def("DELETE", "/api/tweets/:id", "Tweets", "Delete a tweet", async ({ client, params }) => ({
    data: { deleted: await client.tweets.delete(requireParam(params, "id", NUMERIC_ID_RE)) },
  })),
  def("POST", "/api/tweets/:id/like", "Tweets", "Like a tweet", async ({ client, params }) => ({
    data: { liked: await client.tweets.like(requireParam(params, "id", NUMERIC_ID_RE)) },
  })),
  def("DELETE", "/api/tweets/:id/like", "Tweets", "Unlike a tweet", async ({ client, params }) => ({
    data: { unliked: await client.tweets.unlike(requireParam(params, "id", NUMERIC_ID_RE)) },
  })),
  def("POST", "/api/tweets/:id/retweet", "Tweets", "Retweet a tweet", async ({ client, params }) => ({
    data: { retweetId: await client.tweets.retweet(requireParam(params, "id", NUMERIC_ID_RE)) },
  })),
  def("DELETE", "/api/tweets/:id/retweet", "Tweets", "Undo retweet", async ({ client, params }) => ({
    data: { unretweeted: await client.tweets.unretweet(requireParam(params, "id", NUMERIC_ID_RE)) },
  })),
  def("POST", "/api/tweets/:id/bookmark", "Tweets", "Bookmark a tweet", async ({ client, params }) => ({
    data: { bookmarked: await client.tweets.bookmark(requireParam(params, "id", NUMERIC_ID_RE)) },
  })),
  def("DELETE", "/api/tweets/:id/bookmark", "Tweets", "Remove bookmark", async ({ client, params }) => ({
    data: { unbookmarked: await client.tweets.unbookmark(requireParam(params, "id", NUMERIC_ID_RE)) },
  })),
  def("POST", "/api/tweets/:id/pin", "Tweets", "Pin a tweet", async ({ client, params }) => ({
    data: { pinned: await client.tweets.pin(requireParam(params, "id", NUMERIC_ID_RE)) },
  })),
  def("DELETE", "/api/tweets/:id/pin", "Tweets", "Unpin a tweet", async ({ client, params }) => ({
    data: { unpinned: await client.tweets.unpin(requireParam(params, "id", NUMERIC_ID_RE)) },
  })),

  // ---- Timelines & Bookmarks ----
  def("GET", "/api/timelines/home", "Timelines", "Home 'For You' timeline", async ({ client, url }) => ({
    data: await client.timelines.getHomePage(queryInt(url, "count", 20, 1, 100), queryStr(url, "cursor")),
  })),
  def("GET", "/api/timelines/home/latest", "Timelines", "Home 'Following' chronological timeline", async ({ client, url }) => ({
    data: await client.timelines.getHomeLatestPage(queryInt(url, "count", 20, 1, 100), queryStr(url, "cursor")),
  })),
  def("GET", "/api/bookmarks/search", "Timelines", "Search bookmarks", async ({ client, url }) => {
    const q = queryStr(url, "q");
    if (!q) {
      throw new XApiError("INVALID_INPUT", "Query parameter 'q' is required", { fieldErrors: { q: "Required" } });
    }
    return {
      data: await client.timelines.searchBookmarksPage(q, queryInt(url, "count", 20, 1, 100), queryStr(url, "cursor")),
    };
  }),
  def("GET", "/api/bookmarks/folders", "Timelines", "List bookmark folders", async ({ client }) => ({
    data: await client.timelines.getBookmarkFolders(),
  })),
  def("POST", "/api/bookmarks/folders", "Timelines", "Create bookmark folder", async ({ client, req }) => {
    const body = await readJsonBody(req);
    return { status: 201, data: await client.timelines.createBookmarkFolder(bodyStr(body, "name", true)!) };
  }),
  def("POST", "/api/bookmarks/folders/:id", "Timelines", "Rename/edit bookmark folder", async ({ client, params, req }) => {
    const body = await readJsonBody(req);
    return {
      data: await client.timelines.editBookmarkFolder(
        requireParam(params, "id", NUMERIC_ID_RE),
        bodyStr(body, "name", true)!,
      ),
    };
  }),
  def("DELETE", "/api/bookmarks/folders/:id", "Timelines", "Delete bookmark folder", async ({ client, params }) => ({
    data: { deleted: await client.timelines.deleteBookmarkFolder(requireParam(params, "id", NUMERIC_ID_RE)) },
  })),
  def("GET", "/api/bookmarks/folders/:id/tweets", "Timelines", "List tweets inside bookmark folder", async ({ client, params, url }) => ({
    data: await client.timelines.getBookmarkFolderTweetsPage(
      requireParam(params, "id", NUMERIC_ID_RE),
      queryInt(url, "count", 20, 1, 100),
      queryStr(url, "cursor"),
    ),
  })),
  def("POST", "/api/bookmarks/folders/:id/tweets", "Timelines", "Add tweet to bookmark folder", async ({ client, params, req }) => {
    const body = await readJsonBody(req);
    return {
      data: {
        added: await client.timelines.addTweetToBookmarkFolder(
          requireParam(params, "id", NUMERIC_ID_RE),
          bodyStr(body, "tweetId", true)!,
        ),
      },
    };
  }),
  def("DELETE", "/api/bookmarks/folders/:id/tweets/:tweetId", "Timelines", "Remove tweet from bookmark folder", async ({ client, params }) => ({
    data: {
      removed: await client.timelines.removeTweetFromBookmarkFolder(
        requireParam(params, "id", NUMERIC_ID_RE),
        requireParam(params, "tweetId", NUMERIC_ID_RE),
      ),
    },
  })),
  def("GET", "/api/bookmarks", "Timelines", "Authenticated user bookmarks", async ({ client, url }) => ({
    data: await client.timelines.getBookmarksPage(queryInt(url, "count", 20, 1, 100), queryStr(url, "cursor")),
  })),

  // ---- Lists ----
  def("GET", "/api/lists/mine", "Lists", "Lists owned/followed by authenticated user", async ({ client, url }) => ({
    data: await client.lists.getMyListsPage(queryInt(url, "count", 100, 1, 100), queryStr(url, "cursor")),
  })),
  def("GET", "/api/lists/by-slug/:username/:slug", "Lists", "Get list by owner username and slug", async ({ client, params }) => {
    const username = requireParam(params, "username", USERNAME_RE);
    const slug = requireParam(params, "slug");
    const list = await client.lists.getBySlug(username, slug);
    if (!list) throw new XApiError("NOT_FOUND", `List @${username}/${slug} not found`);
    return { data: list };
  }),
  def("POST", "/api/lists/:id/mute", "Lists", "Mute a list", async ({ client, params }) => ({
    data: { muted: await client.lists.mute(requireParam(params, "id", NUMERIC_ID_RE)) },
  })),
  def("POST", "/api/lists/:id/banner", "Lists", "Set list banner media ID", async ({ client, params, req }) => {
    const body = await readJsonBody(req);
    return {
      data: await client.lists.editBanner(
        requireParam(params, "id", NUMERIC_ID_RE),
        bodyStr(body, "mediaId", true)!,
      ),
    };
  }),
  def("DELETE", "/api/lists/:id/banner", "Lists", "Remove list banner", async ({ client, params }) => ({
    data: await client.lists.deleteBanner(requireParam(params, "id", NUMERIC_ID_RE)),
  })),
  def("POST", "/api/lists", "Lists", "Create a list", async ({ client, req }) => {
    const body = await readJsonBody(req);
    const list = await client.lists.create({
      name: bodyStr(body, "name", true)!,
      description: bodyStr(body, "description"),
      isPrivate: bodyBool(body, "isPrivate"),
    });
    return { status: 201, data: list };
  }),
  def("GET", "/api/lists/:id", "Lists", "Get list metadata", async ({ client, params }) => {
    const id = requireParam(params, "id", NUMERIC_ID_RE);
    const list = await client.lists.getById(id);
    if (!list) throw new XApiError("NOT_FOUND", `List ${id} not found`);
    return { data: list };
  }),
  def("DELETE", "/api/lists/:id", "Lists", "Delete a list", async ({ client, params }) => ({
    data: { deleted: await client.lists.delete(requireParam(params, "id", NUMERIC_ID_RE)) },
  })),
  def("GET", "/api/lists/:id/tweets", "Lists", "List tweets timeline", async ({ client, params, url }) => ({
    data: await client.lists.getTweetsPage(
      requireParam(params, "id", NUMERIC_ID_RE),
      queryInt(url, "count", 20, 1, 100),
      queryStr(url, "cursor"),
    ),
  })),
  def("GET", "/api/lists/:id/members", "Lists", "List members", async ({ client, params, url }) => ({
    data: await client.lists.getMembersPage(
      requireParam(params, "id", NUMERIC_ID_RE),
      queryInt(url, "count", 20, 1, 100),
      queryStr(url, "cursor"),
    ),
  })),
  def("GET", "/api/lists/:id/subscribers", "Lists", "List subscribers", async ({ client, params, url }) => ({
    data: await client.lists.getSubscribersPage(
      requireParam(params, "id", NUMERIC_ID_RE),
      queryInt(url, "count", 20, 1, 100),
      queryStr(url, "cursor"),
    ),
  })),
  def("POST", "/api/lists/:id/members", "Lists", "Add member to list", async ({ client, params, req }) => {
    const body = await readJsonBody(req);
    const userId = bodyStr(body, "userId", true)!;
    return { data: await client.lists.addMember(requireParam(params, "id", NUMERIC_ID_RE), userId) };
  }),
  def("DELETE", "/api/lists/:id/members/:userId", "Lists", "Remove member from list", async ({ client, params }) => ({
    data: await client.lists.removeMember(
      requireParam(params, "id", NUMERIC_ID_RE),
      requireParam(params, "userId", NUMERIC_ID_RE),
    ),
  })),

  // ---- Discovery / Notifications / Communities / Spaces ----
  def("GET", "/api/explore", "Discovery", "Explore page tabs, trends, and tweets", async ({ client }) => ({
    data: await client.discovery.getExplore(),
  })),
  def("GET", "/api/trends/locations", "Discovery", "Available trend WOEID locations", async ({ client }) => ({
    data: await client.discovery.getAvailableTrendLocations(),
  })),
  def("GET", "/api/geo/places", "Discovery", "Search X geo places", async ({ client, url }) => {
    const q = queryStr(url, "q");
    if (!q) throw new XApiError("INVALID_INPUT", "Query parameter 'q' is required");
    return { data: await client.discovery.searchPlaces(q) };
  }),
  def("GET", "/api/trends", "Discovery", "Trending topics", async ({ client }) => ({
    data: await client.discovery.getTrends(),
  })),
  def("GET", "/api/timelines/generic/:timelineId", "Discovery", "Generic URT timeline by ID", async ({ client, params, url }) => ({
    data: await client.discovery.getGenericTimeline(
      requireParam(params, "timelineId"),
      queryInt(url, "count", 20, 1, 100),
      queryStr(url, "cursor"),
    ),
  })),
  def("GET", "/api/notifications", "Discovery", "Notifications (all, mentions, verified, graphql)", async ({ client, url }) => {
    const rawTab = queryStr(url, "tab") ?? "all";
    const tab = rawTab === "mentions" || rawTab === "verified" || rawTab === "graphql" ? rawTab : "all";
    return {
      data: await client.discovery.getNotifications({
        tab,
        count: queryInt(url, "count", 20, 1, 100),
        cursor: queryStr(url, "cursor"),
      }),
    };
  }),
  def("GET", "/api/communities/:id", "Discovery", "Community metadata", async ({ client, params }) => {
    const id = requireParam(params, "id", NUMERIC_ID_RE);
    const comm = await client.discovery.getCommunity(id);
    if (!comm) throw new XApiError("NOT_FOUND", `Community ${id} not found`);
    return { data: comm };
  }),
  def("GET", "/api/communities/:id/tweets", "Discovery", "Community tweets timeline", async ({ client, params, url }) => ({
    data: await client.discovery.getCommunityTweetsPage(
      requireParam(params, "id", NUMERIC_ID_RE),
      queryInt(url, "count", 20, 1, 100),
      queryStr(url, "cursor"),
    ),
  })),
  def("GET", "/api/spaces/:id", "Discovery", "Audio Space details", async ({ client, params }) => {
    const id = requireParam(params, "id", /^[A-Za-z0-9]{8,24}$/);
    const space = await client.discovery.getAudioSpace(id);
    if (!space) throw new XApiError("NOT_FOUND", `Audio Space ${id} not found`);
    return { data: space };
  }),

  // ---- Direct Messages ----
  def("GET", "/api/dm/inbox", "DM", "DM inbox conversations and recent messages", async ({ client }) => ({
    data: await client.dm.getInbox(),
  })),
  def("GET", "/api/dm/conversations/:id", "DM", "Messages in a DM conversation", async ({ client, params, url }) => ({
    data: await client.dm.getConversation(
      requireParam(params, "id", /^[0-9-]+$/),
      queryStr(url, "maxId"),
    ),
  })),
  def("POST", "/api/dm/send", "DM", "Send a direct message", async ({ client, req }) => {
    const body = await readJsonBody(req);
    const res = await client.dm.send({
      recipientId: bodyStr(body, "recipientId"),
      conversationId: bodyStr(body, "conversationId"),
      text: bodyStr(body, "text") ?? "",
      mediaId: bodyStr(body, "mediaId"),
    });
    return { status: 201, data: res };
  }),
  def("POST", "/api/dm/search", "DM", "Search DM inbox", async ({ client, req }) => {
    const body = await readJsonBody(req);
    return { data: await client.dm.search(bodyStr(body, "query", true)!, bodyStr(body, "cursor")) };
  }),
  def("POST", "/api/dm/conversations/:id/read", "DM", "Mark DM conversation as read", async ({ client, params, req }) => {
    const body = await readJsonBody(req);
    return {
      data: {
        marked: await client.dm.markRead(
          requireParam(params, "id", /^[0-9-]+$/),
          bodyStr(body, "lastReadEventId", true)!,
        ),
      },
    };
  }),
  def("DELETE", "/api/dm/conversations/:id", "DM", "Delete DM conversation", async ({ client, params }) => ({
    data: { deleted: await client.dm.deleteConversation(requireParam(params, "id", /^[0-9-]+$/)) },
  })),
  def("POST", "/api/dm/messages/:id/edit", "DM", "Edit a sent DM message", async ({ client, params, req }) => {
    const body = await readJsonBody(req);
    return {
      data: await client.dm.editMessage(
        requireParam(params, "id", NUMERIC_ID_RE),
        bodyStr(body, "conversationId", true)!,
        bodyStr(body, "text", true)!,
      ),
    };
  }),
  def("GET", "/api/dm/permissions", "DM", "Check DM permissions for recipient IDs", async ({ client, url }) => {
    const rawIds = queryStr(url, "recipientIds");
    if (!rawIds) throw new XApiError("INVALID_INPUT", "Query parameter 'recipientIds' is required");
    return { data: await client.dm.getPermissions(rawIds.split(",").map((s) => s.trim()).filter(Boolean)) };
  }),

  // ---- Media Upload ----
  def("POST", "/api/media/upload", "Media", "Upload image, GIF, or video (multipart/form-data or base64 JSON)", async ({ client, req }) => {
    const ct = req.headers.get("content-type") ?? "";
    if (ct.includes("multipart/form-data")) {
      const form = await req.formData();
      const file = form.get("file");
      if (!(file instanceof Blob)) {
        throw new XApiError("INVALID_INPUT", "Multipart field 'file' is required");
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const mimeType = (form.get("mimeType") as string | null)?.trim() || file.type || "application/octet-stream";
      const categoryRaw = (form.get("category") as string | null)?.trim();
      const altText = (form.get("altText") as string | null)?.trim() || undefined;
      if (categoryRaw && !MEDIA_CATEGORIES.has(categoryRaw)) {
        throw new XApiError("INVALID_INPUT", `Invalid media category: ${categoryRaw}`);
      }
      const uploaded = await client.media.upload(bytes, {
        mimeType,
        category: categoryRaw as UploadMediaCategory | undefined,
        altText,
      });
      return { status: 201, data: uploaded };
    }

    const body = await readJsonBody(req);
    const base64 = bodyStr(body, "base64", true)!;
    const mimeType = bodyStr(body, "mimeType", true)!;
    const categoryRaw = bodyStr(body, "category");
    if (categoryRaw && !MEDIA_CATEGORIES.has(categoryRaw)) {
      throw new XApiError("INVALID_INPUT", `Invalid media category: ${categoryRaw}`);
    }
    const cleanB64 = base64.replace(/^data:[^;]+;base64,/, "");
    const bytes = new Uint8Array(Buffer.from(cleanB64, "base64"));
    const uploaded = await client.media.upload(bytes, {
      mimeType,
      category: categoryRaw as UploadMediaCategory | undefined,
      altText: bodyStr(body, "altText"),
    });
    return { status: 201, data: uploaded };
  }),
];

export function matchRoute(method: string, pathname: string): { route: RouteDef; params: Record<string, string> } | null {
  for (const route of ROUTES) {
    if (route.method !== method) continue;
    const m = pathname.match(route.regex);
    if (!m) continue;
    const params: Record<string, string> = {};
    route.paramNames.forEach((name, i) => {
      params[name] = m[i + 1] ?? "";
    });
    return { route, params };
  }
  return null;
}

export function buildOpenApiSpec(): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of ROUTES) {
    const oaPath = r.pattern.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
    const methods = paths[oaPath] ?? {};
    const parameters = r.paramNames.map((name) => ({
      name,
      in: "path",
      required: true,
      schema: { type: "string" },
    }));
    methods[r.method.toLowerCase()] = {
      tags: [r.tag],
      summary: r.summary,
      ...(parameters.length > 0 ? { parameters } : {}),
      responses: {
        "200": { description: "Success JSON envelope `{ ok: true, data }`" },
        "400": { description: "Validation error" },
        "401": { description: "Authentication error" },
        "429": { description: "Rate limited" },
      },
    };
    paths[oaPath] = methods;
  }

  return {
    openapi: "3.1.0",
    info: {
      title: "Unofficial X/Twitter API Server",
      version: "1.0.0",
      description:
        "Standalone unofficial X/Twitter REST API covering Search, Users, Tweets, Threads, Timelines, Bookmarks, Lists, Trends/Explore, Notifications, Communities, Spaces, DM, Media Upload, and Guest public reads.",
    },
    paths,
  };
}
