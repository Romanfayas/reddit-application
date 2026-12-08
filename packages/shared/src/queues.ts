export const QUEUES = {
  globalSearch: "reddit-global-search",
  subredditSearch: "reddit-subreddit-search",
  commentFetch: "reddit-comment-fetch",
  sentiment: "reddit-sentiment",
} as const;

/** Queue payloads carry identifiers only — never Reddit text or secrets. */
export interface SearchJobPayload {
  workspaceId: number;
  companyId: number;
  collectionJobId: number;
  /** null for subreddit_feed jobs (no keyword) */
  keywordId: number | null;
  subredditId: number | null;
  jobType: "global_search" | "subreddit_search" | "subreddit_feed";
}

export interface CommentJobPayload {
  workspaceId: number;
  companyId: number;
  companyPostId: number;
  redditPostId: number;
}

export interface SentimentJobPayload {
  workspaceId: number;
  companyId: number;
  analysisId: number;
}
