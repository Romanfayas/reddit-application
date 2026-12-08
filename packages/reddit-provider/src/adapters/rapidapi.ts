import { ProviderCapabilityError, ProviderError, errorFromStatus } from "../errors.js";
import type {
  CommentPage, GetCommentsInput, ProviderCapabilities, RedditProvider, RequestMeta,
  SearchInput, SearchPage, SubredditListInput, SubredditSearchInput,
} from "../types.js";
import { RAPIDAPI_ENDPOINTS, RAPIDAPI_ENDPOINTS_BY_HOST, type EndpointSpec, type RapidApiEndpointMap } from "./rapidapi.endpoints.js";
import { extractComments, extractCursor, extractPosts } from "./reddit-shape.js";

export interface RapidApiConfig {
  apiKey: string;
  host: string;
  timeoutMs: number;
  endpoints?: RapidApiEndpointMap;
  fetchImpl?: typeof fetch;
}

export class RapidApiRedditProvider implements RedditProvider {
  readonly name: string;
  readonly namespace = "reddit";
  readonly capabilities: ProviderCapabilities;
  private readonly endpoints: RapidApiEndpointMap;
  private readonly fetchImpl: typeof fetch;

  private readonly config: RapidApiConfig;

  constructor(config: RapidApiConfig) {
    // Accept "https://host/" as well as a bare host.
    this.config = { ...config, host: config.host.replace(/^https?:\/\//, "").replace(/\/+$/, "") };
    this.name = `rapidapi:${this.config.host}`;
    this.endpoints = config.endpoints ?? RAPIDAPI_ENDPOINTS_BY_HOST[this.config.host] ?? RAPIDAPI_ENDPOINTS;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.capabilities = {
      globalSearch: !!this.endpoints.searchGlobal,
      subredditSearch: !!this.endpoints.searchSubreddit,
      subredditListing: !!this.endpoints.listSubreddit,
      communitySearch: false,
      comments: !!this.endpoints.getComments,
      maxHistoryDays: this.endpoints.maxHistoryDays,
    };
  }

  /** Low-level GET with auth injection, timeout, rate-limit parsing and error normalization. */
  async request(path: string, params: Record<string, string | number | undefined>): Promise<{ json: unknown; meta: RequestMeta }> {
    const url = new URL(path, `https://${this.config.host}`);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
    const started = Date.now();
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        headers: { "X-RapidAPI-Key": this.config.apiKey, "X-RapidAPI-Host": this.config.host, Accept: "application/json" },
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      throw new ProviderError(timedOut ? "timeout" : "network_error", timedOut ? "Provider request timed out" : "Provider network error", true);
    }
    const remaining = res.headers.get("x-ratelimit-requests-remaining");
    const meta: RequestMeta = {
      statusCode: res.status,
      requestId: res.headers.get("x-request-id") ?? res.headers.get("x-rapidapi-request-id") ?? undefined,
      rateLimitRemaining: remaining !== null && Number.isFinite(Number(remaining)) ? Number(remaining) : undefined,
      durationMs: Date.now() - started,
    };
    if (!res.ok) throw errorFromStatus(res.status, res.headers.get("retry-after"));
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new ProviderError("bad_response", "Provider returned non-JSON response", true, undefined, res.status);
    }
    // Some wrappers report errors as HTTP 200 + { success: false, data: "<message>" }.
    const body = json as { success?: boolean; data?: unknown; message?: unknown };
    if (body && body.success === false) {
      const msg = typeof body.data === "string" ? body.data : typeof body.message === "string" ? body.message : "request rejected";
      throw new ProviderError("invalid_request", `Provider rejected request: ${msg.slice(0, 200)}`, false, undefined, res.status);
    }
    return { json, meta };
  }

  private spec<I>(spec: EndpointSpec<I> | null, name: string): EndpointSpec<I> {
    if (!spec) throw new ProviderCapabilityError(name, "endpoint not mapped in rapidapi.endpoints.ts");
    return spec;
  }

  async searchGlobal(input: SearchInput): Promise<SearchPage> {
    const spec = this.spec(this.endpoints.searchGlobal, "searchGlobal");
    const { json, meta } = await this.request(spec.path, spec.params(input));
    return { posts: extractPosts(json), nextCursor: extractCursor(json), meta };
  }

  async searchSubreddit(input: SubredditSearchInput): Promise<SearchPage> {
    const spec = this.spec(this.endpoints.searchSubreddit, "searchSubreddit");
    const { json, meta } = await this.request(spec.path, spec.params(input));
    // Some providers ignore the subreddit filter on search; enforce it defensively.
    const posts = extractPosts(json).filter((p) => p.subreddit === input.subreddit.toLowerCase() || p.subreddit === "unknown");
    return { posts, nextCursor: extractCursor(json), meta };
  }

  async searchCommunities(_input: { query: string; limit?: number }): Promise<never> {
    throw new ProviderCapabilityError("searchCommunities", "not mapped for RapidAPI hosts");
  }

  async listSubreddit(input: SubredditListInput): Promise<SearchPage> {
    const spec = this.spec(this.endpoints.listSubreddit ?? null, "listSubreddit");
    const { json, meta } = await this.request(spec.path, spec.params(input));
    return { posts: extractPosts(json), nextCursor: extractCursor(json), meta };
  }

  async getComments(input: GetCommentsInput): Promise<CommentPage> {
    const spec = this.spec(this.endpoints.getComments, "getComments");
    const { json, meta } = await this.request(spec.path, spec.params(input));
    const { comments, truncated } = extractComments(json, input.providerPostId, input.limit ?? 100);
    const post = extractPosts(json).find((p) => p.providerPostId === input.providerPostId.replace(/^t3_/, "")) ?? null;
    return { post, comments, truncated, meta };
  }
}
