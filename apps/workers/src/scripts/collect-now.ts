/**
 * Run a company's collection ONCE in this process, optionally with a different Reddit provider
 * than the running workers (e.g. when one provider is out of credits):
 *
 *   REDDIT_PROVIDER=rapidapi pnpm --filter @rci/workers collect:now -- --company 12 --features-only --comments 8
 *
 * --features-only  only the Reddit searches created for tracked features
 * --comments N     afterwards fetch comment threads for the N most-upvoted new posts that have comments
 */
import type { Job } from "bullmq";
import { closeQueues, syncFeatureMentions } from "@rci/core";
import { closeDb, db } from "@rci/database";
import { getRedditProvider } from "@rci/reddit-provider";
import { createLogger, type CommentJobPayload, type SearchJobPayload } from "@rci/shared";
import { searchProcessor } from "../processors/search.js";
import { commentsProcessor } from "../processors/comments.js";

const log = createLogger("collect-now");
const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
const fakeJob = <T>(data: T) => ({ data, opts: { attempts: 1 }, attemptsMade: 0, moveToDelayed: async () => undefined } as unknown as Job<T>);

async function main() {
  const companyId = Number(arg("--company"));
  if (!companyId) throw new Error("--company <id> is required");
  const featuresOnly = process.argv.includes("--features-only");
  const maxThreads = Number(arg("--comments") ?? 0);
  const provider = getRedditProvider();
  console.log(`provider: ${provider.name}`);

  const { rows: [company] } = await db().query("SELECT id, workspace_id, status FROM monitored_companies WHERE id = $1", [companyId]);
  if (!company || company.status !== "active") throw new Error("company not found or not active");
  const { rows: keywords } = await db().query(
    `SELECT k.id, k.keyword FROM search_keywords k WHERE k.company_id = $1 AND k.is_active
     ${featuresOnly ? "AND EXISTS (SELECT 1 FROM company_features f WHERE f.keyword_id = k.id AND f.status = 'active')" : ""}`,
    [companyId],
  );
  const search = searchProcessor(log);
  for (const k of process.argv.includes("--no-search") ? [] : keywords) {
    const { rows: [job] } = await db().query(
      `INSERT INTO collection_jobs (workspace_id, company_id, keyword_id, job_type, status) VALUES ($1,$2,$3,'global_search','queued') RETURNING id`,
      [company.workspace_id, companyId, k.id],
    );
    const payload: SearchJobPayload = { workspaceId: company.workspace_id, companyId, collectionJobId: job.id, keywordId: k.id, subredditId: null, jobType: "global_search" };
    try {
      const r = await search(fakeJob(payload));
      console.log(`search "${k.keyword}":`, r);
    } catch (e) { console.log(`search "${k.keyword}" failed:`, e instanceof Error ? e.message : e); }
  }

  if (maxThreads > 0) {
    const { rows: posts } = await db().query(
      `SELECT cp.id, cp.reddit_post_id FROM company_posts cp JOIN reddit_posts rp ON rp.id = cp.reddit_post_id
       WHERE cp.company_id = $1 AND cp.comments_fetched_at IS NULL AND COALESCE(rp.comment_count, 0) > 0
       ORDER BY EXISTS (SELECT 1 FROM feature_mentions fm JOIN sentiment_analyses sa ON sa.id = fm.analysis_id
                        WHERE sa.company_post_id = cp.id) DESC,   -- threads about tracked features first
                rp.comment_count DESC NULLS LAST LIMIT $2`,
      [companyId, maxThreads],
    );
    const comments = commentsProcessor(log);
    for (const p of posts) {
      const payload: CommentJobPayload = { workspaceId: company.workspace_id, companyId, companyPostId: p.id, redditPostId: p.reddit_post_id };
      try { const r = await comments(fakeJob(payload)); console.log(`comments for post ${p.id}:`, { fetched: (r as { fetched?: number }).fetched }); }
      catch (e) { console.log(`comments for post ${p.id} failed:`, e instanceof Error ? e.message : e); }
    }
  }
  console.log("feature mentions linked:", await syncFeatureMentions(companyId));
  await closeQueues();
  await closeDb();
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
