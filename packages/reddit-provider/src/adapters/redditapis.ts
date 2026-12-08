/**
 * Adapter for redditapis.com (https://docs.redditapis.com).
 *  - Auth:      Authorization: Bearer reddit-api-<48 hex>
 *  - Search:    GET /api/reddit/search?q=&subreddit=&sort=&t=&limit=&after=&include_bodies=true
 *  - Comments:  GET /api/reddit/post/{id}/comments?limit=&format=raw   (no pagination; ~100 per call)
 *  - Pricing:   $0.0015 per read; 429/502/503 not billed. 402 = out of credits.
 *  - Pace:      burst ~20, then ~10 req/s per key; 429 carries Retry-After.
 */
import { ProviderError, errorFromStatus } from "../errors.js";
import type {
  AdPage, AdSearchInput, ProviderAd, CommentPage, GetCommentsInput, ProviderCapabilities, RedditProvider, RequestMeta,
  SearchInput, SearchPage, SubredditListInput, SubredditSearchInput,
} from "../types.js";
import { extractCommunities, extractComments, extractCursor, extractPosts } from "./reddit-shape.js";

export interface RedditApisConfig {
  apiKey: string | undefined;
  baseUrl: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

export class RedditApisProvider implements RedditProvider {
  readonly name = "redditapis";
  readonly namespace = "reddit";
  /** Each listing is capped at ~1000 posts by Reddit; no fixed lookback is documented. */
  readonly capabilities: ProviderCapabilities = { globalSearch: true, subredditSearch: true, subredditListing: true, communitySearch: true, comments: true, ads: true, maxHistoryDays: null };
  private readonly fetchImpl: typeof fetch;

  private readonly config: RedditApisConfig;

