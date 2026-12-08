/**
 * AI batch runner for OpenAI-compatible providers (Groq, Gemini, Ollama, …).
 *
 * Postgres is the queue: pending rows are claimed with SKIP LOCKED. One LANE runs per model, all
 * concurrently — free tiers limit each model separately (tokens/min, output tokens/min, tokens/day),
 * so parallel lanes multiply throughput. Order of work:
 *   1. tracked-feature mentions, 2. companies someone is viewing right now ("focus"),
 *   3. each company's newest posts, 4. other posts, 5. comments.
 * Pacing waits only for the tokens the next batch needs; a 429 parks just that lane/model.
 */
import { db, tx } from "@rci/database";
import { enqueueComments, featureTerms, redis } from "@rci/core";
import { AiFatalError, AiRateLimitError, getBatchClassifiers, type BatchItem, type CompatBatchClassifier, type RateInfo } from "@rci/ai";
import { aiConfigProblem, env, type Logger } from "@rci/shared";
import { saveAnalysis } from "./analysis-store.js";

export const RUNNER_STATUS_KEY = "ai:runner:status";
/** Sorted set: companyId -> expiry (ms). Set by the API while a company page is open. */
export const FOCUS_KEY = "ai:focus";
const MAX_ATTEMPTS = 3;
const MAX_WAIT_MS = 60 * 60_000;

type LaneState = "running" | "idle" | "waiting" | "error" | "disabled";
export interface RunnerStatus {
  state: LaneState;
  provider: string;
  model: string | null;
  message: string | null;
  until: string | null;
  processedSinceStart: number;
  updatedAt: string;
  lanes?: { model: string; state: LaneState; message: string | null; until: string | null; batchSize: number }[];
}

export interface RunnerOptions {
  /** Only claim items up to this tier: 0 = priority posts, 1 = all posts, 2 = everything (default). */
  maxTier?: 0 | 1 | 2;
  companyId?: number;
  /** Exit when nothing in scope is left (for one-off runs) instead of idling. */
  stopWhenEmpty?: boolean;
  onProgress?: (done: number) => void;
}

interface Batch { rate: RateInfo | null; tokens: number }

