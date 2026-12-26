import { describe, expect, test } from "bun:test";
import { XClient } from "../src/client.ts";
import { classifyXError, XApiError } from "../src/core/errors.ts";
import { EndpointRegistry } from "../src/core/registry.ts";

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

function makeTweetRaw(id: string, createdAt = "Sun Oct 05 03:11:00 +0000 2026") {
  return {
    __typename: "Tweet",
    rest_id: id,
    core: {
      user_results: {
        result: {
          rest_id: "77",
          is_blue_verified: true,
          core: { screen_name: "tester", name: "Tester" },
          legacy: { followers_count: 100, friends_count: 10 },
        },
      },
    },
    legacy: {
      id_str: id,
      full_text: `tweet ${id}`,
      created_at: createdAt,
      favorite_count: 5,
      reply_count: 1,
      retweet_count: 2,
      quote_count: 0,
      bookmark_count: 1,
      conversation_id_str: id,
    },
  };
}

function createTidMock(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): typeof fetch {
  const fn = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url === "https://x.com/") return new Response(buildMockHomeHtml(), { status: 200 });
    if (url.includes("entry-client-test1.js")) {
      return new Response(`from"./assets/startup-dynamic-test2.js"`, { status: 200 });
    }
    if (url.includes("startup-dynamic-test2.js")) {
      return new Response(`import(\`./tid-test3.js\`).then(e=>e.default()); "x-client-transaction-id"`, {
        status: 200,
      });
    }
    if (url.includes("tid-test3.js")) {
      return new Response(`x(a[2], 16) y(a[11], 16) z(a[42], 16)`, { status: 200 });
    }
    return handler(url, init);
  };
  return fn as typeof fetch;
}