  constructor(config: RedditApisConfig) {
    // Accept the key with or without its documented "reddit-api-" prefix.
    const key = config.apiKey?.trim();
    this.config = { ...config, apiKey: key && /^[0-9a-f]{48}$/i.test(key) ? `reddit-api-${key}` : key || undefined };
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  async request(path: string, params: Record<string, string | number | boolean | undefined | null>): Promise<{ json: unknown; meta: RequestMeta }> {
    if (!this.config.apiKey) {
      throw new ProviderError("auth_failed", "REDDITAPIS_API_KEY is not set — create a key at redditapis.com/dashboard/api-keys", false);
    }
    const url = new URL(path, this.config.baseUrl);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
    const started = Date.now();
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        headers: { Authorization: `Bearer ${this.config.apiKey}`, Accept: "application/json" },
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      throw new ProviderError(timedOut ? "timeout" : "network_error", timedOut ? "Provider request timed out" : "Provider network error", true);
    }
    const remaining = res.headers.get("x-ratelimit-remaining");
    const meta: RequestMeta = {
      statusCode: res.status,
      requestId: res.headers.get("x-request-id") ?? undefined,
      rateLimitRemaining: remaining !== null && Number.isFinite(Number(remaining)) ? Number(remaining) : undefined,
      durationMs: Date.now() - started,
    };
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string; hint?: string };
      const detail = [body.error, body.hint].filter(Boolean).join(" — ").slice(0, 300);
      // Provider-specific semantics that differ from generic HTTP mapping:
      if (res.status === 401 || res.status === 403) {
        throw new ProviderError("auth_failed", `redditapis.com rejected the API key (${res.status}${detail ? `: ${detail}` : ""})`, false, undefined, res.status);
      }
      if (res.status === 402) {
        throw new ProviderError("quota_exhausted", "redditapis.com account is out of credits — top up to continue collecting", false, undefined, 402);
      }
      if (res.status === 408) {
        throw new ProviderError("timeout", "redditapis.com upstream timeout", true, undefined, 408);
      }
      const e = errorFromStatus(res.status, res.headers.get("retry-after"));
      throw new ProviderError(e.code, detail ? `${e.message}: ${detail}` : e.message, e.retryable, e.retryAfterMs, res.status);
    }
    try {
      return { json: await res.json(), meta };
    } catch {
      throw new ProviderError("bad_response", "Provider returned non-JSON response", true, undefined, res.status);
    }
  }

  private async search(input: SearchInput, subreddit?: string): Promise<SearchPage> {
    const { json, meta } = await this.request("/api/reddit/search", {
      q: input.query,
      subreddit,
      sort: input.sort ?? "new",
      t: input.timeRange ?? "month",
      limit: Math.min(input.limit ?? 25, 25), // include_bodies covers up to 25 posts per page
      after: input.cursor ?? undefined,
      include_bodies: true,
    });
    const posts = extractPosts((json as { posts?: unknown })?.posts ?? json);
    return { posts: subreddit ? posts.filter((p) => p.subreddit === subreddit.toLowerCase()) : posts, nextCursor: extractCursor(json), meta };
  }

  searchGlobal(input: SearchInput): Promise<SearchPage> {
    return this.search(input);
  }

  searchSubreddit(input: SubredditSearchInput): Promise<SearchPage> {
    return this.search(input, input.subreddit.replace(/^r\//i, ""));
  }

  /** GET /api/reddit/search/communities?q=&limit= */
  async searchCommunities(input: { query: string; limit?: number }) {
    const { json, meta } = await this.request("/api/reddit/search/communities", { q: input.query, limit: Math.min(input.limit ?? 10, 100) });
    return { communities: extractCommunities(json), meta };
  }

  /** GET /api/reddit/posts?subreddit=&sort=new|hot|top&t=&limit=&after= (404 if the subreddit does not exist). */
  async listSubreddit(input: SubredditListInput): Promise<SearchPage> {
    const sub = input.subreddit.replace(/^\/?r\//i, "");
    const { json, meta } = await this.request("/api/reddit/posts", {
      subreddit: sub,
      sort: input.sort ?? "new",
      t: input.sort === "top" ? input.timeRange ?? "all" : undefined,
      limit: Math.min(input.limit ?? 100, 100),
      after: input.cursor ?? undefined,
    });
    const posts = extractPosts((json as { posts?: unknown })?.posts ?? json);
    return { posts, nextCursor: extractCursor(json), meta };
  }

  /** GET /api/reddit/ads/search?q=&domain=&advertiser=&subreddit=&limit=&cursor=  ($0.0015 per call; index only holds ads the provider has seen). */
  async searchAds(input: AdSearchInput): Promise<AdPage> {
    const { json, meta } = await this.request("/api/reddit/ads/search", {
      q: input.query, domain: input.domain, advertiser: input.advertiser, subreddit: input.subreddit,
      limit: Math.min(input.limit ?? 100, 100), cursor: input.cursor ?? undefined,
    });
    const body = json as { ads?: unknown; after?: unknown; has_more?: unknown };
    const ads = (Array.isArray(body?.ads) ? body.ads : []).map(toAd).filter((a): a is ProviderAd => !!a);
    const next = body?.has_more !== false && typeof body?.after === "string" && body.after ? body.after : null;
    return { ads, nextCursor: next, meta };
  }

  async getComments(input: GetCommentsInput): Promise<CommentPage> {
    const id = input.providerPostId.replace(/^t3_/, "");
    const limit = input.limit ?? 100;
    const { json, meta } = await this.request(`/api/reddit/post/${encodeURIComponent(id)}/comments`, { limit: Math.min(limit, 500), format: "raw" });
    // Only walk the comment tree, not the embedded `post` object.
    const tree = (json as { comments?: unknown })?.comments ?? [];
    const { comments, truncated } = extractComments(tree, id, limit);
    const status = (json as { listing_status?: string })?.listing_status;
    const post = extractPosts((json as { post?: unknown })?.post ?? null).find((p) => p.providerPostId === id) ?? null;
    return { post, comments, truncated: truncated || status === "truncated", meta };
  }
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const date = (v: unknown): Date | null => { const d = typeof v === "string" || typeof v === "number" ? new Date(v) : null; return d && !Number.isNaN(d.getTime()) ? d : null; };

/** Tolerant mapping of one Ads Library item; items without an id or title are dropped. */
function toAd(raw: unknown): ProviderAd | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const id = str(o.id) ?? str(o.ad_id);
  const title = str(o.title);
  if (!id || !title) return null;
  return {
    providerAdId: id, campaignId: str(o.campaign_id), advertiser: str(o.advertiser)?.replace(/^u\//i, "") ?? null, advertiserId: str(o.advertiser_id),
    adType: str(o.ad_type), title, outboundUrl: str(o.outbound_url), domain: str(o.domain)?.toLowerCase() ?? null,
    callToAction: str(o.call_to_action), postType: str(o.post_type), language: str(o.language), placement: str(o.placement),
    mediaUrl: str(o.media_url), thumbnailUrl: str(o.thumbnail_url), permalink: str(o.permalink),
    subreddits: Array.isArray(o.subreddits) ? o.subreddits.filter((x): x is string => typeof x === "string" && !!x) : [],
    createdAt: date(o.created_at), firstSeenAt: date(o.first_seen_at), lastSeenAt: date(o.last_seen_at),
    sightings: typeof o.sightings === "number" && Number.isFinite(o.sightings) ? o.sightings : 1,
  };
}
