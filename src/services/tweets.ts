import type { XHttpEngine } from "../core/http.ts";
import { XApiError } from "../core/errors.ts";
import {
  arr,
  extractInstructionsAt,
  extractTweetId,
  obj,
  parseScheduledTweets,
  parseThreadFromDetail,
  parseTimelineInstructions,
  parseTweet,
  str,
} from "../core/parsers.ts";
import type { HideReplyResult, PollCreateOptions, ScheduledTweet } from "../types/account.ts";
import type { Page } from "../types/common.ts";
import type { CreateTweetOptions, CreateTweetResult, XThread, XTweet } from "../types/tweet.ts";
import type { XUser } from "../types/user.ts";
import type { SearchService } from "./search.ts";

export class TweetService {
  constructor(
    private readonly http: XHttpEngine,
    private readonly searchService: SearchService,
  ) {}

  async getThread(idOrUrl: string, cursor?: string): Promise<XThread> {
    const tweetId = extractTweetId(idOrUrl);
    const data = await this.http.graphql(
      "TweetDetail",
      {
        focalTweetId: tweetId,
        with_rux_injections: false,
        rankingMode: "Relevance",
        includePromotedContent: false,
        withCommunity: true,
        withQuickPromoteEligibilityTweetFields: true,
        withBirdwatchNotes: true,
        withVoice: true,
        ...(cursor ? { cursor } : {}),
      },
      { referer: `https://x.com/i/web/status/${tweetId}` },
    );
    return parseThreadFromDetail(data, tweetId);
  }

  async getById(idOrUrl: string): Promise<XTweet | null> {
    const tweetId = extractTweetId(idOrUrl);
    try {
      const thread = await this.getThread(tweetId);
      if (thread.root) return thread.root;
    } catch (err) {
      if (err instanceof XApiError && (err.code === "AUTH_INVALID" || err.code === "RATE_LIMITED")) {
        throw err;
      }
    }
    const data = await this.http.graphql("TweetResultByRestId", {
      tweetId,
      withCommunity: true,
      includePromotedContent: false,
      withVoice: true,
    });
    return parseTweet(obj(obj(obj(data)?.data)?.tweetResult)?.result);
  }

  async getByIds(idsOrUrls: string[]): Promise<XTweet[]> {
    const tweetIds = idsOrUrls.map((x) => extractTweetId(x));
    if (tweetIds.length === 0) return [];
    const data = await this.http.graphql("TweetResultsByRestIds", {
      tweetIds,
      withCommunity: true,
      includePromotedContent: false,
      withVoice: true,
    });
    return arr(obj(obj(data)?.data)?.tweetResult)
      .map((item) => parseTweet(obj(item)?.result))
      .filter((t): t is XTweet => Boolean(t));
  }

  /**
   * Cookie-free public tweet read directly via X's own Guest Token GraphQL API (`api.x.com`).
   * Zero external/third-party service dependency.
   */
  async getPublic(idOrUrl: string): Promise<XTweet | null> {
    const tweetId = extractTweetId(idOrUrl);
    const data = await this.http.graphql(
      "TweetResultByRestId",
      {
        tweetId,
        withCommunity: false,
        includePromotedContent: false,
        withVoice: false,
      },
      { guest: true },
    );
    return parseTweet(obj(obj(obj(data)?.data)?.tweetResult)?.result);
  }

  async getReplies(
    idOrUrl: string,
    opts: { count?: number; cursor?: string; mode?: "detail" | "search" } = {},
  ): Promise<Page<XTweet>> {
    const tweetId = extractTweetId(idOrUrl);
    if (opts.mode === "search") {
      const page = await this.searchService.searchPage(`conversation_id:${tweetId}`, {
        product: "Latest",
        count: opts.count ?? 20,
        cursor: opts.cursor,
      });
      return {
        ...page,
        items: page.items.filter((t) => t.id !== tweetId),
      };
    }
    const thread = await this.getThread(tweetId, opts.cursor);
    return {
      items: thread.replies,
      nextCursor: thread.nextCursor,
      prevCursor: null,
      hasMore: Boolean(thread.nextCursor && thread.replies.length > 0),
    };
  }

  private async fetchTweetUsersPage(
    op: "Favoriters" | "Retweeters",
    idOrUrl: string,
    count = 20,
    cursor?: string,
  ): Promise<Page<XUser>> {
    const tweetId = extractTweetId(idOrUrl);
    const data = await this.http.graphql(op, {
      tweetId,
      count: Math.max(1, Math.min(100, count)),
      includePromotedContent: false,
      ...(cursor ? { cursor } : {}),
    });
    const instructions = extractInstructionsAt(data, [
      "data",
      op === "Favoriters" ? "favoriters_timeline" : "retweeters_timeline",
      "timeline",
      "instructions",
    ]);
    const parsed = parseTimelineInstructions(instructions);
    return {
      items: parsed.users,
      nextCursor: parsed.nextCursor,
      prevCursor: parsed.prevCursor,
      hasMore: Boolean(parsed.nextCursor && parsed.users.length > 0),
    };
  }

