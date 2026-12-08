/**
 * Sentiment metrics (design doc §7.5). N = relevant items with a completed,
 * valid analysis in the period. Mixed/unknown are never folded into
 * positive/negative; posts and comments are always reported separately.
 * The date range applies to when the Reddit content was posted.
 */
import { Router } from "express";
import { z } from "zod";
import { db } from "@rci/database";
import { parse } from "../lib/errors.js";
import { dateRangeQuery, resolveRange } from "../lib/dates.js";
import { requireAuth } from "../middleware/auth.js";
import { companyAccess } from "../middleware/tenant.js";

const SCOPE = "f.workspace_id = $1 AND f.company_id = $2 AND f.posted_at BETWEEN $3 AND $4";
const RELEVANT = "f.analysis_status = 'completed' AND f.is_relevant";
/** scope=all: every collected (non-deleted) item, no AI required. scope=relevant: AI-confirmed only. */
const scopeQuery = dateRangeQuery.extend({ scope: z.enum(["relevant", "all"]).default("relevant") });
const itemFilter = (scope: "relevant" | "all") => (scope === "all" ? "f.content_status = 'available'" : RELEVANT);

const pct = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : 0);

export const analyticsRouter = Router();
analyticsRouter.use(requireAuth);

analyticsRouter.get("/companies/:companyId/sentiment/overview", companyAccess(), async (req, res) => {
  const { from, to } = resolveRange(parse(dateRangeQuery, req.query));
  const params = [req.tenant!.workspaceId, req.tenant!.companyId, from, to];
  const { rows: [s] } = await db().query(
    `SELECT
       count(*) FILTER (WHERE f.content_type = 'post')::int                           AS collected_posts,
       count(*) FILTER (WHERE f.content_type = 'comment')::int                        AS collected_comments,
       COALESCE(sum(f.score) FILTER (WHERE f.content_type = 'post'), 0)::int          AS collected_post_score,
       COALESCE(sum(f.score) FILTER (WHERE f.content_type = 'comment'), 0)::int       AS collected_comment_score,
       count(DISTINCT f.subreddit)::int                                               AS collected_subreddits,
       min(f.posted_at)                                                                AS oldest_posted_at,
       max(f.posted_at)                                                                AS newest_posted_at,
       count(*) FILTER (WHERE ${RELEVANT})::int                                       AS classified,
       count(*) FILTER (WHERE ${RELEVANT} AND f.content_type = 'post')::int           AS relevant_posts,
       count(*) FILTER (WHERE ${RELEVANT} AND f.content_type = 'comment')::int        AS relevant_comments,
       count(*) FILTER (WHERE ${RELEVANT} AND f.sentiment = 'positive')::int          AS positive,
       count(*) FILTER (WHERE ${RELEVANT} AND f.sentiment = 'negative')::int          AS negative,
       count(*) FILTER (WHERE ${RELEVANT} AND f.sentiment = 'neutral')::int           AS neutral,
       count(*) FILTER (WHERE ${RELEVANT} AND f.sentiment = 'mixed')::int             AS mixed,
       count(*) FILTER (WHERE ${RELEVANT} AND f.confidence < 0.5)::int                AS low_confidence,
       count(*) FILTER (WHERE f.analysis_status = 'completed' AND NOT f.is_relevant)::int AS irrelevant,
       count(*) FILTER (WHERE f.analysis_status IN ('pending','processing'))::int     AS pending,
       count(*) FILTER (WHERE f.analysis_status = 'failed')::int                      AS failed,
       count(*) FILTER (WHERE f.analysis_status = 'skipped')::int                     AS skipped,
       COALESCE(sum(f.score) FILTER (WHERE ${RELEVANT} AND f.content_type = 'post'), 0)::int    AS post_score_total,
       COALESCE(sum(f.score) FILTER (WHERE ${RELEVANT} AND f.content_type = 'comment'), 0)::int AS comment_score_total,
       round(avg(f.sentiment_score) FILTER (WHERE ${RELEVANT})::numeric, 3)          AS avg_sentiment_score,
       count(DISTINCT f.subreddit) FILTER (WHERE ${RELEVANT})::int                    AS subreddit_count,
       max(f.analyzed_at)                                                              AS last_analyzed_at
     FROM v_company_feedback f WHERE ${SCOPE}`,
    params,
  );
  const N = s.classified;
  res.json({
    range: { from, to },
    counts: s,
    percentages: {
      positive: pct(s.positive, N), negative: pct(s.negative, N), neutral: pct(s.neutral, N), mixed: pct(s.mixed, N),
    },
    netSentiment: N ? Math.round((pct(s.positive, N) - pct(s.negative, N)) * 10) / 10 : null,
    definitions: {
      N: "Relevant posts + comments with a completed analysis, posted within the range",
      netSentiment: "positive% − negative%",
      score: "Reddit score (upvotes − downvotes) as reported by the provider; not a count of people who agree",
    },
  });
});

