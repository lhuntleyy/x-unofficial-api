import type {
  AccountSettings,
  BookmarkFolder,
  EmailPhoneInfo,
  GeoPlace,
  MutedKeyword,
  ScheduledTweet,
  TrendLocation,
  TwoFactorSettings,
  TypeaheadResult,
} from "../types/account.ts";
import type { TimeWindow } from "../types/common.ts";
import type {
  XAudioSpace,
  XCommunity,
  XDMConversation,
  XDMInbox,
  XDMMessage,
  XExploreTab,
  XList,
  XNotification,
  XTrend,
} from "../types/social.ts";
import type {
  XMedia,
  XMediaVariant,
  XThread,
  XTweet,
  XTweetCard,
  XTweetCardPollChoice,
  XTweetUrlEntity,
} from "../types/tweet.ts";
import type { XUser } from "../types/user.ts";
import { XApiError } from "./errors.ts";

export type JsonObject = Record<string, unknown>;

export const obj = (v: unknown): JsonObject | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as JsonObject) : null;

export const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

export const strOrEmpty = (v: unknown): string => (typeof v === "string" ? v : "");

export const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
};

export const count = (v: unknown): number => {
  const n = num(v);
  return n !== null && n >= 0 ? Math.trunc(n) : 0;
};

export const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);

export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Convert X date strings ("Sat Oct 04 03:11:00 +0000 2026") to ISO UTC string. */
export function xDateToIso(value: unknown): string | null {
  const s = str(value);
  if (!s) return null;
  const ts = Date.parse(s);
  return Number.isFinite(ts) ? new Date(ts).toISOString() : null;
}

/**
 * Extract numeric tweet ID from either a raw ID or an x.com / twitter.com status URL.
 */
export function extractTweetId(idOrUrl: string): string {
  const trimmed = idOrUrl.trim();
  if (/^\d{1,25}$/.test(trimmed)) return trimmed;
  const m = trimmed.match(/(?:x\.com|twitter\.com)\/(?:[^/\s]+\/status|i\/web\/status)\/(\d{1,25})/i);
  if (m?.[1]) return m[1];
  throw new XApiError("INVALID_INPUT", `Invalid tweet ID or URL: ${trimmed}`);
}

/**
 * Append `since_time:` / `until_time:` operators with explicit parentheses around the query
 * because X search gives `OR` higher precedence than implicit `AND` (space).
 */
export function withSearchWindow(query: string, window?: TimeWindow): string {
  const trimmed = query.trim();
  if (!window?.since && !window?.until) return trimmed;
  const parts = [`(${trimmed})`];
  if (window.since) {
    const ts = Date.parse(window.since);
    if (Number.isFinite(ts)) parts.push(`since_time:${Math.floor(ts / 1000)}`);
  }
  if (window.until) {
    const ts = Date.parse(window.until);
    if (Number.isFinite(ts)) parts.push(`until_time:${Math.floor(ts / 1000)}`);
  }
  return parts.join(" ");
}

export function isWithinWindow(isoDate: string | null, window?: TimeWindow): boolean {
  if (!window?.since && !window?.until) return true;
  if (!isoDate) return true;
  const ts = Date.parse(isoDate);
  if (!Number.isFinite(ts)) return true;
  if (window.since) {
    const sinceMs = Date.parse(window.since);
    if (Number.isFinite(sinceMs) && ts < sinceMs) return false;
  }
  if (window.until) {
    const untilMs = Date.parse(window.until);
    if (Number.isFinite(untilMs) && ts >= untilMs) return false;
  }
  return true;
}

