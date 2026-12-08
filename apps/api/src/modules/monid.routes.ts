/**
 * Monid tab: customer feedback from outside Reddit, fetched through monid.ai and stored per company.
 *  GET  /companies/:id/monid        stored items (filter by source, search, sort, paging) + per-source summary + recent runs
 *  POST /companies/:id/monid/fetch  start fetching the chosen sources in the background (poll GET for progress)
 */
import crypto from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { db } from "@rci/database";
import { fetchCompanyMonid, MONID_SOURCE_INFO, MONID_SOURCES, MONID_STALE_MINUTES, monidBalance, monidFreeQuota, monidConfigured, monidPlan, redis } from "@rci/core";
import { createLogger } from "@rci/shared";
import { AppError, parse } from "../lib/errors.js";
import { requireAuth } from "../middleware/auth.js";
import { companyAccess } from "../middleware/tenant.js";

const log = createLogger("monid");
const ITEM_SOURCES = ["trustpilot_review", "reddit_post", "reddit_comment", "youtube_video", "youtube_comment", "x_post", "amazon_product"] as const;

const listQuery = z.object({
  source: z.enum(ITEM_SOURCES).optional(),
  rating: z.coerce.number().int().min(1).max(5).optional(),
  q: z.string().trim().max(200).optional(),
  sort: z.enum(["recent", "oldest", "popular", "rating_low", "rating_high"]).default("recent"),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

const ORDER: Record<z.infer<typeof listQuery>["sort"], string> = {
  recent: "posted_at DESC NULLS LAST",
  oldest: "posted_at ASC NULLS LAST",
  popular: "COALESCE(likes, 0) + COALESCE(views, 0) / 100 DESC",
  rating_low: "rating ASC NULLS LAST",
  rating_high: "rating DESC NULLS LAST",
};

export const monidRouter = Router();
monidRouter.use(requireAuth);

/** Balance is read at most once a minute (it is a live call to Monid). */
async function cachedBalance(): Promise<number | null> {
  const hit = await redis().get("monid:balance").catch(() => null);
  if (hit !== null) return hit === "null" ? null : Number(hit);
  const b = await monidBalance().catch(() => null);
  await redis().set("monid:balance", String(b), "EX", 60).catch(() => undefined);
  return b;
}

const escapeLike = (s: string) => s.replace(/[%_\\]/g, (m) => `\\${m}`);

monidRouter.get("/companies/:companyId/monid", companyAccess(), async (req, res) => {
  const q = parse(listQuery, req.query);
  const { workspaceId, companyId } = req.tenant!;
  const base = [workspaceId, companyId];
  // A run still "running" long after any real run would have finished is not coming back.
  await db().query(
    `UPDATE monid_runs SET status = 'failed', error = 'Did not finish (interrupted or timed out)', completed_at = now()
     WHERE company_id = $1 AND status = 'running' AND started_at < now() - make_interval(mins => $2)`,
    [companyId, MONID_STALE_MINUTES]);

  const where = ["workspace_id = $1", "company_id = $2"];
  const params: unknown[] = [...base];
  const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replaceAll("?", `$${params.length}`)); };
  if (q.source) add("source = ?", q.source);
  if (q.rating) add("rating = ?", q.rating);
  if (q.q) add("(body ILIKE ? OR title ILIKE ? OR author ILIKE ?)", `%${escapeLike(q.q)}%`);

  const [items, total, counts, ratings, runs, company, spent, appReddit] = await Promise.all([
    db().query(
      `SELECT id, source, external_id, parent_id, parent_title, url, author, title, body, rating, likes, comments_count, views, language, country,
              owner_reply, posted_at, fetched_at
       FROM monid_items WHERE ${where.join(" AND ")} ORDER BY ${ORDER[q.sort]}, id DESC LIMIT ${q.limit} OFFSET ${q.offset}`, params),
    db().query(`SELECT count(*)::int AS n FROM monid_items WHERE ${where.join(" AND ")}`, params),
    db().query(
      `SELECT source, count(*)::int AS n, max(fetched_at) AS last_fetched, min(posted_at) AS oldest, max(posted_at) AS newest
       FROM monid_items WHERE workspace_id = $1 AND company_id = $2 GROUP BY source`, base),
    db().query(
      `SELECT rating::int AS stars, count(*)::int AS n FROM monid_items
       WHERE workspace_id = $1 AND company_id = $2 AND source = 'trustpilot_review' AND rating IS NOT NULL GROUP BY 1 ORDER BY 1`, base),
    db().query(
      `SELECT id, batch_id, source, provider, endpoint, status, item_count, new_count, cost_usd::float AS cost_usd, error, started_at, completed_at
       FROM monid_runs WHERE workspace_id = $1 AND company_id = $2 ORDER BY started_at DESC LIMIT 40`, base),
    db().query("SELECT company_name, brand_aliases, website FROM monitored_companies WHERE workspace_id = $1 AND id = $2", base),
    db().query("SELECT COALESCE(sum(cost_usd), 0)::float AS usd, count(*)::int AS runs FROM monid_runs WHERE workspace_id = $1 AND company_id = $2", base),
    // The app's own Reddit collection (redditapis) — far larger than Monid's free Reddit search; shown for context.
    db().query(
      `SELECT count(*) FILTER (WHERE content_type = 'post')::int AS posts, count(*) FILTER (WHERE content_type = 'comment')::int AS comments,
              count(*) FILTER (WHERE analysis_status = 'completed' AND is_relevant)::int AS analysed
       FROM v_company_feedback WHERE workspace_id = $1 AND company_id = $2 AND content_status = 'available'`, base),
  ]);
  res.json({
    data: items.rows,
    total: total.rows[0].n,
    counts: Object.fromEntries(counts.rows.map((r) => [r.source, r])),
    ratings: ratings.rows,
    runs: runs.rows,
    running: runs.rows.some((r) => r.status === "running"),
    spent: spent.rows[0],
    appReddit: appReddit.rows[0],
    configured: monidConfigured(),
    balance: monidConfigured() ? await cachedBalance() : null,
    freeQuota: monidConfigured() ? await monidFreeQuota() : null,
    sources: MONID_SOURCES.map((s) => ({ id: s, ...MONID_SOURCE_INFO[s] })),
    plan: company.rows[0] ? monidPlan(company.rows[0]) : null,
  });
});

