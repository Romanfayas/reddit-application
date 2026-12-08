import { test } from "node:test";
import assert from "node:assert/strict";
import { RedditApisProvider } from "./adapters/redditapis.js";
import { ProviderError } from "./errors.js";

// Shapes follow docs.redditapis.com samples.
const searchBody = {
  posts: [{
    id: "1tkez6e", name: "t3_1tkez6e", title: "GuardianLink review", author: "user123",
    permalink: "/r/NFT/comments/1tkez6e/guardianlink_review/", url: "https://reddit.com/r/NFT/comments/1tkez6e/",
    text: "Really like their legitimacy checks", subreddit: "NFT", upvotes: 42, comments: 12, upvote_ratio: 0.96,
    created_utc: 1764547200, created: "2025-12-01T00:00:00.000Z",
  }],
  after: "t3_xyz",
};
const commentsBody = {
  post: { id: "1tkez6e", title: "GuardianLink review", subreddit: "NFT", upvotes: 42, comments: 2, created_utc: 1764547200 },
  comments: [
    { kind: "t1", data: { id: "c1", body: "Agreed", author: "a", score: 5, parent_id: "t3_1tkez6e", depth: 0, created_utc: 1764547300,
      replies: { kind: "Listing", data: { children: [
        { kind: "t1", data: { id: "c2", body: "Not for me", author: "b", score: 1, parent_id: "t1_c1", depth: 1, created_utc: 1764547400, replies: "" } },
      ] } } } },
    { kind: "more", data: { count: 3, children: ["c9"] } },
  ],
  after: null,
  listing_status: "truncated",
};

function fake(status: number, body: unknown, headers: Record<string, string> = {}) {
  const calls: { url: URL; auth: string | null }[] = [];
  const fetchImpl = (async (url: URL, init: RequestInit) => {
    calls.push({ url, auth: new Headers(init.headers).get("authorization") });
    return new Response(JSON.stringify(body), { status, headers });
  }) as unknown as typeof fetch;
  return { calls, provider: new RedditApisProvider({ apiKey: "reddit-api-test", baseUrl: "https://api.redditapis.com", timeoutMs: 1000, fetchImpl }) };
}

test("search maps redditapis fields (upvotes, comments, text) and sends Bearer auth", async () => {
  const { calls, provider } = fake(200, searchBody, { "x-ratelimit-remaining": "19" });
  const page = await provider.searchGlobal({ query: "guardianlink", sort: "new", timeRange: "month" });
  assert.equal(calls[0]!.auth, "Bearer reddit-api-test");
  assert.equal(calls[0]!.url.pathname, "/api/reddit/search");
  assert.equal(calls[0]!.url.searchParams.get("q"), "guardianlink");
  assert.equal(calls[0]!.url.searchParams.get("include_bodies"), "true");
  const p = page.posts[0]!;
  assert.equal(p.providerPostId, "1tkez6e");
  assert.equal(p.score, 42);
  assert.equal(p.commentCount, 12);
  assert.equal(p.body, "Really like their legitimacy checks");
  assert.equal(p.subreddit, "nft");
  assert.equal(p.permalink, "https://www.reddit.com/r/NFT/comments/1tkez6e/guardianlink_review/");
  assert.equal(page.nextCursor, "t3_xyz");
  assert.equal(page.meta.rateLimitRemaining, 19);
});

test("subreddit search passes the subreddit parameter", async () => {
  const { calls, provider } = fake(200, searchBody);
  const page = await provider.searchSubreddit({ query: "guardianlink", subreddit: "r/NFT" });
  assert.equal(calls[0]!.url.searchParams.get("subreddit"), "NFT");
  assert.equal(page.posts.length, 1);
});

test("comments parse the raw tree with nesting, ignoring the embedded post", async () => {
  const { calls, provider } = fake(200, commentsBody);
  const page = await provider.getComments({ providerPostId: "t3_1tkez6e" });
  assert.equal(calls[0]!.url.pathname, "/api/reddit/post/1tkez6e/comments");
  assert.deepEqual(page.comments.map((c) => [c.providerCommentId, c.parentProviderId, c.depth]), [["c1", "1tkez6e", 0], ["c2", "c1", 1]]);
  assert.equal(page.truncated, true);
});

test("auth, credit and rate-limit errors are classified", async () => {
  await assert.rejects(fake(403, { error: "Invalid token" }).provider.searchGlobal({ query: "x" }),
    (e: ProviderError) => e.code === "auth_failed" && !e.retryable);
  await assert.rejects(fake(402, { error: "Insufficient credits" }).provider.searchGlobal({ query: "x" }),
    (e: ProviderError) => e.code === "quota_exhausted" && !e.retryable);
  await assert.rejects(fake(429, { error: "rate_limited" }, { "retry-after": "3" }).provider.searchGlobal({ query: "x" }),
    (e: ProviderError) => e.code === "rate_limited" && e.retryAfterMs === 3000);
  await assert.rejects(fake(503, { error: "upstream_unavailable" }).provider.searchGlobal({ query: "x" }),
    (e: ProviderError) => e.retryable);
});

test("missing key fails clearly without calling the network", async () => {
  const p = new RedditApisProvider({ apiKey: undefined, baseUrl: "https://api.redditapis.com", timeoutMs: 1000,
    fetchImpl: (() => { throw new Error("should not be called"); }) as unknown as typeof fetch });
  await assert.rejects(p.searchGlobal({ query: "x" }), /REDDITAPIS_API_KEY is not set/);
});

test("a bare 48-hex key gets the reddit-api- prefix", async () => {
  let auth: string | null = null;
  const p = new RedditApisProvider({ apiKey: "a".repeat(48), baseUrl: "https://api.redditapis.com", timeoutMs: 1000,
    fetchImpl: (async (_u: URL, init: RequestInit) => { auth = new Headers(init.headers).get("authorization"); return new Response(JSON.stringify(searchBody)); }) as unknown as typeof fetch });
  await p.searchGlobal({ query: "x" });
  assert.equal(auth, `Bearer reddit-api-${"a".repeat(48)}`);
});