export function parseUser(raw: unknown): XUser | null {
  const r = obj(raw);
  if (!r || r.__typename === "UserUnavailable") return null;

  const core = obj(r.core);
  const legacy = obj(r.legacy);
  const id = str(r.rest_id) ?? str(legacy?.id_str) ?? str(r.id_str);
  const handle = str(core?.screen_name) ?? str(legacy?.screen_name) ?? str(r.screen_name);
  if (!id || !handle) return null;

  const verification = obj(r.verification);
  const rel = obj(r.relationship_perspectives);
  const avatar = obj(r.avatar);
  const loc = obj(r.location);
  const privacy = obj(r.privacy);

  const rawAvatar = str(avatar?.image_url) ?? str(legacy?.profile_image_url_https) ?? str(r.profile_image_url_https);
  const avatarUrl = rawAvatar ? rawAvatar.replace("_normal.", "_400x400.") : null;

  const pinnedTweetIds = arr(legacy?.pinned_tweet_ids_str)
    .map((x) => str(x))
    .filter((x): x is string => Boolean(x));

  const profileUrl =
    str(obj(arr(obj(obj(legacy?.entities)?.url)?.urls)[0])?.expanded_url) ??
    str(legacy?.url) ??
    str(r.url);

  return {
    id,
    handle,
    displayName: str(core?.name) ?? str(legacy?.name) ?? str(r.name) ?? handle,
    bio: strOrEmpty(legacy?.description ?? r.description),
    location: str(loc?.location) ?? str(legacy?.location) ?? str(r.location),
    url: profileUrl,
    avatarUrl,
    bannerUrl: str(legacy?.profile_banner_url) ?? str(r.profile_banner_url),
    followersCount: count(legacy?.followers_count ?? r.followers_count),
    followingCount: count(legacy?.friends_count ?? r.friends_count),
    tweetsCount: count(legacy?.statuses_count ?? r.statuses_count),
    likesCount: count(legacy?.favourites_count ?? r.favourites_count),
    listedCount: count(legacy?.listed_count ?? r.listed_count),
    mediaCount: count(legacy?.media_count ?? r.media_count),
    isBlueVerified: bool(r.is_blue_verified) ?? false,
    verifiedType: str(verification?.verified_type) ?? str(legacy?.verified_type),
    isProtected: bool(privacy?.protected) ?? bool(legacy?.protected) ?? bool(r.protected) ?? false,
    createdAt: xDateToIso(core?.created_at) ?? xDateToIso(legacy?.created_at) ?? xDateToIso(r.created_at),
    pinnedTweetIds,
    following: bool(rel?.following) ?? bool(legacy?.following) ?? bool(r.following),
    followedBy: bool(rel?.followed_by) ?? bool(legacy?.followed_by),
    muting: bool(rel?.muting) ?? bool(legacy?.muting),
    blocking: bool(rel?.blocking) ?? bool(legacy?.blocking),
  };
}

function parseMediaItem(m: JsonObject): XMedia | null {
  const rawType = str(m.type);
  const type: "image" | "video" | "gif" =
    rawType === "video" ? "video" : rawType === "animated_gif" ? "gif" : "image";
  const thumb = str(m.media_url_https) ?? str(m.media_url);
  const videoInfo = obj(m.video_info);
  const variants: XMediaVariant[] = arr(videoInfo?.variants)
    .map((v) => obj(v))
    .filter((v): v is JsonObject => Boolean(v))
    .map((v) => ({
      bitrate: num(v.bitrate),
      contentType: strOrEmpty(v.content_type),
      url: strOrEmpty(v.url),
    }))
    .filter((v) => v.url.startsWith("https://"))
    .sort((a, b) => (b.bitrate ?? -1) - (a.bitrate ?? -1));

  const bestUrl = type === "image" ? thumb ?? "" : variants[0]?.url ?? thumb ?? "";
  if (!bestUrl.startsWith("https://")) return null;

  const origInfo = obj(m.original_info);
  return {
    id: str(m.id_str),
    type,
    url: bestUrl,
    thumbnailUrl: thumb,
    altText: str(m.ext_alt_text),
    width: num(origInfo?.width),
    height: num(origInfo?.height),
    durationMs: num(videoInfo?.duration_millis),
    variants,
  };
}

function parseCard(cardRaw: unknown): XTweetCard | null {
  const card = obj(cardRaw);
  const cardLegacy = obj(card?.legacy);
  if (!cardLegacy) return null;

  const bindings = new Map<string, JsonObject>();
  for (const item of arr(cardLegacy.binding_values)) {
    const it = obj(item);
    const key = str(it?.key);
    const val = obj(it?.value);
    if (key && val) bindings.set(key, val);
  }
  const bStr = (k: string) => str(bindings.get(k)?.string_value);
  const bImg = (k: string) => str(obj(bindings.get(k)?.image_value)?.url);

  const pollChoices: XTweetCardPollChoice[] = [];
  for (let i = 1; i <= 4; i++) {
    const label = bStr(`choice${i}_label`);
    if (label) {
      pollChoices.push({ label, count: count(bStr(`choice${i}_count`)) });
    }
  }

  const title = bStr("title");
  const description = bStr("description");
  const url = bStr("card_url") ?? str(cardLegacy.url);
  const imageUrl =
    bImg("thumbnail_image_large") ??
    bImg("photo_image_full_size_large") ??
    bImg("summary_photo_image_large") ??
    bImg("thumbnail_image");

  if (!title && !description && !url && pollChoices.length === 0) return null;
  return {
    title,
    description,
    url,
    imageUrl,
    ...(pollChoices.length > 0 ? { pollChoices } : {}),
  };
}