const fetchBody = z.object({ sources: z.array(z.enum(MONID_SOURCES)).min(1).max(MONID_SOURCES.length) });

monidRouter.post("/companies/:companyId/monid/fetch", companyAccess("analyst"), async (req, res) => {
  const body = parse(fetchBody, req.body);
  if (!monidConfigured()) throw new AppError(501, "monid_not_configured", "Add MONID_API_KEY to .env and restart the API to use Monid.");
  const { workspaceId } = req.tenant!;
  const companyId = req.tenant!.companyId!;
  const lockKey = `monid:fetch:${companyId}`;
  if (!(await redis().set(lockKey, "1", "EX", 600, "NX"))) {
    // A lock with no recent running run behind it was left by an interrupted fetch: take it over.
    const { rows: [live] } = await db().query(
      "SELECT 1 FROM monid_runs WHERE company_id = $1 AND status = 'running' AND started_at > now() - make_interval(mins => $2) LIMIT 1",
      [companyId, MONID_STALE_MINUTES]);
    if (live) throw new AppError(409, "monid_fetch_running", "A Monid fetch for this company is already running.");
    await redis().set(lockKey, "1", "EX", 600);
  }
  const sources = [...new Set(body.sources)];
  // Only free sources picked and the free limit is known to be used up: say when it resets instead of starting.
  const quota = await monidFreeQuota();
  const onlyFree = sources.every((s) => MONID_SOURCE_INFO[s].cost === 0);
  if (onlyFree && quota && quota.remaining <= 0) {
    await redis().del(lockKey).catch(() => undefined);
    const at = new Date(quota.resetAt);
    throw new AppError(429, "monid_free_limit",
      `Monid's free limit (${quota.limit} calls per hour, 200 per day) is used up. It resets at ${at.toISOString().slice(11, 16)} UTC (in about ${Math.max(1, Math.ceil((at.getTime() - Date.now()) / 60_000))} min). Saved data is kept.`);
  }
  const batchId = crypto.randomUUID();
  // Runs can take up to ~2 minutes; the page polls GET /monid for progress.
  void fetchCompanyMonid(workspaceId, companyId, sources, batchId)
    .catch((err) => log.error({ companyId, err: err instanceof Error ? err.message : err }, "monid fetch failed"))
    .finally(() => redis().del(lockKey, "monid:balance").catch(() => undefined));
  res.status(202).json({ batchId, sources });
});
