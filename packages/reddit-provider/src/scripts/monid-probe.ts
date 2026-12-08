/**
 * Probe Monid's FREE Reddit endpoints (provider "sft", $0 per call) and report what data they return
 * and how much of it. Never prints the API key.
 *
 *   pnpm monid:probe "genspark"            # inspect the 5 endpoints + 5 runs (search, post, comments, subreddit, user)
 *   pnpm monid:probe "genspark" --inspect  # schemas only, no runs (uses no free-tier quota)
 *
 * Needs MONID_API_KEY (monid_live_...) in the root .env.
 * Free tier: 50 calls/hour, 200/day shared by Reddit/X/TikTok/YouTube/Instagram/LinkedIn tools; 300/day for all free tools.
 */
import "@rci/shared"; // loads the root .env

const BASE = "https://api.monid.ai";
const PROVIDER = "sft";
const ENDPOINTS = ["/free/reddit/search", "/free/reddit/post", "/free/reddit/comments", "/free/reddit/subreddit-posts", "/free/reddit/user"] as const;
type Endpoint = (typeof ENDPOINTS)[number];

const key = process.env.MONID_API_KEY?.trim();
const args = process.argv.slice(2).filter((a) => a !== "--");
const inspectOnly = args.includes("--inspect");
const query = args.filter((a) => !a.startsWith("--")).join(" ") || "genspark";

async function call(method: "GET" | "POST", path: string, body?: unknown) {
  const started = Date.now();
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(120_000),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, any>;
  return { status: res.status, json, ms: Date.now() - started };
}

/** Input schema properties from /v1/inspect (query params and/or JSON body). */
function inputProps(spec: any): Record<string, any> {
  const i = spec?.input ?? {};
  return { ...(i.queryParams?.properties ?? {}), ...(i.pathParams?.properties ?? {}), ...(i.body?.properties ?? {}) };
}

/** Fill the first schema property whose name matches one of the candidates. */
function pick(props: Record<string, any>, candidates: RegExp, value: unknown, into: Record<string, unknown>) {
  const name = Object.keys(props).find((k) => candidates.test(k));
  if (name && value !== undefined && value !== null) into[name] = value;
  return name;
}

/** The biggest array of objects anywhere in the output = the result list. */
function findList(o: unknown, depth = 0): any[] {
  if (Array.isArray(o)) return o.length && typeof o[0] === "object" ? o : [];
  if (!o || typeof o !== "object" || depth > 4) return [];
  let best: any[] = [];
  for (const v of Object.values(o)) { const l = findList(v, depth + 1); if (l.length > best.length) best = l; }
  return best;
}
const countNested = (list: any[]): number =>
  list.reduce((n, c) => n + 1 + countNested(Array.isArray(c?.replies) ? c.replies : Array.isArray(c?.children) ? c.children : []), 0);
const cursorOf = (o: any) => o?.after ?? o?.cursor ?? o?.nextCursor ?? o?.next_cursor ?? o?.pagination?.next ?? o?.pageInfo?.endCursor ?? null;
const get = (o: any, ...names: string[]) => names.map((n) => o?.[n]).find((v) => v !== undefined && v !== null && v !== "");

