import type {
  AccountRuntimeStatus,
  ExportedAccountCookies,
  RateLimitState,
  XAccountCredentials,
  XClientOptions,
} from "../types/common.ts";
import type { GraphQLOperationName } from "../types/graphql.ts";
import {
  buildChromeClientHints,
  CORE_ALLOWED_HOSTS,
  DEFAULT_UA,
  WEB_BEARER,
  X_CASTLE_PUBLIC_KEY,
} from "./constants.ts";
import { classifyXError, redactSecrets, XApiError } from "./errors.ts";
import { arr, num, obj } from "./parsers.ts";
import { EndpointRegistry, type SyncResult } from "./registry.ts";
import { ClientTransaction } from "./transaction.ts";

const AUTH_TOKEN_RE = /^[0-9a-f]{20,80}$/i;
const CT0_RE = /^[0-9a-f]{20,200}$/i;
const PROXY_RE = /^(http|https|socks5h?):\/\/[^/\s]+$/;
const GUEST_TOKEN_TTL_MS = 60 * 60_000;

export type XAllowedHost = "x.com" | "api.x.com" | "upload.x.com" | "caps.x.com" | "jf.x.com";

interface BunRequestInit extends RequestInit {
  proxy?: string;
}

interface AccountSlot {
  label: string;
  authToken: string;
  ct0: string;
  cookieJar: Map<string, string>;
  proxy?: string;
  userId?: string;
  cooldownUntilMs: number;
  blockedReason: string | null;
  requestCount: number;
  lastRequestAtMs: number;
  queue: Promise<void>;
}

export interface GraphQLCallOptions {
  guest?: boolean;
  accountLabel?: string;
  referer?: string;
  extraFeatures?: Record<string, boolean>;
  fieldToggles?: Record<string, boolean>;
}

export interface RestCallOptions {
  query?: Record<string, string>;
  form?: Record<string, string>;
  json?: Record<string, unknown>;
  formData?: FormData;
  host?: XAllowedHost;
  rawPath?: boolean;
  accountLabel?: string;
  guest?: boolean;
  referer?: string;
  skipTid?: boolean;
  headers?: Record<string, string>;
}

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