export function parseTweet(raw: unknown, depth = 0): XTweet | null {
  let r = obj(raw);
  if (!r) return null;
  if (r.__typename === "TweetWithVisibilityResults") r = obj(r.tweet);
  if (!r || r.__typename === "TweetTombstone" || r.__typename === "TweetUnavailable") return null;

  const legacy = obj(r.legacy);
  const userRes = obj(obj(obj(r.core)?.user_results)?.result);
  const author = parseUser(userRes);
  const id = str(legacy?.id_str) ?? str(r.rest_id);
  if (!legacy || !id || !author) return null;

  const noteText = str(obj(obj(obj(r.note_tweet)?.note_tweet_results)?.result)?.text);
  const text = noteText ?? strOrEmpty(legacy.full_text);

  const retweetedRaw = obj(obj(legacy.retweeted_status_result)?.result);
  const quotedRaw = obj(obj(r.quoted_status_result)?.result);
  const replyToId = str(legacy.in_reply_to_status_id_str);
  const quotedId = str(legacy.quoted_status_id_str);

  const contentType: XTweet["contentType"] = retweetedRaw
    ? "repost"
    : legacy.is_quote_status === true && (quotedId || quotedRaw)
      ? "quote"
      : replyToId
        ? "reply"
        : "post";

  const entities = obj(legacy.entities);
  const noteEntities = obj(obj(obj(obj(r.note_tweet)?.note_tweet_results)?.result)?.entity_set);

  const hashtags = arr(noteEntities?.hashtags ?? entities?.hashtags)
    .map((h) => str(obj(h)?.text)?.toLowerCase())
    .filter((h): h is string => Boolean(h));

  const cashtags = arr(noteEntities?.symbols ?? entities?.symbols)
    .map((s) => str(obj(s)?.text)?.toUpperCase())
    .filter((s): s is string => Boolean(s));

  const mentions = arr(noteEntities?.user_mentions ?? entities?.user_mentions)
    .map((u) => str(obj(u)?.screen_name))
    .filter((u): u is string => Boolean(u));

  const urls: XTweetUrlEntity[] = arr(noteEntities?.urls ?? entities?.urls)
    .map((u) => obj(u))
    .filter((u): u is JsonObject => Boolean(u))
    .map((u) => ({
      url: strOrEmpty(u.url),
      expandedUrl: strOrEmpty(u.expanded_url ?? u.url),
      displayUrl: strOrEmpty(u.display_url ?? u.expanded_url ?? u.url),
    }))
    .filter((u) => Boolean(u.url));

  const mediaRaw = arr(obj(legacy.extended_entities)?.media ?? entities?.media);
  const media = mediaRaw
    .map((m) => obj(m))
    .filter((m): m is JsonObject => Boolean(m))
    .map(parseMediaItem)
    .filter((m): m is XMedia => Boolean(m));

  const rawSource = str(r.source) ?? str(legacy.source);
  const source = rawSource ? rawSource.replace(/<[^>]+>/g, "").trim() || null : null;

  return {
    id,
    url: `https://x.com/${author.handle}/status/${id}`,
    text,
    isNoteTweet: Boolean(noteText),
    contentType,
    lang: str(legacy.lang),
    createdAt: xDateToIso(legacy.created_at),
    conversationId: str(legacy.conversation_id_str),
    inReplyToTweetId: replyToId,
    inReplyToUserId: str(legacy.in_reply_to_user_id_str),
    inReplyToScreenName: str(legacy.in_reply_to_screen_name),
    possiblySensitive: bool(legacy.possibly_sensitive) ?? false,
    source,
    author,
    metrics: {
      likes: count(legacy.favorite_count),
      replies: count(legacy.reply_count),
      retweets: count(legacy.retweet_count),
      quotes: count(legacy.quote_count),
      bookmarks: count(legacy.bookmark_count),
      views: num(obj(r.views)?.count),
    },
    hashtags,
    cashtags,
    mentions,
    urls,
    media,
    placeName: str(obj(legacy.place)?.full_name),
    card: parseCard(r.card),
    quotedTweet: depth < 2 && quotedRaw ? parseTweet(quotedRaw, depth + 1) : null,
    retweetedTweet: depth < 2 && retweetedRaw ? parseTweet(retweetedRaw, depth + 1) : null,
    isFavorited: bool(legacy.favorited) ?? false,
    isRetweeted: bool(legacy.retweeted) ?? false,
    isBookmarked: bool(legacy.bookmarked) ?? false,
  };
}

