import { DelayedError, UnrecoverableError, type Job } from "bullmq";
import { db, tx } from "@rci/database";
import { discoverCommunities, enqueueComments, enqueueSentiment, featureTerms, ingestPosts, syncFeatureMentions } from "@rci/core";
import { getRedditProvider, ProviderError, type SearchPage } from "@rci/reddit-provider";
import { aiEnabled, env, mentionsAny, type Logger, type SearchJobPayload } from "@rci/shared";
import { logProviderRequest } from "../provider-log.js";

const MAX_RATE_LIMIT_DEFERRALS = 10;
/** First run of a followed subreddit pages through its whole listing (Reddit caps listings at ~1000 posts). */
const FEED_INITIAL_PAGES = 10;

export function searchProcessor(log: Logger) {
  return async (job: Job<SearchJobPayload>, token?: string) => {
    const p = job.data;
    const pool = db();
    const provider = getRedditProvider();

    const { rows: [ctx] } = await pool.query(
      `SELECT cj.status, cj.attempts, mc.status AS company_status, mc.company_name, mc.brand_aliases,
              sk.keyword, sk.is_active AS keyword_active,
              ms.subreddit_name, ms.is_active AS subreddit_active, ms.mode AS subreddit_mode
       FROM collection_jobs cj
       JOIN monitored_companies mc ON mc.id = cj.company_id AND mc.workspace_id = cj.workspace_id
       LEFT JOIN search_keywords sk ON sk.id = cj.keyword_id AND sk.workspace_id = cj.workspace_id
       LEFT JOIN monitored_subreddits ms ON ms.id = cj.subreddit_id AND ms.workspace_id = cj.workspace_id
       WHERE cj.id = $1 AND cj.workspace_id = $2 AND cj.company_id = $3`,
      [p.collectionJobId, p.workspaceId, p.companyId],
    );
    if (!ctx) throw new UnrecoverableError("collection job not found for tenant");
    if (["succeeded", "cancelled", "failed"].includes(ctx.status)) return { skipped: ctx.status };
    const feed = p.jobType === "subreddit_feed";
    if (ctx.company_status !== "active"
        || (!feed && (!ctx.keyword || ctx.keyword_active === false))
        || (p.subredditId && (!ctx.subreddit_name || ctx.subreddit_active === false))
        || (feed && ctx.subreddit_mode !== "all_posts")) {
      await pool.query("UPDATE collection_jobs SET status='cancelled', completed_at=now() WHERE id=$1", [p.collectionJobId]);
      return { skipped: "configuration inactive" };
    }

    await pool.query(
      "UPDATE collection_jobs SET status='running', attempts = attempts + 1, started_at = COALESCE(started_at, now()), error_code=NULL, error_message=NULL WHERE id=$1",
      [p.collectionJobId],
    );

    const method = feed ? "subreddit_feed" : p.subredditId ? "subreddit" : "global";
    const scopeKey = feed ? `feed:${p.subredditId}` : p.subredditId ? `sub:${p.subredditId}` : "global";
    const checkpointKeyword = p.keywordId ?? 0;
    // Keyword searches are fuzzy on Reddit's side; keep only posts that really mention the company.
    const terms = feed ? [] : [ctx.keyword, ctx.company_name, ...(Array.isArray(ctx.brand_aliases) ? ctx.brand_aliases : [])];
    // A keyword created for a tracked feature ("iPhone 20 curved display") also keeps posts naming the feature or product.
    let isFeatureKeyword = false;
    if (!feed && p.keywordId) {
      const { rows: feats } = await pool.query(
        "SELECT name, product, match_terms FROM company_features WHERE keyword_id = $1 AND status = 'active'", [p.keywordId]);
      for (const f of feats) terms.push(...featureTerms(f), ...(f.product ? [f.product] : []));
      isFeatureKeyword = feats.length > 0;
    }
    // First successful run for this keyword/scope mirrors reddit.com's default search
    // (relevance, all time) to pull in history; later runs only look for fresh posts.
    const { rows: [checkpoint] } = await pool.query(
      `SELECT last_successful_run_at FROM collection_checkpoints
       WHERE provider_name=$1 AND workspace_id=$2 AND company_id=$3 AND collection_method=$4 AND keyword_id=$5 AND scope_key=$6`,
      [provider.name, p.workspaceId, p.companyId, method, checkpointKeyword, scopeKey],
    );
    const initial = !checkpoint?.last_successful_run_at;
    const sort = initial ? "relevance" : "new";
    const timeRange = initial ? "all" : "week";

    // First global search for a keyword also looks for matching communities (one extra call).
    if (initial && p.jobType === "global_search") {
      try {
        const r = await discoverCommunities(provider, p.workspaceId, p.companyId, ctx.keyword, terms);
        if (r.found) log.info({ companyId: p.companyId, ...r }, "communities discovered");
      } catch (error) {
        log.warn({ companyId: p.companyId, err: error instanceof Error ? error.message : error }, "community discovery failed; continuing");
      }
    }

    let cursor: string | null = null;
    let discovered = 0, newCount = 0, filteredOut = 0, lastRequestId: string | undefined;
    const maxPages = feed ? (initial ? FEED_INITIAL_PAGES : 2) : env().REDDIT_MAX_SEARCH_PAGES;
    let newestPostedAt: Date | null = null;

    try {
      for (let page = 0; page < maxPages; page++) {
        const started = Date.now();
        let res: SearchPage;
        try {
          res = feed
            ? await provider.listSubreddit({ subreddit: ctx.subreddit_name, sort: "new", cursor, limit: 100 })
            : p.subredditId
              ? await provider.searchSubreddit({ query: ctx.keyword, subreddit: ctx.subreddit_name, cursor, sort, timeRange })
              : await provider.searchGlobal({ query: ctx.keyword, cursor, sort, timeRange });
        } catch (error) {
          await logProviderRequest({ provider: provider.name, operation: p.jobType, error, workspaceId: p.workspaceId, collectionJobId: p.collectionJobId, durationMs: Date.now() - started });
          throw error;
        }
        await logProviderRequest({ provider: provider.name, operation: p.jobType, meta: res.meta, workspaceId: p.workspaceId, collectionJobId: p.collectionJobId });
        lastRequestId = res.meta.requestId ?? lastRequestId;

        const kept = feed ? res.posts : res.posts.filter((post) => mentionsAny(`${post.title}\n${post.body ?? ""}`, terms));
        filteredOut += res.posts.length - kept.length;
        const ingest = await tx((client) => ingestPosts(client, {
          workspaceId: p.workspaceId, companyId: p.companyId, providerName: provider.namespace,
          collectionJobId: p.collectionJobId, keywordId: p.keywordId, subredditId: p.subredditId, method,
        }, kept));
        discovered += ingest.discovered;
        newCount += ingest.newMappings;
        if (aiEnabled()) {
          // Comments are fetched after the AI confirms the post is about the company.
          for (const id of ingest.newAnalysisIds) await enqueueSentiment({ workspaceId: p.workspaceId, companyId: p.companyId, analysisId: id });
        } else {
          for (const np of ingest.newPostsWithComments) await enqueueComments({ workspaceId: p.workspaceId, companyId: p.companyId, ...np });
        }
        for (const post of res.posts) if (!newestPostedAt || post.postedAt > newestPostedAt) newestPostedAt = post.postedAt;

        await pool.query(
          "UPDATE collection_jobs SET discovered_count=$2, new_count=$3, provider_cursor=$4, provider_request_id=$5 WHERE id=$1",
          [p.collectionJobId, discovered, newCount, res.nextCursor, lastRequestId ?? null],
        );
        cursor = res.nextCursor;
        // Stop early when a page yields nothing new: we've caught up with earlier runs.
        if (!cursor || (page > 0 && ingest.newMappings === 0 && kept.length > 0)) break;
      }

      await pool.query(
        "UPDATE collection_jobs SET status='succeeded', completed_at=now() WHERE id=$1", [p.collectionJobId]);
      await pool.query(
        `INSERT INTO collection_checkpoints (provider_name, workspace_id, company_id, collection_method, keyword_id, scope_key,
           cursor, last_successful_run_at, last_discovered_at, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,now(),$8,'ok')
         ON CONFLICT (provider_name, workspace_id, company_id, collection_method, keyword_id, scope_key) DO UPDATE SET
           cursor=EXCLUDED.cursor, last_successful_run_at=now(),
           last_discovered_at=GREATEST(collection_checkpoints.last_discovered_at, EXCLUDED.last_discovered_at),
           status='ok', updated_at=now()`,
        [provider.name, p.workspaceId, p.companyId, method, checkpointKeyword, scopeKey, cursor, newestPostedAt],
      );
      await pool.query("UPDATE monitored_companies SET last_collected_at = now() WHERE id=$1", [p.companyId]);
      if (isFeatureKeyword) await syncFeatureMentions(p.companyId); // link the feature's new posts right away
      log.info({ jobId: p.collectionJobId, companyId: p.companyId, jobType: p.jobType, discovered, filteredOut, newCount }, "collection job succeeded");
      return { discovered, newCount };
    } catch (error) {
      return handleCollectionError(log, job, token, p.collectionJobId, ctx.attempts + 1, error, discovered > 0);
    }
  };
}

