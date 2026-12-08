-- Posts found by a feature's own Reddit search are linked even without the exact words; the AI decides relevance.
ALTER TABLE feature_mentions DROP CONSTRAINT feature_mentions_match_reason_check;
ALTER TABLE feature_mentions ADD CONSTRAINT feature_mentions_match_reason_check CHECK (match_reason IN ('text', 'search', 'thread'));
