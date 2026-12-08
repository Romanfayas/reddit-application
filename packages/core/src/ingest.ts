import crypto from "node:crypto";
import type { PoolClient } from "pg";
import type { ProviderComment, ProviderPost } from "@rci/reddit-provider";
export type { ProviderPost };
import { PROMPT_VERSION, SCHEMA_VERSION } from "@rci/ai";

/** Reddit shows "[deleted]" for removed accounts; that is not a user. */
const authorOf = (a: string | null | undefined) => (a && a !== "[deleted]" ? a : null);

const hashOf = (...parts: (string | null | undefined)[]) =>
  crypto.createHash("sha256").update(parts.map((p) => p ?? "").join("\u0000")).digest("hex");

export interface IngestContext {
  workspaceId: number;
  companyId: number;
  providerName: string;
  collectionJobId: number | null;
  keywordId: number | null;
  subredditId: number | null;
  method: "global" | "subreddit" | "subreddit_feed" | "historical" | "thread";
}

export interface IngestPostsResult {
  discovered: number;
  newMappings: number;
  newAnalysisIds: number[];
  /** Newly mapped posts that have comments (used to fetch threads when AI is off). */
  newPostsWithComments: { companyPostId: number; redditPostId: number }[];
}

/**
 * Idempotent: the same Reddit post found by several searches is stored once
 * (reddit_posts), mapped once per company (company_posts), attributed once per
 * discovery path (content_discoveries), and analysed once per prompt/schema version.
 * Reddit usernames are stored (author_identifier) for the per-company contributors ranking; "[deleted]" is never stored.
 */
