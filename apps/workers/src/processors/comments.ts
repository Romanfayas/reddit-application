import { UnrecoverableError, type Job } from "bullmq";
import { db, tx } from "@rci/database";
import { enqueueSentiment, ingestComments, refreshPostFromThread } from "@rci/core";
import { getRedditProvider, ProviderError } from "@rci/reddit-provider";
import { aiEnabled, env, type CommentJobPayload, type Logger } from "@rci/shared";
import { logProviderRequest } from "../provider-log.js";

export function commentsProcessor(log: Logger) {
  return async (job: Job<CommentJobPayload>) => {
    const p = job.data;
    const pool = db();
    const provider = getRedditProvider();
    const { rows: [post] } = await pool.query(
      `SELECT rp.provider_post_id, rp.subreddit_name, rp.permalink, rp.provider_name, mc.status AS company_status
       FROM company_posts cp
       JOIN reddit_posts rp ON rp.id = cp.reddit_post_id
       JOIN monitored_companies mc ON mc.id = cp.company_id AND mc.workspace_id = cp.workspace_id
       WHERE cp.id = $1 AND cp.workspace_id = $2 AND cp.company_id = $3`,
      [p.companyPostId, p.workspaceId, p.companyId],
    );
    if (!post) throw new UnrecoverableError("company post not found for tenant");
    if (post.company_status !== "active") return { skipped: "company not active" };
    if (post.provider_name !== provider.namespace) return { skipped: "post belongs to a different source namespace" };

    const started = Date.now();
    let page;
    try {
      page = await provider.getComments({
        providerPostId: post.provider_post_id, subreddit: post.subreddit_name, permalink: post.permalink,
        limit: env().REDDIT_MAX_COMMENTS_PER_POST,
      });
    } catch (error) {
      await logProviderRequest({ provider: provider.name, operation: "comments", error, workspaceId: p.workspaceId, durationMs: Date.now() - started });
      if (error instanceof ProviderError && !error.retryable) throw new UnrecoverableError(`${error.code}: ${error.message}`);
      if (error instanceof ProviderError && error.code === "rate_limited") {
        // Let BullMQ back off; the limiter also slows the whole queue down.
        log.warn({ companyPostId: p.companyPostId }, "rate limited while fetching comments");
      }
      throw error;
    }
    await logProviderRequest({ provider: provider.name, operation: "comments", meta: page.meta, workspaceId: p.workspaceId });

    const result = await tx(async (client) => {
      const r = await ingestComments(client, {
        workspaceId: p.workspaceId, companyId: p.companyId, providerName: provider.namespace,
        companyPostId: p.companyPostId, redditPostId: p.redditPostId,
      }, page.comments);
      await client.query("UPDATE company_posts SET comments_fetched_at = now() WHERE id = $1", [p.companyPostId]);
      if (page.post) await refreshPostFromThread(client, p.redditPostId, page.post);
      return r;
    });
    if (aiEnabled()) for (const id of result.newAnalysisIds) await enqueueSentiment({ workspaceId: p.workspaceId, companyId: p.companyId, analysisId: id });
    log.info({ companyPostId: p.companyPostId, fetched: result.fetched, new: result.newMappings, truncated: page.truncated }, "comments ingested");
    return { ...result, truncated: page.truncated };
  };
}