export function startAiRunner(log: Logger, opts: RunnerOptions = {}) {
  let stopped = false;
  let processed = 0;
  const e = env();
  /** Keys the provider rejected (401/403): every lane on such a key stops until the process restarts. */
  const badKeys = new Map<string, string>();
  const laneStatus = new Map<string, { state: LaneState; message: string | null; until: string | null; batchSize: number }>();

  // ---------------------------------------------------------------- status
  let publishTimer: NodeJS.Timeout | null = null;
  const publishNow = async () => {
    const lanes = [...laneStatus.entries()].map(([model, s]) => ({ model, ...s }));
    const running = lanes.filter((l) => l.state === "running");
    const waiting = lanes.filter((l) => l.state === "waiting");
    const state: LaneState = running.length ? "running"
      : lanes.length && lanes.every((l) => l.state === "disabled") ? "disabled"
      : waiting.length && waiting.length === lanes.filter((l) => l.state !== "idle").length ? "waiting"
      : lanes.some((l) => l.state === "error") ? "error" : "idle";
    const lead = running[0] ?? waiting[0] ?? lanes[0];
    const until = state === "waiting" ? waiting.map((l) => l.until).filter(Boolean).sort()[0] ?? null : null;
    const status: RunnerStatus = {
      state, provider: e.AI_PROVIDER,
      model: running.length > 1 ? `${running.length} models in parallel` : lead?.model ?? null,
      message: running.length > 1 ? running.map((l) => l.message).filter(Boolean).join(" · ") : lead?.message ?? null,
      until, processedSinceStart: processed, updatedAt: new Date().toISOString(), lanes,
    };
    await redis().set(RUNNER_STATUS_KEY, JSON.stringify(status), "EX", 3 * 3600).catch(() => undefined);
  };
  const setLane = (model: string, s: { state: LaneState; message: string | null; until?: string | null; batchSize: number }) => {
    laneStatus.set(model, { until: null, ...s });
    if (!publishTimer) publishTimer = setTimeout(() => { publishTimer = null; void publishNow(); }, 300);
  };

  const sleep = async (ms: number) => {
    const end = Date.now() + Math.min(ms, MAX_WAIT_MS);
    while (!stopped && Date.now() < end) await new Promise((r) => setTimeout(r, Math.min(500, end - Date.now())));
  };

  // ---------------------------------------------------------------- focus (company pages open right now)
  let focusCache: { at: number; ids: number[] } = { at: 0, ids: [] };
  async function focused(): Promise<number[]> {
    if (Date.now() - focusCache.at < 3000) return focusCache.ids;
    const now = Date.now();
    await redis().zremrangebyscore(FOCUS_KEY, "-inf", now).catch(() => undefined);
    const ids = ((await redis().zrangebyscore(FOCUS_KEY, now, "+inf").catch(() => [])) as string[]).map(Number);
    focusCache = { at: now, ids };
    return ids;
  }

  // ---------------------------------------------------------------- claims
  /**
   * General analysis, in two cheap steps:
   *  1) choose a company — focused (page open) first, then the one with the fewest completed (fair share);
   *  2) claim its items — tier 0 = its N newest posts, 1 = other posts, 2 = comments; newest first.
   */
  const ELIGIBLE = `((sa.analysis_status = 'pending' AND sa.attempts < ${MAX_ATTEMPTS})
                     OR (sa.analysis_status = 'processing' AND sa.updated_at < now() - interval '10 minutes'))`;
  async function claim(size: number, focus: number[], onlyFocus = false): Promise<number[]> {
    const { rows: companies } = await db().query(
      `SELECT sa.company_id,
              count(*) FILTER (WHERE sa.analysis_status = 'completed')::int AS done,
              count(*) FILTER (WHERE ${ELIGIBLE})::int AS waiting
       FROM sentiment_analyses sa
       JOIN monitored_companies mc ON mc.id = sa.company_id AND mc.status = 'active'
       WHERE ($1::bigint IS NULL OR sa.company_id = $1)
       GROUP BY sa.company_id`,
      [opts.companyId ?? null],
    );
    const order = companies.filter((c) => c.waiting > 0 && (!onlyFocus || focus.includes(c.company_id))).sort((a, b) =>
      Number(focus.includes(b.company_id)) - Number(focus.includes(a.company_id)) || a.done - b.done);
    for (const c of order.slice(0, 5)) {
      const { rows } = await db().query(
        `WITH post_rank AS (
           SELECT cp.id, row_number() OVER (ORDER BY rp.posted_at DESC) AS rn, rp.posted_at
           FROM company_posts cp JOIN reddit_posts rp ON rp.id = cp.reddit_post_id WHERE cp.company_id = $1
         ),
         ranked AS (
           SELECT sa.id, CASE WHEN sa.company_post_id IS NULL THEN 2 WHEN pr.rn <= $3 THEN 0 ELSE 1 END AS tier,
                  COALESCE(pr.posted_at, sa.created_at) AS sort_at
           FROM sentiment_analyses sa LEFT JOIN post_rank pr ON pr.id = sa.company_post_id
           WHERE sa.company_id = $1 AND ${ELIGIBLE}
         ),
         picked AS (
           SELECT sa.id FROM sentiment_analyses sa JOIN ranked r ON r.id = sa.id
           WHERE r.tier <= $4 ORDER BY r.tier, r.sort_at DESC
           LIMIT $2 FOR UPDATE OF sa SKIP LOCKED
         )
         UPDATE sentiment_analyses s SET analysis_status = 'processing', attempts = s.attempts + 1, updated_at = now()
         FROM picked WHERE s.id = picked.id RETURNING s.id`,
        [c.company_id, size, e.AI_PRIORITY_POSTS, opts.maxTier ?? 2],
      );
      if (rows.length) return rows.map((r) => r.id as number);
    }
    return [];
  }

  /** Tracked-feature mentions: ONE feature per batch; focused companies' features first. */
  async function claimFeatures(size: number, focus: number[], onlyFocus = false): Promise<number[]> {
    const cond = `((fm.status = 'pending' AND fm.attempts < ${MAX_ATTEMPTS}) OR (fm.status = 'processing' AND fm.updated_at < now() - interval '10 minutes'))`;
    const { rows } = await db().query(
      `WITH next_feature AS (
         SELECT fm.feature_id FROM feature_mentions fm
         JOIN company_features f ON f.id = fm.feature_id AND f.status = 'active'
         JOIN monitored_companies mc ON mc.id = fm.company_id AND mc.status = 'active'
         WHERE ${cond} AND ($2::bigint IS NULL OR fm.company_id = $2) AND (NOT $4::boolean OR fm.company_id = ANY($3::bigint[]))
         ORDER BY (fm.company_id = ANY($3::bigint[])) DESC, (fm.match_reason = 'thread'), fm.created_at LIMIT 1
       ),
       picked AS (
         SELECT fm.id FROM feature_mentions fm
         WHERE fm.feature_id = (SELECT feature_id FROM next_feature) AND ${cond}
         ORDER BY (fm.match_reason = 'thread'), fm.id LIMIT $1 FOR UPDATE SKIP LOCKED
       )
       UPDATE feature_mentions m SET status = 'processing', attempts = m.attempts + 1, updated_at = now()
       FROM picked WHERE m.id = picked.id RETURNING m.id`,
      [size, opts.companyId ?? null, focus, onlyFocus],
    );
    return rows.map((r) => r.id as number);
  }

  /** Put claimed rows back without counting the attempt (the provider, not the item, was the problem). */
  async function release(table: "sentiment_analyses" | "feature_mentions", ids: number[], error?: string) {
    if (!ids.length) return;
    const status = table === "sentiment_analyses" ? "analysis_status" : "status";
    await db().query(
      `UPDATE ${table} SET ${status} = 'pending', attempts = GREATEST(attempts - 1, 0),
         error_message = COALESCE($2, error_message), updated_at = now() WHERE id = ANY($1)`,
      [ids, error ?? null],
    );
  }

  // ---------------------------------------------------------------- batches
  async function runGeneral(classifier: CompatBatchClassifier, ids: number[], say: (m: string) => void): Promise<Batch | null> {
    const { rows } = await db().query(
      `SELECT sa.id, sa.attempts, sa.company_post_id, sa.company_comment_id, sa.workspace_id, sa.company_id,
              mc.company_name, mc.brand_aliases, mc.description, mc.industry, mc.website,
              f.content_type, f.subreddit, f.title, f.body, f.content_status, f.reddit_post_id, cp.comments_fetched_at
       FROM sentiment_analyses sa
       JOIN monitored_companies mc ON mc.id = sa.company_id AND mc.workspace_id = sa.workspace_id
       JOIN v_company_feedback f ON f.analysis_id = sa.id
       LEFT JOIN company_posts cp ON cp.id = sa.company_post_id
       WHERE sa.id = ANY($1)`,
      [ids],
    );
    const usable = rows.filter((r) => r.content_status === "available" && (r.content_type === "post" || (r.body ?? "").trim()));
    const unusable = rows.filter((r) => !usable.includes(r)).map((r) => r.id as number);
    if (unusable.length) await db().query("UPDATE sentiment_analyses SET analysis_status='skipped', updated_at=now() WHERE id = ANY($1)", [unusable]);
    if (!usable.length) return null;
    const c = usable[0];
    say(`Analysing ${usable.length} items for ${c.company_name}`);
    const out = await classifier.classifyBatch({
      name: c.company_name, aliases: Array.isArray(c.brand_aliases) ? c.brand_aliases : [],
      description: c.description, industry: c.industry, website: c.website,
    }, usable.map((r): BatchItem => ({
      id: String(r.id), contentType: r.content_type, subreddit: r.subreddit,
      title: r.content_type === "post" ? r.title : null, parentPostTitle: r.content_type === "comment" ? r.title : null,
      text: (r.body ?? "").trim(),
    })));
    const perIn = out.inputTokens ? Math.round(out.inputTokens / usable.length) : null;
    const perOut = out.outputTokens ? Math.round(out.outputTokens / usable.length) : null;
    for (const r of usable) {
      const result = out.results.get(String(r.id));
      if (result) {
        await tx((client) => saveAnalysis(client, r, result, { model: `${e.AI_PROVIDER}:${out.model}`, inputTokens: perIn, outputTokens: perOut }));
        processed++;
        opts.onProgress?.(processed);
        if (r.content_type === "post" && result.is_relevant && !r.comments_fetched_at) {
          await enqueueComments({ workspaceId: r.workspace_id, companyId: r.company_id, companyPostId: r.company_post_id, redditPostId: r.reddit_post_id });
        }
      } else {
        await db().query(
          `UPDATE sentiment_analyses SET analysis_status = CASE WHEN attempts >= $3 THEN 'failed' ELSE 'pending' END,
             error_message = $2, updated_at = now() WHERE id = $1`,
          [r.id, `invalid model output: ${out.invalid.get(String(r.id)) ?? "no result"}`.slice(0, 500), MAX_ATTEMPTS],
        );
      }
    }
    log.info({ lane: classifier.laneId, company: c.company_name, ok: out.results.size, invalid: out.invalid.size }, "AI batch done");
    return { rate: out.rate, tokens: (out.inputTokens ?? 0) + (out.outputTokens ?? 0) };
  }

  async function runFeature(classifier: CompatBatchClassifier, ids: number[], say: (m: string) => void): Promise<Batch | null> {
    const { rows } = await db().query(
      `SELECT fm.id, f.name, f.product, f.match_terms, mc.company_name, mc.description,
              v.content_type, v.subreddit, v.title, v.body, v.content_status
       FROM feature_mentions fm
       JOIN company_features f ON f.id = fm.feature_id
       JOIN monitored_companies mc ON mc.id = fm.company_id
       JOIN v_company_feedback v ON v.analysis_id = fm.analysis_id
       WHERE fm.id = ANY($1)`,
      [ids],
    );
    const usable = rows.filter((r) => r.content_status === "available" && (r.content_type === "post" || (r.body ?? "").trim()));
    const unusable = rows.filter((r) => !usable.includes(r)).map((r) => r.id as number);
    if (unusable.length) await db().query("UPDATE feature_mentions SET status='skipped', updated_at=now() WHERE id = ANY($1)", [unusable]);
    if (!usable.length) return null;
    const f = usable[0];
    say(`Analysing ${usable.length} mentions of “${f.name}”`);
    const out = await classifier.classifyFeatureBatch(
      { name: f.company_name, description: f.description },
      { name: f.name, product: f.product, terms: featureTerms(f).slice(1) },
      usable.map((r): BatchItem => ({
        id: String(r.id), contentType: r.content_type, subreddit: r.subreddit,
        title: r.content_type === "post" ? r.title : null, parentPostTitle: r.content_type === "comment" ? r.title : null,
        text: (r.body ?? "").trim(),
      })),
    );
    for (const r of usable) {
      const v = out.results.get(String(r.id));
      if (v) {
        await db().query(
          `UPDATE feature_mentions SET status='completed', is_about_feature=$2, sentiment=$3, sentiment_score=$4, confidence=$5,
             reason=$6, model_name=$7, error_message=NULL, analyzed_at=now(), updated_at=now() WHERE id=$1`,
          [r.id, v.is_about_feature, v.sentiment, v.sentiment_score, v.confidence, v.reason || null, `${e.AI_PROVIDER}:${out.model}`],
        );
        processed++;
        opts.onProgress?.(processed);
      } else {
        await db().query(
          `UPDATE feature_mentions SET status = CASE WHEN attempts >= $3 THEN 'failed' ELSE 'pending' END, error_message=$2, updated_at=now() WHERE id=$1`,
          [r.id, `invalid model output: ${out.invalid.get(String(r.id)) ?? "no result"}`.slice(0, 500), MAX_ATTEMPTS],
        );
      }
    }
    log.info({ lane: classifier.laneId, feature: f.name, ok: out.results.size, invalid: out.invalid.size }, "AI feature batch done");
    return { rate: out.rate, tokens: (out.inputTokens ?? 0) + (out.outputTokens ?? 0) };
  }

  /** How long until the model has enough budget for another batch of ~`need` tokens. */
  function paceMs(rate: RateInfo | null, need: number): number {
    if (!rate) return 0;
    if (rate.remainingRequests !== undefined && rate.remainingRequests <= 0) return rate.resetRequestsMs ?? 60_000;
    if (rate.remainingTokens !== undefined && rate.remainingTokens < need) {
      // Tokens refill continuously: wait only for the missing part, not the full reset.
      if (rate.limitTokens) return Math.ceil(((need - rate.remainingTokens) / rate.limitTokens) * 60_000) + 250;
      return rate.resetTokensMs ?? 60_000;
    }
    return 0;
  }

  // ---------------------------------------------------------------- one lane per model
  async function lane(classifier: CompatBatchClassifier) {
    const model = classifier.laneId; // status/log name: model, plus "key N" when several keys are set
    let batchSize = e.AI_BATCH_SIZE;
    let lastTokens = 2500;
    let featureIds: number[] = [];
    let ids: number[] = [];
    const say = (message: string) => setLane(model, { state: "running", message, batchSize });

    while (!stopped) {
      const problem = aiConfigProblem();
      const badKey = classifier.keyLabel ? badKeys.get(classifier.keyLabel) : undefined;
      if (badKey) { setLane(model, { state: "error", message: badKey, batchSize }); await sleep(60_000); continue; }
      if (problem) { setLane(model, { state: "disabled", message: problem, batchSize }); await sleep(60_000); continue; }
      try {
        const focus = await focused();
        let batch: Batch | null = null;
        // Order: the viewed company's features → its posts/comments → other companies' features → the rest.
        featureIds = focus.length ? await claimFeatures(batchSize, focus, true) : [];
        if (!featureIds.length && focus.length) ids = await claim(batchSize, focus, true);
        if (!featureIds.length && !ids.length) featureIds = await claimFeatures(batchSize, focus);
        if (featureIds.length) {
          batch = await runFeature(classifier, featureIds, say);
          featureIds = [];
        } else {
          if (!ids.length) ids = await claim(batchSize, focus);
          if (!ids.length) {
            if (opts.stopWhenEmpty) break;
            setLane(model, { state: "idle", message: "No items waiting for analysis", batchSize });
            await sleep(8_000);
            continue;
          }
          batch = await runGeneral(classifier, ids, say);
          ids = [];
        }
        if (batch?.tokens) lastTokens = batch.tokens;
        const wait = paceMs(batch?.rate ?? null, lastTokens * 1.1);
        if (wait > 5_000) {
          setLane(model, { state: "waiting", message: "Pacing for the per-minute limit", until: new Date(Date.now() + wait).toISOString(), batchSize });
        }
        // Short pauses (a few seconds between batches) are part of normal work, not a "wait" worth showing.
        if (wait > 0) await sleep(wait);
      } catch (err) {
        await release("feature_mentions", featureIds, err instanceof AiFatalError ? err.message : undefined);
        await release("sentiment_analyses", ids, err instanceof AiFatalError ? err.message : undefined);
        featureIds = []; ids = [];
        if (err instanceof AiRateLimitError) {
          if (err.tooLarge && batchSize > 2) {
            batchSize = Math.max(2, Math.floor(batchSize / 2)); // e.g. Qwen's 1,000 output tokens/min
            log.warn({ model, batchSize }, "request too large for this model's per-minute cap; smaller batches");
            await sleep(Math.max(1_000, err.retryAfterMs));
            continue;
          }
          // Groq's Retry-After is the real reset time: resume right then, no extra padding.
          const wait = err.daily ? Math.max(err.retryAfterMs + 1_000, 30_000) : Math.max(2_000, err.retryAfterMs);
          log.warn({ model, waitMs: wait, daily: err.daily }, "AI rate limit reached for this model");
          setLane(model, { state: "waiting", message: err.daily ? "Daily free-tier limit reached for this model" : "Per-minute limit reached",
            until: new Date(Date.now() + Math.min(wait, MAX_WAIT_MS)).toISOString(), batchSize });
          await sleep(wait);
        } else if (err instanceof AiFatalError) {
          if (err.badKey && classifier.keyLabel) {
            const msg = `${classifier.keyLabel} was rejected as invalid — fix it in .env and restart (other keys keep working)`;
            badKeys.set(classifier.keyLabel, msg);
            log.error({ key: classifier.keyLabel }, "AI key rejected (401/403); its lanes are stopped");
            setLane(model, { state: "error", message: msg, batchSize });
          } else {
            log.error({ model, err: err.message }, "AI provider rejected the request; check key/model");
            setLane(model, { state: "error", message: err.message, batchSize });
            await sleep(5 * 60_000);
          }
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          log.warn({ model, err: msg }, "AI batch failed; retrying shortly");
          setLane(model, { state: "error", message: `Temporary error: ${msg.slice(0, 200)}`, batchSize });
          await sleep(15_000);
        }
      }
    }
    setLane(model, { state: "idle", message: "stopped", batchSize });
  }

  const classifiers = getBatchClassifiers();
  log.info({ provider: e.AI_PROVIDER, lanes: classifiers.map((c) => c.laneId), batchSize: e.AI_BATCH_SIZE }, "AI batch runner started (one lane per key and model)");
  const done = Promise.all(classifiers.map((c) => lane(c))).then(() => publishNow());
  return {
    done,
    async stop() { stopped = true; await done.catch(() => undefined); },
  };
}
