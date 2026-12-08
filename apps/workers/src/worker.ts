import { Worker } from "bullmq";
import { closeQueues, redis } from "@rci/core";
import { closeDb, db } from "@rci/database";
import { aiEnabled, createLogger, env, QUEUES, usesBatchRunner } from "@rci/shared";
import { startAiRunner } from "./ai-runner.js";
import { searchProcessor } from "./processors/search.js";
import { commentsProcessor } from "./processors/comments.js";
import { sentimentProcessor } from "./processors/sentiment.js";

const log = createLogger("workers");
const group = process.env.WORKER_GROUP ?? "all"; // collection | ai | all
const e = env();
const connection = redis();

// One limiter per provider-facing queue; Redis-backed so it holds across replicas.
const providerLimiter = { max: Math.max(1, Math.floor(e.REDDIT_REQUESTS_PER_MINUTE / 3)), duration: 60_000 };

const workers: Worker[] = [];
if (group === "all" || group === "collection") {
  workers.push(new Worker(QUEUES.globalSearch, searchProcessor(log), { connection, concurrency: 2, limiter: providerLimiter }));
  workers.push(new Worker(QUEUES.subredditSearch, searchProcessor(log), { connection, concurrency: 2, limiter: providerLimiter }));
  workers.push(new Worker(QUEUES.commentFetch, commentsProcessor(log), { connection, concurrency: 3, limiter: providerLimiter }));
}
if ((group === "all" || group === "ai") && aiEnabled() && !usesBatchRunner()) {
  workers.push(new Worker(QUEUES.sentiment, sentimentProcessor(log), { connection, concurrency: e.AI_CONCURRENCY }));
}

for (const w of workers) {
  w.on("failed", (job, err) => {
    log.warn({ queue: w.name, jobId: job?.id, attempts: job?.attemptsMade, err: err.message }, "job failed");
    // A job BullMQ will not retry (stalled too often / attempts exhausted) must not stay "running" in
    // Postgres, or it blocks future collection for that keyword.
    const id = (job?.data as { collectionJobId?: number } | undefined)?.collectionJobId;
    const final = !job || job.attemptsMade >= (job.opts.attempts ?? 1) || /stalled|Unrecoverable/i.test(err.message) || err.name === "UnrecoverableError";
    if (id && final) {
      void db().query(
        `UPDATE collection_jobs SET status = CASE WHEN discovered_count > 0 THEN 'partial' ELSE 'failed' END,
           error_code = COALESCE(error_code, 'worker_failed'), error_message = COALESCE(error_message, $2), completed_at = now()
         WHERE id = $1 AND status IN ('queued','running','retry_wait')`,
        [id, err.message.slice(0, 500)],
      ).catch(() => undefined);
    }
  });
  w.on("error", (err) => log.error({ queue: w.name, err: err.message }, "worker error"));
}
log.info({ group, queues: workers.map((w) => w.name), provider: e.REDDIT_PROVIDER, ai: e.AI_PROVIDER }, "workers started");

// Batch providers (Groq/Gemini/Ollama): one paced runner instead of per-item queue jobs.
const runner = (group === "all" || group === "ai") && usesBatchRunner() ? startAiRunner(log) : null;

async function shutdown() {
  log.info("shutting down workers");
  await runner?.stop();
  await Promise.all(workers.map((w) => w.close()));
  await closeQueues();
  await closeDb();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