analyticsRouter.get("/companies/:companyId/sentiment/trends", companyAccess(), async (req, res) => {
  const q = parse(scopeQuery.extend({ interval: z.enum(["day", "week", "month"]).default("day") }), req.query);
  const { from, to } = resolveRange(q);
  const { rows } = await db().query(
    `SELECT to_char(date_trunc('${q.interval}', f.posted_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS bucket,
       count(*) FILTER (WHERE f.sentiment = 'positive')::int AS positive,
       count(*) FILTER (WHERE f.sentiment = 'negative')::int AS negative,
       count(*) FILTER (WHERE f.sentiment = 'neutral')::int  AS neutral,
       count(*) FILTER (WHERE f.sentiment = 'mixed')::int    AS mixed,
       count(*) FILTER (WHERE f.content_type = 'post')::int    AS posts,
       count(*) FILTER (WHERE f.content_type = 'comment')::int AS comments,
       round(avg(f.sentiment_score)::numeric, 3) AS avg_score,
       COALESCE(sum(f.score), 0)::int AS score_total
     FROM v_company_feedback f WHERE ${SCOPE} AND ${itemFilter(q.scope)}
     GROUP BY 1 ORDER BY 1`,
    [req.tenant!.workspaceId, req.tenant!.companyId, from, to],
  );
  res.json({ range: { from, to }, interval: q.interval, data: rows.map((r) => {
    const total = q.scope === "all" ? r.posts + r.comments : r.positive + r.negative + r.neutral + r.mixed;
    return { ...r, total, netSentiment: total ? Math.round((pct(r.positive, total) - pct(r.negative, total)) * 10) / 10 : null };
  }) });
});

analyticsRouter.get("/companies/:companyId/sentiment/categories", companyAccess(), async (req, res) => {
  const { from, to } = resolveRange(parse(dateRangeQuery, req.query));
  const { rows } = await db().query(
    `SELECT c.category,
       count(*)::int AS total,
       count(*) FILTER (WHERE c.category_sentiment = 'positive')::int AS positive,
       count(*) FILTER (WHERE c.category_sentiment = 'negative')::int AS negative,
       count(*) FILTER (WHERE c.category_sentiment = 'neutral')::int  AS neutral,
       count(*) FILTER (WHERE c.category_sentiment = 'mixed')::int    AS mixed
     FROM v_company_feedback f JOIN sentiment_analysis_categories c ON c.analysis_id = f.analysis_id
     WHERE ${SCOPE} AND ${RELEVANT}
     GROUP BY c.category ORDER BY total DESC`,
    [req.tenant!.workspaceId, req.tenant!.companyId, from, to],
  );
  res.json({ range: { from, to }, data: rows.map((r) => ({ ...r, netSentiment: Math.round((pct(r.positive, r.total) - pct(r.negative, r.total)) * 10) / 10 })) });
});

analyticsRouter.get("/companies/:companyId/subreddit-analytics", companyAccess(), async (req, res) => {
  const q = parse(scopeQuery, req.query);
  const { from, to } = resolveRange(q);
  const { rows } = await db().query(
    `SELECT f.subreddit,
       count(*)::int AS total,
       count(*) FILTER (WHERE f.content_type = 'post')::int    AS posts,
       count(*) FILTER (WHERE f.content_type = 'comment')::int AS comments,
       count(*) FILTER (WHERE f.sentiment = 'positive')::int AS positive,
       count(*) FILTER (WHERE f.sentiment = 'negative')::int AS negative,
       count(*) FILTER (WHERE f.sentiment = 'neutral')::int  AS neutral,
       count(*) FILTER (WHERE f.sentiment = 'mixed')::int    AS mixed,
       COALESCE(sum(f.score) FILTER (WHERE f.content_type = 'post'), 0)::int AS post_score_total,
       COALESCE(sum(f.score) FILTER (WHERE f.content_type = 'comment'), 0)::int AS comment_score_total,
       max(f.posted_at) AS last_posted_at
     FROM v_company_feedback f WHERE ${SCOPE} AND ${itemFilter(q.scope)}
     GROUP BY f.subreddit ORDER BY total DESC LIMIT 50`,
    [req.tenant!.workspaceId, req.tenant!.companyId, from, to],
  );
  res.json({ range: { from, to }, data: rows.map((r) => ({ ...r, netSentiment: Math.round((pct(r.positive, r.total) - pct(r.negative, r.total)) * 10) / 10 })) });
});

