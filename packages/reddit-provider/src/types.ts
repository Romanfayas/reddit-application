/** What the post shows besides text. URLs point at Reddit's own media hosts (i.redd.it, v.redd.it, preview.redd.it). */
export interface PostMedia {
  type: "image" | "gallery" | "video" | "link";
  /** image: full image; link: the external URL; video: playable URL if known */
  url: string | null;
  images?: string[];
  thumbnail?: string | null;
  domain?: string | null;
  /** video: playable sources in preference order (signed URLs expire; v.redd.it DASH files do not). */
  sources?: string[];
}

export interface ProviderPost {
  providerPostId: string;
  subreddit: string;
  title: string;
  body: string | null;
  permalink: string | null;
  author: string | null;
  score: number | null;
  upvoteRatio: number | null;
  commentCount: number | null;
  postedAt: Date;
  media: PostMedia | null;
}

export interface ProviderComment {
  providerCommentId: string;
  providerPostId: string;
  /** Parent comment id, or the post id for top-level comments. */
  parentProviderId: string | null;
  depth: number;
  body: string | null;
  author: string | null;
  score: number | null;
  postedAt: Date;
  deleted: boolean;
  /** Direct link to the comment on Reddit, when the provider returns one. */
  permalink: string | null;
}

export type SearchSort = "new" | "relevance" | "top" | "comments";
export type TimeRange = "hour" | "day" | "week" | "month" | "year" | "all";

export interface SearchInput {
  query: string;
  cursor?: string | null;
  sort?: SearchSort;
  timeRange?: TimeRange;
  limit?: number;
}
export interface SubredditSearchInput extends SearchInput {
  subreddit: string;
}
export interface Community {
  name: string;                 // original casing, no r/
  title: string | null;
  publicDescription: string | null;
  subscribers: number | null;
  weeklyVisitors: number | null;
  iconUrl: string | null;
  type: string | null;          // public | restricted | private ...
  over18: boolean | null;
  createdAt: Date | null;
}

export interface SubredditListInput {
  subreddit: string;
  sort?: "new" | "hot" | "top";
  timeRange?: TimeRange;
  cursor?: string | null;
  limit?: number;
}
export interface GetCommentsInput {
  providerPostId: string;
  subreddit?: string;
  permalink?: string | null;
  limit?: number;
}

export interface RequestMeta {
  statusCode?: number;
  requestId?: string;
  rateLimitRemaining?: number;
  durationMs: number;
}

export interface SearchPage {
  posts: ProviderPost[];
  nextCursor: string | null;
  meta: RequestMeta;
}
export interface CommentPage {
  /** Fresh post details when the thread response includes them (score, comment count, media). */
  post?: ProviderPost | null;
  comments: ProviderComment[];
  truncated: boolean;
  meta: RequestMeta;
}

export interface ProviderCapabilities {
  globalSearch: boolean;
  subredditSearch: boolean;
  subredditListing: boolean;
  communitySearch: boolean;
  comments: boolean;
  /** Reddit Ads Library search (promoted posts). Only some providers offer it. */
  ads?: boolean;
  /** Maximum supported lookback; null when unknown/unconfirmed. */
  maxHistoryDays: number | null;
}

/** A promoted post (ad) seen on Reddit, from the provider's Ads Library index. */
export interface ProviderAd {
  providerAdId: string;          // t3_ fullname
  campaignId: string | null;
  advertiser: string | null;     // Reddit username that runs the ad
  advertiserId: string | null;
  adType: string | null;
  title: string;
  outboundUrl: string | null;    // landing page (origin, path and utm_* only)
  domain: string | null;
  callToAction: string | null;
  postType: string | null;
  language: string | null;
  placement: string | null;
  mediaUrl: string | null;
  thumbnailUrl: string | null;
  permalink: string | null;
  subreddits: string[];          // every subreddit it was seen in
  createdAt: Date | null;
  firstSeenAt: Date | null;
  lastSeenAt: Date | null;
  sightings: number;
}
export interface AdSearchInput {
  /** Text in the ad title or advertiser name. */
  query?: string;
  /** Landing-page hostname, e.g. "venice.ai". */
  domain?: string;
  advertiser?: string;
  subreddit?: string;
  cursor?: string | null;
  limit?: number;
}
export interface AdPage { ads: ProviderAd[]; nextCursor: string | null; meta: RequestMeta }

/** Design doc §3.1 — the rest of the app depends only on this interface. */
export interface RedditProvider {
  readonly name: string;
  /**
   * Identity namespace for stored content. Every real Reddit-backed provider returns Reddit's own
   * post/comment ids, so they share "reddit" — switching providers never duplicates posts.
   * Synthetic providers (mock) use their own namespace so demo data never mixes with real data.
   */
  readonly namespace: string;
  readonly capabilities: ProviderCapabilities;
  searchGlobal(input: SearchInput): Promise<SearchPage>;
  searchSubreddit(input: SubredditSearchInput): Promise<SearchPage>;
  /** Communities matching a keyword (reddit.com search → Communities tab). */
  searchCommunities(input: { query: string; limit?: number }): Promise<{ communities: Community[]; meta: RequestMeta }>;
  /** Every post in a subreddit (its listing), independent of any keyword. */
  listSubreddit(input: SubredditListInput): Promise<SearchPage>;
  getComments(input: GetCommentsInput): Promise<CommentPage>;
  /** Optional: promoted posts matching a company / domain / advertiser (see capabilities.ads). */
  searchAds?(input: AdSearchInput): Promise<AdPage>;
}