  getFavoritersPage(idOrUrl: string, count = 20, cursor?: string): Promise<Page<XUser>> {
    return this.fetchTweetUsersPage("Favoriters", idOrUrl, count, cursor);
  }

  getRetweetersPage(idOrUrl: string, count = 20, cursor?: string): Promise<Page<XUser>> {
    return this.fetchTweetUsersPage("Retweeters", idOrUrl, count, cursor);
  }

  async create(opts: CreateTweetOptions): Promise<CreateTweetResult> {
    if (!opts.text.trim() && !(opts.mediaIds && opts.mediaIds.length > 0)) {
      throw new XApiError("INVALID_INPUT", "Tweet text or at least one mediaId is required");
    }

    const useNoteTweet = Boolean(opts.noteTweet || opts.text.length > 280);
    const mediaEntities = (opts.mediaIds ?? []).map((id) => ({
      media_id: id,
      tagged_users: [],
    }));

    const variables: Record<string, unknown> = {
      tweet_text: opts.text,
      dark_request: false,
      media: {
        media_entities: mediaEntities,
        possibly_sensitive: Boolean(opts.possiblySensitive),
      },
      semantic_annotation_ids: [],
      disallowed_reply_options: null,
    };

    if (opts.replyToTweetId) {
      variables.reply = {
        in_reply_to_tweet_id: extractTweetId(opts.replyToTweetId),
        exclude_reply_user_ids: opts.excludeReplyUserIds ?? [],
      };
    }
    if (opts.quoteTweetUrl) {
      variables.attachment_url = opts.quoteTweetUrl;
    }
    if (opts.replyControl) {
      variables.conversation_control = { mode: opts.replyControl };
    }
    if (opts.batchCompose) {
      variables.batch_compose = opts.batchCompose;
    }

    const op = useNoteTweet ? "CreateNoteTweet" : "CreateTweet";
    const data = await this.http.graphql(op, variables, {
      referer: "https://x.com/compose/post",
    });

    const resultNode = useNoteTweet
      ? obj(obj(obj(obj(data)?.data)?.notetweet_create)?.tweet_results)?.result
      : obj(obj(obj(obj(data)?.data)?.create_tweet)?.tweet_results)?.result;
    const tweet = parseTweet(resultNode);
    const id = tweet?.id ?? str(obj(resultNode)?.rest_id);
    if (!id) {
      throw new XApiError("PARSE_ERROR", `Failed to read created tweet ID from ${op} response`);
    }
    return { id, tweet };
  }

  reply(
    tweetIdOrUrl: string,
    text: string,
    opts: Omit<CreateTweetOptions, "text" | "replyToTweetId"> = {},
  ): Promise<CreateTweetResult> {
    return this.create({ ...opts, text, replyToTweetId: tweetIdOrUrl });
  }

  async quote(
    tweetIdOrUrl: string,
    text: string,
    opts: Omit<CreateTweetOptions, "text" | "quoteTweetUrl"> = {},
  ): Promise<CreateTweetResult> {
    let quoteTweetUrl = tweetIdOrUrl.trim();
    if (!/^https?:\/\//i.test(quoteTweetUrl)) {
      const id = extractTweetId(quoteTweetUrl);
      const target = (await this.getById(id)) ?? (await this.getPublic(id));
      if (!target) {
        throw new XApiError("NOT_FOUND", `Could not resolve quoted tweet ${id} to canonical URL`);
      }
      quoteTweetUrl = target.url;
    }
    return this.create({ ...opts, text, quoteTweetUrl });
  }

  async delete(idOrUrl: string): Promise<boolean> {
    const tweetId = extractTweetId(idOrUrl);
    const data = await this.http.graphql("DeleteTweet", {
      tweet_id: tweetId,
      dark_request: false,
    });
    return "delete_tweet" in (obj(obj(data)?.data) ?? {});
  }

  async like(idOrUrl: string): Promise<boolean> {
    const tweetId = extractTweetId(idOrUrl);
    const data = await this.http.graphql("FavoriteTweet", { tweet_id: tweetId });
    return obj(obj(data)?.data)?.favorite_tweet === "Done";
  }

