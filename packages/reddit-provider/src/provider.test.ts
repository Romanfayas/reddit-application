import { test } from "node:test";
import assert from "node:assert/strict";
import { extractComments, extractCursor, extractPosts } from "./adapters/reddit-shape.js";
import { MockRedditProvider } from "./adapters/mock.js";
import { RapidApiRedditProvider } from "./adapters/rapidapi.js";
import { ProviderCapabilityError, errorFromStatus } from "./errors.js";

const listing = {
  kind: "Listing",
  data: {
    after: "t3_abc999",
    children: [
      { kind: "t3", data: { id: "abc123", name: "t3_abc123", title: "Acme is great", selftext: "Love it", subreddit: "SaaS",
        permalink: "/r/SaaS/comments/abc123/acme_is_great/", author: "u1", score: 42, upvote_ratio: 0.93, num_comments: 3, created_utc: 1764547200 } },
      { kind: "t3", data: { id: "abc124", title: "Acme down?", subreddit: "technology", score: 5, num_comments: 0, created_utc: 1764550800 } },
    ],
  },
};

const thread = [
  listing,
  { kind: "Listing", data: { children: [
    { kind: "t1", data: { id: "c1", body: "Agree", author: "x", score: 3, parent_id: "t3_abc123", created_utc: 1764547300, depth: 0,
      replies: { kind: "Listing", data: { children: [
        { kind: "t1", data: { id: "c2", body: "[deleted]", author: "[deleted]", score: 1, parent_id: "t1_c1", created_utc: 1764547400, depth: 1, replies: "" } },
        { kind: "more", data: { count: 10, children: ["c9"] } },
      ] } } } },
  ] } },
];

test("extractPosts handles native Reddit listings", () => {
  const posts = extractPosts(listing);
  assert.equal(posts.length, 2);
  assert.equal(posts[0]!.providerPostId, "abc123");
  assert.equal(posts[0]!.subreddit, "saas");
  assert.equal(posts[0]!.permalink, "https://www.reddit.com/r/SaaS/comments/abc123/acme_is_great/");
  assert.equal(posts[0]!.score, 42);
  assert.equal(posts[0]!.postedAt.toISOString(), "2025-12-01T00:00:00.000Z");
  assert.equal(extractCursor(listing), "t3_abc999");
});

test("extractComments flattens nested replies and flags deletions and truncation", () => {
  const { comments, truncated } = extractComments(thread[1], "abc123", 100);
  assert.equal(comments.length, 2);
  assert.equal(comments[1]!.parentProviderId, "c1");
  assert.equal(comments[1]!.deleted, true);
  assert.equal(comments[1]!.body, null);
  assert.equal(truncated, true);
});

test("errorFromStatus classifies retryability", () => {
  assert.equal(errorFromStatus(429, "30").retryAfterMs, 30_000);
  assert.equal(errorFromStatus(429, null).retryable, true);
  assert.equal(errorFromStatus(401, null).retryable, false);
  assert.equal(errorFromStatus(403, null).code, "permission_denied");
  assert.equal(errorFromStatus(503, null).retryable, true);
});

test("rapidapi adapter refuses unmapped capabilities instead of guessing", async () => {
  const p = new RapidApiRedditProvider({ apiKey: "k", host: "h.example", timeoutMs: 1000,
    endpoints: { searchGlobal: null, searchSubreddit: null, getComments: null, maxHistoryDays: null } });
  await assert.rejects(p.searchGlobal({ query: "x" }), ProviderCapabilityError);
});

test("rapidapi adapter sends auth headers and parses responses", async () => {
  let seen: Headers | undefined;
  const fetchImpl = (async (_url: URL, init: RequestInit) => {
    seen = new Headers(init.headers);
    return new Response(JSON.stringify(listing), { status: 200, headers: { "x-ratelimit-requests-remaining": "99" } });
  }) as unknown as typeof fetch;
  const p = new RapidApiRedditProvider({ apiKey: "secret", host: "h.example", timeoutMs: 1000, fetchImpl,
    endpoints: { searchGlobal: { path: "/search", params: (i) => ({ q: i.query }) }, searchSubreddit: null, getComments: null, maxHistoryDays: null } });
  const page = await p.searchGlobal({ query: "acme" });
  assert.equal(seen?.get("x-rapidapi-key"), "secret");
  assert.equal(page.posts.length, 2);
  assert.equal(page.meta.rateLimitRemaining, 99);
});

test("rapidapi adapter maps 429 to a retryable rate-limit error", async () => {
  const fetchImpl = (async () => new Response("{}", { status: 429, headers: { "retry-after": "5" } })) as unknown as typeof fetch;
  const p = new RapidApiRedditProvider({ apiKey: "k", host: "h.example", timeoutMs: 1000, fetchImpl,
    endpoints: { searchGlobal: { path: "/s", params: () => ({}) }, searchSubreddit: null, getComments: null, maxHistoryDays: null } });
  await assert.rejects(p.searchGlobal({ query: "x" }), (e: any) => e.code === "rate_limited" && e.retryAfterMs === 5000);
});

