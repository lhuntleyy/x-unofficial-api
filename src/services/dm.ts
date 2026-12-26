import type { XHttpEngine } from "../core/http.ts";
import { XApiError } from "../core/errors.ts";
import { parseDMInbox } from "../core/parsers.ts";
import type { XDMInbox } from "../types/social.ts";
import type { UserService } from "./users.ts";

export class DMService {
  constructor(
    private readonly http: XHttpEngine,
    private readonly users: UserService,
  ) {}

  async getInbox(): Promise<XDMInbox> {
    const raw = await this.http.rest("GET", "/1.1/dm/inbox_initial_state.json", {
      query: {
        include_profile_interstitial_type: "1",
        include_ext_alt_text: "true",
        dm_users: "false",
        include_groups: "true",
        include_inbox_timelines: "true",
        supports_reactions: "true",
      },
      referer: "https://x.com/messages",
    });
    return parseDMInbox(raw);
  }

  async getConversation(conversationId: string, maxId?: string): Promise<XDMInbox> {
    const id = conversationId.trim();
    if (!/^[0-9-]+$/.test(id)) {
      throw new XApiError("INVALID_INPUT", `Invalid DM conversationId: ${conversationId}`);
    }
    const raw = await this.http.rest("GET", `/1.1/dm/conversation/${id}.json`, {
      query: {
        include_profile_interstitial_type: "1",
        include_ext_alt_text: "true",
        dm_users: "false",
        ...(maxId ? { max_id: maxId } : {}),
      },
      referer: `https://x.com/messages/${id}`,
    });
    return parseDMInbox(raw);
  }

  async send(opts: {
    recipientId?: string;
    conversationId?: string;
    text: string;
    mediaId?: string;
  }): Promise<unknown> {
    if (!opts.text.trim() && !opts.mediaId) {
      throw new XApiError("INVALID_INPUT", "DM text or mediaId is required");
    }
    let conversationId = opts.conversationId?.trim();
    if (!conversationId) {
      const recipientId = opts.recipientId?.trim();
      if (!recipientId || !/^\d{1,25}$/.test(recipientId)) {
        throw new XApiError(
          "INVALID_INPUT",
          "Either conversationId or numeric recipientId is required to send a DM",
        );
      }
      const myId = await this.users.getMyUserId();
      conversationId = [myId, recipientId].sort().join("-");
    }

    const payload: Record<string, unknown> = {
      conversation_id: conversationId,
      recipient_ids: false,
      text: opts.text,
      cards_platform: "Web-12",
      include_cards: 1,
      include_quote_count: true,
      dm_users: false,
    };
    if (opts.mediaId) {
      payload.media_id = opts.mediaId;
    }

    return this.http.rest("POST", "/1.1/dm/new2.json", {
      json: payload,
      referer: `https://x.com/messages/${conversationId}`,
    });
  }

  async search(query: string, cursor?: string): Promise<unknown> {
    if (!query.trim()) throw new XApiError("INVALID_INPUT", "DM search query cannot be empty");
    return this.http.rest("POST", "/1.1/dm/search/query.json", {
      json: {
        query: query.trim(),
        include_groups: true,
        include_inbox_timelines: true,
        ...(cursor ? { cursor } : {}),
      },
      referer: "https://x.com/messages",
    });
  }

  async markRead(conversationId: string, lastReadEventId: string): Promise<boolean> {
    await this.http.rest("POST", "/1.1/dm/update_last_seen_event_id.json", {
      form: {
        last_seen_event_id: lastReadEventId.trim(),
        trusted_last_seen_event_id: lastReadEventId.trim(),
      },
      referer: `https://x.com/messages/${conversationId}`,
    });
    return true;
  }

  async editMessage(messageId: string, conversationId: string, text: string): Promise<unknown> {
    if (!text.trim()) throw new XApiError("INVALID_INPUT", "Updated message text cannot be empty");
    return this.http.rest("POST", "/1.1/dm/edit.json", {
      json: {
        dm_id: messageId.trim(),
        conversation_id: conversationId.trim(),
        text,
      },
    });
  }

  async deleteConversation(conversationId: string): Promise<boolean> {
    if (!/^[0-9-]+$/.test(conversationId.trim())) {
      throw new XApiError("INVALID_INPUT", `Invalid DM conversationId: ${conversationId}`);
    }
    await this.http.rest("POST", "/1.1/dm/conversation/bulk_delete.json", {
      json: { conversation_ids: [conversationId.trim()] },
    });
    return true;
  }

  async getPermissions(recipientIds: string[]): Promise<unknown> {
    const cleaned = recipientIds.map((x) => x.trim()).filter((x) => /^\d{1,25}$/.test(x));
    if (cleaned.length === 0) {
      throw new XApiError("INVALID_INPUT", "Provide at least one numeric recipientId");
    }
    return this.http.rest("GET", "/1.1/dm/permissions.json", {
      query: { recipient_ids: cleaned.join(","), dm_users: "true" },
    });
  }
}
