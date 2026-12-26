import type { XTweet } from "./tweet.ts";
import type { XUser } from "./user.ts";

export interface OnboardingSubtask {
  subtask_id: string;
  [key: string]: unknown;
}

export interface OnboardingTaskResponse {
  flow_token: string;
  status?: string;
  subtasks: OnboardingSubtask[];
}

export type OnboardingChallengeType =
  | "alternate_identifier"
  | "totp"
  | "verification_code"
  | "email_input"
  | "phone_input"
  | "password_input"
  | "generic_input"
  | "captcha"
  | "unknown";

export interface OnboardingStepResult {
  status: "completed" | "challenge_required" | "captcha_required";
  sessionId: string;
  flowToken: string;
  subtaskId: string | null;
  challengeType?: OnboardingChallengeType;
  prompt?: string | null;
  subtasks: OnboardingSubtask[];
}

export interface LoginChallengeContext {
  sessionId: string;
  subtaskId: string;
  challengeType: OnboardingChallengeType;
  prompt: string | null;
  subtask: OnboardingSubtask;
}

export interface LoginOptions {
  username: string;
  password: string;
  totpSecret?: string;
  emailOrPhone?: string;
  label?: string;
  proxy?: string;
  autoRegisterAccount?: boolean;
  onChallenge?: (ctx: LoginChallengeContext) => Promise<string | null>;
}

export interface ContinueLoginOptions {
  sessionId: string;
  input: string;
  link?: string;
  autoRegisterAccount?: boolean;
  label?: string;
}

export type LoginResult =
  | {
      status: "completed";
      authToken: string;
      ct0: string;
      user: XUser | null;
      registeredLabel: string | null;
    }
  | {
      status: "challenge_required";
      sessionId: string;
      subtaskId: string;
      challengeType: OnboardingChallengeType;
      prompt: string | null;
    }
  | {
      status: "captcha_required";
      sessionId: string;
      subtaskId: string;
      message: string;
    };

export interface BirthdateOptions {
  day: number;
  month: number;
  year: number;
  visibility?: "self" | "mutualfollow" | "followers" | "following" | "public";
  yearVisibility?: "self" | "mutualfollow" | "followers" | "following" | "public";
}

export interface UpdateProfileOptions {
  name?: string;
  description?: string;
  location?: string;
  url?: string;
  birthdate?: BirthdateOptions;
}

export interface UpdateSettingsOptions {
  screen_name?: string;
  lang?: string;
  protected?: boolean;
  discoverable_by_email?: boolean;
  discoverable_by_mobile_phone?: boolean;
  allow_dms_from?: "all" | "following" | "verified";
  allow_dm_groups_from?: "all" | "following";
  display_sensitive_media?: boolean;
  universal_quality_filtering?: "enabled" | "disabled";
  country_code?: string;
  time_zone?: string;
  nsfw_user?: boolean;
  nsfw_admin?: boolean;
}

export interface AccountSettings {
  screenName: string | null;
  language: string | null;
  protected: boolean;
  discoverableByEmail: boolean;
  discoverableByMobilePhone: boolean;
  displaySensitiveMedia: boolean;
  allowDmsFrom: string | null;
  countryCode: string | null;
  timeZone: string | null;
  raw: Record<string, unknown>;
}

export interface EmailEntry {
  email: string;
  verified: boolean;
}

export interface PhoneEntry {
  phoneNumber: string;
  verified: boolean;
}

export interface EmailPhoneInfo {
  emails: EmailEntry[];
  phones: PhoneEntry[];
  raw: Record<string, unknown>;
}

export interface TwoFactorMethod {
  id: string;
  type: string;
  displayName: string | null;
  createdAtMs: number | null;
}

export interface TwoFactorSettings {
  enabled: boolean;
  methods: TwoFactorMethod[];
  raw: Record<string, unknown>;
}

export interface MutedKeyword {
  id: string;
  keyword: string;
  muteSurfaces: string[];
  muteOptions: string[];
  validFrom: string | null;
  validUntil: string | null;
}

export interface ScheduledTweet {
  id: string;
  executeAt: string | null;
  state: string;
  text: string;
  mediaIds: string[];
}

export interface BookmarkFolder {
  id: string;
  name: string;
}

export interface PollCreateOptions {
  text: string;
  choices: string[];
  durationMinutes?: number;
  replyToTweetId?: string;
  mediaIds?: string[];
}

export interface TypeaheadResult {
  users: XUser[];
  topics: { topic: string; context: string | null }[];
  raw: Record<string, unknown>;
}

export interface TrendLocation {
  name: string;
  woeid: number;
  country: string;
  countryCode: string | null;
  placeType: string | null;
}

export interface GeoPlace {
  id: string;
  name: string;
  fullName: string;
  country: string;
  countryCode: string | null;
  placeType: string | null;
}

export interface HideReplyResult {
  tweetId: string;
  hidden: boolean;
}

export interface AccountFlowResult {
  status: "completed" | "challenge_required" | "captcha_required";
  sessionId: string;
  subtaskId: string | null;
  challengeType?: OnboardingChallengeType;
  prompt?: string | null;
  extra?: Record<string, unknown>;
}

export interface HiddenRepliesPage {
  items: XTweet[];
  nextCursor: string | null;
  prevCursor: string | null;
  hasMore: boolean;
}
