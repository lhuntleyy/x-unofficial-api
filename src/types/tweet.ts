import type { TimeWindow } from "./common.ts";
import type { XUser } from "./user.ts";

export interface XMediaVariant {
  bitrate: number | null;
  contentType: string;
  url: string;
}

export interface XMedia {
  id: string | null;
  type: "image" | "video" | "gif";
  url: string;
  thumbnailUrl: string | null;
  altText: string | null;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  variants: XMediaVariant[];
}

export interface XTweetMetrics {
  likes: number;
  replies: number;
  retweets: number;
  quotes: number;
  bookmarks: number;
  views: number | null;
}

export interface XTweetUrlEntity {
  url: string;
  expandedUrl: string;
  displayUrl: string;
}

export interface XTweetCardPollChoice {
  label: string;
  count: number;
}

export interface XTweetCard {
  title: string | null;
  description: string | null;
  url: string | null;
  imageUrl: string | null;
  pollChoices?: XTweetCardPollChoice[];
}

export interface XTweet {
  id: string;
  url: string;
  text: string;
  isNoteTweet: boolean;
  contentType: "post" | "reply" | "repost" | "quote";
  lang: string | null;
  createdAt: string | null;
  conversationId: string | null;
  inReplyToTweetId: string | null;
  inReplyToUserId: string | null;
  inReplyToScreenName: string | null;
  possiblySensitive: boolean;
  source: string | null;
  author: XUser;
  metrics: XTweetMetrics;
  hashtags: string[];
  cashtags: string[];
  mentions: string[];
  urls: XTweetUrlEntity[];
  media: XMedia[];
  placeName: string | null;
  card: XTweetCard | null;
  quotedTweet: XTweet | null;
  retweetedTweet: XTweet | null;
  isFavorited: boolean;
  isRetweeted: boolean;
  isBookmarked: boolean;
}

export interface XThread {
  root: XTweet | null;
  parents: XTweet[];
  replies: XTweet[];
  nextCursor: string | null;
}

export type XSearchProduct = "Top" | "Latest" | "People" | "Photos" | "Videos";

export interface SearchPageOptions {
  product?: XSearchProduct;
  count?: number;
  cursor?: string;
  window?: TimeWindow;
}

export interface SearchOptions extends SearchPageOptions {
  maxPages?: number;
  maxItems?: number;
}

export type ReplyControl = "ByInvitation" | "Community" | "Verified" | "Subscribers";

export interface CreateTweetOptions {
  text: string;
  replyToTweetId?: string;
  excludeReplyUserIds?: string[];
  quoteTweetUrl?: string;
  mediaIds?: string[];
  possiblySensitive?: boolean;
  replyControl?: ReplyControl;
  batchCompose?: "BatchFirst" | "BatchSubsequent";
  noteTweet?: boolean;
}

export interface CreateTweetResult {
  id: string;
  tweet: XTweet | null;
}
