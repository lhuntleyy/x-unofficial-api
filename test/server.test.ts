import { describe, expect, test } from "bun:test";
import { XClient } from "../src/client.ts";
import { createXApiHandler } from "../src/server/app.ts";

const VALID_TOKEN = "a".repeat(40);
const VALID_CT0 = "b".repeat(64);

function buildMockHomeHtml(): string {
  const seg = (n: number, r: number) =>
    Array.from({ length: 11 }, (_, i) => (n * 7 + r * 31 + i * 13) % 255).join(" ");
  const path = (n: number) =>
    `M 10,30 C ${Array.from({ length: 16 }, (_, r) => seg(n, r)).join(" C ")}`;
  const svg = (n: number) =>
    `<svg id="loading-x-anim-${n}"><g><path d="M0"/><path d="${path(n)}"/></g></svg>`;
  const key = Buffer.from(Array.from({ length: 48 }, (_, i) => (i * 37) % 256)).toString("base64");
  return `<html><head><meta name="twitter-site-verification" content="${key}"></head><body>${[0, 1, 2, 3].map(svg).join("")}<script src="https://abs.twimg.com/x-web/x-web/entry-client-test1.js"></script></body></html>`;
}

function makeTweetRaw(id: string) {
  return {
    __typename: "Tweet",
    rest_id: id,
    core: {
      user_results: {
        result: {
          rest_id: "12",
          core: { screen_name: "jack", name: "jack" },
          legacy: { followers_count: 1000, friends_count: 10 },
        },
      },
    },
    legacy: {
      id_str: id,
      full_text: "just setting up my twttr",
      created_at: "Tue Mar 21 20:50:14 +0000 2006",
      favorite_count: 10,
      reply_count: 2,
      retweet_count: 3,
      quote_count: 1,
      bookmark_count: 0,
      conversation_id_str: id,
    },
  };
}

