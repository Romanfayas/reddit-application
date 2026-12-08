/**
 * Tracked product features (e.g. "Curved display" on "iPhone 20") with per-feature sentiment.
 * Each post/comment mentioning a feature is judged separately for THAT feature, so positive and
 * negative feedback can be shown per feature.
 */
import { Router } from "express";
import { z } from "zod";
import { db, tx } from "@rci/database";
import { enqueueCompanyCollection, featureTerms, syncFeatureMentions } from "@rci/core";
import { compactTerm } from "@rci/shared";
import { notFound, parse } from "../lib/errors.js";
import { requireAuth } from "../middleware/auth.js";
import { companyAccess, featureAccess } from "../middleware/tenant.js";

const terms = z.array(z.string().trim().min(2).max(60)).max(15);
const createSchema = z.object({
  name: z.string().trim().min(2).max(120),
  product: z.string().trim().max(120).optional().or(z.literal("").transform(() => undefined)),
  matchTerms: terms.default([]),
  searchReddit: z.boolean().default(true),
});
const updateSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  product: z.string().trim().max(120).nullable().optional(),
  matchTerms: terms.optional(),
});

const SENTIMENTS = ["positive", "negative", "mixed", "neutral"] as const;

export const featuresRouter = Router();
featuresRouter.use(requireAuth);

featuresRouter.get("/companies/:companyId/features", companyAccess(), async (req, res) => {
  const params = [req.tenant!.workspaceId, req.tenant!.companyId];
  const { rows } = await db().query(
    `SELECT f.id, f.name, f.product, f.match_terms, f.keyword_id, f.created_at,
            count(fm.id)::int AS mentions,
            count(fm.id) FILTER (WHERE fm.status IN ('pending','processing'))::int AS pending,
            count(fm.id) FILTER (WHERE fm.status = 'failed')::int AS failed,
            count(fm.id) FILTER (WHERE fm.status = 'completed' AND fm.is_about_feature)::int AS about,
            count(fm.id) FILTER (WHERE fm.status = 'completed' AND NOT fm.is_about_feature)::int AS not_about,
            count(fm.id) FILTER (WHERE fm.is_about_feature AND fm.sentiment = 'positive')::int AS positive,
            count(fm.id) FILTER (WHERE fm.is_about_feature AND fm.sentiment = 'negative')::int AS negative,
            count(fm.id) FILTER (WHERE fm.is_about_feature AND fm.sentiment = 'mixed')::int AS mixed,
            count(fm.id) FILTER (WHERE fm.is_about_feature AND fm.sentiment = 'neutral')::int AS neutral
     FROM company_features f LEFT JOIN feature_mentions fm ON fm.feature_id = f.id
     WHERE f.workspace_id = $1 AND f.company_id = $2 AND f.status = 'active'
     GROUP BY f.id ORDER BY f.created_at`,
    params,
  );
  // Latest Reddit search run for each feature's keyword (queued / running / failed / succeeded).
  const { rows: searches } = await db().query(
    `SELECT DISTINCT ON (cj.keyword_id) cj.keyword_id, cj.status, cj.error_code, cj.discovered_count, cj.completed_at
     FROM collection_jobs cj JOIN company_features f ON f.keyword_id = cj.keyword_id
     WHERE f.workspace_id = $1 AND f.company_id = $2 AND f.status = 'active'
     ORDER BY cj.keyword_id, cj.created_at DESC`,
    params,
  );
  // Top 3 positive and negative reasons per feature, most-upvoted first.
  const { rows: tops } = await db().query(
    `SELECT * FROM (
       SELECT fm.feature_id, fm.sentiment, fm.reason, v.score, v.content_type, v.company_post_id,
              row_number() OVER (PARTITION BY fm.feature_id, fm.sentiment ORDER BY v.score DESC NULLS LAST, fm.id) AS rn
       FROM feature_mentions fm JOIN v_company_feedback v ON v.analysis_id = fm.analysis_id
       WHERE fm.workspace_id = $1 AND fm.company_id = $2 AND fm.status = 'completed' AND fm.is_about_feature
         AND fm.sentiment IN ('positive','negative') AND fm.reason IS NOT NULL
     ) x WHERE rn <= 3`,
    params,
  );
  res.json({
    data: rows.map((f) => {
      const judged = f.positive + f.negative + f.mixed + f.neutral;
      return {
        ...f,
        netSentiment: judged ? Math.round(((f.positive - f.negative) / judged) * 1000) / 10 : null,
        search: searches.find((s) => s.keyword_id === f.keyword_id) ?? null,
        topPositive: tops.filter((t) => t.feature_id === f.id && t.sentiment === "positive"),
        topNegative: tops.filter((t) => t.feature_id === f.id && t.sentiment === "negative"),
      };
    }),
  });
});