test("mock provider is deterministic and global/subreddit searches overlap", async () => {
  const m = new MockRedditProvider();
  const a = await m.searchGlobal({ query: "Acme" });
  const b = await m.searchGlobal({ query: "Acme" });
  assert.deepEqual(a.posts.map((p) => p.providerPostId), b.posts.map((p) => p.providerPostId));
  const all = [...a.posts, ...(await m.searchGlobal({ query: "Acme", cursor: a.nextCursor })).posts];
  const sub = all[0]!.subreddit;
  const s = await m.searchSubreddit({ query: "Acme", subreddit: sub, limit: 100 });
  const globalIds = new Set(all.map((p) => p.providerPostId));
  assert.ok(s.posts.some((p) => globalIds.has(p.providerPostId)), "expected overlap for dedupe testing");
  const thread = await m.getComments({ providerPostId: all[0]!.providerPostId });
  assert.equal(thread.comments.length, all[0]!.commentCount);
});

test("reddit34 host is auto-mapped: search params, cursor, subreddit syntax, comments by URL", async () => {
  const urls: URL[] = [];
  const bodies = [
    { success: true, data: { cursor: "t3_next", posts: listing.data.children } },
    { success: true, data: { cursor: null, posts: [] } },
    { success: true, data: thread },
  ];
  const fetchImpl = (async (url: URL) => { urls.push(url); return new Response(JSON.stringify(bodies.shift())); }) as unknown as typeof fetch;
  const p = new RapidApiRedditProvider({ apiKey: "k", host: "https://reddit34.p.rapidapi.com/", timeoutMs: 1000, fetchImpl });
  assert.equal(p.capabilities.comments, true);
  const page = await p.searchGlobal({ query: "acme", sort: "relevance", timeRange: "all" });
  assert.equal(urls[0]!.pathname, "/getSearchPosts");
  assert.equal(urls[0]!.searchParams.get("time"), null, "time is only valid with sort=top");
  assert.equal(page.posts.length, 2);
  assert.equal(page.nextCursor, "t3_next");
  await p.searchSubreddit({ query: "acme", subreddit: "saas", cursor: "t3_next" });
  assert.equal(urls[1]!.searchParams.get("query"), "acme subreddit:saas");
  assert.equal(urls[1]!.searchParams.get("cursor"), "t3_next");
  const c = await p.getComments({ providerPostId: "abc123", permalink: "https://www.reddit.com/r/SaaS/comments/abc123/x/" });
  assert.equal(urls[2]!.searchParams.get("post_url"), "https://www.reddit.com/r/SaaS/comments/abc123/x/");
  assert.equal(c.comments.length, 2);
});

test("HTTP 200 with success:false is surfaced as a provider error", async () => {
  const fetchImpl = (async () => new Response(JSON.stringify({ success: false, data: "Timeframe (time) can only be used with sort='top'" }))) as unknown as typeof fetch;
  const p = new RapidApiRedditProvider({ apiKey: "k", host: "reddit34.p.rapidapi.com", timeoutMs: 1000, fetchImpl });
  await assert.rejects(p.searchGlobal({ query: "x" }), /Timeframe/);
});

import { extractMedia } from "./adapters/reddit-shape.js";

test("extractMedia: redditapis image, native gallery, video and external link", () => {
  assert.deepEqual(extractMedia({ link_url: "https://i.redd.it/p2k6vt980u3i1.jpeg", is_self: false }),
    { type: "image", url: "https://i.redd.it/p2k6vt980u3i1.jpeg", images: ["https://i.redd.it/p2k6vt980u3i1.jpeg"], thumbnail: null });
  const g = extractMedia({ is_gallery: true, gallery_data: { items: [{ media_id: "b" }, { media_id: "a" }] },
    media_metadata: { a: { s: { u: "https://preview.redd.it/a.jpg?width=1&amp;s=x" } }, b: { s: { u: "https://preview.redd.it/b.jpg" } } } });
  assert.equal(g?.type, "gallery");
  assert.deepEqual(g?.images, ["https://preview.redd.it/b.jpg", "https://preview.redd.it/a.jpg?width=1&s=x"]);
  const v = extractMedia({ is_video: true, secure_media: { reddit_video: { fallback_url: "https://v.redd.it/x/DASH_720.mp4" } } });
  assert.equal(v?.type, "video");
  assert.equal(v?.url, "https://v.redd.it/x/DASH_720.mp4");
  const l = extractMedia({ is_self: false, url_overridden_by_dest: "https://www.theverge.com/apple" });
  assert.equal(l?.type, "link");
  assert.equal(l?.domain, "theverge.com");
  assert.equal(extractMedia({ is_self: true, url: "https://www.reddit.com/r/apple/comments/abc/x/" }), null);
});
