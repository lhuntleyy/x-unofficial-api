import type { XApiErrorCode } from "../types/common.ts";

export interface XApiErrorOptions {
  httpStatus?: number;
  xErrorCodes?: number[];
  retryAfterMs?: number;
  accountScope?: boolean;
  fieldErrors?: Record<string, string>;
  cause?: unknown;
}

export class XApiError extends Error {
  readonly code: XApiErrorCode;
  readonly httpStatus?: number;
  readonly xErrorCodes: number[];
  readonly retryAfterMs?: number;
  readonly accountScope: boolean;
  readonly fieldErrors?: Record<string, string>;

  constructor(code: XApiErrorCode, message: string, opts: XApiErrorOptions = {}) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = "XApiError";
    this.code = code;
    this.httpStatus = opts.httpStatus;
    this.xErrorCodes = opts.xErrorCodes ?? [];
    this.retryAfterMs = opts.retryAfterMs;
    this.accountScope = opts.accountScope ?? false;
    this.fieldErrors = opts.fieldErrors;
  }
}

export function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) {
    const trimmed = s.trim();
    if (trimmed.length >= 6) {
      out = out.split(trimmed).join("[REDACTED]");
    }
  }
  return out;
}

export function classifyXError(
  status: number,
  xCodes: number[],
  resetEpochSec: number | null,
  opts: { isGraphQL?: boolean; detail?: string } = {},
): XApiError {
  const retryAfterMs = resetEpochSec
    ? Math.max(5_000, resetEpochSec * 1000 - Date.now())
    : 15 * 60_000;
  const suffix = opts.detail ? `: ${opts.detail}` : "";

  if (xCodes.includes(326) || xCodes.includes(64)) {
    return new XApiError("CHALLENGE_REQUIRED", `X account is locked or suspended${suffix}`, {
      httpStatus: status,
      xErrorCodes: xCodes,
      accountScope: true,
    });
  }
  if (
    status === 401 ||
    xCodes.includes(32) ||
    xCodes.includes(89) ||
    xCodes.includes(239) ||
    xCodes.includes(37)
  ) {
    return new XApiError("AUTH_INVALID", `X credentials invalid or expired${suffix}`, {
      httpStatus: status,
      xErrorCodes: xCodes,
      accountScope: true,
    });
  }
  if (status === 429 || xCodes.includes(88) || xCodes.includes(344)) {
    return new XApiError("RATE_LIMITED", `X rate limit or anti-bot block${suffix}`, {
      httpStatus: status,
      xErrorCodes: xCodes,
      retryAfterMs,
      accountScope: true,
    });
  }
  if (xCodes.includes(315)) {
    return new XApiError("CAPTCHA_REQUIRED", `X requested client CAPTCHA verification${suffix}`, {
      httpStatus: status,
      xErrorCodes: xCodes,
      accountScope: true,
    });
  }
  if (xCodes.includes(498)) {
    return new XApiError(
      "FORBIDDEN",
      `X rejected Castle verification token (castle_token invalid or missing)${suffix}`,
      { httpStatus: status, xErrorCodes: xCodes, accountScope: false },
    );
  }
  if (status === 403 || xCodes.includes(353) || xCodes.includes(226)) {
    return new XApiError("FORBIDDEN", `X rejected access (HTTP ${status})${suffix}`, {
      httpStatus: status,
      xErrorCodes: xCodes,
      accountScope: xCodes.includes(353) || xCodes.includes(226),
    });
  }
  if (status === 404) {
    if (opts.isGraphQL) {
      return new XApiError(
        "STALE_QUERY_ID",
        `GraphQL queryId or endpoint not found (HTTP 404)${suffix}`,
        { httpStatus: status, xErrorCodes: xCodes },
      );
    }
    return new XApiError("NOT_FOUND", `Resource not found (HTTP 404)${suffix}`, {
      httpStatus: status,
      xErrorCodes: xCodes,
    });
  }
  if (status === 400) {
    if (opts.isGraphQL) {
      return new XApiError(
        "STALE_QUERY_ID",
        `GraphQL queryId or features mismatch (HTTP 400)${suffix}`,
        { httpStatus: status, xErrorCodes: xCodes },
      );
    }
    return new XApiError("INVALID_INPUT", `Invalid request (HTTP 400)${suffix}`, {
      httpStatus: status,
      xErrorCodes: xCodes,
    });
  }
  if (status >= 500) {
    return new XApiError("UPSTREAM_5XX", `X upstream error (HTTP ${status})${suffix}`, {
      httpStatus: status,
      xErrorCodes: xCodes,
    });
  }
  return new XApiError(
    "UNKNOWN",
    `X request failed (HTTP ${status}, codes=${xCodes.join(",") || "-"})${suffix}`,
    { httpStatus: status, xErrorCodes: xCodes },
  );
}

export function httpStatusForError(err: XApiError): number {
  switch (err.code) {
    case "INVALID_INPUT":
      return 400;
    case "AUTH_INVALID":
      return 401;
    case "CHALLENGE_REQUIRED":
    case "CAPTCHA_REQUIRED":
    case "FORBIDDEN":
      return 403;
    case "NOT_FOUND":
      return 404;
    case "RATE_LIMITED":
      return 429;
    case "TIMEOUT":
      return 504;
    case "STALE_QUERY_ID":
    case "PARSE_ERROR":
    case "UPSTREAM_5XX":
    case "NETWORK_ERROR":
    case "MEDIA_UPLOAD_FAILED":
      return 502;
    default:
      return 500;
  }
}
