/**
 * Phase 0 provider probe — verifies the RapidAPI key works and shows the
 * response *shape* (never the key) so endpoints can be mapped.
 *
 *   pnpm provider:probe /search query=tesla sort=new
 */
import { env } from "@rci/shared";
import { RapidApiRedditProvider } from "../adapters/rapidapi.js";
import { extractComments, extractCursor, extractPosts } from "../adapters/reddit-shape.js";

function shape(v: unknown, depth = 0): unknown {
  if (depth > 4) return "…";
  if (Array.isArray(v)) return v.length ? [`${v.length} items`, shape(v[0], depth + 1)] : [];
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).slice(0, 40).map(([k, x]) => [k, shape(x, depth + 1)]));
  }
  if (typeof v === "string") return v.length > 60 ? `${v.slice(0, 60)}…` : v;
  return v;
}

async function main() {
  const [path, ...rest] = process.argv.slice(2).filter((a) => a !== "--");
  const e = env();
  if (!path) throw new Error("usage: pnpm provider:probe <path> key=value ...");
  if (!e.REDDIT_RAPIDAPI_KEY || !e.REDDIT_RAPIDAPI_HOST) throw new Error("Set REDDIT_RAPIDAPI_KEY and REDDIT_RAPIDAPI_HOST in .env");
  const params = Object.fromEntries(rest.map((kv) => kv.split("=") as [string, string]));
  const provider = new RapidApiRedditProvider({ apiKey: e.REDDIT_RAPIDAPI_KEY, host: e.REDDIT_RAPIDAPI_HOST, timeoutMs: e.REDDIT_REQUEST_TIMEOUT_MS });
  const { json, meta } = await provider.request(path, params);
  console.log("meta:", meta);
  console.log("shape:", JSON.stringify(shape(json), null, 2));
  const posts = extractPosts(json);
  console.log(`\nextractPosts -> ${posts.length} posts; cursor -> ${extractCursor(json)}`);
  if (posts[0]) console.log("first post:", { ...posts[0], body: posts[0].body?.slice(0, 80) });
  const { comments } = extractComments(json, "probe", 500);
  console.log(`extractComments -> ${comments.length} comments`);
}

main().catch((err) => { console.error(err instanceof Error ? `${err.name}: ${err.message}` : err); process.exit(1); });
