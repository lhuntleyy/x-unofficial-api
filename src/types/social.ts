import type { XTweet } from "./tweet.ts";
import type { XUser } from "./user.ts";

export interface XList {
  id: string;
  name: string;
  description: string;
  memberCount: number;
  subscriberCount: number;
  mode: "Public" | "Private";
  isFollowing: boolean | null;
  isMember: boolean | null;
  createdAt: string | null;
  bannerUrl: string | null;
  owner: XUser | null;
}

export interface XTrend {
  name: string;
  domainContext: string | null;
  metaDescription: string | null;
  rank: number | null;
  query: string | null;
  url: string | null;
}

export interface XExploreTab {
  id: string;
  label: string;
  timelineId: string | null;
}

export interface XExploreResult {
  tabs: XExploreTab[];
  trends: XTrend[];
  tweets: XTweet[];
  nextCursor: string | null;
}

export interface XNotification {
  id: string;
  timestampMs: string | null;
  message: string;
  icon: string | null;
  tweetIds: string[];
  userIds: string[];
  url: string | null;
  tweets: XTweet[];
  users: XUser[];
}

export interface XCommunity {
  id: string;
  name: string;
  description: string;
  memberCount: number;
  moderatorCount: number;
  isMember: boolean | null;
  joinPolicy: string | null;
  createdAt: string | null;
  bannerUrl: string | null;
  rules: string[];
}

export interface XAudioSpace {
  id: string;
  title: string;
  state: string;
  mediaKey: string | null;
  createdAt: string | null;
  startedAt: string | null;
  endedAt: string | null;
  scheduledStart: string | null;
  totalLiveListeners: number | null;
  totalReplayWatched: number | null;
  isRecording: boolean;
  hosts: XUser[];
  speakers: XUser[];
}

export interface XDMMessage {
  id: string;
  conversationId: string;
  senderId: string;
  text: string;
  time: string;
  attachmentUrls: string[];
}

export interface XDMConversation {
  conversationId: string;
  type: "ONE_TO_ONE" | "GROUP_DM";
  name: string | null;
  participantIds: string[];
  lastMessageId: string | null;
  lastActivityTime: string | null;
  messages: XDMMessage[];
}

export interface XDMInbox {
  conversations: XDMConversation[];
  users: Record<string, XUser>;
  cursor: string | null;
}

export type UploadMediaCategory =
  | "tweet_image"
  | "tweet_gif"
  | "tweet_video"
  | "amplify_video"
  | "dm_image"
  | "dm_gif"
  | "dm_video";

export interface UploadMediaOptions {
  mimeType: string;
  category?: UploadMediaCategory;
  altText?: string;
  chunkSizeBytes?: number;
  maxPollAttempts?: number;
  pollIntervalMs?: number;
}

export interface XUploadedMedia {
  mediaId: string;
  mediaKey: string | null;
  size: number;
  expiresAfterSecs: number | null;
  mimeType: string;
  processingState: "succeeded" | "none";
}