export interface ParsedTimeline {
  tweets: XTweet[];
  users: XUser[];
  trends: XTrend[];
  nextCursor: string | null;
  prevCursor: string | null;
}

function parseTrendContent(itemContent: JsonObject, rankHint: number | null): XTrend | null {
  const trendMeta = obj(itemContent.trend_metadata);
  const name = str(itemContent.name);
  if (!name) return null;
  const urlObj = obj(itemContent.trend_url);
  const rawUrl = str(urlObj?.url);
  const queryMatch = rawUrl?.match(/[?&]q=([^&]+)/)?.[1];
  const query = queryMatch ? decodeURIComponent(queryMatch) : name;
  return {
    name,
    domainContext: str(trendMeta?.domain_context) ?? str(itemContent.description),
    metaDescription: str(trendMeta?.meta_description),
    rank: num(itemContent.rank) ?? rankHint,
    query,
    url: rawUrl,
  };
}

function processItemContent(
  itemContent: JsonObject,
  out: ParsedTimeline,
  seenTweets: Set<string>,
  seenUsers: Set<string>,
  trendRank: { value: number },
): void {
  const tweetRes = obj(itemContent.tweet_results)?.result;
  if (tweetRes) {
    const parsed = parseTweet(tweetRes);
    if (parsed && !seenTweets.has(parsed.id)) {
      seenTweets.add(parsed.id);
      out.tweets.push(parsed);
    }
    return;
  }

  const userRes = obj(itemContent.user_results)?.result;
  if (userRes) {
    const parsed = parseUser(userRes);
    if (parsed && !seenUsers.has(parsed.id)) {
      seenUsers.add(parsed.id);
      out.users.push(parsed);
    }
    return;
  }

  if (itemContent.__typename === "TimelineTrend" || itemContent.itemType === "TimelineTrend") {
    const trend = parseTrendContent(itemContent, trendRank.value);
    if (trend) {
      trendRank.value++;
      out.trends.push(trend);
    }
    return;
  }

  if (itemContent.cursorType === "Bottom" || itemContent.cursorType === "ShowMoreThreads") {
    const c = str(itemContent.value);
    if (c) out.nextCursor = c;
  } else if (itemContent.cursorType === "Top") {
    const c = str(itemContent.value);
    if (c) out.prevCursor = c;
  }
}

export function parseTimelineInstructions(instructions: unknown): ParsedTimeline {
  const out: ParsedTimeline = {
    tweets: [],
    users: [],
    trends: [],
    nextCursor: null,
    prevCursor: null,
  };
  const seenTweets = new Set<string>();
  const seenUsers = new Set<string>();
  const trendRank = { value: 1 };

  for (const insRaw of arr(instructions)) {
    const ins = obj(insRaw);
    if (!ins) continue;

    const entries: unknown[] = [...arr(ins.entries)];
    if (obj(ins.entry)) entries.push(ins.entry);

    // Handle TimelineAddToModule
    for (const modItem of arr(ins.moduleItems)) {
      const itemContent = obj(obj(obj(modItem)?.item)?.itemContent);
      if (itemContent) processItemContent(itemContent, out, seenTweets, seenUsers, trendRank);
    }

    for (const entryRaw of entries) {
      const entry = obj(entryRaw);
      if (!entry) continue;
      const entryId = strOrEmpty(entry.entryId);
      const content = obj(entry.content);
      if (!content) continue;

      if (entryId.startsWith("cursor-bottom")) {
        const val = str(content.value) ?? str(obj(content.itemContent)?.value);
        if (val) out.nextCursor = val;
        continue;
      }
      if (entryId.startsWith("cursor-top")) {
        const val = str(content.value) ?? str(obj(content.itemContent)?.value);
        if (val) out.prevCursor = val;
        continue;
      }

      const itemContent = obj(content.itemContent);
      if (itemContent) {
        processItemContent(itemContent, out, seenTweets, seenUsers, trendRank);
        continue;
      }

      // Handle TimelineTimelineModule (conversations, replies, trends)
      for (const modItem of arr(content.items)) {
        const inner = obj(obj(obj(modItem)?.item)?.itemContent);
        if (inner) processItemContent(inner, out, seenTweets, seenUsers, trendRank);
      }
    }
  }

  return out;
}

export function extractInstructionsAt(data: unknown, path: readonly string[]): unknown[] {
  let cursor: unknown = data;
  for (const key of path) {
    cursor = obj(cursor)?.[key];
  }
  return arr(cursor);
}

