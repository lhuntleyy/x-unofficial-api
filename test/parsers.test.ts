import { describe, expect, test } from "bun:test";
import {
  extractTweetId,
  parseAccountSettings,
  parseAudioSpace,
  parseCommunity,
  parseDMInbox,
  parseEmailPhoneInfo,
  parseList,
  parseMutedKeywords,
  parseNotificationsV2,
  parseThreadFromDetail,
  parseTimelineInstructions,
  parseTweet,
  parseTwoFactorSettings,
  parseTypeahead,
  parseUser,
  withSearchWindow,
} from "../src/core/parsers.ts";

const makeUser = (id = "77", handle = "akun_x") => ({
  __typename: "User",
  rest_id: id,
  is_blue_verified: true,
  core: { screen_name: handle, name: "Akun X", created_at: "Mon Jan 02 10:00:00 +0000 2017" },
  avatar: { image_url: "https://pbs.twimg.com/profile_images/1/pic_normal.jpg" },
  location: { location: "Jakarta" },
  privacy: { protected: false },
  legacy: {
    description: "Developer account",
    followers_count: 1200,
    friends_count: 30,
    statuses_count: 500,
    favourites_count: 90,
    listed_count: 5,
    media_count: 12,
  },
});

const makeTweet = (id: string, over: Record<string, unknown> = {}, extraRoot: Record<string, unknown> = {}) => ({
  __typename: "Tweet",
  rest_id: id,
  core: { user_results: { result: makeUser() } },
  views: { count: "5400" },
  source: `<a href="https://x.com" rel="nofollow">Twitter Web App</a>`,
  legacy: {
    id_str: id,
    full_text: "Hello world #TypeScript $TSLA",
    created_at: "Sun Oct 05 03:11:00 +0000 2026",
    favorite_count: 12,
    reply_count: 3,
    retweet_count: 4,
    quote_count: 1,
    bookmark_count: 2,
    lang: "en",
    conversation_id_str: id,
    entities: {
      hashtags: [{ text: "TypeScript" }],
      symbols: [{ text: "tsla" }],
      user_mentions: [{ screen_name: "bunjavascript" }],
      urls: [{ url: "https://t.co/x", expanded_url: "https://bun.sh", display_url: "bun.sh" }],
    },
    extended_entities: {
      media: [
        {
          id_str: "m1",
          type: "video",
          media_url_https: "https://pbs.twimg.com/ext_tw_video_thumb/1/img.jpg",
          ext_alt_text: "Demo video",
          original_info: { width: 1280, height: 720 },
          video_info: {
            duration_millis: 15000,
            variants: [
              { content_type: "application/x-mpegURL", url: "https://video.twimg.com/m.m3u8" },
              { bitrate: 832000, content_type: "video/mp4", url: "https://video.twimg.com/low.mp4" },
              { bitrate: 2176000, content_type: "video/mp4", url: "https://video.twimg.com/high.mp4" },
            ],
          },
        },
      ],
    },
    ...over,
  },
  ...extraRoot,
});