/** Shared retry classification for collection jobs (design doc §9.4). */
export async function handleCollectionError(
  log: Logger, job: Job, token: string | undefined, collectionJobId: number, dbAttempts: number, error: unknown, partial: boolean,
): Promise<never> {
  const pool = db();
  const code = error instanceof ProviderError ? error.code : "internal_error";
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);

  if (error instanceof ProviderError && error.code === "rate_limited" && dbAttempts < MAX_RATE_LIMIT_DEFERRALS && token) {
    await pool.query("UPDATE collection_jobs SET status='retry_wait', error_code=$2, error_message=$3 WHERE id=$1", [collectionJobId, code, message]);
    log.warn({ collectionJobId, retryAfterMs: error.retryAfterMs }, "provider rate limited; deferring job");
    await job.moveToDelayed(Date.now() + (error.retryAfterMs ?? 60_000), token);
    throw new DelayedError();
  }

  const retryable = error instanceof ProviderError ? error.retryable : true;
  const finalAttempt = !retryable || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
  const status = finalAttempt ? (partial ? "partial" : "failed") : "retry_wait";
  await pool.query(
    `UPDATE collection_jobs SET status=$2, error_code=$3, error_message=$4, completed_at = CASE WHEN $5 THEN now() ELSE NULL END WHERE id=$1`,
    [collectionJobId, status, code, message, finalAttempt],
  );
  log.error({ collectionJobId, code, retryable, finalAttempt }, "collection job error");
  if (!retryable) throw new UnrecoverableError(`${code}: ${message}`);
  throw error;
}
