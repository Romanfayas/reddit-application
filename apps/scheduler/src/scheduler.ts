/**
 * Finds due collection configurations and enqueues work (design doc §4.2, §6.6).
 * A Redis lock ensures only one scheduler replica acts per tick.
 */
import { closeQueues, enqueueComments, enqueueCompanyCollection, redis, syncFeatureMentions, syncImportance } from "@rci/core";
import { closeDb, db } from "@rci/database";
import { aiEnabled, createLogger, env } from "@rci/shared";

const log = createLogger("scheduler");
const TICK_MS = 60_000;
/** Monid's free Reddit tier allows 200 calls/day, so threads are refreshed far less often there. */
const COMMENT_REFRESH_MINUTES = env().REDDIT_PROVIDER === "monid" ? 240 : 30;
const COMMENT_REFRESH_WINDOW_DAYS = 3;

async function withLock(name: string, ttlSec: number, fn: () => Promise<void>) {
  const ok = await redis().set(`lock:scheduler:${name}`, String(process.pid), "EX", ttlSec, "NX");
  if (!ok) return;
  await fn();
}

/** Jobs left open by a crashed/restarted worker would otherwise block that keyword forever. */
async function sweepStaleJobs() {
  const { rowCount } = await db().query(
    `UPDATE collection_jobs SET status = CASE WHEN discovered_count > 0 THEN 'partial' ELSE 'failed' END,
       error_code = 'stalled', error_message = 'Job did not finish within 20 minutes (worker restarted or crashed)', completed_at = now()
     WHERE status IN ('pending','queued','running','retry_wait') AND created_at < now() - interval '20 minutes'`,
  );
  if (rowCount) log.warn({ count: rowCount }, "marked stale collection jobs as failed");
}

async function collectDueCompanies() {
  const interval = env().COLLECTION_INTERVAL_MINUTES;
  const { rows } = await db().query(
    `SELECT id, workspace_id FROM monitored_companies
     WHERE status = 'active' AND (last_collected_at IS NULL OR last_collected_at < now() - make_interval(mins => $1))`,
    [interval],
  );
  for (const c of rows) {
    const r = await enqueueCompanyCollection(c.workspace_id, c.id);
    if (r.created) log.info({ companyId: c.id, ...r }, "scheduled collection");
  }
}

const relevanceFilter = () => (aiEnabled() ? "'relevant','review'" : "'relevant','review','pending'");

/** Threads never fetched (any post age). Job id "initial" dedupes while a fetch is queued. */
async function fetchMissingThreads() {
  const { rows } = await db().query(
    `SELECT cp.id, cp.workspace_id, cp.company_id, cp.reddit_post_id
     FROM company_posts cp
     JOIN monitored_companies mc ON mc.id = cp.company_id AND mc.status = 'active'
     JOIN reddit_posts rp ON rp.id = cp.reddit_post_id
     WHERE cp.relevance_status IN (${relevanceFilter()}) AND cp.comments_fetched_at IS NULL
       AND COALESCE(rp.comment_count, 1) > 0
     ORDER BY rp.posted_at DESC LIMIT 200`,
  );
  for (const r of rows) {
    await enqueueComments({ workspaceId: r.workspace_id, companyId: r.company_id, companyPostId: r.id, redditPostId: r.reddit_post_id });
  }
}

/** Re-fetch threads of recent posts so new comments show up. */
async function refreshComments() {
  const bucket = Math.floor(Date.now() / (COMMENT_REFRESH_MINUTES * 60_000)).toString();
  const { rows } = await db().query(
    `SELECT cp.id, cp.workspace_id, cp.company_id, cp.reddit_post_id
     FROM company_posts cp
     JOIN monitored_companies mc ON mc.id = cp.company_id AND mc.status = 'active'
     JOIN reddit_posts rp ON rp.id = cp.reddit_post_id
     WHERE cp.relevance_status IN (${relevanceFilter()})
       AND rp.posted_at > now() - make_interval(days => $1)
       AND cp.comments_fetched_at < now() - make_interval(mins => $2)
     LIMIT 500`,
    [COMMENT_REFRESH_WINDOW_DAYS, COMMENT_REFRESH_MINUTES],
  );
  for (const r of rows) {
    await enqueueComments({ workspaceId: r.workspace_id, companyId: r.company_id, companyPostId: r.id, redditPostId: r.reddit_post_id }, bucket);
  }
  if (rows.length) log.info({ count: rows.length }, "scheduled comment refresh");
}

/** New posts/comments arrive continuously; link them to tracked features so they get analysed. */
async function syncFeatures() {
  const { rows } = await db().query(
    `SELECT DISTINCT f.company_id FROM company_features f JOIN monitored_companies mc ON mc.id = f.company_id
     WHERE f.status = 'active' AND mc.status = 'active'`);
  for (const r of rows) {
    const n = await syncFeatureMentions(r.company_id);
    if (n) log.info({ companyId: r.company_id, newMentions: n }, "linked new content to tracked features");
  }
}

/** Re-score negative feedback (new analyses arrive continuously; recency and upvotes change). */
async function refreshImportance() {
  const n = await syncImportance();
  if (n) log.info({ scored: n }, "negative feedback importance refreshed");
}

async function tick() {
  try {
    await withLock("collection", 55, async () => { await sweepStaleJobs(); await collectDueCompanies(); });
    await withLock("threads", 55, fetchMissingThreads);
    await withLock("features", 4 * 60 + 50, syncFeatures);
    await withLock("importance", 4 * 60 + 50, refreshImportance);
    await withLock("comments", COMMENT_REFRESH_MINUTES * 60 - 5, refreshComments);
  } catch (err) {
    log.error({ err: err instanceof Error ? err.message : err }, "scheduler tick failed");
  }
}

log.info({ intervalMinutes: env().COLLECTION_INTERVAL_MINUTES }, "scheduler started");
void tick();
const timer = setInterval(tick, TICK_MS);

async function shutdown() {
  clearInterval(timer);
  await closeQueues();
  await closeDb();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
