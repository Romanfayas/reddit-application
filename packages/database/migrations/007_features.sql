-- Product features a company tracks (e.g. "Curved display" on "iPhone 20"), with per-feature feedback.
CREATE TABLE company_features (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id  BIGINT NOT NULL,
  company_id    BIGINT NOT NULL,
  name          VARCHAR(120) NOT NULL,          -- "Curved display"
  product       VARCHAR(120),                   -- "iPhone 20" (optional context)
  match_terms   JSONB NOT NULL DEFAULT '[]',    -- extra words people use: ["curved screen","edge display"]
  keyword_id    BIGINT REFERENCES search_keywords(id) ON DELETE SET NULL, -- Reddit search for this feature
  status        VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, workspace_id) REFERENCES monitored_companies(id, workspace_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX uq_company_feature_name ON company_features (company_id, lower(name)) WHERE status = 'active';

-- One row per (feature, post/comment) that mentions it: sentiment toward THAT feature, with a reason.
CREATE TABLE feature_mentions (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id     BIGINT NOT NULL,
  company_id       BIGINT NOT NULL,
  feature_id       BIGINT NOT NULL REFERENCES company_features(id) ON DELETE CASCADE,
  analysis_id      BIGINT NOT NULL REFERENCES sentiment_analyses(id) ON DELETE CASCADE, -- identifies the item
  match_reason     VARCHAR(20) NOT NULL CHECK (match_reason IN ('text', 'thread')),        -- mentions it / comment in a thread about it
  status           VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','completed','failed','skipped')),
  attempts         INTEGER NOT NULL DEFAULT 0,
  is_about_feature BOOLEAN,
  sentiment        VARCHAR(20) CHECK (sentiment IN ('positive','negative','neutral','mixed')),
  sentiment_score  NUMERIC(6,4),
  confidence       NUMERIC(5,4),
  reason           TEXT,
  model_name       VARCHAR(100),
  error_message    TEXT,
  analyzed_at      TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (feature_id, analysis_id)
);
CREATE INDEX idx_feature_mentions_feature ON feature_mentions (feature_id, status);
CREATE INDEX idx_feature_mentions_pending ON feature_mentions (status, created_at) WHERE status IN ('pending','processing');

-- Features the general analysis noticed in each item (for "people are discussing…" suggestions).
ALTER TABLE sentiment_analyses ADD COLUMN features_mentioned JSONB;