function createTestClient(): XClient {
  return new XClient({
    authToken: VALID_TOKEN,
    ct0: VALID_CT0,
    userId: "10",
    fetchImpl: (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://x.com/") return new Response(buildMockHomeHtml(), { status: 200 });
      if (url.includes("entry-client-test1.js")) return new Response(`from"./assets/startup-dynamic-test2.js"`, { status: 200 });
      if (url.includes("startup-dynamic-test2.js")) {
        return new Response(`import(\`./tid-test3.js\`).then(e=>e.default()); "x-client-transaction-id"`, { status: 200 });
      }
      if (url.includes("tid-test3.js")) return new Response(`x(a[2], 16) y(a[11], 16) z(a[42], 16)`, { status: 200 });
      if (url.includes("guest/activate.json")) return new Response(JSON.stringify({ guest_token: "gt1" }), { status: 200 });
      if (url.includes("TweetResultByRestId")) {
        return new Response(JSON.stringify({ data: { tweetResult: { result: makeTweetRaw("20") } } }), { status: 200 });
      }
      if (url.includes("SearchTimeline")) {
        return new Response(
          JSON.stringify({
            data: {
              search_by_raw_query: {
                search_timeline: {
                  timeline: {
                    instructions: [
                      { entries: [{ entryId: "t-1", content: { itemContent: { tweet_results: { result: makeTweetRaw("20") } } } }] },
                    ],
                  },
                },
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("CreateTweet")) {
        return new Response(
          JSON.stringify({ data: { create_tweet: { tweet_results: { result: makeTweetRaw("999") } } } }),
          { status: 200 },
        );
      }
      if (url.includes("FavoriteTweet")) {
        return new Response(JSON.stringify({ data: { favorite_tweet: "Done" } }), { status: 200 });
      }
      if (url.includes("UnfavoriteTweet")) {
        return new Response(JSON.stringify({ errors: [{ code: 88, message: "Rate limit exceeded" }] }), {
          status: 429,
          headers: { "x-rate-limit-reset": String(Math.floor(Date.now() / 1000) + 60) },
        });
      }
      if (url.includes("UserByScreenName")) {
        return new Response(
          JSON.stringify({
            data: {
              user: { result: { rest_id: "12", core: { screen_name: "jack", name: "jack" }, legacy: { followers_count: 1 } } },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("1.1/dm/new2.json")) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.includes("upload.x.com")) {
        const cmd = new URL(url).searchParams.get("command");
        if (cmd === "INIT") return new Response(JSON.stringify({ media_id_string: "777" }), { status: 202 });
        if (cmd === "APPEND") return new Response(null, { status: 204 });
        if (cmd === "FINALIZE") return new Response(JSON.stringify({ media_id_string: "777", size: 4 }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    }) as typeof fetch,
  });
}

describe("HTTP REST API Server", () => {
  const client = createTestClient();
  const handler = createXApiHandler(client, { apiKey: "secret-key" });
  const authHeaders = { "x-api-key": "secret-key" };

  test("public endpoints /health and /openapi.json work without API key", async () => {
    const h = await handler(new Request("http://localhost/health"));
    expect(h.status).toBe(200);
    const hJson = (await h.json()) as { ok: boolean; data: { operationCount: number } };
    expect(hJson.ok).toBe(true);
    expect(hJson.data.operationCount).toBeGreaterThanOrEqual(49);

    const oa = await handler(new Request("http://localhost/openapi.json"));
    expect(oa.status).toBe(200);
    const oaJson = (await oa.json()) as { ok: boolean; data: { openapi: string } };
    expect(oaJson.data.openapi).toBe("3.1.0");
  });

  test("API key auth protects /api/* routes", async () => {
    const unauth = await handler(new Request("http://localhost/api/tweets/20/public"));
    expect(unauth.status).toBe(401);

    const ok = await handler(new Request("http://localhost/api/tweets/20/public", { headers: authHeaders }));
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { ok: boolean; data: { text: string } };
    expect(body.data.text).toBe("just setting up my twttr");
  });

  test("search, users, tweets CRUD, DM, and media upload routes work end-to-end", async () => {
    const sr = await handler(new Request("http://localhost/api/search?q=twttr&product=Latest", { headers: authHeaders }));
    expect(sr.status).toBe(200);

    const ur = await handler(new Request("http://localhost/api/users/by-username/jack", { headers: authHeaders }));
    expect(ur.status).toBe(200);

    const badCreate = await handler(
      new Request("http://localhost/api/tweets", {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
    );
    expect(badCreate.status).toBe(400);

    const created = await handler(
      new Request("http://localhost/api/tweets", {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: JSON.stringify({ text: "hello" }),
      }),
    );
    expect(created.status).toBe(201);

    const liked = await handler(
      new Request("http://localhost/api/tweets/20/like", { method: "POST", headers: authHeaders }),
    );
    expect(liked.status).toBe(200);

    const rl = await handler(
      new Request("http://localhost/api/tweets/20/like", { method: "DELETE", headers: authHeaders }),
    );
    expect(rl.status).toBe(429);
    expect(Number(rl.headers.get("retry-after"))).toBeGreaterThan(0);

    const dm = await handler(
      new Request("http://localhost/api/dm/send", {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: JSON.stringify({ recipientId: "20", text: "hey" }),
      }),
    );
    expect(dm.status).toBe(201);

    const media = await handler(
      new Request("http://localhost/api/media/upload", {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: JSON.stringify({ base64: Buffer.from("test").toString("base64"), mimeType: "image/png" }),
      }),
    );
    expect(media.status).toBe(201);

    const nf = await handler(new Request("http://localhost/api/does-not-exist", { headers: authHeaders }));
    expect(nf.status).toBe(404);

    // Media-only tweet succeeds (Bug #8a fix)
    const mediaOnlyTweet = await handler(
      new Request("http://localhost/api/tweets", {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: JSON.stringify({ mediaIds: ["777"] }),
      }),
    );
    expect(mediaOnlyTweet.status).toBe(201);

    // Settings validation rejects unknown/wrong-type fields (Bug #8b fix)
    const badSettings = await handler(
      new Request("http://localhost/api/account/settings", {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: JSON.stringify({ protected: "not-a-bool" }),
      }),
    );
    expect(badSettings.status).toBe(400);

    // Birthdate validation rejects out-of-range integers (Bug #8c fix)
    const badBirthdate = await handler(
      new Request("http://localhost/api/account/profile", {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: JSON.stringify({ birthdate: { day: 99, month: 1, year: 2000 } }),
      }),
    );
    expect(badBirthdate.status).toBe(400);

    // New REST routes (Bug #8d fix)
    const exportedCookies = await handler(
      new Request("http://localhost/api/auth/accounts/default/cookies", { headers: authHeaders }),
    );
    expect(exportedCookies.status).toBe(200);

    const cancelReq = await handler(
      new Request("http://localhost/api/account/follow-requests/20/cancel", { method: "POST", headers: authHeaders }),
    );
    expect(cancelReq.status).toBe(200);

    const editFolder = await handler(
      new Request("http://localhost/api/bookmarks/folders/55", {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: JSON.stringify({ name: "Renamed" }),
      }),
    );
    expect(editFolder.status).toBe(200);

    const editSched = await handler(
      new Request("http://localhost/api/tweets/scheduled/888", {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: JSON.stringify({ text: "later", executeAt: Date.now() + 3600_000 }),
      }),
    );
    expect(editSched.status).toBe(200);
  });
});