describe("XClient & Error Handling", () => {
  test("classifyXError maps X error codes and HTTP statuses accurately", () => {
    expect(classifyXError(401, [], null).code).toBe("AUTH_INVALID");
    expect(classifyXError(200, [326], null).code).toBe("CHALLENGE_REQUIRED");
    expect(classifyXError(200, [315], null).code).toBe("CAPTCHA_REQUIRED");
    expect(classifyXError(403, [498], null).code).toBe("FORBIDDEN");
    expect(classifyXError(429, [88], Math.floor(Date.now() / 1000) + 120).code).toBe("RATE_LIMITED");
    expect(classifyXError(200, [344], null).code).toBe("RATE_LIMITED");
    expect(classifyXError(404, [], null, { isGraphQL: true }).code).toBe("STALE_QUERY_ID");
    expect(classifyXError(404, [], null, { isGraphQL: false }).code).toBe("NOT_FOUND");
    expect(classifyXError(503, [], null).code).toBe("UPSTREAM_5XX");
  });

  test("dynamic cookie rotation (ct0), Chrome Client Hints, xpff header, REST 344 retry & 429 failover, and account pacing", async () => {
    const ROTATED_CT0 = "c".repeat(64);
    const seenHeaders: Headers[] = [];
    let restCall = 0;

    const client = new XClient({
      accounts: [
        { label: "acc1", authToken: "1".repeat(40), ct0: "a".repeat(64), extraCookies: { guest_id: "v1:99" } },
        { label: "acc2", authToken: "2".repeat(40), ct0: "b".repeat(64) },
      ],
      retryBaseDelayMs: 0,
      minRequestIntervalMs: 5,
      xpffProvider: async ({ method, path }) => `xpff:${method}:${path}`,
      fetchImpl: createTidMock((_url, init) => {
        seenHeaders.push(new Headers(init?.headers));
        restCall++;
        if (restCall === 1) {
          const h = new Headers({ "content-type": "application/json" });
          h.append("set-cookie", `ct0=${ROTATED_CT0}; Path=/`);
          return new Response(JSON.stringify({ errors: [{ code: 344, message: "anti-bot" }] }), { status: 200, headers: h });
        }
        if (restCall === 2) {
          return new Response(JSON.stringify({ errors: [{ code: 88, message: "rate limited" }] }), { status: 429 });
        }
        return new Response(JSON.stringify({ id_str: "99" }), { status: 200 });
      }),
    });

    expect(await client.users.follow("99")).toBe(true);
    expect(restCall).toBe(3);
    expect(seenHeaders[0]?.get("sec-ch-ua")).toContain("Chromium");
    expect(seenHeaders[0]?.get("sec-fetch-mode")).toBe("cors");
    expect(seenHeaders[0]?.get("x-xp-forwarded-for")).toBe("xpff:POST:/i/api/1.1/friendships/create.json");
    // Second call uses rotated ct0 from Set-Cookie on acc1
    expect(seenHeaders[1]?.get("x-csrf-token")).toBe(ROTATED_CT0);
    // Third call failed over to acc2 after acc1 hit 429
    expect(seenHeaders[2]?.get("cookie")).toContain("auth_token=" + "2".repeat(40));
    expect(client.exportCookies("acc1").ct0).toBe(ROTATED_CT0);
  });

  test("validates hex cookies and proxy without leaking secret values", () => {
    expect(() => new XClient({ authToken: "bad", ct0: "bad" })).toThrow(XApiError);
    try {
      new XClient({ authToken: VALID_TOKEN, ct0: VALID_CT0, proxy: "ftp://u:SUPERSECRET@host" });
      expect.unreachable("should throw");
    } catch (err) {
      expect(err).toBeInstanceOf(XApiError);
      expect((err as XApiError).message).not.toContain("SUPERSECRET");
    }
  });

  test("SSRF allowlist rejects disallowed hosts", async () => {
    const client = new XClient({ authToken: VALID_TOKEN, ct0: VALID_CT0 });
    await expect(client.http.rawFetch("https://evil.example.com/steal")).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(client.http.rawFetch("http://x.com/insecure")).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  test("search applies parentheses and filters tweets outside window", async () => {
    let seenQuery = "";
    const client = new XClient({
      authToken: VALID_TOKEN,
      ct0: VALID_CT0,
      fetchImpl: createTidMock((url) => {
        const u = new URL(url);
        seenQuery = JSON.parse(u.searchParams.get("variables") ?? "{}").rawQuery;
        return new Response(
          JSON.stringify({
            data: {
              search_by_raw_query: {
                search_timeline: {
                  timeline: {
                    instructions: [
                      {
                        entries: [
                          { entryId: "t-1", content: { itemContent: { tweet_results: { result: makeTweetRaw("1", "Sun Oct 05 03:11:00 +0000 2026") } } } },
                          { entryId: "t-2", content: { itemContent: { tweet_results: { result: makeTweetRaw("2", "Wed Oct 15 07:20:36 +0000 2025") } } } },
                        ],
                      },
                    ],
                  },
                },
              },
            },
          }),
          { status: 200, headers: { "x-rate-limit-remaining": "49", "x-rate-limit-limit": "50" } },
        );
      }),
    });
    const page = await client.search.searchPage("a OR b", {
      window: { since: "2026-10-05T00:00:00Z", until: "2026-10-06T00:00:00Z" },
    });
    expect(seenQuery.startsWith("(a OR b) since_time:")).toBe(true);
    expect(page.items.map((t) => t.id)).toEqual(["1"]);
    expect(client.getRateLimits()["default:SearchTimeline"]?.remaining).toBe(49);
  });

  test("public tweet read uses X Guest GraphQL directly (no third-party fallback)", async () => {
    const client = new XClient({
      fetchImpl: createTidMock((url) => {
        if (url.includes("guest/activate.json")) {
          return new Response(JSON.stringify({ guest_token: "123" }), { status: 200 });
        }
        if (url.includes("api.x.com/graphql/") && url.includes("TweetResultByRestId")) {
          return new Response(
            JSON.stringify({ data: { tweetResult: { result: makeTweetRaw("20") } } }),
            { status: 200 },
          );
        }
        return new Response("nope", { status: 404 });
      }),
    });
    const tweet = await client.tweets.getPublic("20");
    expect(tweet?.id).toBe("20");
    expect(tweet?.text).toBe("tweet 20");
  });

  test("retries on anti-bot 344 and fails over across accounts on 429", async () => {
    let calls = 0;
    const seenCookies: string[] = [];
    const client = new XClient({
      retryBaseDelayMs: 0,
      accounts: [
        { label: "acc1", authToken: "1".repeat(40), ct0: "a".repeat(64) },
        { label: "acc2", authToken: "2".repeat(40), ct0: "b".repeat(64) },
      ],
      fetchImpl: createTidMock((_url, init) => {
        calls++;
        const h = init?.headers as Record<string, string>;
        seenCookies.push(h.cookie ?? "");
        if (calls === 1) {
          return new Response(JSON.stringify({ errors: [{ code: 344, message: "anti-bot" }] }), { status: 200 });
        }
        if (calls === 2) {
          return new Response(JSON.stringify({ errors: [{ code: 88, message: "rate limit" }] }), { status: 429 });
        }
        return new Response(JSON.stringify({ data: { favorite_tweet: "Done" } }), { status: 200 });
      }),
    });
    const liked = await client.tweets.like("20");
    expect(liked).toBe(true);
    expect(calls).toBe(3);
    expect(seenCookies[2]).toContain("auth_token=" + "2".repeat(40));
  });

  test("auto-syncs GraphQL queryId directly from X bundles on STALE_QUERY_ID (404) and retries once", async () => {
    const client = new XClient({
      authToken: VALID_TOKEN,
      ct0: VALID_CT0,
      autoSyncEndpoints: true,
      fetchImpl: (async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === "https://x.com/") {
          return new Response(
            `${buildMockHomeHtml()}<script src="https://abs.twimg.com/responsive-web/client-web/main.abcdef12a.js"></script>`,
            { status: 200 },
          );
        }
        if (url.includes("entry-client-test1.js")) {
          return new Response(`from"./assets/startup-dynamic-test2.js"`, { status: 200 });
        }
        if (url.includes("startup-dynamic-test2.js")) {
          return new Response(`import(\`./tid-test3.js\`).then(e=>e.default()); "x-client-transaction-id"`, {
            status: 200,
          });
        }
        if (url.includes("tid-test3.js")) {
          return new Response(`x(a[2], 16) y(a[11], 16) z(a[42], 16)`, { status: 200 });
        }
        if (url.includes("main.abcdef12a.js")) {
          return new Response(`queryId:"NEWQID123456789",operationName:"FavoriteTweet"`, { status: 200 });
        }
        if (url.includes("/NEWQID123456789/FavoriteTweet")) {
          return new Response(JSON.stringify({ data: { favorite_tweet: "Done" } }), { status: 200 });
        }
        return new Response("not found", { status: 404 });
      }) as typeof fetch,
    });
    const ok = await client.tweets.like("20");
    expect(ok).toBe(true);
    expect(client.registry.getOperation("FavoriteTweet").queryId).toBe("NEWQID123456789");
  });

  test("media upload performs INIT -> APPEND -> FINALIZE -> STATUS polling -> altText", async () => {
    const commands: string[] = [];
    let statusPolls = 0;
    const client = new XClient({
      authToken: VALID_TOKEN,
      ct0: VALID_CT0,
      fetchImpl: createTidMock((url) => {
        if (url.includes("upload.x.com")) {
          const cmd = new URL(url).searchParams.get("command") ?? "";
          commands.push(cmd);
          if (cmd === "INIT") {
            return new Response(JSON.stringify({ media_id_string: "999111" }), { status: 202 });
          }
          if (cmd === "APPEND") {
            return new Response(null, { status: 204 });
          }
          if (cmd === "FINALIZE") {
            return new Response(
              JSON.stringify({
                media_id_string: "999111",
                media_key: "7_999111",
                size: 5,
                processing_info: { state: "pending", check_after_secs: 0 },
              }),
              { status: 200 },
            );
          }
          if (cmd === "STATUS") {
            statusPolls++;
            return new Response(
              JSON.stringify({ processing_info: { state: statusPolls >= 1 ? "succeeded" : "in_progress" } }),
              { status: 200 },
            );
          }
        }
        if (url.includes("media/metadata/create.json")) {
          commands.push("ALT_TEXT");
          return new Response(null, { status: 200 });
        }
        return new Response("unexpected", { status: 500 });
      }),
    });
    const res = await client.media.upload(new Uint8Array([1, 2, 3, 4, 5]), {
      mimeType: "video/mp4",
      altText: "Test clip",
      pollIntervalMs: 1,
    });
    expect(res.mediaId).toBe("999111");
    expect(res.processingState).toBe("succeeded");
    expect(commands).toEqual(["INIT", "APPEND", "FINALIZE", "STATUS", "ALT_TEXT"]);
  });

  test("write, list, DM, and discovery services call proper endpoints", async () => {
    const client = new XClient({
      authToken: VALID_TOKEN,
      ct0: VALID_CT0,
      userId: "10",
      fetchImpl: createTidMock((url) => {
        if (url.includes("/CreateTweet")) {
          return new Response(
            JSON.stringify({ data: { create_tweet: { tweet_results: { result: makeTweetRaw("555") } } } }),
            { status: 200 },
          );
        }
        if (url.includes("/CreateNoteTweet")) {
          return new Response(
            JSON.stringify({ data: { notetweet_create: { tweet_results: { result: makeTweetRaw("556") } } } }),
            { status: 200 },
          );
        }
        if (url.includes("/CreateList")) {
          return new Response(JSON.stringify({ data: { list: { id_str: "333", name: "AI News", mode: "Public" } } }), {
            status: 200,
          });
        }
        if (url.includes("/1.1/dm/new2.json")) {
          return new Response(JSON.stringify({ event: { id: "dm1" } }), { status: 200 });
        }
        if (url.includes("/1.1/friendships/create.json")) {
          return new Response(JSON.stringify({ id_str: "99" }), { status: 200 });
        }
        if (url.includes("/ExploreSidebar")) {
          return new Response(
            JSON.stringify({
              data: {
                explore_sidebar: {
                  timeline: {
                    instructions: [
                      {
                        entries: [
                          { entryId: "trend-1", content: { itemContent: { __typename: "TimelineTrend", name: "AI" } } },
                        ],
                      },
                    ],
                  },
                },
              },
            }),
            { status: 200 },
          );
        }
        return new Response("{}", { status: 200 });
      }),
    });

    expect((await client.tweets.create({ text: "hello" })).id).toBe("555");
    expect((await client.tweets.create({ text: "x".repeat(300) })).id).toBe("556");
    expect((await client.lists.create({ name: "AI News" }))?.id).toBe("333");
    expect(await client.users.follow("99")).toBe(true);
    expect(await client.dm.send({ recipientId: "20", text: "hi" })).toEqual({ event: { id: "dm1" } });
    expect((await client.discovery.getTrends())[0]?.name).toBe("AI");

    const reg = new EndpointRegistry();
    const syncRes = reg.syncFromBundle(`queryId:"ZZZZZZ1234567890",operationName:"SearchTimeline" params:{id:\`YYYYYY1234567890\`,metadata:{},name:\`UserByScreenName\`}`);
    expect(syncRes.updatedOps).toBe(2);
    expect(reg.getOperation("SearchTimeline").queryId).toBe("ZZZZZZ1234567890");
    expect(reg.getOperation("UserByScreenName").queryId).toBe("YYYYYY1234567890");
  });
});
