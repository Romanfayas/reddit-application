-- Reddit Company Intelligence — MVP baseline schema (design doc §8)
CREATE EXTENSION IF NOT EXISTS citext;

-- ---------------------------------------------------------------- SaaS
CREATE TABLE users (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          VARCHAR(150) NOT NULL,
  email         CITEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  is_active     BOOLEAN NOT NULL DEFAULT true,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE workspaces (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          VARCHAR(255) NOT NULL,
  slug          VARCHAR(255) NOT NULL UNIQUE,
  owner_user_id BIGINT NOT NULL REFERENCES users(id),
  status        VARCHAR(30) NOT NULL DEFAULT 'trial'
                CHECK (status IN ('trial','active','suspended','closed')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE workspace_members (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role         VARCHAR(30) NOT NULL CHECK (role IN ('owner','admin','analyst','viewer')),
  invited_by   BIGINT REFERENCES users(id),
  joined_at    TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, user_id)
);

-- ------------------------------------------------- Company configuration
CREATE TABLE monitored_companies (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id  BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  company_name  VARCHAR(255) NOT NULL,
  website       TEXT,
  description   TEXT,
  industry      VARCHAR(100),
  brand_aliases JSONB NOT NULL DEFAULT '[]'::jsonb,
  status        VARCHAR(30) NOT NULL DEFAULT 'paused' CHECK (status IN ('active','paused','archived')),
  last_collected_at TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, workspace_id)
);
CREATE INDEX idx_companies_workspace ON monitored_companies(workspace_id);

CREATE TABLE search_keywords (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id BIGINT NOT NULL,
  company_id   BIGINT NOT NULL,
  keyword      VARCHAR(255) NOT NULL,
  search_scope VARCHAR(20) NOT NULL DEFAULT 'both' CHECK (search_scope IN ('global','subreddit','both')),
  is_active    BOOLEAN NOT NULL DEFAULT true,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, workspace_id) REFERENCES monitored_companies(id, workspace_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX uq_keywords_company ON search_keywords(company_id, lower(keyword));

CREATE TABLE monitored_subreddits (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id   BIGINT NOT NULL,
  company_id     BIGINT NOT NULL,
  subreddit_name VARCHAR(100) NOT NULL,
  is_active      BOOLEAN NOT NULL DEFAULT true,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, workspace_id) REFERENCES monitored_companies(id, workspace_id) ON DELETE CASCADE,
  UNIQUE (company_id, subreddit_name)
);

-- ------------------------------------------- Global Reddit source tables
-- Source records are shared/deduplicated; access only through company mappings.
CREATE TABLE reddit_posts (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider_name     VARCHAR(100) NOT NULL,
  provider_post_id  VARCHAR(100) NOT NULL,
  subreddit_name    VARCHAR(100) NOT NULL,
  title             TEXT NOT NULL,
  body              TEXT,
  permalink         TEXT,
  author_identifier TEXT,
  score             INTEGER,
  upvote_ratio      NUMERIC(4,3),
  comment_count     INTEGER,
  posted_at         TIMESTAMPTZ NOT NULL,
  fetched_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  content_hash      VARCHAR(128),
  content_status    VARCHAR(30) NOT NULL DEFAULT 'available'
                    CHECK (content_status IN ('available','deleted','unavailable','pending_check')),
  last_checked_at   TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider_name, provider_post_id)
);
CREATE INDEX idx_posts_posted_at ON reddit_posts(posted_at DESC);

CREATE TABLE reddit_comments (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider_name       VARCHAR(100) NOT NULL,
  provider_comment_id VARCHAR(100) NOT NULL,
  reddit_post_id      BIGINT NOT NULL REFERENCES reddit_posts(id) ON DELETE CASCADE,
  parent_provider_id  VARCHAR(100),
  depth               INTEGER NOT NULL DEFAULT 0,
  body                TEXT,
  author_identifier   TEXT,
  score               INTEGER,
  posted_at           TIMESTAMPTZ NOT NULL,
  fetched_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  content_hash        VARCHAR(128),
  content_status      VARCHAR(30) NOT NULL DEFAULT 'available'
                      CHECK (content_status IN ('available','deleted','unavailable','pending_check')),
  last_checked_at     TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider_name, provider_comment_id)
);
CREATE INDEX idx_comments_post_id ON reddit_comments(reddit_post_id);

