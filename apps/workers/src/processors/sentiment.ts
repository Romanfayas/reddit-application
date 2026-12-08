import { UnrecoverableError, type Job } from "bullmq";
import { db, tx } from "@rci/database";
import { enqueueComments } from "@rci/core";
import { getClassifier, InvalidAnalysisError } from "@rci/ai";
import type { Logger, SentimentJobPayload } from "@rci/shared";
import { saveAnalysis } from "../analysis-store.js";


/** OpenAI errors that retries cannot fix: no credits/quota, invalid key, no model access. */
function isFatalAiError(error: unknown): boolean {
  const e = error as { status?: number; code?: string; error?: { code?: string } } | null;
  const code = e?.code ?? e?.error?.code;
  return code === "insufficient_quota" || code === "invalid_api_key" || code === "model_not_found" || e?.status === 401 || e?.status === 403;
}

export function sentimentProcessor(log: Logger) {
  return async (job: Job<SentimentJobPayload>) => {
    const p = job.data;
    const pool = db();
    const { rows: [a] } = await pool.query(
      `SELECT sa.id, sa.analysis_status, sa.company_post_id, sa.company_comment_id,
              mc.company_name, mc.brand_aliases, mc.description, mc.industry, mc.website,
              f.content_type, f.subreddit, f.title, f.body, f.content_status, f.reddit_post_id
       FROM sentiment_analyses sa
       JOIN monitored_companies mc ON mc.id = sa.company_id AND mc.workspace_id = sa.workspace_id
       JOIN v_company_feedback f ON f.analysis_id = sa.id
       WHERE sa.id = $1 AND sa.workspace_id = $2 AND sa.company_id = $3`,
      [p.analysisId, p.workspaceId, p.companyId],
    );
    if (!a) throw new UnrecoverableError("analysis not found for tenant");
    if (a.analysis_status === "completed" || a.analysis_status === "skipped") return { skipped: a.analysis_status };

    const text = (a.body ?? "").trim();
    if (a.content_status !== "available" || (a.content_type === "comment" && !text)) {
      await pool.query("UPDATE sentiment_analyses SET analysis_status='skipped', updated_at=now() WHERE id=$1", [a.id]);
      return { skipped: "content unavailable" };
    }

    await pool.query("UPDATE sentiment_analyses SET analysis_status='processing', attempts = attempts + 1, updated_at=now() WHERE id=$1", [a.id]);
    const classifier = getClassifier();
    let out;
    try {
      out = await classifier.classify({
        companyName: a.company_name,
        aliases: Array.isArray(a.brand_aliases) ? a.brand_aliases : [],
        companyDescription: a.description,
        industry: a.industry,
        website: a.website,
        contentType: a.content_type,
        subreddit: a.subreddit,
        title: a.content_type === "post" ? a.title : null,
        text,
        parentPostTitle: a.content_type === "comment" ? a.title : null,
      });
    } catch (error) {
      const fatal = isFatalAiError(error);
      const finalAttempt = fatal || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      await pool.query(
        "UPDATE sentiment_analyses SET analysis_status=$2, error_message=$3, updated_at=now() WHERE id=$1",
        [a.id, finalAttempt ? "failed" : "pending", message],
      );
      log.warn({ analysisId: a.id, finalAttempt, fatal, invalidOutput: error instanceof InvalidAnalysisError }, "analysis failed");
      // Retrying cannot fix an empty account or a bad key; use "Retry failed analyses" after fixing it.
      if (fatal) throw new UnrecoverableError(message);
      throw error;
    }

    const r = out.result;
    await tx((client) => saveAnalysis(client, a, r, { model: out.model, inputTokens: out.inputTokens, outputTokens: out.outputTokens }));

    // Only fetch comment threads for posts that are actually about the company.
    if (a.content_type === "post" && r.is_relevant) {
      await enqueueComments({ workspaceId: p.workspaceId, companyId: p.companyId, companyPostId: a.company_post_id, redditPostId: a.reddit_post_id });
    }
    return { sentiment: r.overall_sentiment, relevant: r.is_relevant };
  };
}