export function parseThreadFromDetail(data: unknown, rootId: string): XThread {
  const instructions = extractInstructionsAt(data, [
    "data",
    "threaded_conversation_with_injections_v2",
    "instructions",
  ]);
  const parsed = parseTimelineInstructions(instructions);
  const rootIdx = parsed.tweets.findIndex((t) => t.id === rootId);
  if (rootIdx === -1) {
    return {
      root: null,
      parents: [],
      replies: parsed.tweets,
      nextCursor: parsed.nextCursor,
    };
  }
  return {
    root: parsed.tweets[rootIdx] ?? null,
    parents: parsed.tweets.slice(0, rootIdx),
    replies: parsed.tweets.slice(rootIdx + 1),
    nextCursor: parsed.nextCursor,
  };
}

export function parseExploreTabs(data: unknown): XExploreTab[] {
  const timelines = arr(obj(obj(obj(obj(data)?.data)?.explore_page)?.body)?.timelines);
  const out: XExploreTab[] = [];
  for (const tRaw of timelines) {
    const t = obj(tRaw);
    if (!t) continue;
    const id = str(t.id);
    const label = str(t.label_text) ?? str(t.name) ?? id;
    if (id && label) {
      out.push({
        id,
        label,
        timelineId: str(obj(t.timeline)?.id) ?? id,
      });
    }
  }
  return out;
}

export function parseList(raw: unknown): XList | null {
  const r = obj(raw);
  if (!r) return null;
  const id = str(r.id_str) ?? str(r.rest_id) ?? str(r.id);
  const name = str(r.name);
  if (!id || !name) return null;
  const ownerRes = obj(obj(r.user_results)?.result);
  const banner = obj(r.custom_banner_media)?.media_info ?? obj(r.default_banner_media)?.media_info;
  return {
    id,
    name,
    description: strOrEmpty(r.description),
    memberCount: count(r.member_count),
    subscriberCount: count(r.subscriber_count),
    mode: r.mode === "Private" ? "Private" : "Public",
    isFollowing: bool(r.following),
    isMember: bool(r.is_member),
    createdAt: typeof r.created_at === "number" ? new Date(r.created_at).toISOString() : xDateToIso(r.created_at),
    bannerUrl: str(obj(banner)?.original_img_url),
    owner: ownerRes ? parseUser(ownerRes) : null,
  };
}

export function parseCommunity(raw: unknown): XCommunity | null {
  const r = obj(raw);
  if (!r) return null;
  const id = str(r.id_str) ?? str(r.rest_id) ?? str(r.id);
  const name = str(r.name);
  if (!id || !name) return null;
  const banner = obj(obj(r.custom_banner_media ?? r.default_banner_media)?.media_info);
  const rules = arr(r.rules)
    .map((ru) => str(obj(ru)?.name))
    .filter((ru): ru is string => Boolean(ru));
  return {
    id,
    name,
    description: strOrEmpty(r.description),
    memberCount: count(r.member_count),
    moderatorCount: count(r.moderator_count),
    isMember: bool(r.is_member),
    joinPolicy: str(r.join_policy),
    createdAt: typeof r.created_at === "number" ? new Date(r.created_at).toISOString() : xDateToIso(r.created_at),
    bannerUrl: str(banner?.original_img_url),
    rules,
  };
}

export function parseAudioSpace(raw: unknown): XAudioSpace | null {
  const space = obj(obj(obj(raw)?.data)?.audioSpace);
  const meta = obj(space?.metadata);
  if (!meta) return null;
  const id = str(meta.rest_id) ?? str(meta.id);
  if (!id) return null;
  const participants = obj(space?.participants);
  const toUsers = (list: unknown): XUser[] =>
    arr(list)
      .map((p) => parseUser(obj(obj(p)?.user_results)?.result))
      .filter((u): u is XUser => Boolean(u));
  const isoMs = (v: unknown): string | null => {
    const n = num(v);
    return n !== null ? new Date(n).toISOString() : null;
  };
  return {
    id,
    title: strOrEmpty(meta.title),
    state: strOrEmpty(meta.state),
    mediaKey: str(meta.media_key),
    createdAt: isoMs(meta.created_at),
    startedAt: isoMs(meta.started_at),
    endedAt: isoMs(meta.ended_at),
    scheduledStart: isoMs(meta.scheduled_start),
    totalLiveListeners: num(meta.total_live_listeners),
    totalReplayWatched: num(meta.total_replay_watched),
    isRecording: bool(meta.is_space_available_for_replay) ?? false,
    hosts: toUsers(participants?.admins),
    speakers: toUsers(participants?.speakers),
  };
}

