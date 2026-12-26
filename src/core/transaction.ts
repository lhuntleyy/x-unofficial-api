// x-client-transaction-id generator supporting BOTH live X frontends:
//   1. `x-web` Vite frontend (Dec 2026+): entry-client-*.js -> assets/startup-dynamic-*.js -> TID chunk
//   2. Legacy `responsive-web/client-web` frontend: ondemand.s.<hash>a.js
// Algorithm verified against X's Dec 2026 deobfuscated bundle (no third-party dependencies).
import { createHash } from "node:crypto";
import { XApiError } from "./errors.ts";

const KEYWORD = "obfiowerehiring";
const ADDITIONAL_RANDOM_NUMBER = 3;
const EPOCH_OFFSET_MS = 1682924400 * 1000;
const INDICES_REGEX = /\(\w\[(\d{1,2})\],\s*16\)/g;

function mathRound(num: number): number {
  const x = Math.floor(num);
  const r = num - x >= 0.5 ? Math.ceil(num) : x;
  return Object.is(r, -0) ? 0 : Math.sign(num) < 0 && r === 0 ? -0 : r;
}

const isOdd = (n: number): number => (n % 2 ? -1.0 : 0.0);

function floatToHex(input: number): string {
  let x = input;
  const result: string[] = [];
  let quotient = Math.trunc(x);
  let fraction = x - quotient;
  while (quotient > 0) {
    quotient = Math.trunc(x / 16);
    const remainder = Math.trunc(x - quotient * 16);
    result.unshift(remainder > 9 ? String.fromCharCode(remainder + 55) : String(remainder));
    x = quotient;
  }
  if (fraction === 0) return result.join("");
  result.push(".");
  let guard = 0;
  while (fraction > 0 && guard++ < 16) {
    fraction *= 16;
    const integer = Math.trunc(fraction);
    fraction -= integer;
    result.push(integer > 9 ? String.fromCharCode(integer + 55) : String(integer));
  }
  return result.join("");
}

const interpolate = (from: number[], to: number[], f: number): number[] =>
  from.map((v, i) => v * (1 - f) + (to[i] ?? 0) * f);

function rotationMatrix(deg: number): number[] {
  const rad = (deg * Math.PI) / 180;
  return [Math.cos(rad), -Math.sin(rad), Math.sin(rad), Math.cos(rad)];
}

function cubicValue(c: number[], t: number): number {
  const c0 = c[0] ?? 0;
  const c1 = c[1] ?? 0;
  const c2 = c[2] ?? 0;
  const c3 = c[3] ?? 0;
  const calc = (a: number, b: number, m: number) =>
    3 * a * (1 - m) * (1 - m) * m + 3 * b * (1 - m) * m * m + m * m * m;
  if (t <= 0) {
    let g = 0;
    if (c0 > 0) g = c1 / c0;
    else if (c1 === 0 && c2 > 0) g = c3 / c2;
    return g * t;
  }
  if (t >= 1) {
    let g = 0;
    if (c2 < 1) g = (c3 - 1) / (c2 - 1);
    else if (c2 === 1 && c0 < 1) g = (c1 - 1) / (c0 - 1);
    return 1 + g * (t - 1);
  }
  let start = 0;
  let end = 1;
  let mid = 0;
  let iter = 0;
  while (start < end && iter++ < 64) {
    mid = (start + end) / 2;
    const xEst = calc(c0, c2, mid);
    if (Math.abs(t - xEst) < 0.00001) return calc(c1, c3, mid);
    if (xEst < t) start = mid;
    else end = mid;
  }
  return calc(c1, c3, mid);
}

const solve = (v: number, min: number, max: number, rounding: boolean): number => {
  const r = (v * (max - min)) / 255 + min;
  return rounding ? Math.floor(r) : Math.round(r * 100) / 100;
};

function animate(frames: number[], targetTime: number): string {
  const fromColor = [...frames.slice(0, 3), 1];
  const toColor = [...frames.slice(3, 6), 1];
  const toRotation = [solve(frames[6] ?? 0, 60.0, 360.0, true)];
  const curves = frames.slice(7).map((it, i) => solve(it, isOdd(i), 1.0, false));
  const val = cubicValue(curves, targetTime);
  const color = interpolate(fromColor, toColor, val).map((v) => Math.max(0, Math.min(255, v)));
  const rotation = interpolate([0.0], toRotation, val);
  const parts = color.slice(0, -1).map((v) => Math.round(v).toString(16));
  for (const v of rotationMatrix(rotation[0] ?? 0)) {
    let r = Math.round(v * 100) / 100;
    if (r < 0) r = -r;
    const hv = floatToHex(r);
    parts.push(hv.startsWith(".") ? `0${hv}`.toLowerCase() : hv || "0");
  }
  parts.push("0", "0");
  return parts.join("").replace(/[.-]/g, "");
}

