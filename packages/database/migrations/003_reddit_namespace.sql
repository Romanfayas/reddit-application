-- Real Reddit-backed providers share one identity namespace ("reddit") because they all return
-- Reddit's own ids; this prevents duplicates when switching provider (e.g. redditapis <-> RapidAPI).
UPDATE reddit_posts    SET provider_name = 'reddit' WHERE provider_name NOT IN ('mock', 'reddit');
UPDATE reddit_comments SET provider_name = 'reddit' WHERE provider_name NOT IN ('mock', 'reddit');
