-- A monitored subreddit is either searched for the company's keywords ('search'),
-- or followed completely — every post in it is collected ('all_posts').
ALTER TABLE monitored_subreddits
  ADD COLUMN mode VARCHAR(20) NOT NULL DEFAULT 'search' CHECK (mode IN ('search', 'all_posts'));

ALTER TABLE collection_jobs DROP CONSTRAINT collection_jobs_job_type_check;
ALTER TABLE collection_jobs ADD CONSTRAINT collection_jobs_job_type_check
  CHECK (job_type IN ('global_search', 'subreddit_search', 'subreddit_feed', 'backfill', 'comments'));

ALTER TABLE content_discoveries DROP CONSTRAINT content_discoveries_collection_method_check;
ALTER TABLE content_discoveries ADD CONSTRAINT content_discoveries_collection_method_check
  CHECK (collection_method IN ('global', 'subreddit', 'subreddit_feed', 'historical', 'thread'));