export function parseNotificationsV2(raw: unknown): XNotification[] {
  const root = obj(raw);
  const globalObjects = obj(root?.globalObjects);
  const notifMap = obj(globalObjects?.notifications) ?? {};
  const tweetMap = obj(globalObjects?.tweets) ?? {};
  const userMap = obj(globalObjects?.users) ?? {};
  const instructions = arr(obj(root?.timeline)?.instructions);

  const usersById = new Map<string, XUser>();
  for (const [uid, uRaw] of Object.entries(userMap)) {
    const u = parseUser(uRaw);
    if (u) usersById.set(uid, u);
  }

  const out: XNotification[] = [];
  for (const insRaw of instructions) {
    for (const entryRaw of arr(obj(insRaw)?.entries)) {
      const content = obj(obj(obj(entryRaw)?.content)?.item)?.content;
      const notifRef = obj(obj(content)?.notification);
      const nid = str(notifRef?.id);
      if (!nid) continue;
      const n = obj(notifMap[nid]);
      if (!n) continue;
      const msg = obj(n.message);
      const fromUsers = arr(obj(n.template)?.aggregateUserActionsV1 && obj(obj(n.template)?.aggregateUserActionsV1)?.fromUsers)
        .map((f) => str(obj(obj(f)?.user)?.id))
        .filter((x): x is string => Boolean(x));
      const targetTweets = arr(obj(obj(n.template)?.aggregateUserActionsV1)?.targetObjects)
        .map((t) => str(obj(obj(t)?.tweet)?.id))
        .filter((x): x is string => Boolean(x));
      const tweets: XTweet[] = [];
      for (const tid of targetTweets) {
        const tw = obj(tweetMap[tid]);
        const twUser = tw ? usersById.get(strOrEmpty(tw.user_id_str)) : undefined;
        if (tw && twUser) {
          tweets.push({
            id: tid,
            url: `https://x.com/${twUser.handle}/status/${tid}`,
            text: strOrEmpty(tw.full_text ?? tw.text),
            isNoteTweet: false,
            contentType: str(tw.in_reply_to_status_id_str) ? "reply" : "post",
            lang: str(tw.lang),
            createdAt: xDateToIso(tw.created_at),
            conversationId: str(tw.conversation_id_str),
            inReplyToTweetId: str(tw.in_reply_to_status_id_str),
            inReplyToUserId: str(tw.in_reply_to_user_id_str),
            inReplyToScreenName: str(tw.in_reply_to_screen_name),
            possiblySensitive: bool(tw.possibly_sensitive) ?? false,
            source: null,
            author: twUser,
            metrics: {
              likes: count(tw.favorite_count),
              replies: count(tw.reply_count),
              retweets: count(tw.retweet_count),
              quotes: count(tw.quote_count),
              bookmarks: count(tw.bookmark_count),
              views: null,
            },
            hashtags: [],
            cashtags: [],
            mentions: [],
            urls: [],
            media: [],
            placeName: null,
            card: null,
            quotedTweet: null,
            retweetedTweet: null,
            isFavorited: bool(tw.favorited) ?? false,
            isRetweeted: bool(tw.retweeted) ?? false,
            isBookmarked: bool(tw.bookmarked) ?? false,
          });
        }
      }
      out.push({
        id: nid,
        timestampMs: str(n.timestampMs),
        message: strOrEmpty(msg?.text),
        icon: str(obj(n.icon)?.id),
        tweetIds: targetTweets,
        userIds: fromUsers,
        url: str(obj(notifRef?.url)?.url),
        tweets,
        users: fromUsers.map((uid) => usersById.get(uid)).filter((u): u is XUser => Boolean(u)),
      });
    }
  }
  return out;
}

