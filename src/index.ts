export { XClient } from "./client.ts";

// Core modules (100% self-contained, zero external dependencies)
export {
  ALL_FEATURES,
  CORE_ALLOWED_HOSTS,
  DEFAULT_FIELD_TOGGLES,
  DEFAULT_OPERATIONS,
  DEFAULT_SUBTASK_VERSIONS,
  DEFAULT_UA,
  FEATURE_KEY_SETS,
  WEB_BEARER,
  X_CASTLE_PUBLIC_KEY,
  buildChromeClientHints,
  buildFeaturesForGroup,
} from "./core/constants.ts";
export {
  XApiError,
  classifyXError,
  httpStatusForError,
  redactSecrets,
} from "./core/errors.ts";
export {
  XHttpEngine,
  type GraphQLCallOptions,
  type RestCallOptions,
  type XAllowedHost,
} from "./core/http.ts";
export {
  extractInstructionsAt,
  extractTweetId,
  isWithinWindow,
  parseAccountSettings,
  parseAudioSpace,
  parseBookmarkFolders,
  parseCommunity,
  parseDMInbox,
  parseEmailPhoneInfo,
  parseExploreTabs,
  parseGeoPlaces,
  parseList,
  parseMutedKeywords,
  parseNotificationsV2,
  parseScheduledTweets,
  parseThreadFromDetail,
  parseTimelineInstructions,
  parseTrendLocations,
  parseTweet,
  parseTwoFactorSettings,
  parseTypeahead,
  parseUser,
  withSearchWindow,
  xDateToIso,
  type ParsedTimeline,
} from "./core/parsers.ts";
export { EndpointRegistry, type SyncResult } from "./core/registry.ts";
export { decodeBase32, generateTotp, secondsRemaining, type TotpOptions } from "./core/totp.ts";
export {
  ClientTransaction,
  animationPaths,
  extractLegacyOndemandUrl,
  extractXWebEntryUrl,
  extractXWebStartupDynamicUrl,
  extractXWebTidChunkUrl,
  resolveTransactionScript,
  siteVerificationKey,
} from "./core/transaction.ts";

// Domain services
export { AccountService } from "./services/account.ts";
export { AuthService } from "./services/auth.ts";
export { DiscoveryService } from "./services/discovery.ts";
export { DMService } from "./services/dm.ts";
export { ListService } from "./services/lists.ts";
export { MediaService } from "./services/media.ts";
export {
  OnboardingService,
  classifyChallengeType,
  extractSubtaskPrompt,
  isCaptchaSubtask,
  type BeginVerificationOptions,
  type OnboardingSession,
  type StartFlowOptions,
  type SubmitSubtasksOptions,
} from "./services/onboarding.ts";
export { SearchService } from "./services/search.ts";
export { TimelineService } from "./services/timelines.ts";
export { TweetService } from "./services/tweets.ts";
export { UserService } from "./services/users.ts";

// HTTP REST Server
export {
  createXApiHandler,
  startXApiServer,
  type RunningXApiServer,
  type StartXApiServerOptions,
  type XApiServerOptions,
} from "./server/app.ts";
export { ROUTES, buildOpenApiSpec, matchRoute } from "./server/routes.ts";

// Types
export type * from "./types/index.ts";
