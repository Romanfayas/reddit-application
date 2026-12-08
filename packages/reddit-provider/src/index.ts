import { env } from "@rci/shared";
import type { RedditProvider } from "./types.js";
import { MockRedditProvider } from "./adapters/mock.js";
import { RapidApiRedditProvider } from "./adapters/rapidapi.js";
import { RedditApisProvider } from "./adapters/redditapis.js";
import { MonidRedditProvider } from "./adapters/monid.js";

export * from "./types.js";
export * from "./errors.js";
export { MockRedditProvider } from "./adapters/mock.js";
export { RapidApiRedditProvider } from "./adapters/rapidapi.js";
export { RedditApisProvider } from "./adapters/redditapis.js";
export { MonidRedditProvider } from "./adapters/monid.js";
export { extractPosts, extractComments, extractCursor } from "./adapters/reddit-shape.js";

let instance: RedditProvider | undefined;

/** Single entry point; business modules never call a provider directly. */
export function getRedditProvider(): RedditProvider {
  if (instance) return instance;
  const e = env();
  if (e.REDDIT_PROVIDER === "monid") {
    // Monid's free Reddit endpoints: last month only, 200 calls/day. A missing key surfaces as an auth error on jobs.
    instance = new MonidRedditProvider({ apiKey: e.MONID_API_KEY, baseUrl: e.MONID_BASE_URL, timeoutMs: Math.max(e.REDDIT_REQUEST_TIMEOUT_MS, 90_000) });
  } else if (e.REDDIT_PROVIDER === "redditapis") {
    // A missing/invalid key surfaces as a visible auth error on collection jobs, not a crash.
    instance = new RedditApisProvider({ apiKey: e.REDDITAPIS_API_KEY, baseUrl: e.REDDITAPIS_BASE_URL, timeoutMs: e.REDDIT_REQUEST_TIMEOUT_MS });
  } else if (e.REDDIT_PROVIDER === "rapidapi") {
    if (!e.REDDIT_RAPIDAPI_KEY || !e.REDDIT_RAPIDAPI_HOST) {
      throw new Error("REDDIT_PROVIDER=rapidapi requires REDDIT_RAPIDAPI_KEY and REDDIT_RAPIDAPI_HOST");
    }
    instance = new RapidApiRedditProvider({
      apiKey: e.REDDIT_RAPIDAPI_KEY,
      host: e.REDDIT_RAPIDAPI_HOST,
      timeoutMs: e.REDDIT_REQUEST_TIMEOUT_MS,
    });
  } else {
    instance = new MockRedditProvider();
  }
  return instance;
}
