-- Unified feedback view: one row per analysed post or comment in a company context.
-- NOT tenant-safe on its own — every query MUST filter by workspace_id and company_id.
CREATE VIEW v_company_feedback AS
SELECT
  sa.id               AS analysis_id,
  sa.workspace_id,
  sa.company_id,
  'post'::text        AS content_type,
  cp.id               AS company_post_id,
  NULL::bigint        AS company_comment_id,
  rp.id               AS reddit_post_id,
  rp.provider_name,
  rp.subreddit_name   AS subreddit,
  rp.title,
  rp.body,
  rp.permalink,
  rp.score,
  rp.comment_count,
  rp.posted_at,
  rp.content_status,
  sa.analysis_status,
  sa.is_relevant,
  sa.sentiment,
  sa.sentiment_score,
  sa.confidence,
  sa.target_type,
  sa.summary,
  sa.model_name,
  sa.analyzed_at
FROM sentiment_analyses sa
JOIN company_posts cp ON cp.id = sa.company_post_id
JOIN reddit_posts rp  ON rp.id = cp.reddit_post_id
UNION ALL
SELECT
  sa.id, sa.workspace_id, sa.company_id,
  'comment'::text,
  cc.company_post_id,
  cc.id,
  rp.id,
  rc.provider_name,
  rp.subreddit_name,
  rp.title,            -- parent post title, for context
  rc.body,
  rp.permalink,
  rc.score,
  NULL::integer,
  rc.posted_at,
  rc.content_status,
  sa.analysis_status, sa.is_relevant, sa.sentiment, sa.sentiment_score, sa.confidence,
  sa.target_type, sa.summary, sa.model_name, sa.analyzed_at
FROM sentiment_analyses sa
JOIN company_comments cc ON cc.id = sa.company_comment_id
JOIN reddit_comments rc  ON rc.id = cc.reddit_comment_id
JOIN reddit_posts rp     ON rp.id = rc.reddit_post_id;