  async unlike(idOrUrl: string): Promise<boolean> {
    const tweetId = extractTweetId(idOrUrl);
    const data = await this.http.graphql("UnfavoriteTweet", { tweet_id: tweetId });
    return "unfavorite_tweet" in (obj(obj(data)?.data) ?? {});
  }

  async retweet(idOrUrl: string): Promise<string | null> {
    const tweetId = extractTweetId(idOrUrl);
    const data = await this.http.graphql("CreateRetweet", {
      tweet_id: tweetId,
      dark_request: false,
    });
    return str(obj(obj(obj(obj(obj(data)?.data)?.create_retweet)?.retweet_results)?.result)?.rest_id);
  }

  async unretweet(idOrUrl: string): Promise<boolean> {
    const tweetId = extractTweetId(idOrUrl);
    const data = await this.http.graphql("DeleteRetweet", {
      source_tweet_id: tweetId,
      dark_request: false,
    });
    return "unretweet" in (obj(obj(data)?.data) ?? {});
  }

  async bookmark(idOrUrl: string): Promise<boolean> {
    const tweetId = extractTweetId(idOrUrl);
    const data = await this.http.graphql("CreateBookmark", { tweet_id: tweetId });
    return obj(obj(data)?.data)?.tweet_bookmark_put === "Done";
  }

  async unbookmark(idOrUrl: string): Promise<boolean> {
    const tweetId = extractTweetId(idOrUrl);
    const data = await this.http.graphql("DeleteBookmark", { tweet_id: tweetId });
    return obj(obj(data)?.data)?.tweet_bookmark_delete === "Done";
  }

  async pin(idOrUrl: string): Promise<boolean> {
    const tweetId = extractTweetId(idOrUrl);
    const data = await this.http.graphql("PinTweet", { tweet_id: tweetId });
    return "pin_tweet" in (obj(obj(data)?.data) ?? {});
  }

  async unpin(idOrUrl: string): Promise<boolean> {
    const tweetId = extractTweetId(idOrUrl);
    const data = await this.http.graphql("UnpinTweet", { tweet_id: tweetId });
    return "unpin_tweet" in (obj(obj(data)?.data) ?? {});
  }

  // ---- Scheduled Tweets ----

  async getScheduled(): Promise<ScheduledTweet[]> {
    const data = await this.http.graphql("FetchScheduledTweets", {
      ascending: true,
    });
    return parseScheduledTweets(data);
  }

  async createScheduled(opts: {
    text: string;
    executeAt: string | number;
    mediaIds?: string[];
  }): Promise<string | null> {
    if (!opts.text.trim()) {
      throw new XApiError("INVALID_INPUT", "Scheduled tweet text cannot be empty");
    }
    const execSec =
      typeof opts.executeAt === "number"
        ? opts.executeAt > 1e12
          ? Math.floor(opts.executeAt / 1000)
          : Math.floor(opts.executeAt)
        : Math.floor(Date.parse(opts.executeAt) / 1000);
    if (!Number.isFinite(execSec) || execSec <= Math.floor(Date.now() / 1000)) {
      throw new XApiError("INVALID_INPUT", "executeAt must be a valid future timestamp");
    }
    const data = await this.http.graphql("CreateScheduledTweet", {
      post_tweet_request: {
        auto_populate_reply_metadata: false,
        exclude_reply_user_ids: [],
        media_ids: opts.mediaIds ?? [],
        status: opts.text,
      },
      execute_at: execSec,
    });
    return str(obj(obj(obj(data)?.data)?.tweet)?.rest_id);
  }

  async editScheduled(opts: {
    scheduledTweetId: string;
    text: string;
    executeAt: string | number;
    mediaIds?: string[];
  }): Promise<string | null> {
    const execSec =
      typeof opts.executeAt === "number"
        ? opts.executeAt > 1e12
          ? Math.floor(opts.executeAt / 1000)
          : Math.floor(opts.executeAt)
        : Math.floor(Date.parse(opts.executeAt) / 1000);
    const data = await this.http.graphql("EditScheduledTweet", {
      scheduled_tweet_id: opts.scheduledTweetId.trim(),
      post_tweet_request: {
        auto_populate_reply_metadata: false,
        exclude_reply_user_ids: [],
        media_ids: opts.mediaIds ?? [],
        status: opts.text,
      },
      execute_at: execSec,
    });
    return str(obj(obj(obj(data)?.data)?.tweet)?.rest_id);
  }

  async deleteScheduled(scheduledTweetId: string): Promise<boolean> {
    const data = await this.http.graphql("DeleteScheduledTweet", {
      scheduled_tweet_id: scheduledTweetId.trim(),
    });
    return obj(obj(data)?.data)?.scheduledtweet_delete === "Done";
  }