-- ------------------------------------------- Company-to-content mapping
CREATE TABLE company_posts (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id        BIGINT NOT NULL,
  company_id          BIGINT NOT NULL,
  reddit_post_id      BIGINT NOT NULL REFERENCES reddit_posts(id) ON DELETE CASCADE,
  relevance_status    VARCHAR(30) NOT NULL DEFAULT 'pending'
                      CHECK (relevance_status IN ('pending','relevant','irrelevant','review')),
  relevance_score     NUMERIC(5,4),
  first_discovered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  comments_fetched_at TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, workspace_id) REFERENCES monitored_companies(id, workspace_id) ON DELETE CASCADE,
  UNIQUE (workspace_id, company_id, reddit_post_id)
);
CREATE INDEX idx_company_posts_recent ON company_posts(workspace_id, company_id, first_discovered_at DESC);

CREATE TABLE company_comments (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id        BIGINT NOT NULL,
  company_id          BIGINT NOT NULL,
  reddit_comment_id   BIGINT NOT NULL REFERENCES reddit_comments(id) ON DELETE CASCADE,
  company_post_id     BIGINT NOT NULL REFERENCES company_posts(id) ON DELETE CASCADE,
  relevance_status    VARCHAR(30) NOT NULL DEFAULT 'pending'
                      CHECK (relevance_status IN ('pending','relevant','irrelevant','review')),
  relevance_score     NUMERIC(5,4),
  first_discovered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, workspace_id) REFERENCES monitored_companies(id, workspace_id) ON DELETE CASCADE,
  UNIQUE (workspace_id, company_id, reddit_comment_id)
);
CREATE INDEX idx_company_comments_recent ON company_comments(workspace_id, company_id, first_discovered_at DESC);
CREATE INDEX idx_company_comments_post ON company_comments(company_post_id);

-- ------------------------------------------------------- Collection jobs
CREATE TABLE collection_jobs (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id        BIGINT NOT NULL,
  company_id          BIGINT NOT NULL,
  keyword_id          BIGINT REFERENCES search_keywords(id) ON DELETE SET NULL,
  subreddit_id        BIGINT REFERENCES monitored_subreddits(id) ON DELETE SET NULL,
  job_type            VARCHAR(40) NOT NULL CHECK (job_type IN ('global_search','subreddit_search','backfill','comments')),
  status              VARCHAR(30) NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending','queued','running','retry_wait','partial','succeeded','failed','cancelled')),
  requested_from      TIMESTAMPTZ,
  requested_to        TIMESTAMPTZ,
  provider_cursor     TEXT,
  attempts            INTEGER NOT NULL DEFAULT 0,
  discovered_count    INTEGER NOT NULL DEFAULT 0,
  new_count           INTEGER NOT NULL DEFAULT 0,
  error_code          VARCHAR(100),
  error_message       TEXT,
  provider_request_id VARCHAR(200),
  started_at          TIMESTAMPTZ,
  completed_at        TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, workspace_id) REFERENCES monitored_companies(id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX idx_collection_jobs_company ON collection_jobs(workspace_id, company_id, created_at DESC);
CREATE INDEX idx_collection_jobs_due ON collection_jobs(status, created_at);

CREATE TABLE collection_checkpoints (
  id                     BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider_name          VARCHAR(100) NOT NULL,
  workspace_id           BIGINT NOT NULL,
  company_id             BIGINT NOT NULL,
  collection_method      VARCHAR(30) NOT NULL,
  keyword_id             BIGINT NOT NULL,
  scope_key              VARCHAR(150) NOT NULL, -- 'global' or 'sub:<subreddit_id>'
  cursor                 TEXT,
  last_successful_run_at TIMESTAMPTZ,
  last_discovered_at     TIMESTAMPTZ,
  status                 VARCHAR(30) NOT NULL DEFAULT 'ok',
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, workspace_id) REFERENCES monitored_companies(id, workspace_id) ON DELETE CASCADE,
  UNIQUE (provider_name, workspace_id, company_id, collection_method, keyword_id, scope_key)
);

