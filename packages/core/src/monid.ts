/**
 * Monid (monid.ai): one key for many data endpoints. Used for the "Monid" tab — customer feedback outside Reddit:
 *   trustpilot  anyapi /trustpilot.reviews   up to 200 reviews, ~$0.0021 per call (route "chameleon")
 *   youtube     sft /free/youtube/search + /free/youtube/comments   free tier (50/hour, 200/day shared)
 *   x           sft /free/x/search            free tier
 *   amazon      dataforseo /amazon/products   $0.0033 per call; only products whose title names the company are kept
 *   reddit      sft /free/reddit/search + /free/reddit/comments   free tier; last month only, 10 posts per search, 50 comments per post
 * REST: POST {base}/v1/run {provider, endpoint, input} → 200 (sync, output inline) or 202 (poll GET /v1/runs/:id).
 */
import { db } from "@rci/database";
import { env, mentionsAny } from "@rci/shared";
import { adSearchPlan } from "./ads.js";
import { redis } from "./queues.js";

export const MONID_SOURCES = ["trustpilot", "reddit", "youtube", "x", "amazon"] as const;
export type MonidSource = (typeof MONID_SOURCES)[number];
/** What one fetch of each source costs (free-tier calls are $0 but count toward the daily free limit). */
export const MONID_SOURCE_INFO: Record<MonidSource, { label: string; cost: number; freeCalls: number; note: string }> = {
  trustpilot: { label: "Trustpilot reviews", cost: 0.00214, freeCalls: 0, note: "up to 200 most recent reviews" },
  youtube: { label: "YouTube videos + comments", cost: 0, freeCalls: 6, note: "10 review videos, top comments on the 5 most relevant" },
  reddit: { label: "Reddit posts + comments", cost: 0, freeCalls: 7, note: "posts from the last month, comments on the 5 most discussed" },
  x: { label: "X (Twitter) posts", cost: 0, freeCalls: 2, note: "up to 40 posts" },
  amazon: { label: "Amazon products", cost: 0.0033, freeCalls: 0, note: "US store; physical products only" },
};
const YT_COMMENT_VIDEOS = 5;
const REDDIT_COMMENT_POSTS = 5;

export class MonidError extends Error {
  constructor(message: string, public status?: number, public code?: string, public retryAfterSec?: number) { super(message); }
  get rateLimited() { return this.status === 429 || this.code === "RATE_LIMITED" || this.code === "FREE_LOOKUPS_USED"; }
}

/** Monid's free tier (provider "sft"): its live quota, read from the rate-limit headers of every free call. */
export interface FreeQuota { limit: number; remaining: number; resetAt: string; updatedAt: string }
const QUOTA_KEY = "monid:free:quota";

async function rememberQuota(h: Headers) {
  const limit = Number(h.get("ratelimit-limit"));
  const remaining = Number(h.get("ratelimit-remaining"));
  const reset = Number(h.get("ratelimit-reset") ?? h.get("retry-after"));
  if (!Number.isFinite(limit) || !Number.isFinite(remaining) || h.get("ratelimit-limit") === null) return;
  const q: FreeQuota = {
    limit, remaining, resetAt: new Date(Date.now() + (Number.isFinite(reset) ? reset : 3600) * 1000).toISOString(), updatedAt: new Date().toISOString(),
  };
  await redis().set(QUOTA_KEY, JSON.stringify(q), "EX", 3 * 3600).catch(() => undefined);
}

/** Last known free quota; once its reset time has passed the calls are available again (remaining shown as the limit). */
export async function monidFreeQuota(): Promise<FreeQuota | null> {
  const raw = await redis().get(QUOTA_KEY).catch(() => null);
  if (!raw) return null;
  const q = JSON.parse(raw) as FreeQuota;
  return new Date(q.resetAt).getTime() <= Date.now() ? { ...q, remaining: q.limit } : q;
}

