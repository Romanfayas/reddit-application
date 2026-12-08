import { Router } from "express";
import { z } from "zod";
import { db } from "@rci/database";
import { enqueueComments } from "@rci/core";
import { CATEGORIES } from "@rci/shared";
import { notFound, parse } from "../lib/errors.js";
import { decodeCursor, encodeCursor } from "../lib/pagination.js";
import { dateRangeQuery, resolveRange } from "../lib/dates.js";
import { requireAuth } from "../middleware/auth.js";
import { companyAccess } from "../middleware/tenant.js";

const ITEM_SENTIMENTS = ["positive", "negative", "neutral", "mixed"] as const;

const feedbackQuery = dateRangeQuery.extend({
  sentiment: z.string().optional().transform((s) => s?.split(",").filter(Boolean))
    .pipe(z.array(z.enum(ITEM_SENTIMENTS)).optional()),
  category: z.enum(CATEGORIES).optional(),
  contentType: z.enum(["post", "comment"]).optional(),
  subreddit: z.string().trim().toLowerCase().max(100).optional(),
  relevance: z.enum(["relevant", "irrelevant", "pending", "all"]).default("relevant"),
  q: z.string().trim().max(200).optional(),
  sort: z.enum(["recent", "oldest", "score", "comments", "priority"]).default("recent"),
  /** Negative feedback only: "important" / "unimportant" (see packages/core/src/importance.ts). */
  importance: z.enum(["important", "unimportant"]).optional(),
  author: z.string().trim().max(100).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

/** Columns shared by list and detail views. */
const FEEDBACK_COLUMNS = `f.analysis_id, f.content_type, f.company_post_id, f.company_comment_id, f.provider_name,
  f.subreddit, f.title, f.body, f.permalink, f.score, f.comment_count, f.posted_at, f.content_status,
  f.analysis_status, f.is_relevant, f.sentiment, f.sentiment_score, f.confidence, f.target_type, f.summary,
  f.model_name, f.analyzed_at, f.media, f.post_posted_at, f.item_permalink`;

async function attachCategories<T extends { analysis_id: number }>(rows: T[]) {
  if (!rows.length) return rows.map((r) => ({ ...r, categories: [] as { name: string; sentiment: string }[] }));
  const { rows: cats } = await db().query(
    "SELECT analysis_id, category AS name, category_sentiment AS sentiment FROM sentiment_analysis_categories WHERE analysis_id = ANY($1)",
    [rows.map((r) => r.analysis_id)],
  );
  const by = new Map<number, { name: string; sentiment: string }[]>();
  for (const c of cats) by.set(c.analysis_id, [...(by.get(c.analysis_id) ?? []), { name: c.name, sentiment: c.sentiment }]);
  return rows.map((r) => ({ ...r, categories: by.get(r.analysis_id) ?? [] }));
}

export const feedbackRouter = Router();
feedbackRouter.use(requireAuth);

/** Unified, filterable list of individually analysed posts and comments. */
feedbackRouter.get("/companies/:companyId/feedback", companyAccess(), async (req, res) => {
  const q = parse(feedbackQuery, req.query);
  const { from, to } = resolveRange(q);
  const params: unknown[] = [req.tenant!.workspaceId, req.tenant!.companyId, from, to];
  const where = ["f.workspace_id = $1", "f.company_id = $2", "f.posted_at BETWEEN $3 AND $4"];
  const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replaceAll("?", `$${params.length}`)); };

  if (q.relevance === "relevant") where.push("f.analysis_status = 'completed' AND f.is_relevant");
  if (q.relevance === "irrelevant") where.push("f.analysis_status = 'completed' AND NOT f.is_relevant");
  if (q.relevance === "pending") where.push("f.analysis_status IN ('pending','processing','failed')");
  if (q.relevance === "all") where.push("f.content_status = 'available'");
  if (q.sentiment?.length) add("f.sentiment = ANY(?)", q.sentiment);
  if (q.contentType) add("f.content_type = ?", q.contentType);
  if (q.subreddit) add("f.subreddit = ?", q.subreddit.replace(/^r\//, ""));
  if (q.category) add("EXISTS (SELECT 1 FROM sentiment_analysis_categories c WHERE c.analysis_id = f.analysis_id AND c.category = ?)", q.category);
  if (q.q) add("(f.body ILIKE ? OR (f.content_type = 'post' AND f.title ILIKE ?))", `%${q.q.replace(/[%_\\]/g, "\\$&")}%`);

  if (q.importance) add("fi.importance = ?", q.importance);

  if (q.author) {
    // Items written by one Reddit user (posts and comments), matched case-insensitively.
    const name = q.author.replace(/^u\//i, "");
    add(`(f.company_post_id IN (SELECT cp.id FROM company_posts cp JOIN reddit_posts rp ON rp.id = cp.reddit_post_id WHERE cp.company_id = f.company_id AND lower(rp.author_identifier) = lower(?))
          OR f.company_comment_id IN (SELECT cc.id FROM company_comments cc JOIN reddit_comments rc ON rc.id = cc.reddit_comment_id WHERE cc.company_id = f.company_id AND lower(rc.author_identifier) = lower(?)))`, name);
  }

  const sortExpr = q.sort === "score" ? "COALESCE(f.score, 0)" : q.sort === "comments" ? "COALESCE(f.comment_count, 0)"
    : q.sort === "priority" ? "COALESCE(fi.importance_score, -1)" : "f.posted_at";
  // "oldest" walks the same list in the opposite direction (ascending date, then ascending id).
  const dir = q.sort === "oldest" ? "ASC" : "DESC";
  const cursor = decodeCursor(q.cursor);
  if (cursor) {
    params.push(q.sort === "recent" || q.sort === "oldest" ? new Date(String(cursor.v)) : Number(cursor.v), cursor.id);
    where.push(`(${sortExpr}, f.analysis_id) ${dir === "ASC" ? ">" : "<"} ($${params.length - 1}, $${params.length})`);
  }
  params.push(q.limit + 1);

  const { rows } = await db().query(
    `SELECT ${FEEDBACK_COLUMNS}, fi.importance, fi.importance_score, fi.reasons AS importance_reasons
     FROM v_company_feedback f LEFT JOIN feedback_importance fi ON fi.analysis_id = f.analysis_id
     WHERE ${where.join(" AND ")}
     ORDER BY ${sortExpr} ${dir}, f.analysis_id ${dir} LIMIT $${params.length}`,
    params,
  );
  const page = rows.slice(0, q.limit);
  const last = page[page.length - 1];
  res.json({
    data: await attachCategories(page),
    nextCursor: rows.length > q.limit && last
      ? encodeCursor({ v: q.sort === "score" ? (last.score ?? 0) : q.sort === "comments" ? (last.comment_count ?? 0) : q.sort === "priority" ? (last.importance_score ?? -1) : new Date(last.posted_at).toISOString(), id: last.analysis_id })
      : null,
    range: { from, to },
  });
});

/** How many negative items are important / unimportant (for the filter buttons). */
feedbackRouter.get("/companies/:companyId/importance", companyAccess(), async (req, res) => {
  const { from, to } = resolveRange(parse(dateRangeQuery, req.query));
  const { rows: [r] } = await db().query(
    `SELECT count(*) FILTER (WHERE fi.importance = 'important')::int AS important,
            count(*) FILTER (WHERE fi.importance = 'unimportant')::int AS unimportant
     FROM feedback_importance fi JOIN v_company_feedback f ON f.analysis_id = fi.analysis_id
     WHERE f.workspace_id = $1 AND f.company_id = $2 AND f.posted_at BETWEEN $3 AND $4 AND f.is_relevant AND f.sentiment = 'negative'`,
    [req.tenant!.workspaceId, req.tenant!.companyId, from, to],
  );
  res.json(r);
});

/** Shortcut lists for API parity with §10.4. */
for (const type of ["post", "comment"] as const) {
  feedbackRouter.get(`/companies/:companyId/${type}s`, companyAccess(), async (req, res) => {
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(100).default(25) }), req.query);
    const { rows } = await db().query(
      `SELECT ${FEEDBACK_COLUMNS} FROM v_company_feedback f
       WHERE f.workspace_id = $1 AND f.company_id = $2 AND f.content_type = $3
       ORDER BY f.posted_at DESC, f.analysis_id DESC LIMIT $4`,
      [req.tenant!.workspaceId, req.tenant!.companyId, type, q.limit],
    );
    res.json({ data: await attachCategories(rows) });
  });
}

