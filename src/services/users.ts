import type { XHttpEngine } from "../core/http.ts";
import { XApiError } from "../core/errors.ts";
import {
  arr,
  extractInstructionsAt,
  obj,
  parseTimelineInstructions,
  parseUser,
  str,
} from "../core/parsers.ts";
import type { Page } from "../types/common.ts";
import type { XTweet } from "../types/tweet.ts";
import type { XUser } from "../types/user.ts";

const USER_ID_RE = /^\d{1,25}$/;
const SCREEN_NAME_RE = /^[A-Za-z0-9_]{1,15}$/;

export class UserService {
  constructor(private readonly http: XHttpEngine) {}

  private normalizeUserId(userId: string): string {
    const id = userId.trim();
    if (!USER_ID_RE.test(id)) {
      throw new XApiError("INVALID_INPUT", `Invalid numeric user ID: ${userId}`);
    }
    return id;
  }

  private normalizeScreenName(screenName: string): string {
    const handle = screenName.trim().replace(/^@/, "");
    if (!SCREEN_NAME_RE.test(handle)) {
      throw new XApiError("INVALID_INPUT", `Invalid X screen name: ${screenName}`);
    }
    return handle;
  }

  async getByScreenName(screenName: string): Promise<XUser | null> {
    const handle = this.normalizeScreenName(screenName);
    const data = await this.http.graphql(
      "UserByScreenName",
      { screen_name: handle, withSafetyModeUserFields: true },
      { referer: `https://x.com/${handle}` },
    );
    return parseUser(obj(obj(obj(data)?.data)?.user)?.result);
  }

  async getById(userId: string): Promise<XUser | null> {
    const id = this.normalizeUserId(userId);
    const data = await this.http.graphql("UserByRestId", {
      userId: id,
      withSafetyModeUserFields: true,
    });
    return parseUser(obj(obj(obj(data)?.data)?.user)?.result);
  }

  async getByIds(userIds: string[]): Promise<XUser[]> {
    const ids = userIds.map((id) => this.normalizeUserId(id));
    if (ids.length === 0) return [];
    const data = await this.http.graphql("UsersByRestIds", { userIds: ids });
    return arr(obj(obj(data)?.data)?.users)
      .map((u) => parseUser(obj(u)?.result))
      .filter((u): u is XUser => Boolean(u));
  }

  async getViewer(): Promise<XUser> {
    try {
      const data = await this.http.graphql("Viewer", { withCommunitiesMemberships: true });
      const user = parseUser(obj(obj(obj(obj(data)?.data)?.viewer)?.user_results)?.result);
      if (user) {
        this.http.setCachedUserId(undefined, user.id);
        return user;
      }
    } catch {
      // Fallback to v1.1 verify_credentials
    }
    const raw = await this.http.rest<Record<string, unknown>>(
      "GET",
      "/1.1/account/verify_credentials.json",
    );
    const user = parseUser(raw);
    if (!user) {
      throw new XApiError("PARSE_ERROR", "Unable to parse authenticated viewer profile");
    }
    this.http.setCachedUserId(undefined, user.id);
    return user;
  }

  async getMyUserId(): Promise<string> {
    const cached = this.http.getCachedUserId();
    if (cached) return cached;
    const viewer = await this.getViewer();
    return viewer.id;
  }

  private async fetchUserTimelinePage(
    op: "UserTweets" | "UserTweetsAndReplies" | "UserMedia" | "Likes" | "UserHighlightsTweets",
    userId: string,
    count = 20,
    cursor?: string,
  ): Promise<Page<XTweet>> {
    const id = this.normalizeUserId(userId);
    const data = await this.http.graphql(op, {
      userId: id,
      count: Math.max(1, Math.min(100, count)),
      includePromotedContent: false,
      withQuickPromoteEligibilityTweetFields: true,
      withVoice: true,
      withV2Timeline: true,
      ...(cursor ? { cursor } : {}),
    });
    const instructions = extractInstructionsAt(data, [
      "data",
      "user",
      "result",
      "timeline",
      "timeline",
      "instructions",
    ]);
    const instructionsV2 =
      instructions.length > 0
        ? instructions
        : extractInstructionsAt(data, [
            "data",
            "user",
            "result",
            "timeline_v2",
            "timeline",
            "instructions",
          ]);
    const parsed = parseTimelineInstructions(instructionsV2);
    return {
      items: parsed.tweets,
      nextCursor: parsed.nextCursor,
      prevCursor: parsed.prevCursor,
      hasMore: Boolean(parsed.nextCursor && parsed.tweets.length > 0),
    };
  }