export const monidConfigured = () => !!env().MONID_API_KEY?.trim();

async function monidFetch(method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; json: any; headers: Headers }> {
  const key = env().MONID_API_KEY?.trim();
  if (!key) throw new MonidError("MONID_API_KEY is not set in .env", 0, "not_configured");
  let res: Response;
  try {
    res = await fetch(`${env().MONID_BASE_URL}${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(150_000),
    });
  } catch (err) {
    throw new MonidError(err instanceof Error && err.name === "TimeoutError" ? "Monid request timed out" : "Could not reach Monid", 0, "network");
  }
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json, headers: res.headers };
}

export async function monidBalance(): Promise<number | null> {
  const r = await monidFetch("GET", "/v1/wallet/balance");
  return r.status === 200 ? Number(r.json?.balance?.value ?? 0) : null;
}

interface RunResult { runId: string | null; output: any; cost: number }
const TERMINAL = ["COMPLETED", "FAILED", "BLOCKED", "STOPPED", "TIMED_OUT"];

const costOf = (j: any): number => {
  if (typeof j?.cost?.value === "number") return j.cost.value;
  const b = j?.billing;
  for (const k of ["actualCost", "calculatedCost"]) if (typeof b?.[k]?.value === "number") return b[k].value;
  const r = b?.reportedCost;
  if (typeof r?.value === "number") return r.unit === "MICRO_DOLLAR" ? r.value / 1e6 : r.value;
  return 0;
};

/** Run one endpoint and return its output. A provider "not found" (404) is an empty result, not an error. */
export async function monidRun(provider: string, endpoint: string, input: Record<string, unknown>): Promise<RunResult> {
  let r = await monidFetch("POST", "/v1/run", { provider, endpoint, input });
  if (provider === "sft") await rememberQuota(r.headers);
  if (r.status === 202 && r.json?.runId) {
    for (let i = 0; i < 30 && !TERMINAL.includes(r.json?.status); i++) {
      await new Promise((res) => setTimeout(res, 5000));
      r = await monidFetch("GET", `/v1/runs/${r.json.runId}`);
    }
  }
  const j = r.json ?? {};
  if (j.errorCode || (r.status >= 400 && !j.providerResponse)) {
    const limited = j.errorCode === "RATE_LIMITED" || j.errorCode === "FREE_LOOKUPS_USED" || r.status === 429;
    const retryAfter = Number(r.headers.get("retry-after") ?? /retry after (\d+)/i.exec(String(j.message ?? ""))?.[1]);
    const msg = limited ? "Monid free limit reached (50 calls/hour, 200/day)"
      : r.status === 402 || j.errorCode === "WALLET_INSUFFICIENT_FUNDS" ? "Monid wallet balance is too low — top up at app.monid.ai"
      : r.status === 401 ? "Monid rejected the API key (MONID_API_KEY)"
      : String(j.message ?? `Monid error ${r.status}`);
    throw new MonidError(msg, r.status, j.errorCode, limited && Number.isFinite(retryAfter) ? retryAfter : undefined);
  }
  if (j.status === "BLOCKED") throw new MonidError("Monid blocked the run (wallet balance, budget or run cap)", 402, "BLOCKED");
  if (j.status && j.status !== "COMPLETED") throw new MonidError(`Monid run ${String(j.status).toLowerCase()}`, r.status, j.status);
  const http = j.providerResponse?.httpStatus ?? 200;
  if (http === 404) return { runId: j.runId ?? null, output: null, cost: costOf(j) };
  if (http >= 400) {
    const e = j.output?.error ?? j.providerResponse?.error;
    throw new MonidError(`Provider error ${http}${e ? `: ${typeof e === "string" ? e : JSON.stringify(e)}`.slice(0, 300) : ""}`, http);
  }
  return { runId: j.runId ?? null, output: j.output ?? null, cost: costOf(j) };
}

// ---------------------------------------------------------------- mapping to stored items
export interface MonidItem {
  source: "trustpilot_review" | "youtube_video" | "youtube_comment" | "x_post" | "amazon_product" | "reddit_post" | "reddit_comment";
  externalId: string; parentId?: string | null; parentTitle?: string | null; url?: string | null; author?: string | null;
  title?: string | null; body?: string | null; rating?: number | null; likes?: number | null; commentsCount?: number | null;
  views?: number | null; language?: string | null; country?: string | null; ownerReply?: string | null; postedAt?: Date | null; raw: unknown;
}
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const when = (v: unknown): Date | null => {
  const d = typeof v === "number" ? new Date(v < 1e12 ? v * 1000 : v) : typeof v === "string" ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};
const authorName = (a: unknown) => (typeof a === "string" ? a : str((a as any)?.handle) ?? str((a as any)?.displayName) ?? str((a as any)?.name));

export function mapTrustpilot(output: any): MonidItem[] {
  const items: any[] = output?.data?.items ?? output?.items ?? [];
  return items.filter((i) => i && (i.url || i.text)).map((i) => ({
    source: "trustpilot_review", externalId: String(i.url ?? `${i.author}-${i.createdUtc}`), url: str(i.url), author: str(i.author),
    title: str(i.title), body: str(i.text), rating: num(i.rating), language: str(i.language), country: str(i.authorCountry),
    ownerReply: str(i.ownerResponseText), postedAt: when(i.createdUtc), raw: i,
  }));
}
export function mapYoutubeVideos(output: any): MonidItem[] {
  return (output?.videos ?? []).filter((v: any) => v?.id).map((v: any) => ({
    source: "youtube_video", externalId: String(v.id), url: str(v.url) ?? `https://www.youtube.com/watch?v=${v.id}`,
    author: str(v.channel?.name) ?? authorName(v.author), title: str(v.title), body: str(v.text),
    likes: num(v.likes), commentsCount: num(v.comments), views: num(v.views), postedAt: when(v.postedAt), raw: v,
  }));
}
export function mapYoutubeComments(output: any, video: { id: string; title: string | null }): MonidItem[] {
  const list: any[] = output?.comments ?? (Array.isArray(output) ? output : []);
  return list.filter((c) => c?.id).map((c) => ({
    source: "youtube_comment", externalId: String(c.id), parentId: video.id, parentTitle: video.title,
    url: `https://www.youtube.com/watch?v=${video.id}&lc=${c.id}`, author: authorName(c.author), body: str(c.text),
    likes: num(c.likes), commentsCount: num(c.replies), postedAt: when(c.postedAt), raw: c,
  }));
}
export function mapX(output: any): MonidItem[] {
  return (output?.posts ?? []).filter((p: any) => p?.id).map((p: any) => ({
    source: "x_post", externalId: String(p.id), url: str(p.url), author: authorName(p.author), body: str(p.text),
    likes: num(p.likes), commentsCount: num(p.comments), views: num(p.views), postedAt: when(p.postedAt), raw: p,
  }));
}
export function mapRedditPosts(output: any): MonidItem[] {
  return (output?.posts ?? []).filter((p: any) => p?.id).map((p: any) => ({
    source: "reddit_post", externalId: String(p.id), parentTitle: p.subreddit ? `r/${p.subreddit}` : null, url: str(p.url),
    author: authorName(p.author), title: str(p.title), body: str(p.text), likes: num(p.likes), commentsCount: num(p.comments),
    postedAt: when(p.postedAt), raw: p,
  }));
}
export function mapRedditComments(output: any, post: { id: string; title: string | null; url: string | null }): MonidItem[] {
  return (output?.comments ?? []).filter((c: any) => c?.id).map((c: any) => ({
    source: "reddit_comment", externalId: String(c.id), parentId: post.id, parentTitle: post.title,
    url: post.url ? `${post.url.replace(/\/$/, "")}/${c.id}/` : null, author: authorName(c.author), body: str(c.text),
    likes: num(c.likes), commentsCount: num(c.replies), postedAt: when(c.postedAt), raw: c,
  }));
}

