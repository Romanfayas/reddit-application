-- Negative feedback is split into important / unimportant by a transparent priority score (0-100).
-- Computed from data we already have (topic, upvotes, thread size, wording, length, recency); no AI quota needed.
CREATE TABLE IF NOT EXISTS feedback_importance (
  analysis_id      BIGINT PRIMARY KEY REFERENCES sentiment_analyses(id) ON DELETE CASCADE,
  workspace_id     BIGINT NOT NULL,
  company_id       BIGINT NOT NULL,
  importance       VARCHAR(12) NOT NULL CHECK (importance IN ('important','unimportant')),
  importance_score INTEGER NOT NULL,
  reasons          TEXT[] NOT NULL DEFAULT '{}',
  computed_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_importance_company ON feedback_importance (company_id, importance, importance_score DESC);