/** Extract the second `<path d="...">` inside the first `<g>` of each `<svg id="loading-x-anim-*">`. */
export function animationPaths(html: string): string[] {
  const out: string[] = [];
  const re = /<svg[^>]*id=["']loading-x-anim[^"']*["'][^>]*>([\s\S]*?)<\/svg>/g;
  for (const m of html.matchAll(re)) {
    const body = m[1] ?? "";
    const g = body.indexOf("<g");
    const paths = [...body.slice(g >= 0 ? g : 0).matchAll(/<path[^>]*\sd=["']([^"']+)["']/g)].map(
      (p) => p[1] ?? "",
    );
    out.push(paths[1] ?? "");
  }
  return out;
}

/** Extract base64 key from `<meta name="twitter-site-verification" content="...">`. */
export function siteVerificationKey(html: string): string | null {
  const tag = html.match(/<meta[^>]*name=["']twitter-site-verification["'][^>]*>/)?.[0];
  return tag?.match(/content=["']([^"']+)["']/)?.[1] ?? null;
}

/** Legacy `responsive-web/client-web` discovery for `ondemand.s.<hash>a.js`. */
export function extractLegacyOndemandUrl(html: string): string | null {
  const full = html.match(
    /https:\/\/abs\.twimg\.com\/responsive-web\/client-web(?:-legacy)?\/ondemand\.s\.[0-9a-f]+a\.js/,
  )?.[0];
  if (full) return full;

  const idx = html.match(/,(\d+):["']ondemand\.s["']/)?.[1];
  if (idx) {
    const hash = html.match(new RegExp(`,${idx}:["']([0-9a-f]+)["']`))?.[1];
    if (hash) return `https://abs.twimg.com/responsive-web/client-web/ondemand.s.${hash}a.js`;
  }

  const kvHash = html.match(/["']ondemand\.s["']\s*:\s*["']([0-9a-f]+)["']/)?.[1];
  if (kvHash) return `https://abs.twimg.com/responsive-web/client-web/ondemand.s.${kvHash}a.js`;

  return null;
}

/** `x-web` Vite frontend discovery: entry-client script URL from x.com HTML. */
export function extractXWebEntryUrl(html: string): string | null {
  return (
    html.match(/https:\/\/abs\.twimg\.com\/x-web\/x-web\/entry-client-[a-z0-9-]+\.js/)?.[0] ?? null
  );
}

/** `x-web` Vite frontend discovery: `assets/startup-dynamic-*.js` URL from entry-client JS. */
export function extractXWebStartupDynamicUrl(entryJs: string, entryUrl: string): string | null {
  const rel = entryJs.match(/assets\/startup-dynamic-[a-z0-9-]+\.js/)?.[0];
  if (!rel) return null;
  return new URL(`./${rel}`, entryUrl).toString();
}

/** `x-web` Vite frontend discovery: dynamic transaction-id chunk imported in startup-dynamic JS. */
export function extractXWebTidChunkUrl(startupJs: string, startupUrl: string): string | null {
  const primary = startupJs.match(
    /import\([`"'](\.\/[a-z0-9-]+\.js)[`"']\)\.then\(\w=>\w\.default\(\)\)[\s\S]{0,1500}(?:jf\.x\.com|x-client-transaction-id)/,
  )?.[1];
  if (primary) return new URL(primary, startupUrl).toString();

  const headerIdx = startupJs.indexOf("x-client-transaction-id");
  if (headerIdx >= 0) {
    const windowStart = Math.max(0, headerIdx - 4000);
    const slice = startupJs.slice(windowStart, headerIdx);
    const matches = [...slice.matchAll(/import\([`"'](\.\/[a-z0-9-]+\.js)[`"']\)\.then\(\w=>\w\.default\(\)\)/g)];
    const last = matches.at(-1)?.[1];
    if (last) return new URL(last, startupUrl).toString();
  }

  return null;
}

export async function resolveTransactionScript(
  homeHtml: string,
  fetchText: (url: string) => Promise<string>,
): Promise<{ scriptUrl: string; scriptJs: string; architecture: "legacy" | "x-web" }> {
  const legacyUrl = extractLegacyOndemandUrl(homeHtml);
  if (legacyUrl) {
    return { scriptUrl: legacyUrl, scriptJs: await fetchText(legacyUrl), architecture: "legacy" };
  }

  const entryUrl = extractXWebEntryUrl(homeHtml);
  if (!entryUrl) {
    throw new XApiError(
      "PARSE_ERROR",
      `Could not locate legacy ondemand.s or x-web entry-client bundle in x.com HTML (${homeHtml.length} bytes)`,
    );
  }

  const entryJs = await fetchText(entryUrl);
  const startupUrl = extractXWebStartupDynamicUrl(entryJs, entryUrl);
  if (!startupUrl) {
    throw new XApiError(
      "PARSE_ERROR",
      `Could not locate x-web startup-dynamic chunk in ${entryUrl}`,
    );
  }

  const startupJs = await fetchText(startupUrl);
  const tidChunkUrl = extractXWebTidChunkUrl(startupJs, startupUrl);
  if (!tidChunkUrl) {
    throw new XApiError(
      "PARSE_ERROR",
      `Could not locate x-web transaction-id chunk in ${startupUrl}`,
    );
  }

  return { scriptUrl: tidChunkUrl, scriptJs: await fetchText(tidChunkUrl), architecture: "x-web" };
}

export class ClientTransaction {
  readonly architecture: "legacy" | "x-web" | "custom";

  private constructor(
    private readonly keyBytes: number[],
    private readonly animationKey: string,
    architecture: "legacy" | "x-web" | "custom",
  ) {
    this.architecture = architecture;
  }

  static create(
    homeHtml: string,
    tidScriptJs: string,
    architecture: "legacy" | "x-web" | "custom" = "custom",
  ): ClientTransaction {
    const idx = [...tidScriptJs.matchAll(INDICES_REGEX)].map((m) => Number(m[1]));
    if (idx.length < 2) {
      throw new XApiError(
        "PARSE_ERROR",
        "Key byte indices not found in transaction script (X bundle format changed)",
      );
    }
    const key = siteVerificationKey(homeHtml);
    if (!key) {
      throw new XApiError(
        "PARSE_ERROR",
        "Meta tag twitter-site-verification not found in x.com HTML",
      );
    }
    const keyBytes = [...Buffer.from(key, "base64")];
    if (keyBytes.length === 0) {
      throw new XApiError("PARSE_ERROR", "twitter-site-verification key decoded empty");
    }
    const rowIndex = idx[0] ?? 0;
    const keyByteIndices = idx.slice(1);
    const rowByte = keyBytes[rowIndex];
    if (rowByte === undefined) {
      throw new XApiError("PARSE_ERROR", `Key byte index ${rowIndex} out of bounds (${keyBytes.length})`);
    }
    const row = rowByte % 16;
    const product = keyByteIndices.reduce((acc, i) => acc * ((keyBytes[i] ?? 0) % 16), 1);
    const frameTime = mathRound(product / 10) * 10;
    const frames = animationPaths(homeHtml);
    const animSlot = (keyBytes[5] ?? 0) % 4;
    const d = frames[animSlot];
    if (!d) {
      throw new XApiError("PARSE_ERROR", "Animation SVG path not found in x.com HTML");
    }
    const arr2d = d
      .slice(9)
      .split("C")
      .map((seg) =>
        seg
          .replace(/[^\d]+/g, " ")
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .map(Number),
      );
    const frameRow = arr2d[row];
    if (!frameRow || frameRow.length < 8) {
      throw new XApiError("PARSE_ERROR", `Animation row ${row} missing or malformed`);
    }
    return new ClientTransaction(keyBytes, animate(frameRow, frameTime / 4096), architecture);
  }

  static async fromLive(
    fetchText: (url: string) => Promise<string>,
    homeUrl = "https://x.com/",
  ): Promise<ClientTransaction> {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const homeHtml = await fetchText(homeUrl);
        const { scriptJs, architecture } = await resolveTransactionScript(homeHtml, fetchText);
        return ClientTransaction.create(homeHtml, scriptJs, architecture);
      } catch (err) {
        lastErr = err;
        if (err instanceof XApiError && err.code !== "PARSE_ERROR") {
          throw err;
        }
      }
    }
    if (lastErr instanceof XApiError) throw lastErr;
    throw new XApiError("PARSE_ERROR", `Failed to initialize ClientTransaction: ${String(lastErr)}`);
  }

  generate(method: string, path: string, timeNow?: number): string {
    const cleanPath = (path.split("?")[0] ?? path).trim();
    const t = timeNow ?? Math.floor((Date.now() - EPOCH_OFFSET_MS) / 1000);
    const timeBytes = [0, 1, 2, 3].map((i) => (t >> (i * 8)) & 0xff);
    const hash = [
      ...createHash("sha256")
        .update(`${method.toUpperCase()}!${cleanPath}!${t}${KEYWORD}${this.animationKey}`)
        .digest(),
    ];
    const rnd = Math.floor(Math.random() * 256);
    const payload = [...this.keyBytes, ...timeBytes, ...hash.slice(0, 16), ADDITIONAL_RANDOM_NUMBER];
    return Buffer.from([rnd, ...payload.map((b) => b ^ rnd)])
      .toString("base64")
      .replace(/=+$/, "");
  }
}
