/**
 * RapidAPI endpoint map — THE ONLY PLACE provider-specific paths live.
 *
 * Every RapidAPI "Reddit" product uses different paths and parameter names.
 * Fill these in from the Playground/docs of the API your key is subscribed to
 * (the value of X-RapidAPI-Host identifies it). Use `pnpm provider:probe` to
 * test a path and inspect the response shape before wiring it here.
 *
 * Leaving an entry as `null` makes the adapter throw ProviderCapabilityError
 * for that operation instead of guessing (design doc §3.1).
 */
import type { GetCommentsInput, SearchInput, SubredditListInput, SubredditSearchInput } from "../types.js";

export interface EndpointSpec<I> {
  path: string;
  params: (input: I) => Record<string, string | number | undefined>;
}

export interface RapidApiEndpointMap {
  searchGlobal: EndpointSpec<SearchInput> | null;
  searchSubreddit: EndpointSpec<SubredditSearchInput> | null;
  /** Subreddit listing (all posts). Not yet verified for reddit34 — left unmapped rather than guessed. */
  listSubreddit?: EndpointSpec<SubredditListInput> | null;
  getComments: EndpointSpec<GetCommentsInput> | null;
  /** Confirmed maximum lookback in days, or null if not documented. */
  maxHistoryDays: number | null;
}

/**
 * reddit34.p.rapidapi.com ("Reddit" by SocialMiner) — verified with `pnpm provider:probe`:
 *  - /getSearchPosts?query=&sort=relevance|hot|top|new|comments&time=(only with sort=top)&cursor=
 *    -> { success, data: { cursor, posts: [{kind:"t3", data:{...native Reddit post}}] } }
 *  - /getPostComments?post_url=<full reddit URL> -> { success, data: [postListing, commentListing] } (native tree)
 *  Subreddit search uses Reddit's own `subreddit:<name>` query syntax.
 */
const REDDIT34: RapidApiEndpointMap = {
  searchGlobal: {
    path: "/getSearchPosts",
    params: (i) => ({ query: i.query, sort: i.sort ?? "new", time: i.sort === "top" ? i.timeRange : undefined, cursor: i.cursor ?? undefined }),
  },
  searchSubreddit: {
    path: "/getSearchPosts",
    params: (i) => ({ query: `${i.query} subreddit:${i.subreddit}`, sort: i.sort ?? "new", time: i.sort === "top" ? i.timeRange : undefined, cursor: i.cursor ?? undefined }),
  },
  getComments: {
    path: "/getPostComments",
    params: (i) => ({ post_url: i.permalink ?? `https://www.reddit.com/comments/${i.providerPostId}/` }),
  },
  maxHistoryDays: null,
};

/** Known RapidAPI hosts; any other host falls back to RAPIDAPI_ENDPOINTS (unmapped). */
export const RAPIDAPI_ENDPOINTS_BY_HOST: Record<string, RapidApiEndpointMap> = {
  "reddit34.p.rapidapi.com": REDDIT34,
};

export const RAPIDAPI_ENDPOINTS: RapidApiEndpointMap = {
  // Example shape — replace path and parameter names with the provider's documented ones:
  // searchGlobal: {
  //   path: "/search",
  //   params: (i) => ({ query: i.query, sort: i.sort ?? "new", time: i.timeRange ?? "week", cursor: i.cursor ?? undefined }),
  // },
  searchGlobal: null,
  searchSubreddit: null,
  getComments: null,
  maxHistoryDays: null,
};