export function parseDMInbox(raw: unknown): XDMInbox {
  const root = obj(raw);
  const state = obj(root?.inbox_initial_state) ?? obj(root?.conversation_timeline) ?? root ?? {};
  const usersObj = obj(state.users) ?? {};
  const convObj = obj(state.conversations) ?? {};
  const entries = arr(state.entries);

  const users: Record<string, XUser> = {};
  for (const [id, uRaw] of Object.entries(usersObj)) {
    const u = parseUser(uRaw);
    if (u) users[id] = u;
  }

  const msgsByConvo = new Map<string, XDMMessage[]>();
  for (const eRaw of entries) {
    const msg = obj(obj(eRaw)?.message);
    if (!msg) continue;
    const id = str(msg.id);
    const convId = str(msg.conversation_id);
    const data = obj(msg.message_data);
    if (!id || !convId || !data) continue;
    const att = obj(data.attachment);
    const photoUrl = str(obj(att?.photo)?.media_url_https);
    const videoUrl = str(obj(att?.video)?.media_url_https);
    const dm: XDMMessage = {
      id,
      conversationId: convId,
      senderId: strOrEmpty(data.sender_id),
      text: strOrEmpty(data.text),
      time: strOrEmpty(msg.time),
      attachmentUrls: [photoUrl, videoUrl].filter((u): u is string => Boolean(u)),
    };
    const bucket = msgsByConvo.get(convId) ?? [];
    bucket.push(dm);
    msgsByConvo.set(convId, bucket);
  }

  const conversations: XDMConversation[] = [];
  for (const [convId, cRaw] of Object.entries(convObj)) {
    const c = obj(cRaw);
    if (!c) continue;
    const participantIds = arr(c.participants)
      .map((p) => str(obj(p)?.user_id))
      .filter((x): x is string => Boolean(x));
    conversations.push({
      conversationId: convId,
      type: c.type === "GROUP_DM" ? "GROUP_DM" : "ONE_TO_ONE",
      name: str(c.name),
      participantIds,
      lastMessageId: str(c.last_read_event_id),
      lastActivityTime: str(c.sort_timestamp),
      messages: msgsByConvo.get(convId) ?? [],
    });
  }

  // If called on conversation_timeline without conversations map, emit single entry
  if (conversations.length === 0 && msgsByConvo.size > 0) {
    for (const [convId, messages] of msgsByConvo.entries()) {
      conversations.push({
        conversationId: convId,
        type: convId.includes("-") ? "ONE_TO_ONE" : "GROUP_DM",
        name: null,
        participantIds: [],
        lastMessageId: messages[0]?.id ?? null,
        lastActivityTime: messages[0]?.time ?? null,
        messages,
      });
    }
  }

  const inboxTimelines = obj(state.inbox_timelines);
  const trusted = obj(inboxTimelines?.trusted);
  return {
    conversations,
    users,
    cursor: str(trusted?.min_entry_id) ?? str(state.min_entry_id),
  };
}

export function parseScheduledTweets(raw: unknown): ScheduledTweet[] {
  const list = arr(obj(obj(raw)?.data)?.viewer && obj(obj(obj(raw)?.data)?.viewer)?.scheduled_tweet_list);
  const out: ScheduledTweet[] = [];
  for (const itemRaw of list) {
    const item = obj(itemRaw);
    if (!item) continue;
    const id = str(item.rest_id) ?? str(item.id);
    if (!id) continue;
    const sched = obj(item.scheduling_info);
    const req = obj(item.tweet_create_request);
    const execSec = num(sched?.execute_at);
    const mediaIds = arr(req?.media_ids)
      .map((m) => str(m))
      .filter((m): m is string => Boolean(m));
    out.push({
      id,
      executeAt: execSec !== null ? new Date(execSec * 1000).toISOString() : null,
      state: strOrEmpty(sched?.state) || "Scheduled",
      text: strOrEmpty(req?.status),
      mediaIds,
    });
  }
  return out;
}

export function parseBookmarkFolders(raw: unknown): BookmarkFolder[] {
  const items = arr(
    obj(obj(obj(obj(raw)?.data)?.viewer)?.user_results)?.result &&
      obj(obj(obj(obj(obj(raw)?.data)?.viewer)?.user_results)?.result)?.bookmark_collections_slice &&
      obj(obj(obj(obj(obj(obj(raw)?.data)?.viewer)?.user_results)?.result)?.bookmark_collections_slice)?.items,
  );
  const directItems = items.length > 0 ? items : arr(obj(obj(raw)?.data)?.bookmark_collections_slice && obj(obj(obj(raw)?.data)?.bookmark_collections_slice)?.items);
  const out: BookmarkFolder[] = [];
  for (const iRaw of directItems) {
    const i = obj(iRaw);
    const id = str(i?.id);
    const name = str(i?.name);
    if (id && name) out.push({ id, name });
  }
  return out;
}

