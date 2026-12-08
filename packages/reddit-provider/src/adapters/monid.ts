/**
 * Reddit through Monid's FREE endpoints (provider "sft", $0 per call). https://monid.ai
 *  - Search:     /free/reddit/search          {query, limit≤10}       posts from the LAST MONTH, by relevance, no paging
 *  - Listing:    /free/reddit/subreddit-posts {subreddit, sort, limit≤25}  newest/hot/top; no body text
 *  - Comments:   /free/reddit/comments        {post, limit≤50}       thread order, with parentId and depth
 *  - Quota:      50/hour, 200/day per workspace, shared with Monid's other free social tools. 429 → rate_limited.
 *  - REST:       POST {base}/v1/run {provider, endpoint, input}, Authorization: Bearer monid_live_...
 * No community search and no ads search on the free tier.
 */
import { ProviderCapabilityError, ProviderError } from "../errors.js";
import type {
  CommentPage, Community, GetCommentsInput, PostMedia, ProviderCapabilities, ProviderComment, ProviderPost, RedditProvider, RequestMeta,
  SearchInput, SearchPage, SubredditListInput, SubredditSearchInput,
} from "../types.js";

export interface MonidRedditConfig { apiKey: string | undefined; baseUrl: string; timeoutMs: number; fetchImpl?: typeof fetch }

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const when = (v: unknown) => { const d = typeof v === "string" || typeof v === "number" ? new Date(v) : null; return d && !Number.isNaN(d.getTime()) ? d : null; };
const authorOf = (a: unknown) => (typeof a === "string" ? a : str((a as { handle?: unknown })?.handle));
const postId = (v: string) => v.replace(/^t3_/, "");

