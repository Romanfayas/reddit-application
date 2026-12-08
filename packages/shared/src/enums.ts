export const SENTIMENTS = ["positive", "negative", "neutral", "mixed", "unknown"] as const;
export type Sentiment = (typeof SENTIMENTS)[number];

export const TARGET_TYPES = [
  "company", "product", "service", "employee_experience", "competitor", "other", "unknown",
] as const;
export type TargetType = (typeof TARGET_TYPES)[number];

/** Controlled category taxonomy (versioned with TAXONOMY_VERSION). */
export const CATEGORIES = [
  "product_quality", "customer_support", "pricing", "user_experience", "reliability",
  "delivery", "features", "management", "employee_experience", "security", "billing",
  "competitor_comparison", "other",
] as const;
export type Category = (typeof CATEGORIES)[number];
export const TAXONOMY_VERSION = "1";

export const ROLES = ["owner", "admin", "analyst", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export const JOB_TYPES = ["global_search", "subreddit_search", "subreddit_feed", "backfill", "comments"] as const;
export type JobType = (typeof JOB_TYPES)[number];

export const JOB_STATUSES = [
  "pending", "queued", "running", "retry_wait", "partial", "succeeded", "failed", "cancelled",
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const CONTENT_TYPES = ["post", "comment"] as const;
export type ContentType = (typeof CONTENT_TYPES)[number];