/** DataForSEO nests results: tasks[0].result[0].items[]. Only products whose title names the company are kept. */
export function mapAmazon(output: any, terms: string[]): MonidItem[] {
  const items: any[] = output?.tasks?.[0]?.result?.[0]?.items ?? [];
  return items.filter((i) => i?.title && (i.data_asin || i.asin) && mentionsAny(i.title, terms)).map((i) => ({
    source: "amazon_product", externalId: String(i.data_asin ?? i.asin), url: str(i.url) ?? `https://www.amazon.com/dp/${i.data_asin ?? i.asin}`,
    title: str(i.title), body: [i.price_from != null ? `Price ${i.price_from} ${i.currency ?? ""}`.trim() : null, i.delivery_info?.delivery_message].filter(Boolean).join(" · ") || null,
    rating: num(i.rating?.value), commentsCount: num(i.rating?.votes_count), raw: i,
  }));
}

export async function saveMonidItems(workspaceId: number, companyId: number, items: MonidItem[]): Promise<number> {
  let created = 0;
  for (const i of items) {
    const { rows: [r] } = await db().query(
      `INSERT INTO monid_items (workspace_id, company_id, source, external_id, parent_id, parent_title, url, author, title, body, rating, likes,
         comments_count, views, language, country, owner_reply, posted_at, raw)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
       ON CONFLICT (workspace_id, company_id, source, external_id) DO UPDATE SET
         parent_title = COALESCE(EXCLUDED.parent_title, monid_items.parent_title), url = COALESCE(EXCLUDED.url, monid_items.url),
         title = COALESCE(EXCLUDED.title, monid_items.title), body = COALESCE(EXCLUDED.body, monid_items.body),
         rating = COALESCE(EXCLUDED.rating, monid_items.rating), likes = COALESCE(EXCLUDED.likes, monid_items.likes),
         comments_count = COALESCE(EXCLUDED.comments_count, monid_items.comments_count), views = COALESCE(EXCLUDED.views, monid_items.views),
         owner_reply = COALESCE(EXCLUDED.owner_reply, monid_items.owner_reply), raw = EXCLUDED.raw, fetched_at = now()
       RETURNING (xmax = 0) AS inserted`,
      [workspaceId, companyId, i.source, i.externalId, i.parentId ?? null, i.parentTitle ?? null, i.url ?? null, i.author ?? null, i.title ?? null,
        i.body ?? null, i.rating ?? null, i.likes ?? null, i.commentsCount ?? null, i.views ?? null, i.language ?? null, i.country ?? null,
        i.ownerReply ?? null, i.postedAt ?? null, JSON.stringify(i.raw ?? null)],
    );
    if (r?.inserted) created++;
  }
  return created;
}

