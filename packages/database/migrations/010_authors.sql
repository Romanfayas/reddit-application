-- Reddit usernames (public) are stored so the dashboard can rank the most active contributors per company.
-- Columns already exist since 001; ingestion now fills them. Existing rows get an author the next time their thread is re-fetched.
CREATE INDEX IF NOT EXISTS idx_reddit_posts_author ON reddit_posts (author_identifier) WHERE author_identifier IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_reddit_comments_author ON reddit_comments (author_identifier) WHERE author_identifier IS NOT NULL;
