import { db } from "@rci/database";
import { enqueueSearch } from "./queues.js";

export interface EnqueueResult { created: number; skipped: number }

/**
 * Create collection_jobs rows for every active keyword (global) and every
 * active subreddit × keyword pair (subreddit search), then enqueue them.
 * A configuration that already has a queued/running job is skipped.
 */
export async function enqueueCompanyCollection(workspaceId: number, companyId: number): Promise<EnqueueResult> {
  const pool = db();
  const company = await pool.query(
    "SELECT id FROM monitored_companies WHERE id = $1 AND workspace_id = $2 AND status = 'active'",
    [companyId, workspaceId],
  );
  if (!company.rowCount) return { created: 0, skipped: 0 };

  const keywords = (await pool.query(
    "SELECT id, search_scope FROM search_keywords WHERE company_id = $1 AND workspace_id = $2 AND is_active",
    [companyId, workspaceId],
  )).rows as { id: number; search_scope: string }[];
  const subreddits = (await pool.query(
    "SELECT id, mode FROM monitored_subreddits WHERE company_id = $1 AND workspace_id = $2 AND is_active",
    [companyId, workspaceId],
  )).rows as { id: number; mode: "search" | "all_posts" }[];

  const busy = new Set(
    (await pool.query(
      `SELECT COALESCE(keyword_id, 0) AS kw, COALESCE(subreddit_id, 0) AS sub FROM collection_jobs
       WHERE company_id = $1 AND workspace_id = $2 AND status IN ('pending','queued','running','retry_wait')`,
      [companyId, workspaceId],
    )).rows.map((r) => `${r.kw}:${r.sub}`),
  );

  type Plan = { keywordId: number | null; subredditId: number | null; jobType: "global_search" | "subreddit_search" | "subreddit_feed" };
  const plans: Plan[] = [];
  // Followed subreddits: collect every post, no keyword needed.
  for (const s of subreddits) if (s.mode === "all_posts") plans.push({ keywordId: null, subredditId: s.id, jobType: "subreddit_feed" });
  // Keywords: across Reddit, and inside subreddits monitored in "search" mode.
  for (const k of keywords) {
    if (k.search_scope !== "subreddit") plans.push({ keywordId: k.id, subredditId: null, jobType: "global_search" });
    if (k.search_scope !== "global") {
      for (const s of subreddits) if (s.mode === "search") plans.push({ keywordId: k.id, subredditId: s.id, jobType: "subreddit_search" });
    }
  }

  let created = 0, skipped = 0;
  for (const plan of plans) {
    if (busy.has(`${plan.keywordId ?? 0}:${plan.subredditId ?? 0}`)) { skipped++; continue; }
    const jobType = plan.jobType;
    const { rows } = await pool.query(
      `INSERT INTO collection_jobs (workspace_id, company_id, keyword_id, subreddit_id, job_type, status)
       VALUES ($1, $2, $3, $4, $5, 'queued') RETURNING id`,
      [workspaceId, companyId, plan.keywordId, plan.subredditId, jobType],
    );
    await enqueueSearch({
      workspaceId, companyId, collectionJobId: rows[0].id, keywordId: plan.keywordId,
      subredditId: plan.subredditId, jobType,
    });
    created++;
  }
  return { created, skipped };
}
