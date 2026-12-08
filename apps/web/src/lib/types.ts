export interface PostMedia {
  type: "image" | "gallery" | "video" | "link";
  url: string | null; images?: string[]; thumbnail?: string | null; domain?: string | null; sources?: string[];
}

export type Sentiment = "positive" | "negative" | "neutral" | "mixed";
export const SENTIMENT_ORDER: Sentiment[] = ["positive", "mixed", "neutral", "negative"];

export interface Workspace { id: number; name: string; role: string }
export interface User { id: number; name: string; email: string }

export interface Company {
  id: number; company_name: string; website: string | null; description: string | null; industry: string | null;
  aliases: string[]; status: "active" | "paused" | "archived"; last_collected_at: string | null; created_at: string;
  keyword_count: number; subreddit_count: number; relevant_posts: number | null; relevant_comments: number | null;
  positive: number | null; negative: number | null; classified: number | null; pending: number | null; net_sentiment: number | null;
  collected_posts: number | null; collected_comments: number | null; collected_post_score: number | null;
}

export interface Overview {
  range: { from: string; to: string };
  counts: {
    collected_posts: number; collected_comments: number; collected_post_score: number; collected_comment_score: number;
    collected_subreddits: number; oldest_posted_at: string | null; newest_posted_at: string | null;
    classified: number; relevant_posts: number; relevant_comments: number; positive: number; negative: number;
    neutral: number; mixed: number; low_confidence: number; irrelevant: number; pending: number; failed: number;
    skipped: number; post_score_total: number; comment_score_total: number; avg_sentiment_score: number | null;
    subreddit_count: number; last_analyzed_at: string | null;
  };
  percentages: Record<Sentiment, number>;
  netSentiment: number | null;
  definitions: Record<string, string>;
}

export interface TrendPoint { bucket: string; positive: number; negative: number; neutral: number; mixed: number; posts: number; comments: number; total: number; netSentiment: number | null }
export interface CategoryRow { category: string; total: number; positive: number; negative: number; neutral: number; mixed: number; netSentiment: number }
export interface SubredditRow extends CategoryRow { subreddit: string; posts: number; comments: number; post_score_total: number }

export interface FeedbackItem {
  analysis_id: number; content_type: "post" | "comment"; company_post_id: number; company_comment_id: number | null;
  provider_name: string; subreddit: string; title: string; body: string | null; permalink: string | null;
  score: number | null; comment_count: number | null; posted_at: string; content_status: string;
  analysis_status: string; is_relevant: boolean | null; sentiment: Sentiment | "unknown" | null; sentiment_score: number | null;
  confidence: number | null; target_type: string | null; summary: string | null; model_name: string | null;
  categories: { name: string; sentiment: Sentiment }[];
  provider_comment_id?: string; parent_provider_id?: string; depth?: number; upvote_ratio?: number | null;
  media: PostMedia | null; post_posted_at: string; item_permalink: string | null;
  /** Negative feedback only. */
  importance?: "important" | "unimportant" | null; importance_score?: number | null; importance_reasons?: string[] | null;
}

export interface CollectionStatus {
  status: string; lastCollectedAt: string | null; lastSuccessfulRunAt: string | null;
  jobsLast24h: Record<string, number>; analyses: Record<string, number>; threadsPending: number; everCollected: boolean; featurePending: number; aiItemsPerMinute: number;
  phases: { priority: { done: number; total: number }; rest: { done: number; total: number }; comments: { done: number; total: number }; priorityLimit: number };
  lastError: { error_code: string; error_message: string; created_at: string } | null;
  lastAnalysisError: { message: string; at: string } | null;
  ai: {
    provider: string; enabled: boolean; problem: string | null; batch: boolean;
    runner: {
      state: "running" | "idle" | "waiting" | "error" | "disabled"; model: string | null; message: string | null; until: string | null;
      processedSinceStart: number; updatedAt: string;
      lanes?: { model: string; state: string; message: string | null; until: string | null; batchSize: number }[];
    } | null;
  };
  provider: { name: string; capabilities: { globalSearch: boolean; subredditSearch: boolean; comments: boolean; maxHistoryDays: number | null } };
}
