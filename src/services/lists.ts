import type { XHttpEngine } from "../core/http.ts";
import { XApiError } from "../core/errors.ts";
import {
  arr,
  extractInstructionsAt,
  obj,
  parseList,
  parseTimelineInstructions,
} from "../core/parsers.ts";
import type { Page } from "../types/common.ts";
import type { XList } from "../types/social.ts";
import type { XTweet } from "../types/tweet.ts";
import type { XUser } from "../types/user.ts";

const ID_RE = /^\d{1,25}$/;

export class ListService {
  constructor(private readonly http: XHttpEngine) {}

  private assertId(value: string, label: string): string {
    const id = value.trim();
    if (!ID_RE.test(id)) {
      throw new XApiError("INVALID_INPUT", `Invalid numeric ${label}: ${value}`);
    }
    return id;
  }

  async getById(listId: string): Promise<XList | null> {
    const id = this.assertId(listId, "listId");
    const data = await this.http.graphql("ListByRestId", { listId: id });
    return parseList(obj(obj(data)?.data)?.list);
  }

  async getTweetsPage(listId: string, count = 20, cursor?: string): Promise<Page<XTweet>> {
    const id = this.assertId(listId, "listId");
    const data = await this.http.graphql("ListLatestTweetsTimeline", {
      listId: id,
      count: Math.max(1, Math.min(100, count)),
      ...(cursor ? { cursor } : {}),
    });
    const instructions = extractInstructionsAt(data, [
      "data",
      "list",
      "tweets_timeline",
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

  async getMembersPage(listId: string, count = 20, cursor?: string): Promise<Page<XUser>> {
    const id = this.assertId(listId, "listId");
    const data = await this.http.graphql("ListMembers", {
      listId: id,
      count: Math.max(1, Math.min(100, count)),
      ...(cursor ? { cursor } : {}),
    });
    const instructions = extractInstructionsAt(data, [
      "data",
      "list",
      "members_timeline",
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

  async getSubscribersPage(listId: string, count = 20, cursor?: string): Promise<Page<XUser>> {
    const id = this.assertId(listId, "listId");
    const data = await this.http.graphql("ListSubscribers", {
      listId: id,
      count: Math.max(1, Math.min(100, count)),
      ...(cursor ? { cursor } : {}),
    });
    const instructions = extractInstructionsAt(data, [
      "data",
      "list",
      "subscribers_timeline",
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

  async getMyListsPage(count = 100, cursor?: string): Promise<Page<XList>> {
    const data = await this.http.graphql("ListsManagementPageTimeline", {
      count: Math.max(1, Math.min(100, count)),
      ...(cursor ? { cursor } : {}),
    });
    const instructions = extractInstructionsAt(data, [
      "data",
      "viewer",
      "list_management_timeline",
      "timeline",
      "instructions",
    ]);
    const lists: XList[] = [];
    const seen = new Set<string>();
    let nextCursor: string | null = null;
    for (const ins of instructions) {
      for (const entryRaw of arr(obj(ins)?.entries)) {
        const entry = obj(entryRaw);
        const content = obj(entry?.content);
        if (typeof entry?.entryId === "string" && entry.entryId.startsWith("cursor-bottom")) {
          if (typeof content?.value === "string") nextCursor = content.value;
          continue;
        }
        const candidates = [
          obj(content?.itemContent)?.list,
          ...arr(content?.items).map((i) => obj(obj(obj(i)?.item)?.itemContent)?.list),
        ];
        for (const c of candidates) {
          const l = parseList(c);
          if (l && !seen.has(l.id)) {
            seen.add(l.id);
            lists.push(l);
          }
        }
      }
    }
    return {
      items: lists,
      nextCursor,
      prevCursor: null,
      hasMore: Boolean(nextCursor && lists.length > 0),
    };
  }

  async create(opts: {
    name: string;
    description?: string;
    isPrivate?: boolean;
  }): Promise<XList | null> {
    if (!opts.name.trim()) {
      throw new XApiError("INVALID_INPUT", "List name cannot be empty");
    }
    const data = await this.http.graphql("CreateList", {
      name: opts.name.trim(),
      description: opts.description ?? "",
      isPrivate: Boolean(opts.isPrivate),
    });
    return parseList(obj(obj(data)?.data)?.list);
  }

  async delete(listId: string): Promise<boolean> {
    const id = this.assertId(listId, "listId");
    const data = await this.http.graphql("DeleteList", { listId: id });
    return obj(obj(data)?.data)?.list_delete === "Done";
  }

  async addMember(listId: string, userId: string): Promise<XList | null> {
    const lid = this.assertId(listId, "listId");
    const uid = this.assertId(userId, "userId");
    const data = await this.http.graphql("ListAddMember", { listId: lid, userId: uid });
    return parseList(obj(obj(data)?.data)?.list);
  }

  async removeMember(listId: string, userId: string): Promise<XList | null> {
    const lid = this.assertId(listId, "listId");
    const uid = this.assertId(userId, "userId");
    const data = await this.http.graphql("ListRemoveMember", { listId: lid, userId: uid });
    return parseList(obj(obj(data)?.data)?.list);
  }

  async getBySlug(screenName: string, slug: string): Promise<XList | null> {
    const data = await this.http.graphql("ListBySlug", {
      screenName: screenName.trim().replace(/^@/, ""),
      slug: slug.trim(),
    });
    return parseList(obj(obj(obj(obj(data)?.data)?.user_by_screen_name)?.list));
  }

  async getOwnedListsPage(userId: string, count = 100, cursor?: string): Promise<Page<XList>> {
    const uid = this.assertId(userId, "userId");
    const data = await this.http.graphql("ListOwnerships", {
      userId: uid,
      count: Math.max(1, Math.min(100, count)),
      ...(cursor ? { cursor } : {}),
    });
    return this.extractListsFromTimeline(
      extractInstructionsAt(data, ["data", "user", "result", "timeline", "timeline", "instructions"]),
    );
  }

  async getMembershipsPage(userId: string, count = 100, cursor?: string): Promise<Page<XList>> {
    const uid = this.assertId(userId, "userId");
    const data = await this.http.graphql("ListMemberships", {
      userId: uid,
      count: Math.max(1, Math.min(100, count)),
      ...(cursor ? { cursor } : {}),
    });
    return this.extractListsFromTimeline(
      extractInstructionsAt(data, ["data", "user", "result", "timeline", "timeline", "instructions"]),
    );
  }

  private extractListsFromTimeline(instructions: unknown[]): Page<XList> {
    const lists: XList[] = [];
    const seen = new Set<string>();
    let nextCursor: string | null = null;
    for (const ins of instructions) {
      for (const entryRaw of arr(obj(ins)?.entries)) {
        const entry = obj(entryRaw);
        const content = obj(entry?.content);
        if (typeof entry?.entryId === "string" && entry.entryId.startsWith("cursor-bottom")) {
          if (typeof content?.value === "string") nextCursor = content.value;
          continue;
        }
        const candidates = [
          obj(content?.itemContent)?.list,
          ...arr(content?.items).map((i) => obj(obj(obj(i)?.item)?.itemContent)?.list),
        ];
        for (const c of candidates) {
          const l = parseList(c);
          if (l && !seen.has(l.id)) {
            seen.add(l.id);
            lists.push(l);
          }
        }
      }
    }
    return {
      items: lists,
      nextCursor,
      prevCursor: null,
      hasMore: Boolean(nextCursor && lists.length > 0),
    };
  }

  async mute(listId: string): Promise<boolean> {
    const id = this.assertId(listId, "listId");
    await this.http.graphql("MuteList", { listId: id });
    return true;
  }

  async editBanner(listId: string, mediaId: string): Promise<XList | null> {
    const lid = this.assertId(listId, "listId");
    const mid = this.assertId(mediaId, "mediaId");
    const data = await this.http.graphql("EditListBanner", { listId: lid, mediaId: mid });
    return parseList(obj(obj(data)?.data)?.list);
  }

  async deleteBanner(listId: string): Promise<XList | null> {
    const lid = this.assertId(listId, "listId");
    const data = await this.http.graphql("DeleteListBanner", { listId: lid });
    return parseList(obj(obj(data)?.data)?.list);
  }
}
