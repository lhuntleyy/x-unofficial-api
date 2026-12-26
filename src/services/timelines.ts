import type { XHttpEngine } from "../core/http.ts";
import { XApiError } from "../core/errors.ts";
import {
  extractInstructionsAt,
  obj,
  parseBookmarkFolders,
  parseTimelineInstructions,
  str,
} from "../core/parsers.ts";
import type { BookmarkFolder } from "../types/account.ts";
import type { Page } from "../types/common.ts";
import type { XTweet } from "../types/tweet.ts";

export class TimelineService {
  constructor(private readonly http: XHttpEngine) {}

  async getHomePage(count = 20, cursor?: string): Promise<Page<XTweet>> {
    const data = await this.http.graphql("HomeTimeline", {
      count: Math.max(1, Math.min(100, count)),
      includePromotedContent: false,
      latestControlAvailable: true,
      requestContext: "launch",
      withCommunity: true,
      ...(cursor ? { cursor } : {}),
    });
    const instructions = extractInstructionsAt(data, ["data", "home", "home_timeline_urt", "instructions"]);
    const parsed = parseTimelineInstructions(instructions);
    return {
      items: parsed.tweets,
      nextCursor: parsed.nextCursor,
      prevCursor: parsed.prevCursor,
      hasMore: Boolean(parsed.nextCursor && parsed.tweets.length > 0),
    };
  }

  async getHomeLatestPage(count = 20, cursor?: string): Promise<Page<XTweet>> {
    const data = await this.http.graphql("HomeLatestTimeline", {
      count: Math.max(1, Math.min(100, count)),
      includePromotedContent: false,
      latestControlAvailable: true,
      requestContext: "launch",
      ...(cursor ? { cursor } : {}),
    });
    const instructions = extractInstructionsAt(data, ["data", "home", "home_timeline_urt", "instructions"]);
    const parsed = parseTimelineInstructions(instructions);
    return {
      items: parsed.tweets,
      nextCursor: parsed.nextCursor,
      prevCursor: parsed.prevCursor,
      hasMore: Boolean(parsed.nextCursor && parsed.tweets.length > 0),
    };
  }

  async getBookmarksPage(count = 20, cursor?: string): Promise<Page<XTweet>> {
    const data = await this.http.graphql("Bookmarks", {
      count: Math.max(1, Math.min(100, count)),
      includePromotedContent: false,
      ...(cursor ? { cursor } : {}),
    });
    const instructions = extractInstructionsAt(data, [
      "data",
      "bookmark_timeline_v2",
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

  async searchBookmarksPage(query: string, count = 20, cursor?: string): Promise<Page<XTweet>> {
    const trimmed = query.trim();
    if (!trimmed) {
      throw new XApiError("INVALID_INPUT", "Bookmark search query cannot be empty");
    }
    const data = await this.http.graphql("BookmarkSearchTimeline", {
      rawQuery: trimmed,
      count: Math.max(1, Math.min(100, count)),
      ...(cursor ? { cursor } : {}),
    });
    const instructions = extractInstructionsAt(data, [
      "data",
      "search_by_raw_query",
      "bookmarks_search_timeline",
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

  // ---- Bookmark Folders ----

  async getBookmarkFolders(): Promise<BookmarkFolder[]> {
    const data = await this.http.graphql("BookmarkFoldersSlice", {});
    return parseBookmarkFolders(data);
  }

  async getBookmarkFolderTweetsPage(folderId: string, count = 20, cursor?: string): Promise<Page<XTweet>> {
    const id = folderId.trim();
    if (!/^\d{1,25}$/.test(id)) {
      throw new XApiError("INVALID_INPUT", `Invalid bookmark folder ID: ${folderId}`);
    }
    const data = await this.http.graphql("BookmarkFolderTimeline", {
      bookmark_collection_id: id,
      count: Math.max(1, Math.min(100, count)),
      includePromotedContent: false,
      ...(cursor ? { cursor } : {}),
    });
    const instructions = extractInstructionsAt(data, [
      "data",
      "bookmark_collection_timeline",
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

  async createBookmarkFolder(name: string): Promise<BookmarkFolder | null> {
    if (!name.trim()) throw new XApiError("INVALID_INPUT", "Folder name cannot be empty");
    const data = await this.http.graphql("createBookmarkFolder", { name: name.trim() });
    const node = obj(obj(data)?.data)?.bookmark_collection_create;
    const id = str(obj(node)?.id);
    const createdName = str(obj(node)?.name) ?? name.trim();
    return id ? { id, name: createdName } : null;
  }

  async editBookmarkFolder(folderId: string, name: string): Promise<BookmarkFolder | null> {
    if (!/^\d{1,25}$/.test(folderId.trim())) throw new XApiError("INVALID_INPUT", "Invalid folderId");
    const data = await this.http.graphql("EditBookmarkFolder", {
      bookmark_collection_id: folderId.trim(),
      name: name.trim(),
    });
    const node = obj(obj(data)?.data)?.bookmark_collection_update;
    const id = str(obj(node)?.id) ?? folderId.trim();
    return { id, name: str(obj(node)?.name) ?? name.trim() };
  }

  async deleteBookmarkFolder(folderId: string): Promise<boolean> {
    if (!/^\d{1,25}$/.test(folderId.trim())) throw new XApiError("INVALID_INPUT", "Invalid folderId");
    await this.http.graphql("DeleteBookmarkFolder", { bookmark_collection_id: folderId.trim() });
    return true;
  }

  async addTweetToBookmarkFolder(folderId: string, tweetId: string): Promise<boolean> {
    if (!/^\d{1,25}$/.test(folderId.trim()) || !/^\d{1,25}$/.test(tweetId.trim())) {
      throw new XApiError("INVALID_INPUT", "Invalid folderId or tweetId");
    }
    await this.http.graphql("bookmarkTweetToFolder", {
      bookmark_collection_id: folderId.trim(),
      tweet_id: tweetId.trim(),
    });
    return true;
  }

  async removeTweetFromBookmarkFolder(folderId: string, tweetId: string): Promise<boolean> {
    if (!/^\d{1,25}$/.test(folderId.trim()) || !/^\d{1,25}$/.test(tweetId.trim())) {
      throw new XApiError("INVALID_INPUT", "Invalid folderId or tweetId");
    }
    await this.http.graphql("RemoveTweetFromBookmarkFolder", {
      bookmark_collection_id: folderId.trim(),
      tweet_id: tweetId.trim(),
    });
    return true;
  }
}
