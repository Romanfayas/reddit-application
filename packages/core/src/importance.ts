import { db } from "@rci/database";

/** Score at or above this is "important". Tuned so roughly a quarter to a third of negatives qualify. */
export const IMPORTANT_THRESHOLD = 50;

/**
 * Priority score for NEGATIVE feedback (0-100), computed in SQL from data we already store:
 *   topic seriousness (security/billing/reliability…)  up to 25
 *   urgent wording (refund, scam, cancel, crash, data loss…)  15
 *   reach: upvotes (and, for posts, comment count)  up to 35
 *   strength: |sentiment score| × AI confidence  up to 15
 *   detail: long/specific text +8, tiny text −10/−15
 *   recency: ≤30 days +8, ≤180 days +4, >1 year −5
 * Each row also stores human-readable reasons, so the label is never a black box.
 */
const SEVERE_WORDS = String.raw`\m(refund(s|ed)?|charged|chargeback|overcharg\w*|scam|fraud\w*|data (loss|breach|leak)|leaked|hack(ed|ers?)|privacy|lawsuit|legal action|illegal|cancel(l?ed|l?ing)? (my |the |our )?(sub\w*|account|plan|membership)|unsubscrib\w*|uninstall\w*|stopped working|not working|doesn'?t work|won'?t (load|work|open)|can'?t (log ?in|login|access|sign in)|locked out|banned|suspended|lost (all )?my|deleted my|outage|crash(es|ed|ing)?|broken|bug(s|gy)?|downtime|stolen)\M`;

export async function syncImportance(opts: { companyId?: number } = {}): Promise<number> {
  const { rowCount } = await db().query(
    `WITH base AS (
       SELECT f.analysis_id, f.workspace_id, f.company_id, f.content_type, COALESCE(f.score, 0) AS score,
              COALESCE(f.comment_count, 0) AS comment_count, f.posted_at, f.sentiment_score, COALESCE(f.confidence, 0.7) AS confidence,
              CASE WHEN f.content_type = 'post' THEN COALESCE(f.title, '') || ' ' || COALESCE(f.body, '') ELSE COALESCE(f.body, '') END AS txt,
              length(CASE WHEN f.content_type = 'post' THEN COALESCE(f.body, f.title, '') ELSE COALESCE(f.body, '') END) AS len,
              (SELECT c.category FROM sentiment_analysis_categories c
                WHERE c.analysis_id = f.analysis_id AND c.category_sentiment = 'negative'
                ORDER BY CASE c.category WHEN 'security' THEN 1 WHEN 'billing' THEN 2 WHEN 'reliability' THEN 3 WHEN 'customer_support' THEN 4
                  WHEN 'pricing' THEN 5 WHEN 'product_quality' THEN 6 WHEN 'features' THEN 7 ELSE 9 END LIMIT 1) AS topic
       FROM v_company_feedback f
       JOIN monitored_companies mc ON mc.id = f.company_id AND mc.status = 'active'
       WHERE f.analysis_status = 'completed' AND f.is_relevant AND f.sentiment = 'negative'
         AND ($1::bigint IS NULL OR f.company_id = $1)
     ), pts AS (
       SELECT *,
         CASE topic WHEN 'security' THEN 25 WHEN 'billing' THEN 22 WHEN 'reliability' THEN 20 WHEN 'customer_support' THEN 14
              WHEN 'pricing' THEN 14 WHEN 'product_quality' THEN 12 WHEN 'features' THEN 10 WHEN 'delivery' THEN 10
              WHEN 'user_experience' THEN 8 WHEN 'management' THEN 8 WHEN 'employee_experience' THEN 6
              WHEN 'competitor_comparison' THEN 6 WHEN 'other' THEN 2 ELSE 0 END AS topic_pts,
         (txt ~* $2) AS urgent,
         LEAST(25, round(6 * ln(1 + GREATEST(score, 0))))::int
           + CASE WHEN content_type = 'post' THEN LEAST(10, round(3 * ln(1 + comment_count)))::int ELSE 0 END AS reach_pts,
         round(abs(COALESCE(sentiment_score, 0)) * confidence * 15)::int AS strength_pts,
         CASE WHEN len >= 300 THEN 8 WHEN len >= 120 THEN 4 WHEN len < 15 THEN -15 WHEN len < 40 THEN -10 ELSE 0 END AS detail_pts,
         CASE WHEN posted_at > now() - interval '30 days' THEN 8 WHEN posted_at > now() - interval '180 days' THEN 4
              WHEN posted_at < now() - interval '365 days' THEN -5 ELSE 0 END AS recency_pts
       FROM base
     ), scored AS (
       SELECT *, LEAST(100, GREATEST(0, topic_pts + CASE WHEN urgent THEN 15 ELSE 0 END + reach_pts + strength_pts + detail_pts + recency_pts)) AS total
       FROM pts
     )
     INSERT INTO feedback_importance (analysis_id, workspace_id, company_id, importance, importance_score, reasons, computed_at)
     SELECT analysis_id, workspace_id, company_id,
            CASE WHEN total >= $3 THEN 'important' ELSE 'unimportant' END, total,
            array_remove(ARRAY[
              CASE WHEN topic IN ('security','billing','reliability','customer_support','pricing','product_quality') THEN 'topic: ' || replace(topic, '_', ' ') END,
              CASE WHEN urgent THEN 'urgent wording (refund, cancel, bug, crash…)' END,
              CASE WHEN score >= 10 THEN score || ' upvotes' END,
              CASE WHEN content_type = 'post' AND comment_count >= 15 THEN comment_count || ' comments in the thread' END,
              CASE WHEN abs(COALESCE(sentiment_score, 0)) >= 0.7 AND confidence >= 0.8 THEN 'strongly negative' END,
              CASE WHEN len >= 300 THEN 'detailed' END,
              CASE WHEN posted_at > now() - interval '30 days' THEN 'recent' END,
              CASE WHEN len < 40 THEN 'very short' END,
              CASE WHEN score <= 1 AND NOT urgent AND total < $3 THEN 'low engagement' END,
              CASE WHEN posted_at < now() - interval '365 days' THEN 'old' END
            ], NULL), now()
     FROM scored
     ON CONFLICT (analysis_id) DO UPDATE SET importance = EXCLUDED.importance, importance_score = EXCLUDED.importance_score,
       reasons = EXCLUDED.reasons, computed_at = now()`,
    [opts.companyId ?? null, SEVERE_WORDS, IMPORTANT_THRESHOLD],
  );
  return rowCount ?? 0;
}
