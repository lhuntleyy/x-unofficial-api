import { describe, expect, test } from "bun:test";
import {
  ClientTransaction,
  animationPaths,
  extractLegacyOndemandUrl,
  extractXWebEntryUrl,
  extractXWebStartupDynamicUrl,
  extractXWebTidChunkUrl,
  resolveTransactionScript,
  siteVerificationKey,
} from "../src/core/transaction.ts";

function buildMockHomeHtml(extra = ""): string {
  const seg = (n: number, r: number) =>
    Array.from({ length: 11 }, (_, i) => (n * 7 + r * 31 + i * 13) % 255).join(" ");
  const path = (n: number) =>
    `M 10,30 C ${Array.from({ length: 16 }, (_, r) => seg(n, r)).join(" C ")}`;
  const svg = (n: number) =>
    `<svg id="loading-x-anim-${n}"><g><path d="M0"/><path d="${path(n)}"/></g></svg>`;
  const key = Buffer.from(Array.from({ length: 48 }, (_, i) => (i * 37) % 256)).toString("base64");
  return `<html><head><meta name="twitter-site-verification" content="${key}"></head><body>${[0, 1, 2, 3].map(svg).join("")}${extra}</body></html>`;
}

describe("ClientTransaction (x-web & legacy)", () => {
  test("extracts siteVerificationKey and 4 animationPaths", () => {
    const html = buildMockHomeHtml();
    expect(siteVerificationKey(html)).toBeTruthy();
    expect(animationPaths(html)).toHaveLength(4);
  });

  test("extracts legacy ondemand.s URLs (direct, indexed map, key-value map)", () => {
    expect(
      extractLegacyOndemandUrl(
        `src="https://abs.twimg.com/responsive-web/client-web/ondemand.s.6e873f5332b8b2bfa.js"`,
      ),
    ).toBe("https://abs.twimg.com/responsive-web/client-web/ondemand.s.6e873f5332b8b2bfa.js");

    expect(extractLegacyOndemandUrl(`,123:"ondemand.s",123:"abcdef0123456789"`)).toBe(
      "https://abs.twimg.com/responsive-web/client-web/ondemand.s.abcdef0123456789a.js",
    );

    expect(extractLegacyOndemandUrl(`{"ondemand.s":"11223344aabbccdd"}`)).toBe(
      "https://abs.twimg.com/responsive-web/client-web/ondemand.s.11223344aabbccdda.js",
    );
  });

  test("extracts Dec 2026 x-web Vite TID chunk chain", () => {
    const html = `<script src="https://abs.twimg.com/x-web/x-web/entry-client-logged-out-c485892a5085c.js"></script>`;
    const entryUrl = extractXWebEntryUrl(html);
    expect(entryUrl).toBe("https://abs.twimg.com/x-web/x-web/entry-client-logged-out-c485892a5085c.js");

    const entryJs = `import{foo}from"./assets/startup-dynamic-ca67ced801e31.js";`;
    const startupUrl = extractXWebStartupDynamicUrl(entryJs, entryUrl!);
    expect(startupUrl).toBe("https://abs.twimg.com/x-web/x-web/assets/startup-dynamic-ca67ced801e31.js");

    const startupJs = `function mc(){return yc??=R(()=>import(\`./ca0cb9d7eb5e3.js\`).then(e=>e.default()),[])} ${"x".repeat(400)} i.set(\`x-client-transaction-id\`,r)`;
    const tidUrl = extractXWebTidChunkUrl(startupJs, startupUrl!);
    expect(tidUrl).toBe("https://abs.twimg.com/x-web/x-web/assets/ca0cb9d7eb5e3.js");
  });

  test("resolveTransactionScript prefers legacy when present, otherwise follows x-web chain", async () => {
    const xWebHtml = buildMockHomeHtml(
      `<script src="https://abs.twimg.com/x-web/x-web/entry-client-abc123.js"></script>`,
    );
    const map: Record<string, string> = {
      "https://abs.twimg.com/x-web/x-web/entry-client-abc123.js": `from"./assets/startup-dynamic-def456.js"`,
      "https://abs.twimg.com/x-web/x-web/assets/startup-dynamic-def456.js": `import(\`./tidchunk99.js\`).then(e=>e.default()); "x-client-transaction-id"`,
      "https://abs.twimg.com/x-web/x-web/assets/tidchunk99.js": `x(a[2], 16) y(a[11], 16) z(a[42], 16)`,
    };
    const resolved = await resolveTransactionScript(xWebHtml, async (u) => {
      const body = map[u];
      if (!body) throw new Error(`unexpected url ${u}`);
      return body;
    });
    expect(resolved.architecture).toBe("x-web");
    expect(resolved.scriptUrl).toBe("https://abs.twimg.com/x-web/x-web/assets/tidchunk99.js");
  });

  test("generates valid base64 x-client-transaction-id and rejects broken inputs", () => {
    const html = buildMockHomeHtml();
    const tx = ClientTransaction.create(html, "x(a[2], 16) y(a[11], 16) z(a[42], 16)", "x-web");
    const id1 = tx.generate("GET", "/i/api/graphql/abc/SearchTimeline?foo=bar", 10000);
    const id2 = tx.generate("GET", "/i/api/graphql/abc/SearchTimeline", 10000);
    expect(id1).toMatch(/^[A-Za-z0-9+/]+$/);
    expect(id1.length).toBeGreaterThanOrEqual(80);
    expect(id1.length).toBe(id2.length);
    expect(() => ClientTransaction.create("<html></html>", "x(a[2], 16) y(a[3], 16)")).toThrow();
    expect(() => ClientTransaction.create(html, "no indices here")).toThrow();
  });
});
