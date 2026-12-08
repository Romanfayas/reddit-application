-- One active company per name per workspace (archived ones don't count).
CREATE UNIQUE INDEX uq_company_name_active ON monitored_companies (workspace_id, lower(company_name))
  WHERE status <> 'archived';

-- Communities found by searching Reddit for the company (like reddit.com's "Communities" tab).
CREATE TABLE company_communities (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id     BIGINT NOT NULL,
  company_id       BIGINT NOT NULL,
  subreddit_name   VARCHAR(100) NOT NULL,          -- normalized lowercase, no r/
  display_name     VARCHAR(100) NOT NULL,          -- original casing
  title            TEXT,
  public_description TEXT,
  subscribers      INTEGER,
  weekly_visitors  INTEGER,
  icon_url         TEXT,
  subreddit_type   VARCHAR(30),
  over_18          BOOLEAN,
  community_created_at TIMESTAMPTZ,
  match_type       VARCHAR(20) NOT NULL CHECK (match_type IN ('exact', 'related')),
  rank             INTEGER NOT NULL DEFAULT 0,      -- order returned by Reddit search
  found_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, workspace_id) REFERENCES monitored_companies(id, workspace_id) ON DELETE CASCADE,
  UNIQUE (company_id, subreddit_name)
);