featuresRouter.post("/companies/:companyId/features", companyAccess("analyst"), async (req, res) => {
  const body = parse(createSchema, req.body);
  const { workspaceId, companyId } = { workspaceId: req.tenant!.workspaceId, companyId: req.tenant!.companyId! };
  const { rows: [company] } = await db().query("SELECT company_name, status FROM monitored_companies WHERE id = $1", [companyId]);
  const featureId = await tx(async (client) => {
    let keywordId: number | null = null;
    if (body.searchReddit) {
      // e.g. "iPhone 20 curved display" — Reddit search ANDs the words, so this finds posts about the feature.
      const query = `${body.product ?? company.company_name} ${body.name}`.replace(/\s+/g, " ").trim();
      const { rows: [k] } = await client.query(
        `INSERT INTO search_keywords (workspace_id, company_id, keyword, search_scope) VALUES ($1,$2,$3,'global')
         ON CONFLICT (company_id, lower(keyword)) DO UPDATE SET is_active = true, updated_at = now() RETURNING id`,
        [workspaceId, companyId, query],
      );
      keywordId = k.id;
    }
    const { rows: [f] } = await client.query(
      `INSERT INTO company_features (workspace_id, company_id, name, product, match_terms, keyword_id)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [workspaceId, companyId, body.name, body.product ?? null, JSON.stringify(body.matchTerms), keywordId],
    );
    return f.id as number;
  });
  const linked = await syncFeatureMentions(companyId, featureId);
  if (body.searchReddit && company.status === "active") await enqueueCompanyCollection(workspaceId, companyId);
  res.status(201).json({ id: featureId, linkedMentions: linked });
});

featuresRouter.patch("/features/:featureId", featureAccess("analyst"), async (req, res) => {
  const body = parse(updateSchema, req.body);
  const { rowCount } = await db().query(
    `UPDATE company_features SET name = COALESCE($3, name), product = CASE WHEN $4::boolean THEN $5 ELSE product END,
       match_terms = COALESCE($6::jsonb, match_terms), updated_at = now()
     WHERE id = $1 AND workspace_id = $2 AND status = 'active'`,
    [req.params.featureId, req.tenant!.workspaceId, body.name ?? null, body.product !== undefined, body.product ?? null,
      body.matchTerms ? JSON.stringify(body.matchTerms) : null],
  );
  if (!rowCount) throw notFound("Feature");
  const linked = await syncFeatureMentions(req.tenant!.companyId!, Number(req.params.featureId));
  res.json({ linkedMentions: linked });
});

featuresRouter.delete("/features/:featureId", featureAccess("analyst"), async (req, res) => {
  const { rows: [f] } = await db().query(
    "UPDATE company_features SET status = 'archived', updated_at = now() WHERE id = $1 AND workspace_id = $2 RETURNING keyword_id",
    [req.params.featureId, req.tenant!.workspaceId],
  );
  // Stop the feature's own Reddit search unless another active feature uses it.
  if (f?.keyword_id) {
    await db().query(
      `UPDATE search_keywords SET is_active = false, updated_at = now() WHERE id = $1
       AND NOT EXISTS (SELECT 1 FROM company_features WHERE keyword_id = $1 AND status = 'active')`, [f.keyword_id]);
  }
  res.status(204).end();
});

/** One feature's feedback, filtered by the sentiment toward that feature. */
featuresRouter.get("/companies/:companyId/features/:featureId/feedback", companyAccess(), async (req, res) => {
  const q = parse(z.object({
    sentiment: z.enum([...SENTIMENTS, "all", "not_about", "pending"]).default("all"),
    sort: z.enum(["score", "recent"]).default("score"),
    offset: z.coerce.number().int().min(0).default(0),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  }), req.query);
  const where = ["fm.workspace_id = $1", "fm.company_id = $2", "fm.feature_id = $3"];
  if (SENTIMENTS.includes(q.sentiment as (typeof SENTIMENTS)[number])) where.push(`fm.status = 'completed' AND fm.is_about_feature AND fm.sentiment = '${q.sentiment}'`);
  if (q.sentiment === "all") where.push("fm.status = 'completed' AND fm.is_about_feature");
  if (q.sentiment === "not_about") where.push("fm.status = 'completed' AND NOT fm.is_about_feature");
  if (q.sentiment === "pending") where.push("fm.status IN ('pending','processing','failed')");
  const { rows } = await db().query(
    `SELECT v.analysis_id, v.content_type, v.company_post_id, v.company_comment_id, v.provider_name, v.subreddit, v.title, v.body,
            v.permalink, v.item_permalink, v.score, v.comment_count, v.posted_at, v.post_posted_at, v.content_status, v.media,
            fm.id AS mention_id, fm.match_reason, fm.status AS feature_status, fm.is_about_feature,
            fm.sentiment AS feature_sentiment, fm.sentiment_score AS feature_score, fm.confidence AS feature_confidence, fm.reason
     FROM feature_mentions fm JOIN v_company_feedback v ON v.analysis_id = fm.analysis_id
     WHERE ${where.join(" AND ")}
     ORDER BY ${q.sort === "score" ? "v.score DESC NULLS LAST" : "v.posted_at DESC"}, fm.id DESC
     LIMIT $4 OFFSET $5`,
    [req.tenant!.workspaceId, req.tenant!.companyId, Number(req.params.featureId), q.limit + 1, q.offset],
  );
  res.json({ data: rows.slice(0, q.limit), hasMore: rows.length > q.limit });
});

/** Features people discuss (noticed by the general analysis) that aren't tracked yet. */
featuresRouter.get("/companies/:companyId/feature-suggestions", companyAccess(), async (req, res) => {
  const params = [req.tenant!.workspaceId, req.tenant!.companyId];
  const [{ rows: counts }, { rows: tracked }] = await Promise.all([
    db().query(
      `SELECT x AS name, count(*)::int AS mentions FROM sentiment_analyses sa, jsonb_array_elements_text(sa.features_mentioned) x
       WHERE sa.workspace_id = $1 AND sa.company_id = $2 AND sa.is_relevant
       GROUP BY x ORDER BY count(*) DESC LIMIT 200`, params),
    db().query("SELECT name, match_terms FROM company_features WHERE workspace_id = $1 AND company_id = $2 AND status = 'active'", params),
  ]);
  const trackedKeys = new Set(tracked.flatMap((t) => featureTerms(t).map(compactTerm)));
  // Merge spelling variants ("200MP camera" / "200 mp camera") by their compact form.
  const merged = new Map<string, { name: string; mentions: number }>();
  for (const c of counts) {
    const key = compactTerm(c.name);
    if (!key || trackedKeys.has(key)) continue;
    const m = merged.get(key);
    if (m) m.mentions += c.mentions; else merged.set(key, { name: c.name, mentions: c.mentions });
  }
  res.json({ data: [...merged.values()].sort((a, b) => b.mentions - a.mentions).slice(0, 20) });
});