/** Re-fetch one thread from Reddit (post details, media, comments) — one provider call. */
feedbackRouter.post("/companies/:companyId/posts/:companyPostId/refresh", companyAccess("analyst"), async (req, res) => {
  const { rows: [cp] } = await db().query(
    "SELECT id, reddit_post_id FROM company_posts WHERE id = $1 AND workspace_id = $2 AND company_id = $3",
    [Number(req.params.companyPostId), req.tenant!.workspaceId, req.tenant!.companyId],
  );
  if (!cp) throw notFound("Post");
  await enqueueComments({ workspaceId: req.tenant!.workspaceId, companyId: req.tenant!.companyId!, companyPostId: cp.id, redditPostId: cp.reddit_post_id },
    `manual-${Date.now().toString(36)}`);
  res.status(202).json({ queued: true });
});

/** One post with its own analysis and the full comment thread, each comment analysed separately. */
feedbackRouter.get("/companies/:companyId/posts/:companyPostId", companyAccess(), async (req, res) => {
  const companyPostId = Number(req.params.companyPostId);
  if (!Number.isSafeInteger(companyPostId)) throw notFound("Post");
  const base = [req.tenant!.workspaceId, req.tenant!.companyId, companyPostId];
  const { rows: [post] } = await db().query(
    `SELECT ${FEEDBACK_COLUMNS}, rp.upvote_ratio, rp.fetched_at, cp.comments_fetched_at
     FROM v_company_feedback f
     JOIN company_posts cp ON cp.id = f.company_post_id
     JOIN reddit_posts rp ON rp.id = cp.reddit_post_id
     WHERE f.workspace_id = $1 AND f.company_id = $2 AND f.company_post_id = $3 AND f.content_type = 'post'`,
    base,
  );
  if (!post) throw notFound("Post");
  const { rows: comments } = await db().query(
    `SELECT ${FEEDBACK_COLUMNS}, rc.provider_comment_id, rc.parent_provider_id, rc.depth
     FROM v_company_feedback f
     JOIN company_comments cc ON cc.id = f.company_comment_id
     JOIN reddit_comments rc ON rc.id = cc.reddit_comment_id
     WHERE f.workspace_id = $1 AND f.company_id = $2 AND f.company_post_id = $3 AND f.content_type = 'comment'
     ORDER BY rc.posted_at ASC`,
    base,
  );
  const [withCats] = await attachCategories([post]);
  res.json({ post: withCats, comments: await attachCategories(comments) });
});
