import { Queue, type JobsOptions } from "bullmq";
import { Redis } from "ioredis";
import { env, usesBatchRunner, QUEUES, type CommentJobPayload, type SearchJobPayload, type SentimentJobPayload } from "@rci/shared";

let connection: Redis | undefined;
export function redis(): Redis {
  if (!connection) connection = new Redis(env().REDIS_URL, { maxRetriesPerRequest: null });
  return connection;
}

const queues = new Map<string, Queue>();
export function queue(name: string): Queue {
  let q = queues.get(name);
  if (!q) {
    q = new Queue(name, { connection: redis() });
    queues.set(name, q);
  }
  return q;
}

const base: JobsOptions = {
  attempts: 5,
  backoff: { type: "exponential", delay: 15_000 },
  removeOnComplete: { age: 24 * 3600, count: 5000 },
  removeOnFail: { age: 7 * 24 * 3600 },
};

export function enqueueSearch(p: SearchJobPayload) {
  const name = p.jobType === "global_search" ? QUEUES.globalSearch : QUEUES.subredditSearch;
  return queue(name).add(p.jobType, p, { ...base, jobId: `search-${p.collectionJobId}` });
}

/** `bucket` lets the scheduler refresh a thread periodically without colliding job ids. */
export async function enqueueComments(p: CommentJobPayload, bucket = "initial") {
  const q = queue(QUEUES.commentFetch);
  const jobId = `comments-${p.companyPostId}-${bucket}`;
  // BullMQ ignores an add() whose job id still exists, even as a FAILED job (e.g. fetched while the provider
  // account was out of credits). Drop a failed one so the scheduler's retry actually runs.
  const old = await q.getJob(jobId);
  if (old && (await old.isFailed())) await old.remove().catch(() => undefined);
  return q.add("comments", p, { ...base, jobId });
}

export async function enqueueSentiment(p: SentimentJobPayload, retry?: string) {
  if (usesBatchRunner()) return; // the AI batch runner picks pending analyses straight from Postgres
  return queue(QUEUES.sentiment).add("sentiment", p, {
    ...base, attempts: 4, backoff: { type: "exponential", delay: 5_000 },
    jobId: retry ? `analysis-${p.analysisId}-retry-${retry}` : `analysis-${p.analysisId}`,
  });
}

export async function closeQueues() {
  await Promise.all([...queues.values()].map((q) => q.close()));
  queues.clear();
  await connection?.quit();
  connection = undefined;
}
