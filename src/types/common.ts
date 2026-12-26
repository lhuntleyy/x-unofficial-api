import type { GraphQLOperationName } from "./graphql.ts";

export type XApiErrorCode =
  | "AUTH_INVALID"
  | "CHALLENGE_REQUIRED"
  | "CAPTCHA_REQUIRED"
  | "RATE_LIMITED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "STALE_QUERY_ID"
  | "INVALID_INPUT"
  | "PARSE_ERROR"
  | "UPSTREAM_5XX"
  | "NETWORK_ERROR"
  | "TIMEOUT"
  | "MEDIA_UPLOAD_FAILED"
  | "UNKNOWN";

export interface XAccountCredentials {
  label?: string;
  authToken: string;
  ct0: string;
  proxy?: string;
  userId?: string;
  /** Optional extra browser cookies (e.g. guest_id, kdt, twid, __cf_bm) to seed the account cookie jar. */
  extraCookies?: Record<string, string>;
}

export interface ExportedAccountCookies {
  label: string;
  authToken: string;
  ct0: string;
  cookies: Record<string, string>;
  cookieHeader: string;
}

export interface XClientOptions {
  /** Multi-account credential pool with automatic round-robin & rate-limit failover. */
  accounts?: XAccountCredentials[];
  /** Shortcut for single-account usage. */
  authToken?: string;
  ct0?: string;
  proxy?: string;
  userId?: string;
  userAgent?: string;
  language?: string;
  /** Override specific GraphQL queryIds manually. */
  queryIds?: Partial<Record<GraphQLOperationName, string>>;
  /** Override specific GraphQL feature flags globally. */
  features?: Record<string, boolean>;
  /** Automatically attempt one self-sync directly from x.com / abs.twimg.com bundles on STALE_QUERY_ID. */
  autoSyncEndpoints?: boolean;
  /** Cache TTL for ClientTransaction signing generator (default 15 min). */
  txTtlMs?: number;
  /** Request timeout in ms (default 30_000). */
  timeoutMs?: number;
  /** Max retries for transient 344 anti-bot or network errors (default 2). */
  maxRetries?: number;
  /** Minimum delay (ms) between consecutive requests on the same account (default 0). */
  minRequestIntervalMs?: number;
  /** Random additional jitter (0..jitterMs) added on top of minRequestIntervalMs (default 0). */
  jitterMs?: number;
  /** Base exponential backoff delay (ms) before retrying anti-bot 344 errors (default 400). */
  retryBaseDelayMs?: number;
  /** Optional provider generating Castle request tokens for sensitive actions (change_password, begin_verification). */
  castleTokenProvider?: (ctx: { action: string; publishableKey: string }) => Promise<string | undefined>;
  /** Optional provider generating `x-xp-forwarded-for` headers for GraphQL/REST requests. */
  xpffProvider?: (ctx: { method: string; path: string; guestId?: string }) => Promise<string | undefined>;
  /** Optional provider evaluating X `ui_metrics` JS instrumentation during LoginJsInstrumentationSubtask. */
  uiMetricsProvider?: (jsInstUrl: string) => Promise<string | undefined>;
  /** Custom fetch implementation (useful for testing or custom transports). */
  fetchImpl?: typeof fetch;
}

export interface RateLimitState {
  limit: number | null;
  remaining: number | null;
  resetAt: string | null;
  resetEpochSec: number | null;
  updatedAt: string;
}

export interface AccountRuntimeStatus {
  label: string;
  hasProxy: boolean;
  cooldownUntil: string | null;
  blockedReason: string | null;
  requestCount: number;
}

export interface TimeWindow {
  /** Inclusive ISO timestamp or parseable date string. */
  since?: string;
  /** Exclusive ISO timestamp or parseable date string. */
  until?: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
  prevCursor: string | null;
  hasMore: boolean;
}

export interface ApiSuccessEnvelope<T> {
  ok: true;
  data: T;
  meta?: Record<string, unknown>;
}

export interface ApiErrorEnvelope {
  ok: false;
  error: {
    code: XApiErrorCode;
    message: string;
    httpStatus?: number;
    retryAfterMs?: number;
    fieldErrors?: Record<string, string>;
  };
}
