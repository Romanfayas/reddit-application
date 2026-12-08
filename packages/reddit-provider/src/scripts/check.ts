/**
 * Verifies the CONFIGURED provider end-to-end (no secrets printed):
 *   pnpm provider:check "guardianlink"
 * Runs one global search and fetches comments for the first post.
 */
import { getRedditProvider, ProviderError } from "../index.js";

async function main() {
  const query = process.argv.slice(2).filter((a) => a !== "--").join(" ") || "reddit";
  const p = getRedditProvider();
  console.log(`provider: ${p.name}  query: "${query}"`);
  const page = await p.searchGlobal({ query, sort: "new", timeRange: "month", limit: 10 });
  console.log(`search: HTTP ${page.meta.statusCode} · ${page.posts.length} posts · next cursor ${page.nextCursor ? "yes" : "no"} · rate-limit remaining ${page.meta.rateLimitRemaining ?? "n/a"}`);
  for (const post of page.posts.slice(0, 5)) {
    console.log(`  r/${post.subreddit} ▲${post.score} 💬${post.commentCount} ${post.postedAt.toISOString().slice(0, 10)}  ${post.title.slice(0, 80)}`);
  }
  console.log(`authors: ${page.posts.filter((x) => x.author).length}/${page.posts.length} posts have a username`);
  const first = page.posts.find((x) => (x.commentCount ?? 0) > 0) ?? page.posts[0];
  if (first) {
    const c = await p.getComments({ providerPostId: first.providerPostId, subreddit: first.subreddit, permalink: first.permalink, limit: 50 });
    console.log(`comments for ${first.providerPostId}: ${c.comments.length} (max depth ${Math.max(0, ...c.comments.map((x) => x.depth))}, truncated ${c.truncated}) · ${c.comments.filter((x) => x.author).length} with a username`);
  }
}

main().catch((err) => {
  console.error(err instanceof ProviderError ? `ProviderError ${err.code}: ${err.message}` : err);
  process.exit(1);
});