// ---------------------------------------------------------------- one fetch per source
interface CompanyRow { company_name: string; brand_aliases: unknown; website: string | null }
export interface MonidPlanInfo {
  trustpilotCompany: string; brand: string; xQueries: string[]; redditQueries: string[]; youtubeQuery: string; amazonKeyword: string; terms: string[];
}

export function monidPlan(c: CompanyRow): MonidPlanInfo {
  const ad = adSearchPlan(c);
  const brand = c.company_name.replace(/\.(ai|com|io|app|co|net|org|dev|xyz|so|tv|gg)$/i, "").trim();
  const product = brand !== c.company_name ? `${brand} ${c.company_name.split(".").pop()}` : brand; // "venice.ai" → "venice ai"
  const aliases = (Array.isArray(c.brand_aliases) ? c.brand_aliases : []).filter((a): a is string => typeof a === "string" && !!a.trim());
  return {
    trustpilotCompany: ad.host ?? c.company_name,
    brand,
    xQueries: [...new Set([c.company_name, `"${product}"`])],
    // Not the bare brand ("venice" would bring Venice, Italy); fuzzy results are filtered by `terms` anyway.
    redditQueries: [...new Set([product, c.company_name])],
    youtubeQuery: `${product} review`,
    amazonKeyword: product,
    terms: [c.company_name, product, ...aliases],
  };
}

