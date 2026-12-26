import { describe, expect, test } from "bun:test";
import { XClient } from "../src/client.ts";
import { decodeBase32, generateTotp } from "../src/core/totp.ts";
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

function withTid(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url === "https://x.com/") return new Response(buildMockHomeHtml(), { status: 200 });
    if (url.includes("entry-client-test1.js")) return new Response(`from"./assets/startup-dynamic-test2.js"`, { status: 200 });
    if (url.includes("startup-dynamic-test2.js")) {
      return new Response(`import(\`./tid-test3.js\`).then(e=>e.default()); "x-client-transaction-id"`, { status: 200 });
    }
    if (url.includes("tid-test3.js")) return new Response(`x(a[2], 16) y(a[11], 16) z(a[42], 16)`, { status: 200 });
    return handler(url, init);
  }) as typeof fetch;
}

describe("TOTP, Auth Flow, Account Management & Extended Features", () => {
  test("RFC 6238 SHA-1 TOTP generator matches standard vector", () => {
    // Base32("12345678901234567890") = GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ
    const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    expect(decodeBase32(secret).toString("ascii")).toBe("12345678901234567890");
    expect(generateTotp(secret, { timestampMs: 59_000, digits: 8 })).toBe("94287082");
    expect(generateTotp(secret, { timestampMs: 1_111_111_109_000, digits: 8 })).toBe("07081804");
    expect(() => decodeBase32("INVALID!!189")).toThrow();
  });

  test("full multi-step login: JS (uiMetrics) -> Username -> Alt ID (pause/confirm) -> auto Password -> auto TOTP -> Success + att header", async () => {
    let step = 0;
    const submittedTotp: string[] = [];
    const seenAtt: string[] = [];
    const seenUiMetrics: string[] = [];
    const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

    const client = new XClient({
      uiMetricsProvider: async (jsInstUrl) => {
        seenUiMetrics.push(jsInstUrl);
        return '{"rf":{"a":1}}';
      },
      fetchImpl: withTid((url, init) => {
        if (url.includes("guest/activate.json")) {
          return new Response(JSON.stringify({ guest_token: "gt-1" }), { status: 200 });
        }
        if (url.includes("onboarding/task.json")) {
          const h = new Headers(init?.headers);
          const attIn = h.get("att");
          if (attIn) seenAtt.push(attIn);
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            subtask_inputs?: { subtask_id: string; enter_text?: { text: string }; js_instrumentation?: { response: string } }[];
          };
          step++;
          if (step === 1) {
            return new Response(
              JSON.stringify({
                flow_token: "ft-1",
                subtasks: [{ subtask_id: "LoginJsInstrumentationSubtask", js_instrumentation: { url: "https://x.com/i/js_inst?c_name=ui_metrics" } }],
              }),
              { status: 200, headers: { att: "att-token-123" } },
            );
          }
          if (step === 2) {
            expect(body.subtask_inputs?.[0]?.js_instrumentation?.response).toBe('{"rf":{"a":1}}');
            return new Response(
              JSON.stringify({ flow_token: "ft-2", subtasks: [{ subtask_id: "LoginEnterUserIdentifierSSO" }] }),
              { status: 200 },
            );
          }
          if (step === 3) {
            return new Response(
              JSON.stringify({
                flow_token: "ft-3",
                subtasks: [{ subtask_id: "LoginEnterAlternateIdentifierSubtask", enter_text: { header: { primary_text: { text: "Enter phone or email" } } } }],
              }),
              { status: 200 },
            );
          }
          if (step === 4) {
            return new Response(
              JSON.stringify({ flow_token: "ft-4", subtasks: [{ subtask_id: "LoginEnterPassword" }] }),
              { status: 200 },
            );
          }
          if (step === 5) {
            return new Response(
              JSON.stringify({ flow_token: "ft-5", subtasks: [{ subtask_id: "LoginTwoFactorAuthChallenge" }] }),
              { status: 200 },
            );
          }
          const totpInput = body.subtask_inputs?.[0]?.enter_text?.text;
          if (totpInput) submittedTotp.push(totpInput);
          const headers = new Headers({ "content-type": "application/json" });
          headers.append("set-cookie", `auth_token=${VALID_TOKEN}; Path=/; HttpOnly`);
          headers.append("set-cookie", `ct0=${VALID_CT0}; Path=/`);
          return new Response(
            JSON.stringify({ flow_token: "ft-6", subtasks: [{ subtask_id: "LoginSuccessSubtask" }] }),
            { status: 200, headers },
          );
        }
        if (url.includes("verify_credentials.json")) {
          return new Response(JSON.stringify({ id_str: "123", screen_name: "demo_user", name: "Demo" }), { status: 200 });
        }
        return new Response("{}", { status: 200 });
      }),
    });

    const first = await client.auth.login({
      username: "demo_user",
      password: "secret_password",
      totpSecret: secret,
      label: "demo",
    });
    expect(first.status).toBe("challenge_required");
    if (first.status !== "challenge_required") return;
    expect(first.challengeType).toBe("alternate_identifier");

    // Bug #1 fix: continueLogin retains password & totpSecret and finishes in one call!
    const resumed = await client.auth.continueLogin({
      sessionId: first.sessionId,
      input: "demo@example.com",
    });
    expect(resumed.status).toBe("completed");
    if (resumed.status === "completed") {
      expect(resumed.authToken).toBe(VALID_TOKEN);
      expect(resumed.registeredLabel).toBe("demo");
      expect(resumed.user?.handle).toBe("demo_user");
    }
    expect(submittedTotp[0]).toMatch(/^\d{6}$/);
    expect(seenUiMetrics).toEqual(["https://x.com/i/js_inst?c_name=ui_metrics"]);
    expect(seenAtt.every((v) => v === "att-token-123")).toBe(true);
    expect(seenAtt.length).toBeGreaterThanOrEqual(4);
    expect(client.getAccountStatuses().map((a) => a.label)).toContain("demo");
  });

  test("Arkose CAPTCHA subtask returns captcha_required cleanly", async () => {
    const client = new XClient({
      fetchImpl: withTid((url) => {
        if (url.includes("guest/activate.json")) {
          return new Response(JSON.stringify({ guest_token: "gt-1" }), { status: 200 });
        }
        return new Response(
          JSON.stringify({ flow_token: "ft-cap", subtasks: [{ subtask_id: "ArkoseLogin" }] }),
          { status: 200 },
        );
      }),
    });
    const res = await client.auth.login({ username: "u", password: "p" });
    expect(res.status).toBe("captcha_required");
  });

  test("account profile, email/phone confirm, castle_token, verifyPassword, unenroll 2FA, poll choiceCount, scheduled tweets, bookmark folders, and DM extensions", async () => {
    const calledUrls: string[] = [];
    const castleSeen: string[] = [];
    let verifyReply = { status: "error", errors: [{ code: 1 }] } as Record<string, unknown>;
    let lastUnenrollBody = "";
    let lastVoteBody = "";
    let lastChangePwBody = "";
    let lastBeginVerifyBody = "";

    const client = new XClient({
      authToken: VALID_TOKEN,
      ct0: VALID_CT0,
      userId: "123",
      castleTokenProvider: async ({ action }) => {
        castleSeen.push(action);
        return `castle-${action}`;
      },
      fetchImpl: withTid((url, init) => {
        calledUrls.push(url);
        if (url.includes("verify_password.json")) return new Response(JSON.stringify(verifyReply), { status: 200 });
        if (url.includes("update_profile.json")) return new Response(JSON.stringify({ id_str: "123", screen_name: "me", description: "new bio" }), { status: 200 });
        if (url.includes("update_profile_image.json")) return new Response(JSON.stringify({ id_str: "123", screen_name: "me" }), { status: 200 });
        if (url.includes("account/settings.json")) return new Response(JSON.stringify({ screen_name: "new_name", language: "id", protected: false }), { status: 200 });
        if (url.includes("/i/api/i/account/change_password.json")) {
          lastChangePwBody = String(init?.body ?? "");
          return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
        }
        if (url.includes("email_phone_info.json")) return new Response(JSON.stringify({ emails: [{ email: "a@b.com", email_verified: true }], phone_numbers: [{ phone_number: "+62811" }] }), { status: 200 });
        if (url.includes("onboarding/task.json?flow_name=add_email")) return new Response(JSON.stringify({ flow_token: "em-1", subtasks: [{ subtask_id: "EnterEmail", enter_email: {} }] }), { status: 200 });
        if (url.includes("onboarding/task.json?flow_name=two-factor-unenrollment")) {
          lastUnenrollBody = String(init?.body ?? "");
          return new Response(JSON.stringify({ flow_token: "un-1", subtasks: [] }), { status: 200 });
        }
        if (url.includes("begin_verification.json")) {
          lastBeginVerifyBody = String(init?.body ?? "");
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (url.includes("onboarding/task.json")) {
          const isEmailConfirm = calledUrls.filter((u) => u.includes("onboarding/task.json")).length >= 3;
          return new Response(
            JSON.stringify({
              flow_token: isEmailConfirm ? "em-3" : "em-2",
              subtasks: isEmailConfirm ? [] : [{ subtask_id: "EmailVerification", email_verification: {} }],
            }),
            { status: 200 },
          );
        }
        if (url.includes("twoFactorAuthSettings2")) return new Response(JSON.stringify({ methods: [{ id: 1, twoFactorType: "Totp" }] }), { status: 200 });
        if (url.includes("backup_code.json")) return new Response(JSON.stringify({ backup_code: "abcd-efgh" }), { status: 200 });
        if (url.includes("CreateScheduledTweet")) return new Response(JSON.stringify({ data: { tweet: { rest_id: "888" } } }), { status: 200 });
        if (url.includes("caps.x.com/v2/cards/create.json")) return new Response(JSON.stringify({ card_uri: "card://123" }), { status: 200 });
        if (url.includes("caps.x.com/v2/capi/passthrough/1")) {
          lastVoteBody = String(init?.body ?? "");
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (url.includes("CreateTweet")) return new Response(JSON.stringify({ data: { create_tweet: { tweet_results: { result: { rest_id: "777", core: { user_results: { result: { rest_id: "123", core: { screen_name: "me" } } } }, legacy: { id_str: "777", full_text: "poll" } } } } } }), { status: 200 });
        if (url.includes("createBookmarkFolder")) return new Response(JSON.stringify({ data: { bookmark_collection_create: { id: "55", name: "Reading" } } }), { status: 200 });
        if (url.includes("search/typeahead.json")) return new Response(JSON.stringify({ users: [{ id_str: "1", screen_name: "jack" }], topics: [] }), { status: 200 });
        return new Response("{}", { status: 200 });
      }),
    });

    // Bug #6 fix: verifyPassword returns false on { status: "error" } and true on { status: "ok" }
    expect(await client.account.verifyPassword("wrong")).toBe(false);
    verifyReply = { status: "ok" };
    expect(await client.account.verifyPassword("right")).toBe(true);

    expect((await client.account.updateProfile({ description: "new bio" }))?.bio).toBe("new bio");
    expect((await client.account.updateAvatar(new Uint8Array([1, 2, 3]), "image/png"))?.id).toBe("123");
    expect((await client.account.changeUsername("new_name")).screenName).toBe("new_name");
    await client.account.changePassword({ currentPassword: "old", newPassword: "new" });
    expect(calledUrls.some((u) => u.includes("/i/api/i/account/change_password.json"))).toBe(true);
    expect(lastChangePwBody).toContain("castle_token=castle-change_password");

    const ep = await client.account.getEmailAndPhone();
    expect(ep.emails[0]?.email).toBe("a@b.com");

    const emStart = await client.account.startChangeEmail({ password: "old", newEmail: "new@b.com" });
    expect(emStart.status).toBe("challenge_required");
    expect(lastBeginVerifyBody).toContain('"castle_token":"castle-begin_verification"');
    const emDone = await client.account.confirmChangeEmail({ sessionId: emStart.sessionId, code: "123456" });
    expect(emDone.status).toBe("completed");
    expect(castleSeen).toEqual(["change_password", "begin_verification"]);

    // Bug #7 fix: startUnenrollTwoFactor includes flow_context
    await client.account.startUnenrollTwoFactor({ method: "Totp", password: "pw" });
    expect(lastUnenrollBody).toContain('"flow_context"');

    // Bug #5 fix: votePoll respects choiceCount
    await client.tweets.votePoll({ tweetId: "777", cardUri: "card://123", choiceIndex: 1, choiceCount: 2 });
    expect(lastVoteBody).toContain("poll2choice_text_only");

    expect((await client.account.getTwoFactorSettings()).enabled).toBe(true);
    expect((await client.account.getBackupCode()).code).toBe("abcd-efgh");
    expect(await client.tweets.createScheduled({ text: "later", executeAt: Date.now() + 3600_000 })).toBe("888");
    expect((await client.tweets.createPoll({ text: "pick one", choices: ["A", "B"] })).id).toBe("777");
    expect((await client.timelines.createBookmarkFolder("Reading"))?.id).toBe("55");
    expect((await client.search.typeahead("ja")).users[0]?.handle).toBe("jack");

    // REST route smoke check for account profile
    const handler = createXApiHandler(client);
    const r = await handler(
      new Request("http://localhost/api/account/profile", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bio: "updated via REST" }),
      }),
    );
    expect(r.status).toBe(200);
  });
});