CREATE TABLE content_discoveries (
  id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id       BIGINT NOT NULL,
  company_id         BIGINT NOT NULL,
  content_type       VARCHAR(20) NOT NULL CHECK (content_type IN ('post','comment')),
  company_post_id    BIGINT REFERENCES company_posts(id) ON DELETE CASCADE,
  company_comment_id BIGINT REFERENCES company_comments(id) ON DELETE CASCADE,
  keyword_id         BIGINT REFERENCES search_keywords(id) ON DELETE SET NULL,
  subreddit_id       BIGINT REFERENCES monitored_subreddits(id) ON DELETE SET NULL,
  collection_method  VARCHAR(30) NOT NULL CHECK (collection_method IN ('global','subreddit','historical','thread')),
  discovered_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  collection_job_id  BIGINT REFERENCES collection_jobs(id) ON DELETE SET NULL,
  CHECK ((company_post_id IS NULL) <> (company_comment_id IS NULL))
);
-- one discovery row per (item, keyword, subreddit, method); NULLs normalised via COALESCE
CREATE UNIQUE INDEX uq_discoveries ON content_discoveries (
  company_id, content_type, COALESCE(company_post_id, 0), COALESCE(company_comment_id, 0),
  COALESCE(keyword_id, 0), COALESCE(subreddit_id, 0), collection_method
);

-- ------------------------------------------------------------ Sentiment
CREATE TABLE sentiment_analyses (
  id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id       BIGINT NOT NULL,
  company_id         BIGINT NOT NULL,
  company_post_id    BIGINT REFERENCES company_posts(id) ON DELETE CASCADE,
  company_comment_id BIGINT REFERENCES company_comments(id) ON DELETE CASCADE,
  analysis_status    VARCHAR(30) NOT NULL DEFAULT 'pending'
                     CHECK (analysis_status IN ('pending','processing','completed','failed','skipped')),
  is_relevant        BOOLEAN,
  target_type        VARCHAR(50),
  sentiment          VARCHAR(20) CHECK (sentiment IN ('positive','negative','neutral','mixed','unknown')),
  sentiment_score    NUMERIC(6,4) CHECK (sentiment_score BETWEEN -1 AND 1),
  confidence         NUMERIC(5,4) CHECK (confidence BETWEEN 0 AND 1),
  summary            TEXT,
  model_name         VARCHAR(100),
  prompt_version     VARCHAR(30) NOT NULL,
  schema_version     VARCHAR(30) NOT NULL,
  error_message      TEXT,
  attempts           INTEGER NOT NULL DEFAULT 0,
  input_tokens       INTEGER,
  output_tokens      INTEGER,
  analyzed_at        TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, workspace_id) REFERENCES monitored_companies(id, workspace_id) ON DELETE CASCADE,
  CHECK ((company_post_id IS NULL) <> (company_comment_id IS NULL))
);
CREATE UNIQUE INDEX uq_analysis_post ON sentiment_analyses(company_post_id, prompt_version, schema_version)
  WHERE company_post_id IS NOT NULL;
CREATE UNIQUE INDEX uq_analysis_comment ON sentiment_analyses(company_comment_id, prompt_version, schema_version)
  WHERE company_comment_id IS NOT NULL;
CREATE INDEX idx_sentiment_company ON sentiment_analyses(workspace_id, company_id, analyzed_at DESC);

CREATE TABLE sentiment_analysis_categories (
  id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  analysis_id        BIGINT NOT NULL REFERENCES sentiment_analyses(id) ON DELETE CASCADE,
  category           VARCHAR(100) NOT NULL,
  category_sentiment VARCHAR(20) NOT NULL CHECK (category_sentiment IN ('positive','negative','neutral','mixed')),
  category_score     NUMERIC(6,4),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (analysis_id, category)
);
CREATE INDEX idx_categories_analysis ON sentiment_analysis_categories(analysis_id);

-- ------------------------------------------------------------ Operations
CREATE TABLE provider_request_logs (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider_name       VARCHAR(100) NOT NULL,
  operation           VARCHAR(50) NOT NULL,
  status_code         INTEGER,
  duration_ms         INTEGER,
  error_code          VARCHAR(100),
  provider_request_id VARCHAR(200),
  rate_limit_remaining INTEGER,
  workspace_id        BIGINT,
  collection_job_id   BIGINT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_provider_logs_created ON provider_request_logs(created_at DESC);