/** Shared by every run of one fetch: once Monid's free limit is hit, the remaining free calls are skipped, not wasted. */
interface Gate { freeBlockedUntil: number | null; active: number; queue: (() => void)[] }
const FREE_CONCURRENCY = 3;

async function slot(gate: Gate): Promise<() => void> {
  if (gate.active >= FREE_CONCURRENCY) await new Promise<void>((res) => gate.queue.push(res));
  gate.active++;
  return () => { gate.active--; gate.queue.shift()?.(); };
}

async function runLogged<T>(ctx: { workspaceId: number; companyId: number; batchId: string; source: MonidSource; gate: Gate },
  provider: string, endpoint: string, input: Record<string, unknown>, map: (output: any) => MonidItem[] | Promise<MonidItem[]>): Promise<T | void> {
  const free = provider === "sft";
  const release = free ? await slot(ctx.gate) : () => undefined;
  try {
    const blocked = free && ctx.gate.freeBlockedUntil !== null && ctx.gate.freeBlockedUntil > Date.now();
    const { rows: [run] } = await db().query(
      `INSERT INTO monid_runs (workspace_id, company_id, batch_id, source, provider, endpoint, input, status, error, completed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, CASE WHEN $8 = 'skipped' THEN now() END) RETURNING id`,
      [ctx.workspaceId, ctx.companyId, ctx.batchId, ctx.source, provider, endpoint, JSON.stringify(input),
        blocked ? "skipped" : "running", blocked ? `Skipped: Monid free limit reached, resets ${new Date(ctx.gate.freeBlockedUntil!).toISOString()}` : null]);
    if (blocked) return;
    try {
      const r = await monidRun(provider, endpoint, input);
      const items = r.output ? await map(r.output) : [];
      const created = await saveMonidItems(ctx.workspaceId, ctx.companyId, items);
      await db().query(
        `UPDATE monid_runs SET status='completed', monid_run_id=$2, item_count=$3, new_count=$4, cost_usd=$5, completed_at=now() WHERE id=$1`,
        [run.id, r.runId, items.length, created, r.cost]);
      return r.output as T;
    } catch (err) {
      const limited = err instanceof MonidError && err.rateLimited;
      if (limited && free) ctx.gate.freeBlockedUntil = Date.now() + ((err as MonidError).retryAfterSec ?? 3600) * 1000;
      await db().query("UPDATE monid_runs SET status=$3, error=$2, completed_at=now() WHERE id=$1",
        [run.id, (err instanceof Error ? err.message : String(err)).slice(0, 500), limited ? "skipped" : "failed"]);
    }
  } finally {
    release();
  }
}

