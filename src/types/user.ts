export interface XUser {
  id: string;
  handle: string;
  displayName: string;
  bio: string;
  location: string | null;
  url: string | null;
  avatarUrl: string | null;
  bannerUrl: string | null;
  followersCount: number;
  followingCount: number;
  tweetsCount: number;
  likesCount: number;
  listedCount: number;
  mediaCount: number;
  isBlueVerified: boolean;
  verifiedType: string | null;
  isProtected: boolean;
  createdAt: string | null;
  pinnedTweetIds: string[];
  following: boolean | null;
  followedBy: boolean | null;
  muting: boolean | null;
  blocking: boolean | null;
  raw?: Record<string, unknown>;
}
