import { createServer, type Server as NodeServer } from "node:http";
import type { XClient } from "../client.ts";
import { httpStatusForError, XApiError } from "../core/errors.ts";
import type { ApiErrorEnvelope, ApiSuccessEnvelope } from "../types/common.ts";
import { matchRoute } from "./routes.ts";

export interface XApiServerOptions {
  /** Optional API key enforced via `Authorization: Bearer <key>` or `x-api-key: <key>` on `/api/*`. */
  apiKey?: string;
  /** CORS Access-Control-Allow-Origin header (default `*`). */
  corsOrigin?: string;
}

export interface StartXApiServerOptions extends XApiServerOptions {
  port?: number;
  hostname?: string;
}

function corsHeaders(origin: string): Record<string, string> {
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET,POST,DELETE,OPTIONS",
    "access-control-allow-headers": "content-type,authorization,x-api-key",
    "content-type": "application/json; charset=utf-8",
  };
}

function jsonOk(data: unknown, status: number, origin: string, meta?: Record<string, unknown>): Response {
  const payload: ApiSuccessEnvelope<unknown> = meta ? { ok: true, data, meta } : { ok: true, data };
  return new Response(JSON.stringify(payload), { status, headers: corsHeaders(origin) });
}

function jsonError(err: XApiError, origin: string): Response {
  const status = httpStatusForError(err);
  const payload: ApiErrorEnvelope = {
    ok: false,
    error: {
      code: err.code,
      message: err.message,
      ...(err.httpStatus !== undefined ? { httpStatus: err.httpStatus } : {}),
      ...(err.retryAfterMs !== undefined ? { retryAfterMs: err.retryAfterMs } : {}),
      ...(err.fieldErrors ? { fieldErrors: err.fieldErrors } : {}),
    },
  };
  const headers = corsHeaders(origin);
  if (err.code === "RATE_LIMITED" && err.retryAfterMs) {
    headers["retry-after"] = String(Math.max(1, Math.ceil(err.retryAfterMs / 1000)));
  }
  return new Response(JSON.stringify(payload), { status, headers });
}

function isAuthorized(req: Request, apiKey: string): boolean {
  const headerKey = req.headers.get("x-api-key")?.trim();
  if (headerKey && headerKey === apiKey) return true;
  const auth = req.headers.get("authorization")?.trim();
  if (auth?.toLowerCase().startsWith("bearer ")) {
    const token = auth.slice(7).trim();
    if (token === apiKey) return true;
  }
  return false;
}

export function createXApiHandler(
  client: XClient,
  opts: XApiServerOptions = {},
): (req: Request) => Promise<Response> {
  const origin = opts.corsOrigin ?? "*";
  const apiKey = opts.apiKey?.trim() || undefined;

  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    const url = new URL(req.url);
    const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
    const matched = matchRoute(req.method.toUpperCase(), pathname);

    if (!matched) {
      return jsonError(
        new XApiError("NOT_FOUND", `Route not found: ${req.method.toUpperCase()} ${pathname}`),
        origin,
      );
    }

    if (apiKey && matched.route.requiresAuth !== false && !isAuthorized(req, apiKey)) {
      return jsonError(new XApiError("AUTH_INVALID", "Missing or invalid API key"), origin);
    }

    try {
      const result = await matched.route.handler({
        client,
        req,
        url,
        params: matched.params,
      });
      return jsonOk(result.data, result.status ?? 200, origin, result.meta);
    } catch (err) {
      if (err instanceof XApiError) {
        return jsonError(err, origin);
      }
      const message = err instanceof Error ? err.message : "Unexpected internal server error";
      return jsonError(new XApiError("UNKNOWN", message), origin);
    }
  };
}

export interface RunningXApiServer {
  url: string;
  port: number;
  stop: () => void;
}

export function startXApiServer(
  client: XClient,
  opts: StartXApiServerOptions = {},
): RunningXApiServer {
  const port = opts.port ?? 3000;
  const hostname = opts.hostname ?? "127.0.0.1";
  const handler = createXApiHandler(client, opts);

  if (typeof Bun !== "undefined") {
    const server = Bun.serve({
      port,
      hostname,
      fetch: handler,
    });
    return {
      url: server.url.toString(),
      port: server.port ?? port,
      stop: () => {
        server.stop(true);
      },
    };
  }

  const nodeServer: NodeServer = createServer(async (req, res) => {
    const fullUrl = `http://${req.headers.host ?? `${hostname}:${port}`}${req.url ?? "/"}`;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === "string") headers.set(k, v);
      else if (Array.isArray(v)) headers.set(k, v.join(", "));
    }
    const method = req.method ?? "GET";
    const chunks: Buffer[] = [];
    if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
      }
    }
    const webReq = new Request(fullUrl, {
      method,
      headers,
      body: chunks.length > 0 ? Buffer.concat(chunks) : undefined,
    });
    const webRes = await handler(webReq);
    res.statusCode = webRes.status;
    webRes.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });
    const buf = Buffer.from(await webRes.arrayBuffer());
    res.end(buf);
  });

  nodeServer.listen(port, hostname);
  return {
    url: `http://${hostname}:${port}/`,
    port,
    stop: () => {
      nodeServer.close();
    },
  };
}