/** Fetch the chosen sources for a company (sources run in parallel; each run is logged in monid_runs). */
export async function fetchCompanyMonid(workspaceId: number, companyId: number, sources: MonidSource[], batchId: string): Promise<void> {
  const { rows: [company] } = await db().query(
    "SELECT company_name, brand_aliases, website FROM monitored_companies WHERE id = $1 AND workspace_id = $2", [companyId, workspaceId]);
  if (!company) throw new Error("company not found");
  const plan = monidPlan(company);
  const quota = await monidFreeQuota();
  const gate: Gate = {
    // Known to be used up already: skip free calls straight away instead of failing each one.
    freeBlockedUntil: quota && quota.remaining <= 0 ? new Date(quota.resetAt).getTime() : null, active: 0, queue: [],
  };
  const ctx = (source: MonidSource) => ({ workspaceId, companyId, batchId, source, gate });
  const jobs: Promise<unknown>[] = [];

  if (sources.includes("trustpilot")) {
    jobs.push(runLogged(ctx("trustpilot"), "anyapi", "/trustpilot.reviews",
      { company: plan.trustpilotCompany, limit: 200, sortBy: "recent", route: "chameleon", max_cost_usd: 0.01 }, mapTrustpilot));
  }
  if (sources.includes("x")) {
    for (const query of plan.xQueries) jobs.push(runLogged(ctx("x"), "sft", "/free/x/search", { query: query.slice(0, 300), limit: 20 }, mapX));
  }
  if (sources.includes("amazon")) {
    jobs.push(runLogged(ctx("amazon"), "dataforseo", "/amazon/products",
      { keyword: plan.amazonKeyword, location_code: 2840, language_code: "en_US" }, (o) => mapAmazon(o, plan.terms)));
  }
  if (sources.includes("reddit")) {
    jobs.push((async () => {
      // The search already targets the company, so the brand alone ("genspark voicepad") counts as a mention here.
      const terms = [...plan.terms, plan.brand];
      const keep = (items: MonidItem[]) => items.filter((p) => mentionsAny(`${p.title ?? ""}\n${p.body ?? ""}`, terms));
      const found = new Map<string, MonidItem>();
      await Promise.all(plan.redditQueries.map(async (query) => {
        const out = await runLogged<any>(ctx("reddit"), "sft", "/free/reddit/search", { query: query.slice(0, 300), limit: 10 }, (o) => keep(mapRedditPosts(o)));
        for (const p of keep(mapRedditPosts(out))) found.set(p.externalId, p);
      }));
      const top = [...found.values()].filter((p) => (p.commentsCount ?? 0) > 0)
        .sort((a, b) => (b.commentsCount ?? 0) - (a.commentsCount ?? 0)).slice(0, REDDIT_COMMENT_POSTS);
      await Promise.all(top.map((p) => runLogged(ctx("reddit"), "sft", "/free/reddit/comments", { post: p.url ?? p.externalId, limit: 50 },
        (o) => mapRedditComments(o, { id: p.externalId, title: p.title ?? null, url: p.url ?? null }))));
    })());
  }
  if (sources.includes("youtube")) {
    jobs.push((async () => {
      const out = await runLogged<any>(ctx("youtube"), "sft", "/free/youtube/search", { query: plan.youtubeQuery.slice(0, 200), limit: 10 }, mapYoutubeVideos);
      const videos = mapYoutubeVideos(out)
        .filter((v) => mentionsAny(`${v.title ?? ""}`, plan.terms) && (v.commentsCount ?? 1) > 0)
        .sort((a, b) => (b.views ?? 0) - (a.views ?? 0))
        .slice(0, YT_COMMENT_VIDEOS);
      await Promise.all(videos.map((v) => runLogged(ctx("youtube"), "sft", "/free/youtube/comments", { video: v.externalId, limit: 20 },
        (o) => mapYoutubeComments(o, { id: v.externalId, title: v.title ?? null }))));
    })());
  }
  await Promise.all(jobs);
}

/** Runs still "running" after this are orphans (a run takes at most ~2.5 minutes). */
export const MONID_STALE_MINUTES = 4;

/**
 * Fetches run inside the API process, so none survive a restart. Called when the API starts: marks any half-finished
 * runs as interrupted and releases their per-company locks. (Assumes one API process runs Monid fetches.)
 */
export async function recoverMonidFetches(redisClient: { keys(p: string): Promise<string[]>; del(...k: string[]): Promise<number> }): Promise<number> {
  const { rowCount } = await db().query(
    "UPDATE monid_runs SET status = 'failed', error = 'Interrupted (the API restarted)', completed_at = now() WHERE status = 'running'");
  const locks = await redisClient.keys("monid:fetch:*").catch(() => [] as string[]);
  if (locks.length) await redisClient.del(...locks).catch(() => 0);
  return rowCount ?? 0;
}
