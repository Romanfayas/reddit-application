-- Promoted posts (ads) seen on Reddit for a company, from the provider's Ads Library index.
CREATE TABLE IF NOT EXISTS company_ads (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id     BIGINT NOT NULL,
  company_id       BIGINT NOT NULL,
  provider_ad_id   TEXT NOT NULL,
  campaign_id      TEXT,
  advertiser       TEXT,
  advertiser_id    TEXT,
  ad_type          TEXT,
  title            TEXT NOT NULL,
  outbound_url     TEXT,
  domain           TEXT,
  call_to_action   TEXT,
  post_type        TEXT,
  language         TEXT,
  placement        TEXT,
  media_url        TEXT,
  thumbnail_url    TEXT,
  permalink        TEXT,
  subreddits       TEXT[] NOT NULL DEFAULT '{}',
  ad_created_at    TIMESTAMPTZ,
  first_seen_at    TIMESTAMPTZ,
  last_seen_at     TIMESTAMPTZ,
  sightings        INTEGER NOT NULL DEFAULT 1,
  is_own           BOOLEAN NOT NULL DEFAULT false,   -- run by the company itself (its domain / advertiser name)
  matched_by       TEXT[] NOT NULL DEFAULT '{}',     -- the searches that found it
  fetched_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, company_id, provider_ad_id)
);
CREATE INDEX IF NOT EXISTS idx_company_ads_company ON company_ads (company_id, is_own, last_seen_at DESC);

-- One row per "Search for ads" press: what was searched, what it cost and found.
CREATE TABLE IF NOT EXISTS company_ad_searches (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id BIGINT NOT NULL,
  company_id   BIGINT NOT NULL,
  searched_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  calls        INTEGER NOT NULL DEFAULT 0,
  found        INTEGER NOT NULL DEFAULT 0,
  kept         INTEGER NOT NULL DEFAULT 0,
  new_count    INTEGER NOT NULL DEFAULT 0,
  queries      TEXT[] NOT NULL DEFAULT '{}',
  error        TEXT
);
CREATE INDEX IF NOT EXISTS idx_company_ad_searches_company ON company_ad_searches (company_id, searched_at DESC);
