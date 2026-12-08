import type { PoolClient } from "pg";
import type { AnalysisResult } from "@rci/ai";

export const REVIEW_CONFIDENCE = 0.5;

/** Persist one completed analysis + its categories, and set the mapping's relevance. */
export async function saveAnalysis(
  client: PoolClient,
  a: { id: number; company_post_id: number | null; company_comment_id: number | null },
  r: AnalysisResult,
  meta: { model: string; inputTokens?: number | null; outputTokens?: number | null },
) {
  const relevance = !r.is_relevant ? "irrelevant" : r.confidence < REVIEW_CONFIDENCE ? "review" : "relevant";
  await client.query(
    `UPDATE sentiment_analyses SET analysis_status='completed', is_relevant=$2, target_type=$3, sentiment=$4,
       sentiment_score=$5, confidence=$6, summary=$7, model_name=$8, input_tokens=$9, output_tokens=$10,
       features_mentioned=$11, error_message=NULL, analyzed_at=now(), updated_at=now()
     WHERE id=$1`,
    [a.id, r.is_relevant, r.target_type, r.overall_sentiment, r.sentiment_score, r.confidence, r.summary,
      meta.model, meta.inputTokens ?? null, meta.outputTokens ?? null, JSON.stringify(r.features_mentioned ?? [])],
  );
  await client.query("DELETE FROM sentiment_analysis_categories WHERE analysis_id=$1", [a.id]);
  for (const c of r.categories) {
    await client.query(
      "INSERT INTO sentiment_analysis_categories (analysis_id, category, category_sentiment) VALUES ($1,$2,$3)",
      [a.id, c.name, c.sentiment],
    );
  }
  const table = a.company_post_id ? "company_posts" : "company_comments";
  await client.query(`UPDATE ${table} SET relevance_status=$2, relevance_score=$3 WHERE id=$1`,
    [a.company_post_id ?? a.company_comment_id, relevance, r.is_relevant ? r.confidence : 0]);
}
