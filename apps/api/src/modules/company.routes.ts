import { Router } from "express";
import { z } from "zod";
import { db, tx } from "@rci/database";
import { enqueueCompanyCollection, enqueueSentiment, redis } from "@rci/core";
import { getRedditProvider } from "@rci/reddit-provider";
import { aiConfigProblem, aiEnabled, env, isValidSubredditName, normalizeKeyword, normalizeSubreddit, usesBatchRunner } from "@rci/shared";
import { AppError, notFound, parse } from "../lib/errors.js";
import { requireAuth } from "../middleware/auth.js";
import { companyAccess, keywordAccess, subredditAccess, workspaceAccess } from "../middleware/tenant.js";

const subredditName = z.string().transform(normalizeSubreddit).refine(isValidSubredditName, "Invalid subreddit name");
const keyword = z.string().transform(normalizeKeyword).pipe(z.string().min(2).max(255));
const scope = z.enum(["global", "subreddit", "both"]);

const createCompanySchema = z.object({
  companyName: z.string().trim().min(1).max(255),
  website: z.string().trim().url().max(500).optional().or(z.literal("").transform(() => undefined)),
  description: z.string().trim().max(2000).optional(),
  industry: z.string().trim().max(100).optional(),
  aliases: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
  keywords: z.array(keyword).max(25).default([]),
  /** Subreddits searched for the company's keywords. */
  subreddits: z.array(subredditName).max(25).default([]),
  /** Subreddits followed completely: every post is collected (e.g. the company's own community). */
  followSubreddits: z.array(subredditName).max(25).default([]),
  startCollection: z.boolean().default(true),
});
const updateCompanySchema = createCompanySchema
  .pick({ companyName: true, website: true, description: true, industry: true, aliases: true })
  .partial();

const COMPANY_COLUMNS = `mc.id, mc.workspace_id, mc.company_name, mc.website, mc.description, mc.industry,
  mc.brand_aliases AS aliases, mc.status, mc.last_collected_at, mc.created_at`;

/** Company with all-time headline counts. */
async function companySummary(workspaceId: number, companyId?: number) {
  const { rows } = await db().query(
    `SELECT ${COMPANY_COLUMNS},
       (SELECT count(*) FROM search_keywords k WHERE k.company_id = mc.id AND k.is_active)::int AS keyword_count,
       (SELECT count(*) FROM monitored_subreddits s WHERE s.company_id = mc.id AND s.is_active)::int AS subreddit_count,
       s.relevant_posts, s.relevant_comments, s.positive, s.negative, s.classified, s.pending,
       s.collected_posts, s.collected_comments, s.collected_post_score
     FROM monitored_companies mc
     LEFT JOIN LATERAL (
       SELECT
         count(*) FILTER (WHERE is_relevant AND content_type = 'post')::int    AS relevant_posts,
         count(*) FILTER (WHERE is_relevant AND content_type = 'comment')::int AS relevant_comments,
         count(*) FILTER (WHERE is_relevant AND sentiment = 'positive')::int   AS positive,
         count(*) FILTER (WHERE is_relevant AND sentiment = 'negative')::int   AS negative,
         count(*) FILTER (WHERE is_relevant AND analysis_status = 'completed')::int AS classified,
         count(*) FILTER (WHERE analysis_status IN ('pending','processing'))::int AS pending,
         count(*) FILTER (WHERE content_type = 'post')::int AS collected_posts,
         count(*) FILTER (WHERE content_type = 'comment' AND content_status = 'available')::int AS collected_comments,
         COALESCE(sum(score) FILTER (WHERE content_type = 'post'), 0)::int AS collected_post_score
       FROM v_company_feedback f
       WHERE f.workspace_id = mc.workspace_id AND f.company_id = mc.id AND f.posted_at <= now()
     ) s ON true
     WHERE mc.workspace_id = $1 AND mc.status <> 'archived' ${companyId ? "AND mc.id = $2" : ""}
     ORDER BY mc.created_at DESC`,
    companyId ? [workspaceId, companyId] : [workspaceId],
  );
  return rows.map((r) => ({
    ...r,
    net_sentiment: r.classified ? Math.round(((r.positive - r.negative) / r.classified) * 1000) / 10 : null,
  }));
}

export const companyRouter = Router();
companyRouter.use(requireAuth);