function serializeCookieJar(jar: Map<string, string>): string {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

function extractSetCookies(headers: Headers): string[] {
  if (typeof headers.getSetCookie === "function") {
    return headers.getSetCookie();
  }
  const single = headers.get("set-cookie");
  return single ? [single] : [];
}

export class XHttpEngine {
  readonly registry: EndpointRegistry;
  private readonly accounts: AccountSlot[] = [];
  readonly userAgent: string;
  readonly language: string;
  readonly clientHints: Readonly<Record<string, string>>;
  private readonly txTtlMs: number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly minRequestIntervalMs: number;
  private readonly jitterMs: number;
  private readonly retryBaseDelayMs: number;
  private readonly castleTokenProvider?: XClientOptions["castleTokenProvider"];
  private readonly xpffProvider?: XClientOptions["xpffProvider"];
  private readonly uiMetricsProvider?: XClientOptions["uiMetricsProvider"];
  private readonly fetchImpl: typeof fetch;
  private readonly autoSyncEndpoints: boolean;
  private readonly rateLimits = new Map<string, RateLimitState>();
  private readonly secrets: string[] = [];

  private rrIndex = 0;
  private txCache: { gen: ClientTransaction; at: number } | null = null;
  private txInFlight: Promise<ClientTransaction> | null = null;
  private guestCache: { token: string; at: number } | null = null;

  constructor(opts: XClientOptions, registry: EndpointRegistry) {
    this.registry = registry;
    this.userAgent = opts.userAgent ?? DEFAULT_UA;
    this.language = opts.language ?? "en";
    this.clientHints = buildChromeClientHints(this.userAgent);
    this.txTtlMs = opts.txTtlMs ?? 15 * 60_000;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.maxRetries = opts.maxRetries ?? 2;
    this.minRequestIntervalMs = Math.max(0, opts.minRequestIntervalMs ?? 0);
    this.jitterMs = Math.max(0, opts.jitterMs ?? 0);
    this.retryBaseDelayMs = Math.max(0, opts.retryBaseDelayMs ?? 400);
    this.castleTokenProvider = opts.castleTokenProvider;
    this.xpffProvider = opts.xpffProvider;
    this.uiMetricsProvider = opts.uiMetricsProvider;
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.autoSyncEndpoints = opts.autoSyncEndpoints ?? false;

    const list: XAccountCredentials[] = opts.accounts ? [...opts.accounts] : [];
    if (opts.authToken || opts.ct0) {
      list.unshift({
        label: "default",
        authToken: opts.authToken ?? "",
        ct0: opts.ct0 ?? "",
        proxy: opts.proxy,
        userId: opts.userId,
      });
    }

    list.forEach((cred) => {
      this.addAccount(cred);
    });
  }

  private validateAccount(cred: XAccountCredentials, index: number): AccountSlot {
    const authToken = cred.authToken.trim();
    const ct0 = cred.ct0.trim();
    if (!AUTH_TOKEN_RE.test(authToken) || !CT0_RE.test(ct0)) {
      throw new XApiError(
        "AUTH_INVALID",
        "X account credentials require valid hexadecimal authToken and ct0 cookies",
        { accountScope: true },
      );
    }
    const proxy = cred.proxy?.trim() || undefined;
    if (proxy && !PROXY_RE.test(proxy)) {
      throw new XApiError(
        "AUTH_INVALID",
        "Invalid proxy URL format (expected http://, https://, or socks5://)",
        { accountScope: true },
      );
    }
    const cookieJar = new Map<string, string>();
    if (cred.extraCookies) {
      for (const [k, v] of Object.entries(cred.extraCookies)) {
        if (k.trim() && v.trim()) cookieJar.set(k.trim(), v.trim());
      }
    }
    cookieJar.set("auth_token", authToken);
    cookieJar.set("ct0", ct0);

    return {
      label: cred.label?.trim() || `account-${index + 1}`,
      authToken,
      ct0,
      cookieJar,
      proxy,
      userId: cred.userId,
      cooldownUntilMs: 0,
      blockedReason: null,
      requestCount: 0,
      lastRequestAtMs: 0,
      queue: Promise.resolve(),
    };
  }

  /** Dynamically register (or replace) an authenticated X cookie session at runtime. */
  addAccount(cred: XAccountCredentials): AccountRuntimeStatus {
    const existingIdx = cred.label
      ? this.accounts.findIndex((a) => a.label === cred.label?.trim())
      : -1;
    const slot = this.validateAccount(cred, existingIdx >= 0 ? existingIdx : this.accounts.length);
    if (existingIdx >= 0) {
      this.accounts[existingIdx] = slot;
    } else {
      this.accounts.push(slot);
    }
    this.registerSecret(slot.authToken);
    this.registerSecret(slot.ct0);
    if (slot.proxy) this.registerSecret(slot.proxy);
    return {
      label: slot.label,
      hasProxy: Boolean(slot.proxy),
      cooldownUntil: null,
      blockedReason: null,
      requestCount: slot.requestCount,
    };
  }

  removeAccount(label: string): boolean {
    const idx = this.accounts.findIndex((a) => a.label === label.trim());
    if (idx === -1) return false;
    this.accounts.splice(idx, 1);
    return true;
  }

  exportCookies(accountLabel?: string): ExportedAccountCookies {
    const slot = this.pickAccount(accountLabel);
    const cookies = Object.fromEntries(slot.cookieJar.entries());
    return {
      label: slot.label,
      authToken: slot.authToken,
      ct0: slot.ct0,
      cookies,
      cookieHeader: serializeCookieJar(slot.cookieJar),
    };
  }

  exportAllCookies(): ExportedAccountCookies[] {
    return this.accounts.map((slot) => ({
      label: slot.label,
      authToken: slot.authToken,
      ct0: slot.ct0,
      cookies: Object.fromEntries(slot.cookieJar.entries()),
      cookieHeader: serializeCookieJar(slot.cookieJar),
    }));
  }

  /** Register arbitrary secrets (passwords, TOTP secrets, rotated tokens) so they are redacted from error messages. */
  registerSecret(secret: string | undefined): void {
    const trimmed = secret?.trim();
    if (trimmed && trimmed.length >= 6 && !this.secrets.includes(trimmed)) {
      this.secrets.push(trimmed);
    }
  }

  redact(text: string): string {
    return redactSecrets(text, this.secrets);
  }

  get hasAccounts(): boolean {
    return this.accounts.length > 0;
  }

  getAccountCookie(accountLabel?: string): {
    cookie: string;
    ct0: string;
    proxy?: string;
    label: string;
    cookies: Record<string, string>;
  } {
    const acc = this.pickAccount(accountLabel);
    return {
      cookie: serializeCookieJar(acc.cookieJar),
      ct0: acc.ct0,
      proxy: acc.proxy,
      label: acc.label,
      cookies: Object.fromEntries(acc.cookieJar.entries()),
    };
  }

  getAccountStatuses(): AccountRuntimeStatus[] {
    const now = Date.now();
    return this.accounts.map((a) => ({
      label: a.label,
      hasProxy: Boolean(a.proxy),
      cooldownUntil: a.cooldownUntilMs > now ? new Date(a.cooldownUntilMs).toISOString() : null,
      blockedReason: a.blockedReason,
      requestCount: a.requestCount,
    }));
  }

  getRateLimits(): Record<string, RateLimitState> {
    return Object.fromEntries(this.rateLimits.entries());
  }

  invalidateTransaction(): void {
    this.txCache = null;
  }

  invalidateGuestToken(): void {
    this.guestCache = null;
  }

  setCachedUserId(accountLabel: string | undefined, userId: string): void {
    const slot = accountLabel
      ? this.accounts.find((a) => a.label === accountLabel)
      : this.accounts[0];
    if (slot) slot.userId = userId;
  }

  getCachedUserId(accountLabel?: string): string | undefined {
    const slot = accountLabel
      ? this.accounts.find((a) => a.label === accountLabel)
      : this.accounts[0];
    return slot?.userId;
  }

  async resolveCastleToken(action: string, explicitToken?: string): Promise<string | undefined> {
    if (explicitToken?.trim()) return explicitToken.trim();
    if (!this.castleTokenProvider) return undefined;
    try {
      return await this.castleTokenProvider({ action, publishableKey: X_CASTLE_PUBLIC_KEY });
    } catch {
      return undefined;
    }
  }

  async resolveUiMetrics(jsInstUrl: string): Promise<string | undefined> {
    if (!this.uiMetricsProvider) return undefined;
    try {
      return await this.uiMetricsProvider(jsInstUrl);
    } catch {
      return undefined;
    }
  }

  private async resolveXpff(method: string, path: string, guestId?: string): Promise<string | undefined> {
    if (!this.xpffProvider) return undefined;
    try {
      return await this.xpffProvider({ method, path, guestId });
    } catch {
      return undefined;
    }
  }

  private async backoffDelay(attempt: number): Promise<void> {
    if (this.retryBaseDelayMs <= 0) return;
    const jitter = Math.floor(Math.random() * Math.max(50, Math.floor(this.retryBaseDelayMs * 0.4)));
    const delay = Math.min(5_000, this.retryBaseDelayMs * 2 ** attempt + jitter);
    await sleep(delay);
  }

  private async withAccountPacing<T>(slot: AccountSlot | undefined, fn: () => Promise<T>): Promise<T> {
    if (!slot) return fn();
    const prev = slot.queue;
    let release: (() => void) | undefined;
    slot.queue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      if (this.minRequestIntervalMs > 0 || this.jitterMs > 0) {
        const extraJitter = this.jitterMs > 0 ? Math.floor(Math.random() * this.jitterMs) : 0;
        const targetWait = this.minRequestIntervalMs + extraJitter;
        const elapsed = Date.now() - slot.lastRequestAtMs;
        if (slot.lastRequestAtMs > 0 && elapsed < targetWait) {
          await sleep(targetWait - elapsed);
        }
      }
      slot.lastRequestAtMs = Date.now();
      return await fn();
    } finally {
      release?.();
    }
  }

  private ingestResponseCookies(res: Response, slot: AccountSlot): void {
    for (const raw of extractSetCookies(res.headers)) {
      const pair = raw.split(";")[0] ?? "";
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const val = pair.slice(eq + 1).trim();
      if (!name || !val) continue;
      slot.cookieJar.set(name, val);
      if (name === "ct0" && CT0_RE.test(val)) {
        slot.ct0 = val;
        this.registerSecret(val);
      } else if (name === "auth_token" && AUTH_TOKEN_RE.test(val)) {
        slot.authToken = val;
        this.registerSecret(val);
      }
    }
  }

  private buildFetchMetadataHeaders(targetHost: string, isDocument = false): Record<string, string> {
    if (isDocument) {
      return {
        ...this.clientHints,
        "sec-fetch-site": "none",
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
      };
    }
    return {
      ...this.clientHints,
      "sec-fetch-site": targetHost === "x.com" ? "same-origin" : "same-site",
      "sec-fetch-mode": "cors",
      "sec-fetch-dest": "empty",
    };
  }

  private assertAllowedHost(rawUrl: string): URL {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new XApiError("INVALID_INPUT", `Invalid URL: ${redactSecrets(rawUrl, this.secrets)}`);
    }
    if (parsed.protocol !== "https:") {
      throw new XApiError("FORBIDDEN", `Only HTTPS URLs are permitted: ${parsed.host}`);
    }
    const host = parsed.hostname.toLowerCase();
    if (!CORE_ALLOWED_HOSTS.has(host)) {
      throw new XApiError("FORBIDDEN", `Host is not in allowlist: ${host}`);
    }
    return parsed;
  }

  async rawFetch(url: string, init: RequestInit = {}, proxy?: string): Promise<Response> {
    this.assertAllowedHost(url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const reqInit: BunRequestInit = {
        ...init,
        signal: init.signal ?? controller.signal,
        ...(proxy ? { proxy } : {}),
      };
      return await this.fetchImpl(url, reqInit);
    } catch (err) {
      if (err instanceof XApiError) throw err;
      const isAbort = err instanceof Error && err.name === "AbortError";
      const safeMsg = redactSecrets(err instanceof Error ? err.message : String(err), this.secrets);
      throw new XApiError(
        isAbort ? "TIMEOUT" : "NETWORK_ERROR",
        isAbort ? `Request timed out after ${this.timeoutMs}ms` : `Network error: ${safeMsg}`,
        { cause: err },
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /** Fetch wrapper that updates a stateful cookie jar from Set-Cookie headers. */
  async rawFetchWithCookies(
    url: string,
    init: RequestInit,
    cookieJar: Map<string, string>,
    proxy?: string,
  ): Promise<Response> {
    const headers = new Headers(init.headers);
    if (cookieJar.size > 0 && !headers.has("cookie")) {
      headers.set("cookie", serializeCookieJar(cookieJar));
    }
    const res = await this.rawFetch(url, { ...init, headers }, proxy);
    for (const raw of extractSetCookies(res.headers)) {
      const pair = raw.split(";")[0] ?? "";
      const eq = pair.indexOf("=");
      if (eq > 0) {
        const name = pair.slice(0, eq).trim();
        const val = pair.slice(eq + 1).trim();
        if (name && val) {
          cookieJar.set(name, val);
          if (name === "auth_token" || name === "ct0") {
            this.registerSecret(val);
          }
        }
      }
    }
    return res;
  }

  /** Self-contained GraphQL queryId sync directly from X's live bundles on x.com / abs.twimg.com. */
  async syncEndpoints(force = false): Promise<SyncResult | null> {
    return this.registry.syncFromX(
      async (u) => {
        const isHome = u.startsWith("https://x.com");
        const res = await this.rawFetch(u, {
          headers: {
            "user-agent": this.userAgent,
            ...this.buildFetchMetadataHeaders(new URL(u).hostname, isHome),
            accept: isHome ? "text/html,application/xhtml+xml" : "*/*",
          },
        });
        if (!res.ok) {
          throw new XApiError("UPSTREAM_5XX", `Failed to fetch X bundle (HTTP ${res.status})`, {
            httpStatus: res.status,
          });
        }
        return res.text();
      },
      "https://x.com/",
      force,
    );
  }

  private pickAccount(preferredLabel?: string): AccountSlot {
    if (this.accounts.length === 0) {
      throw new XApiError(
        "AUTH_INVALID",
        "No authenticated X account configured (provide authToken + ct0 or login via client.auth.login)",
        { accountScope: true },
      );
    }
    if (preferredLabel) {
      const exact = this.accounts.find((a) => a.label === preferredLabel);
      if (!exact) {
        throw new XApiError("INVALID_INPUT", `Unknown account label: ${preferredLabel}`);
      }
      return exact;
    }
    const now = Date.now();
    for (let i = 0; i < this.accounts.length; i++) {
      const idx = (this.rrIndex + i) % this.accounts.length;
      const slot = this.accounts[idx];
      if (!slot) continue;
      if (!slot.blockedReason && slot.cooldownUntilMs <= now) {
        this.rrIndex = (idx + 1) % this.accounts.length;
        return slot;
      }
    }
    const nonBlocked = this.accounts.filter((a) => !a.blockedReason);
    if (nonBlocked.length === 0) {
      throw new XApiError(
        "AUTH_INVALID",
        "All configured X accounts are blocked or require verification",
        { accountScope: true },
      );
    }
    nonBlocked.sort((a, b) => a.cooldownUntilMs - b.cooldownUntilMs);
    return nonBlocked[0]!;
  }

  private recordRateLimit(key: string, headers: Headers): number | null {
    const resetSec = num(headers.get("x-rate-limit-reset"));
    const limit = num(headers.get("x-rate-limit-limit"));
    const remaining = num(headers.get("x-rate-limit-remaining"));
    if (resetSec !== null || limit !== null || remaining !== null) {
      this.rateLimits.set(key, {
        limit,
        remaining,
        resetEpochSec: resetSec,
        resetAt: resetSec ? new Date(resetSec * 1000).toISOString() : null,
        updatedAt: new Date().toISOString(),
      });
    }
    return resetSec;
  }

  async ensureTransaction(account?: AccountSlot): Promise<ClientTransaction> {
    if (this.txCache && Date.now() - this.txCache.at < this.txTtlMs) {
      return this.txCache.gen;
    }
    if (this.txInFlight) return this.txInFlight;

    this.txInFlight = ClientTransaction.fromLive(async (url) => {
      const isHome = url.startsWith("https://x.com");
      const headers: Record<string, string> = {
        "user-agent": this.userAgent,
        ...this.buildFetchMetadataHeaders(new URL(url).hostname, isHome),
        accept: isHome ? "text/html,application/xhtml+xml" : "*/*",
        "accept-language": "en-US,en;q=0.9",
        ...(isHome && account ? { cookie: serializeCookieJar(account.cookieJar) } : {}),
      };
      const res = await this.rawFetch(url, { headers }, account?.proxy);
      if (account && isHome) this.ingestResponseCookies(res, account);
      if (!res.ok) {
        throw classifyXError(res.status, [], null, { detail: `fetch ${new URL(url).pathname}` });
      }
      return res.text();
    })
      .then((gen) => {
        this.txCache = { gen, at: Date.now() };
        return gen;
      })
      .finally(() => {
        this.txInFlight = null;
      });

    return this.txInFlight;
  }

  async getGuestToken(forceRefresh = false): Promise<string> {
    if (!forceRefresh && this.guestCache && Date.now() - this.guestCache.at < GUEST_TOKEN_TTL_MS) {
      return this.guestCache.token;
    }
    const res = await this.rawFetch("https://api.x.com/1.1/guest/activate.json", {
      method: "POST",
      headers: {
        authorization: `Bearer ${WEB_BEARER}`,
        "user-agent": this.userAgent,
        ...this.buildFetchMetadataHeaders("api.x.com", false),
      },
    });
    if (!res.ok) {
      throw classifyXError(res.status, [], null, { detail: "guest token activation failed" });
    }
    const data = obj(await res.json());
    const token = typeof data?.guest_token === "string" ? data.guest_token : null;
    if (!token) {
      throw new XApiError("PARSE_ERROR", "Missing guest_token in activation response");
    }
    this.guestCache = { token, at: Date.now() };
    return token;
  }

  private extractXErrorCodes(body: unknown): number[] {
    const root = obj(body);
    return arr(root?.errors)
      .map((e) => num(obj(e)?.code))
      .filter((c): c is number => c !== null);
  }

  private extractXErrorDetail(body: unknown): string | undefined {
    const root = obj(body);
    const msgs = arr(root?.errors)
      .map((e) => {
        const eo = obj(e);
        return typeof eo?.message === "string" ? eo.message : null;
      })
      .filter((m): m is string => Boolean(m));
    return msgs.length > 0 ? redactSecrets(msgs.join("; "), this.secrets) : undefined;
  }

  async graphql<T = Record<string, unknown>>(
    op: GraphQLOperationName,
    variables: Record<string, unknown>,
    opts: GraphQLCallOptions = {},
  ): Promise<T> {
    const useGuest = opts.guest === true;
    let triedSync = false;
    const triedAccounts = new Set<string>();
    let retryAccountLabel: string | undefined;
    let lastError: unknown;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const spec = this.registry.getOperation(op);
      const features = this.registry.getFeatures(op, opts.extraFeatures);
      const fieldToggles = this.registry.getFieldToggles(op, opts.fieldToggles);
      const path = useGuest
        ? `/graphql/${spec.queryId}/${op}`
        : `/i/api/graphql/${spec.queryId}/${op}`;
      const targetHost = useGuest ? "api.x.com" : "x.com";
      const baseHost = `https://${targetHost}`;

      const account = useGuest ? undefined : this.pickAccount(opts.accountLabel ?? retryAccountLabel);
      retryAccountLabel = undefined;
      if (account) triedAccounts.add(account.label);

      const { res, body } = await this.withAccountPacing(account, async () => {
        let headers: Record<string, string>;
        if (useGuest) {
          const guestToken = await this.getGuestToken(attempt > 0);
          headers = {
            authorization: `Bearer ${WEB_BEARER}`,
            "x-guest-token": guestToken,
            "x-twitter-active-user": "yes",
            "x-twitter-client-language": this.language,
            "user-agent": this.userAgent,
            accept: "*/*",
            ...this.buildFetchMetadataHeaders(targetHost, false),
          };
        } else {
          account!.requestCount++;
          const tx = await this.ensureTransaction(account);
          const tid = tx.generate(spec.method, path);
          const xpff = await this.resolveXpff(
            spec.method,
            path,
            account!.cookieJar.get("guest_id"),
          );
          headers = {
            authorization: `Bearer ${WEB_BEARER}`,
            "x-csrf-token": account!.ct0,
            "x-twitter-active-user": "yes",
            "x-twitter-auth-type": "OAuth2Session",
            "x-twitter-client-language": this.language,
            "x-client-transaction-id": tid,
            "user-agent": this.userAgent,
            accept: "*/*",
            "accept-language": `${this.language},en;q=0.8`,
            origin: "https://x.com",
            referer: opts.referer ?? "https://x.com/home",
            cookie: serializeCookieJar(account!.cookieJar),
            ...this.buildFetchMetadataHeaders(targetHost, false),
            ...(xpff ? { "x-xp-forwarded-for": xpff } : {}),
          };
        }

        let url = `${baseHost}${path}`;
        const init: RequestInit = { method: spec.method, headers };

        if (spec.method === "GET") {
          const params = new URLSearchParams({ variables: JSON.stringify(variables) });
          if (features) params.set("features", JSON.stringify(features));
          if (fieldToggles) params.set("fieldToggles", JSON.stringify(fieldToggles));
          url = `${url}?${params.toString()}`;
        } else {
          headers["content-type"] = "application/json";
          init.body = JSON.stringify({
            variables,
            ...(features ? { features } : {}),
            ...(fieldToggles ? { fieldToggles } : {}),
            queryId: spec.queryId,
          });
        }

        const response = await this.rawFetch(url, init, account?.proxy);
        if (account) this.ingestResponseCookies(response, account);

        let parsed: unknown = null;
        try {
          parsed = await response.json();
        } catch {
          parsed = null;
        }
        return { res: response, body: parsed };
      });

      const rlKey = `${account?.label ?? "guest"}:${op}`;
      const resetSec = this.recordRateLimit(rlKey, res.headers);
      const codes = this.extractXErrorCodes(body);
      const rootObj = obj(body);
      const hasData = rootObj?.data && typeof rootObj.data === "object";

      if (res.ok && (hasData || codes.length === 0)) {
        return (body ?? {}) as T;
      }

      const err = classifyXError(res.status, codes, resetSec, {
        isGraphQL: true,
        detail: this.extractXErrorDetail(body),
      });
      lastError = err;

      if (codes.includes(344) && !useGuest) {
        this.invalidateTransaction();
        triedAccounts.delete(account?.label ?? "");
        retryAccountLabel = account?.label;
        if (attempt < this.maxRetries) {
          await this.backoffDelay(attempt);
          continue;
        }
      }

      if (err.code === "STALE_QUERY_ID" && this.autoSyncEndpoints && !triedSync) {
        triedSync = true;
        try {
          const synced = await this.syncEndpoints(true);
          if (synced && synced.updatedOps > 0) {
            continue;
          }
        } catch {
          // Fall through and throw original STALE_QUERY_ID error
        }
      }

      if (account && err.code === "RATE_LIMITED") {
        account.cooldownUntilMs = Date.now() + (err.retryAfterMs ?? 15 * 60_000);
        if (!opts.accountLabel && triedAccounts.size < this.accounts.length) {
          continue;
        }
      }

      if (account && (err.code === "CHALLENGE_REQUIRED" || err.code === "AUTH_INVALID")) {
        account.blockedReason = err.code;
      }

      throw err;
    }

    throw lastError instanceof XApiError
      ? lastError
      : new XApiError("UNKNOWN", `GraphQL ${op} failed after retries`);
  }

  async rest<T = unknown>(
    method: "GET" | "POST" | "DELETE",
    apiPath: string,
    opts: RestCallOptions = {},
  ): Promise<T> {
    const host = opts.host ?? "x.com";
    const normalizedPath = apiPath.startsWith("/") ? apiPath : `/${apiPath}`;
    const fullPath =
      opts.rawPath || host === "upload.x.com" || host === "caps.x.com"
        ? normalizedPath
        : normalizedPath.startsWith("/i/api/")
          ? normalizedPath
          : `/i/api${normalizedPath}`;

    const triedAccounts = new Set<string>();
    let retryAccountLabel: string | undefined;
    let lastError: unknown;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const account = opts.guest ? undefined : this.pickAccount(opts.accountLabel ?? retryAccountLabel);
      retryAccountLabel = undefined;
      if (account) triedAccounts.add(account.label);

      const { res, body } = await this.withAccountPacing(account, async () => {
        const headers: Record<string, string> = {
          authorization: `Bearer ${WEB_BEARER}`,
          "user-agent": this.userAgent,
          accept: "*/*",
          "x-twitter-active-user": "yes",
          "x-twitter-client-language": this.language,
          origin: "https://x.com",
          referer: opts.referer ?? "https://x.com/home",
          ...this.buildFetchMetadataHeaders(host, false),
          ...(opts.headers ?? {}),
        };

        if (account) {
          account.requestCount++;
          headers.cookie = serializeCookieJar(account.cookieJar);
          headers["x-csrf-token"] = account.ct0;
          headers["x-twitter-auth-type"] = "OAuth2Session";
          if (!opts.skipTid && host !== "upload.x.com" && host !== "caps.x.com") {
            const tx = await this.ensureTransaction(account);
            headers["x-client-transaction-id"] = tx.generate(method, fullPath);
          }
          const xpff = await this.resolveXpff(
            method,
            fullPath,
            account.cookieJar.get("guest_id"),
          );
          if (xpff && !headers["x-xp-forwarded-for"]) {
            headers["x-xp-forwarded-for"] = xpff;
          }
        } else {
          headers["x-guest-token"] = await this.getGuestToken(attempt > 0);
        }

        let url = `https://${host}${fullPath}`;
        if (opts.query && Object.keys(opts.query).length > 0) {
          url = `${url}?${new URLSearchParams(opts.query).toString()}`;
        }

        const init: RequestInit = { method, headers };
        if (opts.formData) {
          init.body = opts.formData;
        } else if (opts.json) {
          headers["content-type"] = "application/json";
          init.body = JSON.stringify(opts.json);
        } else if (opts.form) {
          headers["content-type"] = "application/x-www-form-urlencoded";
          init.body = new URLSearchParams(opts.form).toString();
        }

        const response = await this.rawFetch(url, init, account?.proxy);
        if (account) this.ingestResponseCookies(response, account);

        if (response.status === 204) {
          return { res: response, body: undefined };
        }

        let parsed: unknown = null;
        const text = await response.text();
        if (text) {
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = null;
          }
        }
        return { res: response, body: parsed };
      });

      const codes = this.extractXErrorCodes(body);
      const resetSec = this.recordRateLimit(`${account?.label ?? "guest"}:${fullPath}`, res.headers);
      if (res.status === 204 || res.ok) {
        if (codes.length === 0 || !codes.some((c) => c === 344 || c === 88 || c === 326 || c === 64 || c === 32 || c === 89)) {
          return body as T;
        }
      }
      const err = classifyXError(res.status, codes, resetSec, {
        isGraphQL: false,
        detail: this.extractXErrorDetail(body),
      });
      lastError = err;

      if (codes.includes(344) && !opts.guest) {
        this.invalidateTransaction();
        triedAccounts.delete(account?.label ?? "");
        retryAccountLabel = account?.label;
        if (attempt < this.maxRetries) {
          await this.backoffDelay(attempt);
          continue;
        }
      }

      if (account && err.code === "RATE_LIMITED") {
        account.cooldownUntilMs = Date.now() + (err.retryAfterMs ?? 15 * 60_000);
        if (!opts.accountLabel && triedAccounts.size < this.accounts.length) {
          continue;
        }
      }

      if (account && (err.code === "CHALLENGE_REQUIRED" || err.code === "AUTH_INVALID")) {
        account.blockedReason = err.code;
      }

      throw err;
    }

    throw lastError instanceof XApiError
      ? lastError
      : new XApiError("UNKNOWN", `REST ${method} ${fullPath} failed after retries`);
  }
}