function toPost(p: any): ProviderPost | null {
  const id = str(p?.id);
  const postedAt = when(p?.postedAt);
  if (!id || !postedAt) return null;
  const thumb = str(p.thumbnailUrl);
  const media: PostMedia | null = thumb && /^https?:\/\//.test(thumb) ? { type: "image", url: thumb, thumbnail: thumb } : null;
  return {
    providerPostId: postId(id),
    subreddit: (str(p.subreddit) ?? "unknown").replace(/^r\//i, "").toLowerCase(),
    title: str(p.title) ?? "",
    body: str(p.text),
    permalink: str(p.url),
    author: authorOf(p.author),
    score: num(p.likes),
    upvoteRatio: num(p.upvoteRatio),
    commentCount: num(p.comments),
    postedAt,
    media,
  };
}

export class MonidRedditProvider implements RedditProvider {
  readonly name = "monid";
  /** Same Reddit ids as every other real provider, so switching never duplicates posts. */
  readonly namespace = "reddit";
  readonly capabilities: ProviderCapabilities = {
    globalSearch: true, subredditSearch: true, subredditListing: true, communitySearch: false, comments: true, ads: false, maxHistoryDays: 31,
  };
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly config: MonidRedditConfig) {
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  /** Run one free endpoint. A provider 404 means "nothing there" and returns null. */
  private async run(endpoint: string, input: Record<string, unknown>): Promise<{ output: any; meta: RequestMeta }> {
    const key = this.config.apiKey?.trim();
    if (!key) throw new ProviderError("auth_failed", "MONID_API_KEY is not set — add it to .env (REDDIT_PROVIDER=monid)", false);
    const started = Date.now();
    let res: Response;
    try {
      res = await this.fetchImpl(new URL("/v1/run", this.config.baseUrl), {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ provider: "sft", endpoint, input }),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      throw new ProviderError(timedOut ? "timeout" : "network_error", timedOut ? "Monid request timed out" : "Monid network error", true);
    }
    const j = (await res.json().catch(() => ({}))) as Record<string, any>;
    const meta: RequestMeta = { statusCode: res.status, requestId: str(j.runId) ?? undefined, durationMs: Date.now() - started };

    if (res.status === 429 || j.errorCode === "RATE_LIMITED" || j.errorCode === "FREE_LOOKUPS_USED") {
      const header = Number(res.headers.get("retry-after"));
      const fromText = Number(/retry after (\d+)/i.exec(String(j.message ?? ""))?.[1]);
      const seconds = Number.isFinite(header) && header > 0 ? header : Number.isFinite(fromText) && fromText > 0 ? fromText : 15 * 60;
      throw new ProviderError("rate_limited", `Monid free Reddit limit reached (50/hour, 200/day): ${j.message ?? "try later"}`, true, seconds * 1000, 429);
    }
    if (res.status === 401 || res.status === 403) throw new ProviderError("auth_failed", "Monid rejected MONID_API_KEY", false, undefined, res.status);
    if (res.status === 402 || j.errorCode === "WALLET_INSUFFICIENT_FUNDS" || j.status === "BLOCKED") {
      throw new ProviderError("quota_exhausted", "Monid blocked the run (wallet, budget or run cap)", false, undefined, 402);
    }
    if (res.status >= 500 || j.status === "FAILED" || j.status === "TIMED_OUT") {
      throw new ProviderError("server_error", `Monid ${j.status ?? res.status}: ${j.message ?? "server error"}`, true, undefined, res.status);
    }
    if (res.status >= 400 && !j.providerResponse) {
      throw new ProviderError("invalid_request", `Monid ${res.status}: ${j.message ?? "bad request"}`, false, undefined, res.status);
    }
    const http = j.providerResponse?.httpStatus ?? 200;
    if (http === 404) return { output: null, meta };
    if (http === 429) throw new ProviderError("rate_limited", "Reddit/Monid upstream rate limit", true, 60_000, 429);
    if (http >= 500) throw new ProviderError("server_error", `Monid upstream error ${http}`, true, undefined, http);
    if (http >= 400) throw new ProviderError("invalid_request", `Monid upstream error ${http}: ${JSON.stringify(j.output ?? "").slice(0, 200)}`, false, undefined, http);
    return { output: j.output ?? null, meta };
  }

  private async searchPosts(query: string): Promise<SearchPage> {
    const { output, meta } = await this.run("/free/reddit/search", { query: query.slice(0, 300), limit: 10 });
    const posts = (output?.posts ?? []).map(toPost).filter((p: ProviderPost | null): p is ProviderPost => !!p);
    return { posts, nextCursor: null, meta }; // no paging on the free tier
  }

  searchGlobal(input: SearchInput): Promise<SearchPage> {
    return this.searchPosts(input.query);
  }

  /** No subreddit-scoped search on the free tier: the newest 25 posts; the caller keeps those that mention the company. */
  async searchSubreddit(input: SubredditSearchInput): Promise<SearchPage> {
    if (input.cursor) return { posts: [], nextCursor: null, meta: { durationMs: 0 } };
    return this.listSubreddit({ subreddit: input.subreddit, sort: "new", limit: 25 });
  }

  async listSubreddit(input: SubredditListInput): Promise<SearchPage> {
    if (input.cursor) return { posts: [], nextCursor: null, meta: { durationMs: 0 } }; // one page only
    const sub = input.subreddit.replace(/^\/?r\//i, "");
    const { output, meta } = await this.run("/free/reddit/subreddit-posts",
      { subreddit: sub, sort: input.sort ?? "new", limit: Math.min(input.limit ?? 25, 25) });
    const posts = (output?.posts ?? []).map(toPost).filter((p: ProviderPost | null): p is ProviderPost => !!p);
    return { posts, nextCursor: null, meta };
  }

  async searchCommunities(): Promise<{ communities: Community[]; meta: RequestMeta }> {
    throw new ProviderCapabilityError("communitySearch", "not on Monid's free Reddit tier");
  }

  async getComments(input: GetCommentsInput): Promise<CommentPage> {
    const id = postId(input.providerPostId);
    const limit = Math.min(input.limit ?? 50, 50);
    const { output, meta } = await this.run("/free/reddit/comments", { post: input.permalink ?? id, limit });
    const base = (input.permalink ?? `https://www.reddit.com/comments/${id}/`).replace(/\/$/, "");
    const comments: ProviderComment[] = (output?.comments ?? []).filter((c: any) => str(c?.id)).map((c: any) => {
      const body = str(c.text);
      return {
        providerCommentId: String(c.id),
        providerPostId: id,
        parentProviderId: str(c.parentId)?.replace(/^t[13]_/, "") ?? id,
        depth: num(c.depth) ?? 0,
        body,
        author: authorOf(c.author),
        score: num(c.likes),
        postedAt: when(c.postedAt) ?? new Date(),
        deleted: !body || body === "[deleted]" || body === "[removed]",
        permalink: `${base}/${c.id}/`,
      };
    });
    return { post: null, comments, truncated: comments.length >= limit, meta };
  }
}
