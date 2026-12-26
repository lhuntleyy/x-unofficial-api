import type { XHttpEngine } from "../core/http.ts";
import { XApiError } from "../core/errors.ts";
import {
  extractInstructionsAt,
  obj,
  parseAudioSpace,
  parseCommunity,
  parseExploreTabs,
  parseGeoPlaces,
  parseNotificationsV2,
  parseTimelineInstructions,
  parseTrendLocations,
} from "../core/parsers.ts";
import type { GeoPlace, TrendLocation } from "../types/account.ts";
import type { Page } from "../types/common.ts";
import type {
  XAudioSpace,
  XCommunity,
  XExploreResult,
  XNotification,
  XTrend,
} from "../types/social.ts";
import type { XTweet } from "../types/tweet.ts";

export class DiscoveryService {
  constructor(private readonly http: XHttpEngine) {}

  async getExplore(): Promise<XExploreResult> {
    const data = await this.http.graphql("ExplorePage", {
      include_page_configuration: true,
    });
    const tabs = parseExploreTabs(data);
    const instructions = extractInstructionsAt(data, [
      "data",
      "explore_page",
      "body",
      "initialTimeline",
      "timeline",
      "timeline",
      "instructions",
    ]);
    const parsed = parseTimelineInstructions(instructions);
    return {
      tabs,
      trends: parsed.trends,
      tweets: parsed.tweets,
      nextCursor: parsed.nextCursor,
    };
  }

  async getTrends(): Promise<XTrend[]> {
    try {
      const sidebar = await this.http.graphql("ExploreSidebar", {});
      const instructions = extractInstructionsAt(sidebar, [
        "data",
        "explore_sidebar",
        "timeline",
        "instructions",
      ]);
      const parsed = parseTimelineInstructions(instructions);
      if (parsed.trends.length > 0) return parsed.trends;
    } catch {
      // Fallback to ExplorePage
    }
    const explore = await this.getExplore();
    return explore.trends;
  }

  async getGenericTimeline(timelineId: string, count = 20, cursor?: string): Promise<Page<XTweet>> {
    if (!timelineId.trim()) {
      throw new XApiError("INVALID_INPUT", "timelineId cannot be empty");
    }
    const data = await this.http.graphql("GenericTimelineById", {
      timelineId: timelineId.trim(),
      count: Math.max(1, Math.min(100, count)),
      withQuickPromoteEligibilityTweetFields: true,
      ...(cursor ? { cursor } : {}),
    });
    const instructions = extractInstructionsAt(data, ["data", "timeline", "timeline", "instructions"]);
    const parsed = parseTimelineInstructions(instructions);
    return {
      items: parsed.tweets,
      nextCursor: parsed.nextCursor,
      prevCursor: parsed.prevCursor,
      hasMore: Boolean(parsed.nextCursor && parsed.tweets.length > 0),
    };
  }

  async getNotifications(
    opts: { tab?: "all" | "mentions" | "verified" | "graphql"; count?: number; cursor?: string } = {},
  ): Promise<{ notifications: XNotification[]; raw: unknown; nextCursor: string | null }> {
    const tab = opts.tab ?? "all";
    const count = Math.max(1, Math.min(100, opts.count ?? 20));

    if (tab === "graphql") {
      const data = await this.http.graphql("NotificationsTimeline", {
        timeline_type: "All",
        count,
        ...(opts.cursor ? { cursor: opts.cursor } : {}),
      });
      const instructions = extractInstructionsAt(data, [
        "data",
        "viewer_v2",
        "user_results",
        "result",
        "notification_timeline",
        "timeline",
        "instructions",
      ]);
      const parsed = parseTimelineInstructions(instructions);
      return {
        notifications: parsed.tweets.map((t) => ({
          id: t.id,
          timestampMs: t.createdAt ? String(Date.parse(t.createdAt)) : null,
          message: t.text,
          icon: null,
          tweetIds: [t.id],
          userIds: [t.author.id],
          url: t.url,
          tweets: [t],
          users: [t.author],
        })),
        raw: data,
        nextCursor: parsed.nextCursor,
      };
    }

    const endpoint =
      tab === "mentions"
        ? "/2/notifications/mentions.json"
        : tab === "verified"
          ? "/2/notifications/verified.json"
          : "/2/notifications/all.json";
    const raw = await this.http.rest("GET", endpoint, {
      query: {
        count: String(count),
        include_profile_interstitial_type: "1",
        ...(opts.cursor ? { cursor: opts.cursor } : {}),
      },
    });
    return {
      notifications: parseNotificationsV2(raw),
      raw,
      nextCursor: null,
    };
  }

  async getCommunity(communityId: string): Promise<XCommunity | null> {
    const id = communityId.trim();
    if (!/^\d{1,25}$/.test(id)) {
      throw new XApiError("INVALID_INPUT", `Invalid communityId: ${communityId}`);
    }
    const data = await this.http.graphql("CommunityQuery", { communityId: id });
    return parseCommunity(obj(obj(obj(data)?.data)?.communityResults)?.result);
  }

  async getCommunityTweetsPage(
    communityId: string,
    count = 20,
    cursor?: string,
  ): Promise<Page<XTweet>> {
    const id = communityId.trim();
    if (!/^\d{1,25}$/.test(id)) {
      throw new XApiError("INVALID_INPUT", `Invalid communityId: ${communityId}`);
    }
    const data = await this.http.graphql("CommunityTweetsTimeline", {
      communityId: id,
      count: Math.max(1, Math.min(100, count)),
      rankingMode: "Recency",
      withCommunity: true,
      ...(cursor ? { cursor } : {}),
    });
    const instructions = extractInstructionsAt(data, [
      "data",
      "communityResults",
      "result",
      "ranked_community_timeline",
      "timeline",
      "instructions",
    ]);
    const instructionsFallback =
      instructions.length > 0
        ? instructions
        : extractInstructionsAt(data, [
            "data",
            "communityResults",
            "result",
            "community_timeline",
            "timeline",
            "instructions",
          ]);
    const parsed = parseTimelineInstructions(instructionsFallback);
    return {
      items: parsed.tweets,
      nextCursor: parsed.nextCursor,
      prevCursor: parsed.prevCursor,
      hasMore: Boolean(parsed.nextCursor && parsed.tweets.length > 0),
    };
  }

  async getAudioSpace(spaceId: string): Promise<XAudioSpace | null> {
    const id = spaceId.trim();
    if (!/^[A-Za-z0-9]{8,24}$/.test(id)) {
      throw new XApiError("INVALID_INPUT", `Invalid AudioSpace ID: ${spaceId}`);
    }
    const data = await this.http.graphql("AudioSpaceById", {
      id,
      isMetatagsQuery: false,
      withReplays: true,
      withListeners: true,
    });
    return parseAudioSpace(data);
  }

  async getAvailableTrendLocations(): Promise<TrendLocation[]> {
    const raw = await this.http.rest("GET", "/1.1/trends/available.json");
    return parseTrendLocations(raw);
  }

  async searchPlaces(query: string): Promise<GeoPlace[]> {
    if (!query.trim()) throw new XApiError("INVALID_INPUT", "Place query cannot be empty");
    const raw = await this.http.rest("GET", "/1.1/geo/places.json", {
      query: { query: query.trim() },
    });
    return parseGeoPlaces(raw);
  }
}