  // ---- Reply Moderation ----

  async hideReply(idOrUrl: string): Promise<HideReplyResult> {
    const tweetId = extractTweetId(idOrUrl);
    await this.http.graphql("ModerateTweet", { tweetId });
    return { tweetId, hidden: true };
  }

  async unhideReply(idOrUrl: string): Promise<HideReplyResult> {
    const tweetId = extractTweetId(idOrUrl);
    await this.http.graphql("UnmoderateTweet", { tweetId });
    return { tweetId, hidden: false };
  }

  async getHiddenRepliesPage(idOrUrl: string, count = 20, cursor?: string): Promise<Page<XTweet>> {
    const tweetId = extractTweetId(idOrUrl);
    const data = await this.http.graphql("ModeratedTimeline", {
      rootTweetId: tweetId,
      count: Math.max(1, Math.min(100, count)),
      includePromotedContent: false,
      ...(cursor ? { cursor } : {}),
    });
    const instructions = extractInstructionsAt(data, [
      "data",
      "tweet",
      "result",
      "timeline_response",
      "timeline",
      "instructions",
    ]);
    const parsed = parseTimelineInstructions(instructions);
    return {
      items: parsed.tweets,
      nextCursor: parsed.nextCursor,
      prevCursor: parsed.prevCursor,
      hasMore: Boolean(parsed.nextCursor && parsed.tweets.length > 0),
    };
  }

  // ---- Polls (caps.x.com + CreateTweet) ----

  async createPoll(opts: PollCreateOptions): Promise<CreateTweetResult> {
    if (!opts.text.trim()) throw new XApiError("INVALID_INPUT", "Poll tweet text is required");
    if (opts.choices.length < 2 || opts.choices.length > 4) {
      throw new XApiError("INVALID_INPUT", "Polls require between 2 and 4 choices");
    }
    const durationMinutes = Math.max(5, Math.min(10080, opts.durationMinutes ?? 1440));
    const cardData: Record<string, string> = {
      "twitter:card": `poll${opts.choices.length}choice_text_only`,
      "twitter:api:api:endpoint": "1",
      "twitter:long:duration_minutes": String(durationMinutes),
    };
    opts.choices.forEach((choice, i) => {
      cardData[`twitter:string:choice${i + 1}_label`] = choice.slice(0, 25);
    });

    const cardRes = obj(
      await this.http.rest("POST", "/v2/cards/create.json", {
        host: "caps.x.com",
        rawPath: true,
        form: { card_data: JSON.stringify(cardData) },
      }),
    );
    const cardUri = str(cardRes?.card_uri);
    if (!cardUri) {
      throw new XApiError("PARSE_ERROR", "Poll card creation did not return card_uri");
    }

    const variables: Record<string, unknown> = {
      tweet_text: opts.text,
      card_uri: cardUri,
      dark_request: false,
      media: {
        media_entities: (opts.mediaIds ?? []).map((id) => ({ media_id: id, tagged_users: [] })),
        possibly_sensitive: false,
      },
      semantic_annotation_ids: [],
    };
    if (opts.replyToTweetId) {
      variables.reply = {
        in_reply_to_tweet_id: extractTweetId(opts.replyToTweetId),
        exclude_reply_user_ids: [],
      };
    }

    const data = await this.http.graphql("CreateTweet", variables, {
      referer: "https://x.com/compose/post",
    });
    const resultNode = obj(obj(obj(obj(data)?.data)?.create_tweet)?.tweet_results)?.result;
    const tweet = parseTweet(resultNode);
    const id = tweet?.id ?? str(obj(resultNode)?.rest_id);
    if (!id) throw new XApiError("PARSE_ERROR", "Failed to read created poll tweet ID");
    return { id, tweet };
  }

  async votePoll(opts: {
    tweetId: string;
    cardUri: string;
    choiceIndex: 1 | 2 | 3 | 4;
    choiceCount?: 2 | 3 | 4;
    cardName?: string;
  }): Promise<unknown> {
    const tweetId = extractTweetId(opts.tweetId);
    const responseCardName = opts.cardName ?? `poll${opts.choiceCount ?? 4}choice_text_only`;
    return this.http.rest("POST", "/v2/capi/passthrough/1", {
      host: "caps.x.com",
      rawPath: true,
      form: {
        "twitter:string:card_uri": opts.cardUri,
        "twitter:long:original_tweet_id": tweetId,
        "twitter:string:response_card_name": responseCardName,
        "twitter:string:cards_platform": "Web-12",
        "twitter:string:selected_choice": String(opts.choiceIndex),
      },
    });
  }
}