async function main() {
  if (!key) {
    console.error("MONID_API_KEY is not set. Add it to the root .env (MONID_API_KEY=monid_live_...) and run again.");
    process.exit(1);
  }
  const bal = await call("GET", "/v1/wallet/balance");
  console.log(`wallet: HTTP ${bal.status}`, bal.status === 200 ? `balance $${bal.json.balance?.value} · held $${bal.json.held?.value}` : JSON.stringify(bal.json).slice(0, 200));
  if (bal.status === 401) { console.error("The key was rejected (401). Check MONID_API_KEY."); process.exit(1); }

  // 1) Input schema + notes for every free Reddit endpoint (inspect does not use run quota).
  const specs = new Map<Endpoint, any>();
  for (const ep of ENDPOINTS) {
    const r = await call("POST", "/v1/inspect", { provider: PROVIDER, endpoint: ep });
    specs.set(ep, r.json);
    const props = inputProps(r.json);
    const required = [...(r.json?.input?.body?.required ?? []), ...(r.json?.input?.queryParams?.required ?? [])];
    console.log(`\n=== ${ep}  (inspect HTTP ${r.status}, price ${JSON.stringify(r.json?.price?.amount ?? r.json?.price)})`);
    for (const [name, p] of Object.entries(props)) {
      const extra = [p.type, p.enum ? `one of ${p.enum.join("/")}` : null, p.default !== undefined ? `default ${JSON.stringify(p.default)}` : null,
        p.maximum !== undefined ? `max ${p.maximum}` : null].filter(Boolean).join(", ");
      console.log(`  ${required.includes(name) ? "*" : " "} ${name} (${extra})${p.description ? ` — ${String(p.description).slice(0, 140)}` : ""}`);
    }
    if (r.json?.notes) console.log(`  notes: ${String(r.json.notes).slice(0, 600).replace(/\n/g, " ")}`);
    if (r.status !== 200) console.log("  ", JSON.stringify(r.json).slice(0, 300));
  }
  if (inspectOnly) return;

  // 2) Real runs, chained: search -> first post -> its comments -> its subreddit -> its author.
  const run = async (ep: Endpoint, input: Record<string, unknown>) => {
    const r = await call("POST", "/v1/run", { provider: PROVIDER, endpoint: ep, input });
    let j = r.json;
    if (r.status === 202 && j.runId) { // async: poll
      for (let i = 0; i < 24 && !["COMPLETED", "FAILED", "BLOCKED", "STOPPED", "TIMED_OUT"].includes(j.status); i++) {
        await new Promise((res) => setTimeout(res, 5000));
        j = (await call("GET", `/v1/runs/${j.runId}`)).json;
      }
    }
    const out = j.output;
    const list = findList(out);
    const items = ep === "/free/reddit/comments" ? countNested(list) : list.length;
    const cost = j.billing?.actualCost ?? j.cost ?? j.price;
    console.log(`\n--- RUN ${ep} ${JSON.stringify(input)}`);
    console.log(`  HTTP ${r.status} · status ${j.status ?? "-"} · ${r.ms} ms · items ${items}${ep === "/free/reddit/comments" ? ` (top-level ${list.length})` : ""} · next page: ${cursorOf(out) ? "yes" : "no"} · cost ${JSON.stringify(cost?.value ?? cost)}`);
    if (j.errorCode || j.providerResponse?.error) console.log(`  error: ${j.errorCode ?? ""} ${j.message ?? ""} ${JSON.stringify(j.providerResponse?.error ?? "").slice(0, 300)}`);
    if (list[0]) console.log(`  fields: ${Object.keys(list[0]).join(", ")}`);
    else if (out && typeof out === "object") console.log(`  output fields: ${Object.keys(out).join(", ")}`);
    return { out, list };
  };

  const sProps = inputProps(specs.get("/free/reddit/search"));
  const sIn: Record<string, unknown> = {};
  pick(sProps, /^(q|query|keyword|keywords|search(Term)?s?)$/i, query, sIn);
  pick(sProps, /^sort$/i, "new", sIn);
  pick(sProps, /^(limit|maxItems|count)$/i, sProps.limit?.maximum ?? sProps.maxItems?.maximum ?? 100, sIn);
  const search = await run("/free/reddit/search", sIn);
  for (const p of search.list.slice(0, 5)) {
    console.log(`  · r/${get(p, "subreddit", "subredditName", "community")} ▲${get(p, "score", "ups", "upvotes")} 💬${get(p, "numComments", "num_comments", "commentCount", "comments")} ${String(get(p, "createdAt", "created_utc", "created", "postedAt") ?? "").slice(0, 19)}  ${String(get(p, "title") ?? "").slice(0, 70)}`);
  }
  const first = search.list.find((p) => Number(get(p, "numComments", "num_comments", "commentCount") ?? 0) > 0) ?? search.list[0];
  if (!first) { console.log("\nSearch returned nothing; stopping (empty results do not count toward the free limit)."); return; }
  const url = get(first, "url", "permalink", "postUrl", "link");
  const postUrl = typeof url === "string" && url.startsWith("/") ? `https://www.reddit.com${url}` : url;
  const postId = get(first, "id", "postId", "name");
  const sub = get(first, "subreddit", "subredditName", "community");
  const author = get(first, "author", "username", "authorName");

  for (const ep of ["/free/reddit/post", "/free/reddit/comments"] as const) {
    const props = inputProps(specs.get(ep)); const input: Record<string, unknown> = {};
    if (!pick(props, /^(url|postUrl|post_url|permalink|link)$/i, postUrl, input)) pick(props, /^(id|postId|post_id)$/i, postId, input);
    pick(props, /^(limit|maxItems|count)$/i, props.limit?.maximum ?? props.maxItems?.maximum, input);
    await run(ep, input);
  }
  { const props = inputProps(specs.get("/free/reddit/subreddit-posts")); const input: Record<string, unknown> = {};
    pick(props, /^(subreddit|name|community|subredditName)$/i, sub, input); pick(props, /^sort$/i, "new", input);
    pick(props, /^(limit|maxItems|count)$/i, props.limit?.maximum ?? props.maxItems?.maximum ?? 100, input);
    await run("/free/reddit/subreddit-posts", input); }
  { const props = inputProps(specs.get("/free/reddit/user")); const input: Record<string, unknown> = {};
    pick(props, /^(username|user|name|author)$/i, String(author ?? "").replace(/^u\//, ""), input);
    await run("/free/reddit/user", input); }
  console.log("\nUsed 5 of the 200/day free calls (fewer if any returned nothing).");
}

main().catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