export function parseAccountSettings(raw: unknown): AccountSettings {
  const r = obj(raw) ?? {};
  const tz = obj(r.time_zone);
  return {
    screenName: str(r.screen_name),
    language: str(r.language),
    protected: bool(r.protected) ?? false,
    discoverableByEmail: bool(r.discoverable_by_email) ?? false,
    discoverableByMobilePhone: bool(r.discoverable_by_mobile_phone) ?? false,
    displaySensitiveMedia: bool(r.display_sensitive_media) ?? false,
    allowDmsFrom: str(r.allow_dms_from),
    countryCode: str(r.country_code),
    timeZone: str(tz?.name) ?? str(r.time_zone),
    raw: r,
  };
}

export function parseEmailPhoneInfo(raw: unknown): EmailPhoneInfo {
  const r = obj(raw) ?? {};
  const emails = arr(r.emails)
    .map((eRaw) => obj(eRaw))
    .filter((e): e is JsonObject => Boolean(e && str(e.email)))
    .map((e) => ({
      email: strOrEmpty(e.email),
      verified: bool(e.email_verified) ?? false,
    }));
  const phones = arr(r.phone_numbers)
    .map((pRaw) => obj(pRaw))
    .filter((p): p is JsonObject => Boolean(p && str(p.phone_number)))
    .map((p) => ({
      phoneNumber: strOrEmpty(p.phone_number),
      verified: bool(p.phone_number_verified) ?? bool(p.verified) ?? true,
    }));
  return { emails, phones, raw: r };
}

export function parseTwoFactorSettings(raw: unknown): TwoFactorSettings {
  const r = obj(raw) ?? {};
  const methods = arr(r.methods)
    .map((mRaw) => obj(mRaw))
    .filter((m): m is JsonObject => Boolean(m))
    .map((m) => ({
      id: str(m.id) ?? String(num(m.id) ?? ""),
      type: strOrEmpty(m.twoFactorType),
      displayName: str(m.externalDisplayName),
      createdAtMs: num(m.createdAtMs),
    }))
    .filter((m) => Boolean(m.id));
  return {
    enabled: bool(r.twoFactorAuthEnabled) ?? methods.length > 0,
    methods,
    raw: r,
  };
}

export function parseMutedKeywords(raw: unknown): MutedKeyword[] {
  const r = obj(raw);
  const list = arr(r?.muted_keywords);
  const out: MutedKeyword[] = [];
  for (const kRaw of list) {
    const k = obj(kRaw);
    const id = str(k?.id);
    const keyword = str(k?.keyword);
    if (!id || !keyword) continue;
    const validFromNum = num(k?.valid_from);
    const validUntilNum = num(k?.valid_until);
    out.push({
      id,
      keyword,
      muteSurfaces: arr(k?.mute_surfaces).filter((x): x is string => typeof x === "string"),
      muteOptions: arr(k?.mute_options).filter((x): x is string => typeof x === "string"),
      validFrom: validFromNum !== null ? new Date(validFromNum).toISOString() : null,
      validUntil: validUntilNum !== null ? new Date(validUntilNum).toISOString() : null,
    });
  }
  return out;
}

export function parseTypeahead(raw: unknown): TypeaheadResult {
  const r = obj(raw) ?? {};
  const users = arr(r.users)
    .map((u) => parseUser(u))
    .filter((u): u is XUser => Boolean(u));
  const topics = arr(r.topics)
    .map((tRaw) => obj(tRaw))
    .filter((t): t is JsonObject => Boolean(t && str(t.topic)))
    .map((t) => ({
      topic: strOrEmpty(t.topic),
      context: str(obj(t.result_context)?.display_string),
    }));
  return { users, topics, raw: r };
}

export function parseTrendLocations(raw: unknown): TrendLocation[] {
  const out: TrendLocation[] = [];
  for (const locRaw of arr(raw)) {
    const l = obj(locRaw);
    const name = str(l?.name);
    const woeid = num(l?.woeid);
    if (!name || woeid === null) continue;
    out.push({
      name,
      woeid,
      country: strOrEmpty(l?.country),
      countryCode: str(l?.countryCode),
      placeType: str(obj(l?.placeType)?.name),
    });
  }
  return out;
}

export function parseGeoPlaces(raw: unknown): GeoPlace[] {
  const list = arr(obj(obj(raw)?.result)?.places);
  const out: GeoPlace[] = [];
  for (const pRaw of list) {
    const p = obj(pRaw);
    const id = str(p?.id);
    const fullName = str(p?.full_name);
    if (!id || !fullName) continue;
    out.push({
      id,
      name: strOrEmpty(p?.name) || fullName,
      fullName,
      country: strOrEmpty(p?.country),
      countryCode: str(p?.country_code),
      placeType: str(p?.place_type),
    });
  }
  return out;
}