/**
 * Most active Reddit users for a company: how many posts and comments each one wrote in the collected
 * threads, their total score and the sentiment of those items. Only items the AI has not ruled out
 * (not "about something else") are counted. Users are public Reddit usernames; "[deleted]" is skipped.
 */
const contributorsQuery = dateRangeQuery.extend({
  sort: z.enum(["total", "posts", "comments", "score"]).default("total"),
  includeBots: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
const CONTRIBUTOR_ITEMS = `
  WITH items AS (
    SELECT rp.author_identifier AS author, 'post'::text AS kind, rp.score, rp.posted_at,
           sa.analysis_status, sa.is_relevant, sa.sentiment
    FROM company_posts cp JOIN reddit_posts rp ON rp.id = cp.reddit_post_id
    LEFT JOIN sentiment_analyses sa ON sa.company_post_id = cp.id
    WHERE cp.workspace_id = $1 AND cp.company_id = $2 AND rp.posted_at BETWEEN $3 AND $4 AND rp.content_status = 'available'
    UNION ALL
    SELECT rc.author_identifier, 'comment'::text, rc.score, rc.posted_at, sa.analysis_status, sa.is_relevant, sa.sentiment
    FROM company_comments cc JOIN reddit_comments rc ON rc.id = cc.reddit_comment_id
    LEFT JOIN sentiment_analyses sa ON sa.company_comment_id = cc.id
    WHERE cc.workspace_id = $1 AND cc.company_id = $2 AND rc.posted_at BETWEEN $3 AND $4 AND rc.content_status = 'available'
  ), kept AS (SELECT * FROM items WHERE analysis_status IS DISTINCT FROM 'completed' OR is_relevant)`;

analyticsRouter.get("/companies/:companyId/contributors", companyAccess(), async (req, res) => {
  const q = parse(contributorsQuery, req.query);
  const { from, to } = resolveRange(q);
  const base = [req.tenant!.workspaceId, req.tenant!.companyId, from, to];
  const order = { total: "total DESC, score DESC", posts: "posts DESC, total DESC", comments: "comments DESC, total DESC", score: "score DESC, total DESC" }[q.sort];
  const bots = q.includeBots ? [] : ["automoderator"];
  const [list, cover] = await Promise.all([
    db().query(
      `${CONTRIBUTOR_ITEMS}
       SELECT author,
              count(*) FILTER (WHERE kind = 'post')::int AS posts,
              count(*) FILTER (WHERE kind = 'comment')::int AS comments,
              count(*)::int AS total,
              COALESCE(sum(score), 0)::int AS score,
              count(*) FILTER (WHERE analysis_status = 'completed' AND sentiment = 'positive')::int AS positive,
              count(*) FILTER (WHERE analysis_status = 'completed' AND sentiment = 'negative')::int AS negative,
              count(*) FILTER (WHERE analysis_status = 'completed' AND sentiment = 'neutral')::int AS neutral,
              count(*) FILTER (WHERE analysis_status = 'completed' AND sentiment = 'mixed')::int AS mixed,
              max(posted_at) AS last_active
       FROM kept WHERE author IS NOT NULL AND lower(author) <> ALL($5::text[])
       GROUP BY author ORDER BY ${order}, author LIMIT $6`,
      [...base, bots, q.limit],
    ),
    db().query(
      `${CONTRIBUTOR_ITEMS}
       SELECT count(*)::int AS items, count(author)::int AS with_author, count(DISTINCT author)::int AS users FROM kept`, base),
  ]);
  const c = cover.rows[0];
  res.json({ data: list.rows, totalUsers: c.users, items: c.items, itemsWithAuthor: c.with_author });
});
