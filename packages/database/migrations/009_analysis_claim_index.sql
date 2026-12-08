-- Fast per-company status counts and claims for the AI runner.
CREATE INDEX IF NOT EXISTS idx_sa_company_status ON sentiment_analyses (company_id, analysis_status);
CREATE INDEX IF NOT EXISTS idx_company_posts_company ON company_posts (company_id);