export async function ingestPosts(client: PoolClient, ctx: IngestContext, posts: ProviderPost[]): Promise<IngestPostsResult> {
  const result: IngestPostsResult = { discovered: posts.length, newMappings: 0, newAnalysisIds: [], newPostsWithComments: [] };
  for (const p of posts) {
    const { rows: [src] } = await client.query(
      `INSERT INTO reddit_posts (provider_name, provider_post_id, subreddit_name, title, body, permalink,
         score, upvote_ratio, comment_count, posted_at, content_hash, media, author_identifier)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (provider_name, provider_post_id) DO UPDATE SET
         score = EXCLUDED.score, upvote_ratio = COALESCE(EXCLUDED.upvote_ratio, reddit_posts.upvote_ratio),
         comment_count = EXCLUDED.comment_count,
         title = EXCLUDED.title,
         -- some search pages omit bodies/media; never erase what we already have
         body = COALESCE(EXCLUDED.body, reddit_posts.body),
         permalink = COALESCE(EXCLUDED.permalink, reddit_posts.permalink),
         media = COALESCE(EXCLUDED.media, reddit_posts.media),
         author_identifier = COALESCE(EXCLUDED.author_identifier, reddit_posts.author_identifier),
         content_hash = EXCLUDED.content_hash,
         fetched_at = now(), updated_at = now()
       RETURNING id`,
      [ctx.providerName, p.providerPostId, p.subreddit, p.title, p.body, p.permalink,
        p.score, p.upvoteRatio, p.commentCount, p.postedAt, hashOf(p.title, p.body), p.media ? JSON.stringify(p.media) : null, authorOf(p.author)],
    );
    const mapped = await client.query(
      `INSERT INTO company_posts (workspace_id, company_id, reddit_post_id) VALUES ($1,$2,$3)
       ON CONFLICT (workspace_id, company_id, reddit_post_id) DO NOTHING RETURNING id`,
      [ctx.workspaceId, ctx.companyId, src.id],
    );
    let companyPostId: number;
    if (mapped.rowCount) {
      companyPostId = mapped.rows[0].id;
      result.newMappings++;
      if ((p.commentCount ?? 0) > 0) result.newPostsWithComments.push({ companyPostId, redditPostId: src.id });
      const a = await client.query(
        `INSERT INTO sentiment_analyses (workspace_id, company_id, company_post_id, prompt_version, schema_version)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id`,
        [ctx.workspaceId, ctx.companyId, companyPostId, PROMPT_VERSION, SCHEMA_VERSION],
      );
      if (a.rowCount) result.newAnalysisIds.push(a.rows[0].id);
    } else {
      companyPostId = (await client.query(
        "SELECT id FROM company_posts WHERE workspace_id=$1 AND company_id=$2 AND reddit_post_id=$3",
        [ctx.workspaceId, ctx.companyId, src.id],
      )).rows[0].id;
    }
    await client.query(
      `INSERT INTO content_discoveries (workspace_id, company_id, content_type, company_post_id, keyword_id,
         subreddit_id, collection_method, collection_job_id)
       VALUES ($1,$2,'post',$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
      [ctx.workspaceId, ctx.companyId, companyPostId, ctx.keywordId, ctx.subredditId, ctx.method, ctx.collectionJobId],
    );
  }
  return result;
}

export interface IngestCommentsResult { fetched: number; newMappings: number; newAnalysisIds: number[] }

export async function ingestComments(
  client: PoolClient,
  ctx: { workspaceId: number; companyId: number; providerName: string; companyPostId: number; redditPostId: number },
  comments: ProviderComment[],
): Promise<IngestCommentsResult> {
  const result: IngestCommentsResult = { fetched: comments.length, newMappings: 0, newAnalysisIds: [] };
  for (const c of comments) {
    const status = c.deleted ? "deleted" : "available";
    const { rows: [src] } = await client.query(
      `INSERT INTO reddit_comments (provider_name, provider_comment_id, reddit_post_id, parent_provider_id, depth,
         body, score, posted_at, content_hash, content_status, permalink, author_identifier)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (provider_name, provider_comment_id) DO UPDATE SET
         score = EXCLUDED.score, body = EXCLUDED.body, content_hash = EXCLUDED.content_hash,
         content_status = EXCLUDED.content_status, permalink = COALESCE(EXCLUDED.permalink, reddit_comments.permalink),
         author_identifier = COALESCE(EXCLUDED.author_identifier, reddit_comments.author_identifier),
         fetched_at = now(), updated_at = now()
       RETURNING id`,
      [ctx.providerName, c.providerCommentId, ctx.redditPostId, c.parentProviderId, c.depth,
        c.body, c.score, c.postedAt, hashOf(c.body), status, c.permalink, authorOf(c.author)],
    );
    const mapped = await client.query(
      `INSERT INTO company_comments (workspace_id, company_id, reddit_comment_id, company_post_id) VALUES ($1,$2,$3,$4)
       ON CONFLICT (workspace_id, company_id, reddit_comment_id) DO NOTHING RETURNING id`,
      [ctx.workspaceId, ctx.companyId, src.id, ctx.companyPostId],
    );
    if (!mapped.rowCount) continue;
    result.newMappings++;
    const companyCommentId = mapped.rows[0].id;
    await client.query(
      `INSERT INTO content_discoveries (workspace_id, company_id, content_type, company_comment_id, collection_method)
       VALUES ($1,$2,'comment',$3,'thread') ON CONFLICT DO NOTHING`,
      [ctx.workspaceId, ctx.companyId, companyCommentId],
    );
    // Deleted comments keep their place in the thread but are never analysed.
    const a = await client.query(
      `INSERT INTO sentiment_analyses (workspace_id, company_id, company_comment_id, prompt_version, schema_version, analysis_status)
       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id`,
      [ctx.workspaceId, ctx.companyId, companyCommentId, PROMPT_VERSION, SCHEMA_VERSION, c.deleted ? "skipped" : "pending"],
    );
    if (a.rowCount && !c.deleted) result.newAnalysisIds.push(a.rows[0].id);
  }
  return result;
}

/** Refresh a stored post from the details a thread fetch returns (score, comment count, body, media). */
export async function refreshPostFromThread(client: PoolClient, redditPostId: number, p: ProviderPost) {
  await client.query(
    `UPDATE reddit_posts SET score = COALESCE($2, score), upvote_ratio = COALESCE($3, upvote_ratio),
       comment_count = COALESCE($4, comment_count), body = COALESCE($5, body),
       permalink = COALESCE($6, permalink), media = COALESCE($7::jsonb, media),
       author_identifier = COALESCE($8, author_identifier), fetched_at = now(), updated_at = now()
     WHERE id = $1`,
    [redditPostId, p.score, p.upvoteRatio, p.commentCount, p.body, p.permalink, p.media ? JSON.stringify(p.media) : null, authorOf(p.author)],
  );
}
