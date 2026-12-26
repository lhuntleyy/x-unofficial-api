import type { XHttpEngine } from "../core/http.ts";
import { XApiError } from "../core/errors.ts";
import {
  extractInstructionsAt,
  isWithinWindow,
  parseTimelineInstructions,
  parseTypeahead,
  withSearchWindow,
} from "../core/parsers.ts";
import type { TypeaheadResult } from "../types/account.ts";
import type { Page } from "../types/common.ts";
import type { SearchOptions, SearchPageOptions, XTweet } from "../types/tweet.ts";
import type { XUser } from "../types/user.ts";

export class SearchService {
  constructor(private readonly http: XHttpEngine) {}

  async searchPage(query: string, opts: SearchPageOptions = {}): Promise<Page<XTweet>> {
    const trimmed = query.trim();
    if (!trimmed) {
      throw new XApiError("INVALID_INPUT", "Search query cannot be empty");
    }
    const count = Math.max(1, Math.min(100, opts.count ?? 20));
    const product = opts.product ?? "Latest";
    const rawQuery = withSearchWindow(trimmed, opts.window);

    const data = await this.http.graphql(
      "SearchTimeline",
      {
        rawQuery,
        count,
        querySource: "typed_query",
        product,
        ...(opts.cursor ? { cursor: opts.cursor } : {}),
      },
      { referer: `https://x.com/search?q=${encodeURIComponent(trimmed)}` },
    );

    const instructions = extractInstructionsAt(data, [
      "data",
      "search_by_raw_query",
      "search_timeline",
      "timeline",
      "instructions",
    ]);
    const parsed = parseTimelineInstructions(instructions);
    const items = opts.window
      ? parsed.tweets.filter((t) => isWithinWindow(t.createdAt, opts.window))
      : parsed.tweets;

    return {
      items,
      nextCursor: parsed.nextCursor,
      prevCursor: parsed.prevCursor,
      hasMore: Boolean(parsed.nextCursor && parsed.tweets.length > 0),
    };
  }

  async searchUsersPage(query: string, count = 20, cursor?: string): Promise<Page<XUser>> {
    const trimmed = query.trim();
    if (!trimmed) {
      throw new XApiError("INVALID_INPUT", "Search query cannot be empty");
    }
    const data = await this.http.graphql(
      "SearchTimeline",
      {
        rawQuery: trimmed,
        count: Math.max(1, Math.min(100, count)),
        querySource: "typed_query",
        product: "People",
        ...(cursor ? { cursor } : {}),
      },
      { referer: `https://x.com/search?q=${encodeURIComponent(trimmed)}&f=user` },
    );
    const instructions = extractInstructionsAt(data, [
      "data",
      "search_by_raw_query",
      "search_timeline",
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

  async search(query: string, opts: SearchOptions = {}): Promise<Page<XTweet>> {
    const maxPages = Math.max(1, Math.min(25, opts.maxPages ?? 3));
    const maxItems = Math.max(1, opts.maxItems ?? maxPages * (opts.count ?? 20));
    const product = opts.product ?? "Latest";
    const sinceMs = opts.window?.since ? Date.parse(opts.window.since) : null;

    const seen = new Set<string>();
    const collected: XTweet[] = [];
    let cursor: string | null = opts.cursor ?? null;
    let prevCursor: string | null = null;
    let hasMore = false;

    for (let pageNo = 0; pageNo < maxPages && collected.length < maxItems; pageNo++) {
      const page = await this.searchPage(query, {
        product,
        count: opts.count,
        cursor: cursor ?? undefined,
        window: opts.window,
      });
      if (pageNo === 0) prevCursor = page.prevCursor;
      for (const item of page.items) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          collected.push(item);
        }
      }
      cursor = page.nextCursor;
      hasMore = page.hasMore;

      if (!page.hasMore || !cursor) break;

      if (product === "Latest" && sinceMs !== null && Number.isFinite(sinceMs)) {
        const pageTimes = page.items
          .map((t) => (t.createdAt ? Date.parse(t.createdAt) : NaN))
          .filter((ms) => Number.isFinite(ms));
        if (pageTimes.length > 0 && Math.min(...pageTimes) < sinceMs) {
          hasMore = false;
          break;
        }
      }
    }

    return {
      items: collected.slice(0, maxItems),
      nextCursor: hasMore ? cursor : null,
      prevCursor,
      hasMore,
    };
  }

  async *iterate(query: string, opts: SearchOptions = {}): AsyncGenerator<XTweet> {
    const maxPages = Math.max(1, Math.min(100, opts.maxPages ?? 10));
    const maxItems = opts.maxItems ?? Infinity;
    const seen = new Set<string>();
    let cursor: string | undefined = opts.cursor;
    let emitted = 0;

    for (let p = 0; p < maxPages && emitted < maxItems; p++) {
      const page = await this.searchPage(query, {
        product: opts.product,
        count: opts.count,
        cursor,
        window: opts.window,
      });
      for (const item of page.items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        emitted++;
        yield item;
        if (emitted >= maxItems) return;
      }
      if (!page.hasMore || !page.nextCursor) return;
      cursor = page.nextCursor;
    }
  }

  async typeahead(
    query: string,
    resultType: "events,users,topics,lists" | "users" | "topics" = "events,users,topics,lists",
  ): Promise<TypeaheadResult> {
    const trimmed = query.trim();
    if (!trimmed) throw new XApiError("INVALID_INPUT", "Typeahead query cannot be empty");
    const raw = await this.http.rest("GET", "/1.1/search/typeahead.json", {
      query: {
        q: trimmed,
        src: "search_box",
        result_type: resultType,
        include_ext_is_blue_verified: "1",
      },
    });
    return parseTypeahead(raw);
  }
}