describe("parsers", () => {
  test("extractTweetId accepts IDs and x.com / twitter.com URLs", () => {
    expect(extractTweetId("20")).toBe("20");
    expect(extractTweetId("https://x.com/jack/status/20?s=20")).toBe("20");
    expect(extractTweetId("https://twitter.com/i/web/status/123456")).toBe("123456");
    expect(() => extractTweetId("not-a-tweet")).toThrow();
  });

  test("withSearchWindow wraps OR query in parentheses", () => {
    expect(
      withSearchWindow("alpha OR beta", {
        since: "2026-10-05T00:00:00Z",
        until: "2026-10-05T01:00:00Z",
      }),
    ).toBe("(alpha OR beta) since_time:1791158400 until_time:1791162000");
    expect(withSearchWindow("plain query")).toBe("plain query");
  });

  test("parseUser supports 2026 core/avatar/location schema and ignores UserUnavailable", () => {
    const u = parseUser(makeUser("77", "imron"));
    expect(u).toMatchObject({
      id: "77",
      handle: "imron",
      displayName: "Akun X",
      location: "Jakarta",
      followersCount: 1200,
      isBlueVerified: true,
    });
    expect(u?.avatarUrl).toContain("_400x400.jpg");
    expect(parseUser({ __typename: "UserUnavailable" })).toBeNull();
  });

  test("parseTweet handles visibility wrapper, note_tweet, video variants, polls, and quote", () => {
    const t = parseTweet(
      {
        __typename: "TweetWithVisibilityResults",
        tweet: makeTweet(
          "1002",
          {
            is_quote_status: true,
            quoted_status_id_str: "1001",
          },
          {
            note_tweet: { note_tweet_results: { result: { text: "Full long-form note tweet text" } } },
            quoted_status_result: { result: makeTweet("1001") },
            card: {
              legacy: {
                binding_values: [
                  { key: "choice1_label", value: { string_value: "Yes" } },
                  { key: "choice1_count", value: { string_value: "42" } },
                  { key: "choice2_label", value: { string_value: "No" } },
                  { key: "choice2_count", value: { string_value: "8" } },
                ],
              },
            },
          },
        ),
      },
    )!;
    expect(t.isNoteTweet).toBe(true);
    expect(t.text).toBe("Full long-form note tweet text");
    expect(t.contentType).toBe("quote");
    expect(t.quotedTweet?.id).toBe("1001");
    expect(t.source).toBe("Twitter Web App");
    expect(t.hashtags).toEqual(["typescript"]);
    expect(t.cashtags).toEqual(["TSLA"]);
    expect(t.metrics.views).toBe(5400);
    expect(t.media[0]?.type).toBe("video");
    expect(t.media[0]?.url).toBe("https://video.twimg.com/high.mp4");
    expect(t.media[0]?.altText).toBe("Demo video");
    expect(t.card?.pollChoices).toEqual([
      { label: "Yes", count: 42 },
      { label: "No", count: 8 },
    ]);
    expect(parseTweet({ legacy: { id_str: "1" } })).toBeNull();
  });

  test("parseTimelineInstructions extracts tweets, module replies, users, trends, and cursors", () => {
    const parsed = parseTimelineInstructions([
      {
        entries: [
          { entryId: "tweet-1", content: { itemContent: { tweet_results: { result: makeTweet("1") } } } },
          {
            entryId: "conv-1",
            content: {
              items: [
                { item: { itemContent: { tweet_results: { result: makeTweet("2") } } } },
                { item: { itemContent: { __typename: "TimelineTrend", name: "#BunJS", trend_url: { url: "twitter://search?q=%23BunJS" } } } },
              ],
            },
          },
          { entryId: "user-77", content: { itemContent: { user_results: { result: makeUser("77", "alice") } } } },
          { entryId: "cursor-bottom-0", content: { value: "CUR_NEXT" } },
          { entryId: "cursor-top-0", content: { value: "CUR_PREV" } },
        ],
      },
    ]);
    expect(parsed.tweets.map((t) => t.id)).toEqual(["1", "2"]);
    expect(parsed.users.map((u) => u.handle)).toEqual(["alice"]);
    expect(parsed.trends[0]?.name).toBe("#BunJS");
    expect(parsed.trends[0]?.query).toBe("#BunJS");
    expect(parsed.nextCursor).toBe("CUR_NEXT");
    expect(parsed.prevCursor).toBe("CUR_PREV");
  });

  test("parseThreadFromDetail splits parents, root, and replies", () => {
    const thread = parseThreadFromDetail(
      {
        data: {
          threaded_conversation_with_injections_v2: {
            instructions: [
              {
                entries: [
                  { entryId: "t-1", content: { itemContent: { tweet_results: { result: makeTweet("10") } } } },
                  { entryId: "t-2", content: { itemContent: { tweet_results: { result: makeTweet("20") } } } },
                  { entryId: "t-3", content: { itemContent: { tweet_results: { result: makeTweet("30") } } } },
                ],
              },
            ],
          },
        },
      },
      "20",
    );
    expect(thread.parents.map((t) => t.id)).toEqual(["10"]);
    expect(thread.root?.id).toBe("20");
    expect(thread.replies.map((t) => t.id)).toEqual(["30"]);
  });

  test("parseList, parseCommunity, parseAudioSpace, parseNotificationsV2, parseDMInbox, and account parsers", () => {
    expect(parseList({ id_str: "99", name: "Devs", member_count: 10, mode: "Private" })).toMatchObject({
      id: "99",
      name: "Devs",
      mode: "Private",
      memberCount: 10,
    });
    expect(
      parseCommunity({ id_str: "55", name: "TS Fans", member_count: 200, rules: [{ name: "Be kind" }] }),
    ).toMatchObject({ id: "55", name: "TS Fans", rules: ["Be kind"] });
    expect(
      parseAudioSpace({
        data: {
          audioSpace: {
            metadata: { rest_id: "1YqJD", title: "Live Talk", state: "Running", total_live_listeners: 45 },
            participants: { admins: [{ user_results: { result: makeUser("1", "host") } }], speakers: [] },
          },
        },
      }),
    ).toMatchObject({ id: "1YqJD", title: "Live Talk", totalLiveListeners: 45 });

    const notifs = parseNotificationsV2({
      globalObjects: {
        users: { "77": { id_str: "77", screen_name: "bob", name: "Bob" } },
        tweets: { "1": { id_str: "1", user_id_str: "77", full_text: "hi" } },
        notifications: {
          n1: {
            timestampMs: "1700000000",
            message: { text: "Bob liked your post" },
            template: { aggregateUserActionsV1: { fromUsers: [{ user: { id: "77" } }], targetObjects: [{ tweet: { id: "1" } }] } },
          },
        },
      },
      timeline: { instructions: [{ entries: [{ content: { item: { content: { notification: { id: "n1" } } } } }] }] },
    });
    expect(notifs[0]?.message).toBe("Bob liked your post");
    expect(notifs[0]?.users[0]?.handle).toBe("bob");

    const inbox = parseDMInbox({
      inbox_initial_state: {
        users: { "1": { id_str: "1", screen_name: "alice", name: "Alice" } },
        conversations: { "1-2": { type: "ONE_TO_ONE", participants: [{ user_id: "1" }, { user_id: "2" }] } },
        entries: [{ message: { id: "m1", conversation_id: "1-2", time: "100", message_data: { sender_id: "1", text: "yo" } } }],
      },
    });
    expect(inbox.conversations[0]?.messages[0]?.text).toBe("yo");

    const settings = parseAccountSettings({ screen_name: "jack", language: "en", protected: true });
    expect(settings).toMatchObject({ screenName: "jack", language: "en", protected: true });
    const ep = parseEmailPhoneInfo({
      emails: [{ email: "test@example.com", email_verified: true }],
      phone_numbers: [{ phone_number: "+628123456789" }],
    });
    expect(ep.emails[0]).toEqual({ email: "test@example.com", verified: true });
    expect(ep.phones[0]?.phoneNumber).toBe("+628123456789");
    const tfa = parseTwoFactorSettings({
      methods: [{ id: 1, twoFactorType: "Totp", externalDisplayName: "App" }],
    });
    expect(tfa.enabled).toBe(true);
    expect(tfa.methods[0]?.type).toBe("Totp");
    const kw = parseMutedKeywords({ muted_keywords: [{ id: "1", keyword: "spam" }] });
    expect(kw[0]?.keyword).toBe("spam");
    const ta = parseTypeahead({ users: [makeUser("12", "jack")], topics: [{ topic: "Bun" }] });
    expect(ta.users[0]?.handle).toBe("jack");
    expect(ta.topics[0]?.topic).toBe("Bun");
  });
});