  getTweetsPage(userId: string, count = 20, cursor?: string): Promise<Page<XTweet>> {
    return this.fetchUserTimelinePage("UserTweets", userId, count, cursor);
  }

  getTweetsAndRepliesPage(userId: string, count = 20, cursor?: string): Promise<Page<XTweet>> {
    return this.fetchUserTimelinePage("UserTweetsAndReplies", userId, count, cursor);
  }

  getMediaPage(userId: string, count = 20, cursor?: string): Promise<Page<XTweet>> {
    return this.fetchUserTimelinePage("UserMedia", userId, count, cursor);
  }

  getLikesPage(userId: string, count = 20, cursor?: string): Promise<Page<XTweet>> {
    return this.fetchUserTimelinePage("Likes", userId, count, cursor);
  }

  getHighlightsPage(userId: string, count = 20, cursor?: string): Promise<Page<XTweet>> {
    return this.fetchUserTimelinePage("UserHighlightsTweets", userId, count, cursor);
  }

  private async fetchRelationshipPage(
    op: "Followers" | "Following" | "BlueVerifiedFollowers" | "FollowersYouKnow",
    userId: string,
    count = 20,
    cursor?: string,
  ): Promise<Page<XUser>> {
    const id = this.normalizeUserId(userId);
    const data = await this.http.graphql(op, {
      userId: id,
      count: Math.max(1, Math.min(100, count)),
      includePromotedContent: false,
      ...(cursor ? { cursor } : {}),
    });
    const instructions = extractInstructionsAt(data, [
      "data",
      "user",
      "result",
      "timeline",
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

  getFollowersPage(userId: string, count = 20, cursor?: string): Promise<Page<XUser>> {
    return this.fetchRelationshipPage("Followers", userId, count, cursor);
  }

  getFollowingPage(userId: string, count = 20, cursor?: string): Promise<Page<XUser>> {
    return this.fetchRelationshipPage("Following", userId, count, cursor);
  }

  getBlueVerifiedFollowersPage(userId: string, count = 20, cursor?: string): Promise<Page<XUser>> {
    return this.fetchRelationshipPage("BlueVerifiedFollowers", userId, count, cursor);
  }

  getFollowersYouKnowPage(userId: string, count = 20, cursor?: string): Promise<Page<XUser>> {
    return this.fetchRelationshipPage("FollowersYouKnow", userId, count, cursor);
  }

  async follow(userId: string): Promise<boolean> {
    const id = this.normalizeUserId(userId);
    const res = await this.http.rest("POST", "/1.1/friendships/create.json", {
      form: { user_id: id, include_profile_interstitial_type: "1", skip_status: "1" },
    });
    return Boolean(str(obj(res)?.id_str));
  }

  async unfollow(userId: string): Promise<boolean> {
    const id = this.normalizeUserId(userId);
    const res = await this.http.rest("POST", "/1.1/friendships/destroy.json", {
      form: { user_id: id, skip_status: "1" },
    });
    return Boolean(str(obj(res)?.id_str));
  }

  async mute(userId: string): Promise<boolean> {
    const id = this.normalizeUserId(userId);
    const res = await this.http.rest("POST", "/1.1/mutes/users/create.json", {
      form: { user_id: id },
    });
    return Boolean(str(obj(res)?.id_str));
  }

  async unmute(userId: string): Promise<boolean> {
    const id = this.normalizeUserId(userId);
    const res = await this.http.rest("POST", "/1.1/mutes/users/destroy.json", {
      form: { user_id: id },
    });
    return Boolean(str(obj(res)?.id_str));
  }

  async block(userId: string): Promise<boolean> {
    const id = this.normalizeUserId(userId);
    const res = await this.http.rest("POST", "/1.1/blocks/create.json", {
      form: { user_id: id },
    });
    return Boolean(str(obj(res)?.id_str));
  }

  async unblock(userId: string): Promise<boolean> {
    const id = this.normalizeUserId(userId);
    const res = await this.http.rest("POST", "/1.1/blocks/destroy.json", {
      form: { user_id: id },
    });
    return Boolean(str(obj(res)?.id_str));
  }
}
