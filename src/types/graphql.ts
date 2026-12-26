export type GraphQLOperationName =
  // Search
  | "SearchTimeline"
  // Users
  | "UserByScreenName"
  | "UserByRestId"
  | "UsersByRestIds"
  | "Viewer"
  | "UserTweets"
  | "UserTweetsAndReplies"
  | "UserMedia"
  | "Likes"
  | "UserHighlightsTweets"
  | "Followers"
  | "Following"
  | "BlueVerifiedFollowers"
  | "FollowersYouKnow"
  | "UserCreatorSubscriptions"
  | "ProfileSpotlightsQuery"
  | "RemoveFollower"
  | "MutedAccounts"
  | "BlockedAccountsAll"
  // Tweets
  | "TweetDetail"
  | "TweetResultByRestId"
  | "TweetResultsByRestIds"
  | "Favoriters"
  | "Retweeters"
  | "ModerateTweet"
  | "UnmoderateTweet"
  | "ModeratedTimeline"
  // Scheduled Tweets
  | "CreateScheduledTweet"
  | "FetchScheduledTweets"
  | "DeleteScheduledTweet"
  | "EditScheduledTweet"
  // Timelines & Bookmarks
  | "HomeTimeline"
  | "HomeLatestTimeline"
  | "Bookmarks"
  | "BookmarkSearchTimeline"
  | "BookmarkFoldersSlice"
  | "BookmarkFolderTimeline"
  | "createBookmarkFolder"
  | "DeleteBookmarkFolder"
  | "EditBookmarkFolder"
  | "bookmarkTweetToFolder"
  | "RemoveTweetFromBookmarkFolder"
  // Lists
  | "ListByRestId"
  | "ListBySlug"
  | "ListLatestTweetsTimeline"
  | "ListMembers"
  | "ListSubscribers"
  | "ListsManagementPageTimeline"
  | "ListOwnerships"
  | "ListMemberships"
  | "CombinedLists"
  | "CreateList"
  | "DeleteList"
  | "ListAddMember"
  | "ListRemoveMember"
  | "MuteList"
  | "EditListBanner"
  | "DeleteListBanner"
  // Explore / Trends / Notifications
  | "ExplorePage"
  | "ExploreSidebar"
  | "GenericTimelineById"
  | "NotificationsTimeline"
  // Communities & Spaces
  | "CommunityQuery"
  | "CommunityTweetsTimeline"
  | "AudioSpaceById"
  // Account & Settings
  | "ViewerEmailSettings"
  | "WriteEmailNotificationSettings"
  | "ProfileUserPhoneState"
  | "screen_nameAvailabilityMutation"
  // Write / Mutations
  | "CreateTweet"
  | "CreateNoteTweet"
  | "DeleteTweet"
  | "FavoriteTweet"
  | "UnfavoriteTweet"
  | "CreateRetweet"
  | "DeleteRetweet"
  | "CreateBookmark"
  | "DeleteBookmark"
  | "PinTweet"
  | "UnpinTweet";

export type FeatureGroup =
  | "none"
  | "timeline"
  | "tweetResult"
  | "createTweet"
  | "userByScreenName"
  | "userByRestId"
  | "usersByRestIds"
  | "viewer"
  | "list"
  | "audioSpace";

export interface GraphQLOperationSpec {
  name: GraphQLOperationName;
  queryId: string;
  method: "GET" | "POST";
  featureGroup: FeatureGroup;
  fieldToggleKeys?: readonly string[];
}
