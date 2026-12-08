-- Data fetched through Monid (monid.ai): Trustpilot reviews, YouTube videos/comments, X posts, Amazon products.
CREATE TABLE IF NOT EXISTS monid_runs (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id   BIGINT NOT NULL,
  company_id     BIGINT NOT NULL,
  batch_id       TEXT NOT NULL,                     -- one "Fetch" press = one batch of runs
  source         TEXT NOT NULL,                     -- trustpilot | youtube | x | amazon
  provider       TEXT NOT NULL,
  endpoint       TEXT NOT NULL,
  input          JSONB NOT NULL DEFAULT '{}',
  monid_run_id   TEXT,
  status         TEXT NOT NULL DEFAULT 'running',   -- running | completed | failed
  item_count     INTEGER NOT NULL DEFAULT 0,
  new_count      INTEGER NOT NULL DEFAULT 0,
  cost_usd       NUMERIC(12,6) NOT NULL DEFAULT 0,
  error          TEXT,
  started_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_monid_runs_company ON monid_runs (company_id, started_at DESC);

CREATE TABLE IF NOT EXISTS monid_items (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id    BIGINT NOT NULL,
  company_id      BIGINT NOT NULL,
  source          TEXT NOT NULL,                    -- trustpilot_review | youtube_video | youtube_comment | x_post | amazon_product
  external_id     TEXT NOT NULL,
  parent_id       TEXT,                             -- youtube_comment: its video id
  parent_title    TEXT,
  url             TEXT,
  author          TEXT,
  title           TEXT,
  body            TEXT,
  rating          NUMERIC(3,1),
  likes           INTEGER,
  comments_count  INTEGER,
  views           BIGINT,
  language        TEXT,
  country         TEXT,
  owner_reply     TEXT,
  posted_at       TIMESTAMPTZ,
  raw             JSONB,
  first_fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  fetched_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, company_id, source, external_id)
);
CREATE INDEX IF NOT EXISTS idx_monid_items_company ON monid_items (company_id, source, posted_at DESC);