// ------------------------------------------------------------------ companies
companyRouter.get("/workspaces/:workspaceId/companies", workspaceAccess(), async (req, res) => {
  res.json({ data: await companySummary(req.tenant!.workspaceId) });
});

companyRouter.post("/workspaces/:workspaceId/companies", workspaceAccess("analyst"), async (req, res) => {
  const body = parse(createCompanySchema, req.body);
  const workspaceId = req.tenant!.workspaceId;
  // Searching a company that is already tracked opens it instead of creating a duplicate.
  const { rows: [existing] } = await db().query(
    "SELECT id FROM monitored_companies WHERE workspace_id = $1 AND lower(company_name) = lower($2) AND status <> 'archived'",
    [workspaceId, body.companyName],
  );
  if (existing) {
    const [company] = await companySummary(workspaceId, existing.id);
    res.status(200).json({ ...company, existing: true });
    return;
  }
  // "r/name" (as the company name or a keyword) means: follow that subreddit, not a text search.
  const isSub = (s: string) => /^\/?r\/[a-z0-9_]{2,21}\/?$/i.test(s.trim());
  const follow = new Set(body.followSubreddits);
  if (isSub(body.companyName)) follow.add(normalizeSubreddit(body.companyName));
  for (const k of body.keywords) if (isSub(k)) follow.add(normalizeSubreddit(k));
  const textKeywords = body.keywords.filter((k) => !isSub(k));
  const seen = new Set<string>();
  const keywords = (textKeywords.length ? textKeywords : isSub(body.companyName) ? [] : [normalizeKeyword(body.companyName)])
    .filter((k) => (seen.has(k.toLowerCase()) ? false : (seen.add(k.toLowerCase()), true)));
  const subreddits = [...new Set(body.subreddits)].filter((s) => !follow.has(s));

  const companyId = await tx(async (client) => {
    const { rows: [c] } = await client.query(
      `INSERT INTO monitored_companies (workspace_id, company_name, website, description, industry, brand_aliases, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [workspaceId, body.companyName, body.website ?? null, body.description ?? null, body.industry ?? null,
        JSON.stringify(body.aliases), body.startCollection ? "active" : "paused"],
    );
    for (const k of keywords) {
      await client.query(
        "INSERT INTO search_keywords (workspace_id, company_id, keyword, search_scope) VALUES ($1,$2,$3,'both')",
        [workspaceId, c.id, k],
      );
    }
    for (const s of subreddits) {
      await client.query(
        "INSERT INTO monitored_subreddits (workspace_id, company_id, subreddit_name, mode) VALUES ($1,$2,$3,'search')",
        [workspaceId, c.id, s],
      );
    }
    for (const s of follow) {
      await client.query(
        "INSERT INTO monitored_subreddits (workspace_id, company_id, subreddit_name, mode) VALUES ($1,$2,$3,'all_posts')",
        [workspaceId, c.id, s],
      );
    }
    return c.id as number;
  });

  const collection = body.startCollection ? await enqueueCompanyCollection(workspaceId, companyId) : { created: 0, skipped: 0 };
  const [company] = await companySummary(workspaceId, companyId);
  res.status(201).json({ ...company, collection });
});

companyRouter.get("/companies/:companyId", companyAccess(), async (req, res) => {
  const [company] = await companySummary(req.tenant!.workspaceId, req.tenant!.companyId);
  if (!company) throw notFound("Company");
  res.json(company);
});

companyRouter.patch("/companies/:companyId", companyAccess("analyst"), async (req, res) => {
  const body = parse(updateCompanySchema, req.body);
  const { rowCount } = await db().query(
    `UPDATE monitored_companies SET
       company_name = COALESCE($3, company_name), website = COALESCE($4, website),
       description = COALESCE($5, description), industry = COALESCE($6, industry),
       brand_aliases = COALESCE($7::jsonb, brand_aliases), updated_at = now()
     WHERE id = $1 AND workspace_id = $2 AND status <> 'archived'`,
    [req.tenant!.companyId, req.tenant!.workspaceId, body.companyName ?? null, body.website ?? null,
      body.description ?? null, body.industry ?? null, body.aliases ? JSON.stringify(body.aliases) : null],
  );
  if (!rowCount) throw notFound("Company");
  const [company] = await companySummary(req.tenant!.workspaceId, req.tenant!.companyId);
  res.json(company);
});

companyRouter.delete("/companies/:companyId", companyAccess("admin"), async (req, res) => {
  await db().query(
    "UPDATE monitored_companies SET status = 'archived', updated_at = now() WHERE id = $1 AND workspace_id = $2",
    [req.tenant!.companyId, req.tenant!.workspaceId],
  );
  await cancelOpenJobs(req.tenant!.workspaceId, req.tenant!.companyId!);
  res.status(204).end();
});

// ------------------------------------------------------------------ keywords
companyRouter.get("/companies/:companyId/keywords", companyAccess(), async (req, res) => {
  const { rows } = await db().query(
    "SELECT id, keyword, search_scope, is_active, created_at FROM search_keywords WHERE company_id = $1 AND workspace_id = $2 ORDER BY id",
    [req.tenant!.companyId, req.tenant!.workspaceId],
  );
  res.json({ data: rows });
});

companyRouter.post("/companies/:companyId/keywords", companyAccess("analyst"), async (req, res) => {
  const body = parse(z.object({ keyword, searchScope: scope.default("both") }), req.body);
  const { rows: [k] } = await db().query(
    `INSERT INTO search_keywords (workspace_id, company_id, keyword, search_scope) VALUES ($1,$2,$3,$4)
     RETURNING id, keyword, search_scope, is_active, created_at`,
    [req.tenant!.workspaceId, req.tenant!.companyId, body.keyword, body.searchScope],
  );
  res.status(201).json(k);
});

companyRouter.patch("/keywords/:keywordId", keywordAccess(), async (req, res) => {
  const body = parse(z.object({ searchScope: scope.optional(), isActive: z.boolean().optional() }), req.body);
  const { rows: [k] } = await db().query(
    `UPDATE search_keywords SET search_scope = COALESCE($3, search_scope), is_active = COALESCE($4, is_active), updated_at = now()
     WHERE id = $1 AND workspace_id = $2 RETURNING id, keyword, search_scope, is_active, created_at`,
    [req.params.keywordId, req.tenant!.workspaceId, body.searchScope ?? null, body.isActive ?? null],
  );
  res.json(k);
});

companyRouter.delete("/keywords/:keywordId", keywordAccess(), async (req, res) => {
  // Disable rather than delete so discovery attribution history is preserved.
  await db().query("UPDATE search_keywords SET is_active = false, updated_at = now() WHERE id = $1 AND workspace_id = $2",
    [req.params.keywordId, req.tenant!.workspaceId]);
  res.status(204).end();
});

// ---------------------------------------------------------------- communities
companyRouter.get("/companies/:companyId/communities", companyAccess(), async (req, res) => {
  const { rows } = await db().query(
    `SELECT cc.subreddit_name, cc.display_name, cc.title, cc.public_description, cc.subscribers, cc.weekly_visitors,
            cc.icon_url, cc.subreddit_type, cc.over_18, cc.community_created_at, cc.match_type,
            ms.id AS monitored_id, ms.mode, COALESCE(ms.is_active, false) AS monitored_active,
            (SELECT count(*) FROM company_posts cp JOIN reddit_posts rp ON rp.id = cp.reddit_post_id
             WHERE cp.company_id = cc.company_id AND rp.subreddit_name = cc.subreddit_name)::int AS collected_posts
     FROM company_communities cc
     LEFT JOIN monitored_subreddits ms ON ms.company_id = cc.company_id AND ms.subreddit_name = cc.subreddit_name
     WHERE cc.workspace_id = $1 AND cc.company_id = $2
     ORDER BY (cc.match_type = 'exact') DESC, cc.rank ASC LIMIT 20`,
    [req.tenant!.workspaceId, req.tenant!.companyId],
  );
  res.json({ data: rows.map((r) => ({ ...r, following: r.monitored_active && r.mode === "all_posts" })) });
});

/** One community in the company's context: Reddit metadata (if discovered) + what has been collected from it. */
companyRouter.get("/companies/:companyId/communities/:subreddit", companyAccess(), async (req, res) => {
  const sub = normalizeSubreddit(String(req.params.subreddit));
  if (!isValidSubredditName(sub)) throw new AppError(400, "invalid_subreddit", "Invalid subreddit name");
  const params = [req.tenant!.workspaceId, req.tenant!.companyId, sub];
  const [meta, monitored, stats] = await Promise.all([
    db().query(
      `SELECT display_name, title, public_description, subscribers, weekly_visitors, icon_url, subreddit_type, over_18,
              community_created_at, match_type
       FROM company_communities WHERE workspace_id = $1 AND company_id = $2 AND subreddit_name = $3`, params),
    db().query(
      `SELECT id, mode, is_active FROM monitored_subreddits WHERE workspace_id = $1 AND company_id = $2 AND subreddit_name = $3`, params),
    db().query(
      `SELECT count(*) FILTER (WHERE f.content_type = 'post')::int AS posts,
              count(*) FILTER (WHERE f.content_type = 'comment' AND f.content_status = 'available')::int AS comments,
              COALESCE(sum(f.score) FILTER (WHERE f.content_type = 'post'), 0)::int AS post_score,
              min(f.posted_at) FILTER (WHERE f.content_type = 'post') AS oldest_post,
              max(f.posted_at) FILTER (WHERE f.content_type = 'post') AS newest_post
       FROM v_company_feedback f WHERE f.workspace_id = $1 AND f.company_id = $2 AND f.subreddit = $3`, params),
  ]);
  const m = monitored.rows[0];
  res.json({
    subreddit: sub,
    community: meta.rows[0] ?? null,
    monitored: m ? { id: m.id, mode: m.mode, active: m.is_active } : null,
    following: !!m && m.is_active && m.mode === "all_posts",
    stats: stats.rows[0],
  });
});

// ---------------------------------------------------------------- subreddits
companyRouter.get("/companies/:companyId/subreddits", companyAccess(), async (req, res) => {
  const { rows } = await db().query(
    "SELECT id, subreddit_name, mode, is_active, created_at FROM monitored_subreddits WHERE company_id = $1 AND workspace_id = $2 ORDER BY id",
    [req.tenant!.companyId, req.tenant!.workspaceId],
  );
  res.json({ data: rows });
});

companyRouter.post("/companies/:companyId/subreddits", companyAccess("analyst"), async (req, res) => {
  const body = parse(z.object({ subredditName, mode: z.enum(["search", "all_posts"]).default("search") }), req.body);
  const { rows: [s] } = await db().query(
    `INSERT INTO monitored_subreddits (workspace_id, company_id, subreddit_name, mode) VALUES ($1,$2,$3,$4)
     ON CONFLICT (company_id, subreddit_name) DO UPDATE SET is_active = true, mode = EXCLUDED.mode
     RETURNING id, subreddit_name, mode, is_active, created_at`,
    [req.tenant!.workspaceId, req.tenant!.companyId, body.subredditName, body.mode],
  );
  res.status(201).json(s);
});

companyRouter.patch("/subreddits/:subredditId", subredditAccess(), async (req, res) => {
  const body = parse(z.object({ mode: z.enum(["search", "all_posts"]).optional(), isActive: z.boolean().optional() }), req.body);
  const { rows: [s] } = await db().query(
    `UPDATE monitored_subreddits SET mode = COALESCE($3, mode), is_active = COALESCE($4, is_active)
     WHERE id = $1 AND workspace_id = $2 RETURNING id, subreddit_name, mode, is_active, created_at`,
    [req.params.subredditId, req.tenant!.workspaceId, body.mode ?? null, body.isActive ?? null],
  );
  res.json(s);
});

companyRouter.delete("/subreddits/:subredditId", subredditAccess(), async (req, res) => {
  await db().query("UPDATE monitored_subreddits SET is_active = false WHERE id = $1 AND workspace_id = $2",
    [req.params.subredditId, req.tenant!.workspaceId]);
  res.status(204).end();
});

// ---------------------------------------------------------------- collection
async function cancelOpenJobs(workspaceId: number, companyId: number) {
  await db().query(
    `UPDATE collection_jobs SET status = 'cancelled', completed_at = now()
     WHERE workspace_id = $1 AND company_id = $2 AND status IN ('pending','queued','retry_wait')`,
    [workspaceId, companyId],
  );
}

companyRouter.post("/companies/:companyId/collection/start", companyAccess("analyst"), async (req, res) => {
  const { rowCount } = await db().query(
    "UPDATE monitored_companies SET status = 'active', updated_at = now() WHERE id = $1 AND workspace_id = $2 AND status <> 'archived'",
    [req.tenant!.companyId, req.tenant!.workspaceId],
  );
  if (!rowCount) throw notFound("Company");
  const result = await enqueueCompanyCollection(req.tenant!.workspaceId, req.tenant!.companyId!);
  res.status(202).json({ status: "active", ...result });
});

companyRouter.post("/companies/:companyId/collection/pause", companyAccess("analyst"), async (req, res) => {
  await db().query(
    "UPDATE monitored_companies SET status = 'paused', updated_at = now() WHERE id = $1 AND workspace_id = $2 AND status = 'active'",
    [req.tenant!.companyId, req.tenant!.workspaceId],
  );
  await cancelOpenJobs(req.tenant!.workspaceId, req.tenant!.companyId!);
  res.json({ status: "paused" });
});

companyRouter.post("/companies/:companyId/collection/backfill", companyAccess("analyst"), async () => {
  const caps = getRedditProvider().capabilities;
  throw new AppError(501, "not_implemented",
    caps.maxHistoryDays === null
      ? "Historical backfill is unavailable until the provider's lookback limit is confirmed"
      : "Historical backfill is planned for a later phase");
});

companyRouter.get("/companies/:companyId/collection/status", companyAccess(), async (req, res) => {
  const params = [req.tenant!.workspaceId, req.tenant!.companyId];
  // Someone is looking at this company: the AI runner analyses its items first for the next 90 s.
  await redis().zadd("ai:focus", Date.now() + 90_000, String(req.tenant!.companyId)).catch(() => undefined);
  const [company, jobs, lastError, analyses, checkpoint, threads, aiError, ever, featurePending, rate, phases] = await Promise.all([
    db().query("SELECT status, last_collected_at FROM monitored_companies WHERE workspace_id = $1 AND id = $2", params),
    db().query(
      `SELECT status, count(*)::int AS count FROM collection_jobs
       WHERE workspace_id = $1 AND company_id = $2 AND created_at > now() - interval '24 hours' GROUP BY status`, params),
    db().query(
      `SELECT cj.error_code, cj.error_message, cj.created_at FROM collection_jobs cj
       WHERE cj.workspace_id = $1 AND cj.company_id = $2 AND cj.error_code IS NOT NULL
         AND cj.status IN ('failed','partial','retry_wait')
         AND NOT EXISTS (SELECT 1 FROM collection_jobs ok WHERE ok.workspace_id = cj.workspace_id AND ok.company_id = cj.company_id
                         AND ok.status IN ('succeeded','running') AND ok.created_at > cj.created_at)
       ORDER BY cj.created_at DESC LIMIT 1`, params),
    db().query(
      `SELECT analysis_status, count(*)::int AS count FROM sentiment_analyses
       WHERE workspace_id = $1 AND company_id = $2 GROUP BY analysis_status`, params),
    db().query(
      `SELECT max(last_successful_run_at) AS last_success FROM collection_checkpoints
       WHERE workspace_id = $1 AND company_id = $2`, params),
    db().query(
      `SELECT count(*)::int AS pending FROM company_posts cp JOIN reddit_posts rp ON rp.id = cp.reddit_post_id
       WHERE cp.workspace_id = $1 AND cp.company_id = $2 AND cp.comments_fetched_at IS NULL AND COALESCE(rp.comment_count, 1) > 0
         AND cp.relevance_status IN (${aiEnabled() ? "'relevant','review'" : "'relevant','review','pending'"})`, params),
    db().query(
      `SELECT error_message, updated_at FROM sentiment_analyses
       WHERE workspace_id = $1 AND company_id = $2 AND error_message IS NOT NULL AND analysis_status IN ('failed','pending')
       ORDER BY updated_at DESC LIMIT 1`, params),
    db().query(
      `SELECT EXISTS (SELECT 1 FROM collection_jobs WHERE workspace_id = $1 AND company_id = $2 AND status IN ('succeeded','partial')) AS ok`, params),
    db().query(
      `SELECT count(*)::int AS n FROM feature_mentions fm JOIN company_features f ON f.id = fm.feature_id AND f.status = 'active'
       WHERE fm.workspace_id = $1 AND fm.company_id = $2 AND fm.status IN ('pending','processing')`, params),
    // Items finished in the last 3 minutes (all companies): the runner's current speed.
    db().query(
      `SELECT ((SELECT count(*) FROM sentiment_analyses WHERE analyzed_at > now() - interval '3 minutes')
             + (SELECT count(*) FROM feature_mentions WHERE analyzed_at > now() - interval '3 minutes'))::int AS n`),
    // Work is claimed in tiers: the newest N posts first, then the other posts, then comments.
    db().query(
      `WITH pr AS (
         SELECT cp.id, row_number() OVER (ORDER BY rp.posted_at DESC) AS rn
         FROM company_posts cp JOIN reddit_posts rp ON rp.id = cp.reddit_post_id
         WHERE cp.workspace_id = $1 AND cp.company_id = $2)
       SELECT CASE WHEN sa.company_post_id IS NULL THEN 'comments' WHEN pr.rn <= $3 THEN 'priority' ELSE 'rest' END AS tier,
              count(*) FILTER (WHERE sa.analysis_status = 'completed')::int AS done, count(*)::int AS total
       FROM sentiment_analyses sa LEFT JOIN pr ON pr.id = sa.company_post_id
       WHERE sa.workspace_id = $1 AND sa.company_id = $2 GROUP BY 1`, [...params, env().AI_PRIORITY_POSTS]),
  ]);
  const phase = (tier: string) => { const r = phases.rows.find((x) => x.tier === tier); return { done: r?.done ?? 0, total: r?.total ?? 0 }; };
  const provider = getRedditProvider();
  res.json({
    status: company.rows[0]?.status,
    lastCollectedAt: company.rows[0]?.last_collected_at,
    lastSuccessfulRunAt: checkpoint.rows[0]?.last_success ?? null,
    jobsLast24h: Object.fromEntries(jobs.rows.map((r) => [r.status, r.count])),
    analyses: Object.fromEntries(analyses.rows.map((r) => [r.analysis_status, r.count])),
    threadsPending: threads.rows[0]?.pending ?? 0,
    /** false until the first collection run finishes — the UI shows a loader instead of "no data". */
    everCollected: !!ever.rows[0]?.ok,
    featurePending: featurePending.rows[0]?.n ?? 0,
    phases: { priority: phase("priority"), rest: phase("rest"), comments: phase("comments"), priorityLimit: env().AI_PRIORITY_POSTS },
    aiItemsPerMinute: Math.round(((rate.rows[0]?.n ?? 0) / 3) * 10) / 10,
    lastError: lastError.rows[0] ?? null,
    lastAnalysisError: aiError.rows[0] ? { message: aiError.rows[0].error_message, at: aiError.rows[0].updated_at } : null,
    provider: { name: provider.name, capabilities: provider.capabilities },
    ai: {
      provider: env().AI_PROVIDER, enabled: aiEnabled(), problem: aiConfigProblem(), batch: usesBatchRunner(),
      runner: usesBatchRunner() ? JSON.parse((await redis().get("ai:runner:status").catch(() => null)) ?? "null") : null,
    },
  });
});

/** Re-queue failed (and stuck) analyses, e.g. after topping up AI credits. */
companyRouter.post("/companies/:companyId/analysis/retry", companyAccess("analyst"), async (req, res) => {
  const { rows } = await db().query(
    `UPDATE sentiment_analyses SET analysis_status = 'pending', error_message = NULL, attempts = 0, updated_at = now()
     WHERE workspace_id = $1 AND company_id = $2
       AND (analysis_status = 'failed' OR (analysis_status IN ('pending','processing') AND updated_at < now() - interval '10 minutes')
            OR (analysis_status = 'pending' AND error_message IS NOT NULL))
     RETURNING id`,
    [req.tenant!.workspaceId, req.tenant!.companyId],
  );
  const stamp = Date.now().toString(36);
  for (const r of rows) await enqueueSentiment({ workspaceId: req.tenant!.workspaceId, companyId: req.tenant!.companyId!, analysisId: r.id }, stamp);
  res.status(202).json({ requeued: rows.length });
});

companyRouter.get("/companies/:companyId/collection/jobs", companyAccess(), async (req, res) => {
  const { rows } = await db().query(
    `SELECT cj.id, cj.job_type, cj.status, cj.attempts, cj.discovered_count, cj.new_count, cj.error_code, cj.error_message,
            cj.started_at, cj.completed_at, cj.created_at, sk.keyword, ms.subreddit_name
     FROM collection_jobs cj
     LEFT JOIN search_keywords sk ON sk.id = cj.keyword_id
     LEFT JOIN monitored_subreddits ms ON ms.id = cj.subreddit_id
     WHERE cj.workspace_id = $1 AND cj.company_id = $2 ORDER BY cj.created_at DESC LIMIT 100`,
    [req.tenant!.workspaceId, req.tenant!.companyId],
  );
  res.json({ data: rows });
});
