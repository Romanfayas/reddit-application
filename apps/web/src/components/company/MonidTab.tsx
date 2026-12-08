"use client";
import { useEffect, useMemo, useState } from "react";
import { api, qs } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { ago, compact, exact, fmt, fullDay } from "@/lib/format";
import { CollectingLoader } from "../Loader";

type ItemSource = "trustpilot_review" | "reddit_post" | "reddit_comment" | "youtube_video" | "youtube_comment" | "x_post" | "amazon_product";
type FetchSource = "trustpilot" | "reddit" | "youtube" | "x" | "amazon";

interface MonidItem {
  id: number; source: ItemSource; external_id: string; parent_id: string | null; parent_title: string | null; url: string | null;
  author: string | null; title: string | null; body: string | null; rating: string | number | null; likes: number | null;
  comments_count: number | null; views: string | number | null; language: string | null; country: string | null;
  owner_reply: string | null; posted_at: string | null; fetched_at: string;
}
interface MonidRun {
  id: number; batch_id: string; source: FetchSource; provider: string; endpoint: string; status: "running" | "completed" | "failed" | "skipped";
  item_count: number; new_count: number; cost_usd: number; error: string | null; started_at: string; completed_at: string | null;
}
interface MonidResponse {
  data: MonidItem[]; total: number;
  counts: Partial<Record<ItemSource, { n: number; last_fetched: string; oldest: string | null; newest: string | null }>>;
  ratings: { stars: number; n: number }[];
  runs: MonidRun[]; running: boolean; spent: { usd: number; runs: number };
  appReddit: { posts: number; comments: number; analysed: number };
  configured: boolean; balance: number | null;
  freeQuota: { limit: number; remaining: number; resetAt: string; updatedAt: string } | null;
  sources: { id: FetchSource; label: string; cost: number; freeCalls: number; note: string }[];
  plan: { trustpilotCompany: string; xQueries: string[]; redditQueries: string[]; youtubeQuery: string; amazonKeyword: string } | null;
}

const SOURCE_LABEL: Record<ItemSource, string> = {
  trustpilot_review: "Trustpilot", reddit_post: "Reddit post", reddit_comment: "Reddit comment", youtube_video: "YouTube video", youtube_comment: "YouTube comment", x_post: "X post", amazon_product: "Amazon",
};
const FILTERS: { id: "" | ItemSource; label: string }[] = [
  { id: "", label: "All" }, { id: "trustpilot_review", label: "Trustpilot" }, { id: "reddit_post", label: "Reddit posts" },
  { id: "reddit_comment", label: "Reddit comments" }, { id: "youtube_comment", label: "YouTube comments" },
  { id: "youtube_video", label: "YouTube videos" }, { id: "x_post", label: "X posts" }, { id: "amazon_product", label: "Amazon" },
];
const PAGE = 30;
const usd = (n: number) => (n === 0 ? "free" : `$${n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`);

function Stars({ value }: { value: number }) {
  const v = Math.round(value);
  const color = v <= 2 ? "var(--s-negative)" : v >= 4 ? "var(--s-positive)" : "var(--muted)";
  return <span title={`${value} out of 5`} aria-label={`${value} out of 5 stars`} style={{ color, letterSpacing: 1 }}>{"★".repeat(v)}<span style={{ color: "var(--border)" }}>{"★".repeat(5 - v)}</span></span>;
}

function ItemCard({ item }: { item: MonidItem }) {
  const [open, setOpen] = useState(false);
  const body = item.body ?? "";
  const long = body.length > 420;
  const rating = item.rating !== null ? Number(item.rating) : null;
  return (
    <article className="card stack" style={{ gap: 6 }}>
      <div className="feed-meta">
        <span className="chip">{SOURCE_LABEL[item.source]}</span>
        {rating !== null && item.source !== "amazon_product" && <Stars value={rating} />}
        {item.source === "reddit_post" && item.parent_title && <span>{item.parent_title}</span>}
        {item.author && <span>{item.source === "x_post" ? "@" : item.source.startsWith("reddit") ? "u/" : ""}{item.author}</span>}
        {item.country && <span className="chip" title="Reviewer country">{item.country}</span>}
        {item.language && item.language !== "en" && <span className="chip" title="Language">{item.language}</span>}
        {item.posted_at && <span title={exact(item.posted_at)}>{ago(item.posted_at)} · {fullDay(item.posted_at)}</span>}
      </div>
      {item.source === "youtube_comment" && item.parent_title && <div className="muted" style={{ fontSize: 13 }}>on video “{item.parent_title}”</div>}
      {item.source === "reddit_comment" && item.parent_title && <div className="muted" style={{ fontSize: 13 }}>on post “{item.parent_title}”</div>}
      {item.title && <div className="feed-title">{item.title}</div>}
      {body && (
        <div className="feed-body" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
          {long && !open ? `${body.slice(0, 420)}…` : body}
          {long && <> <button type="button" className="linklike" onClick={() => setOpen(!open)}>{open ? "Show less" : "Show more"}</button></>}
        </div>
      )}
      {item.owner_reply && (
        <details>
          <summary className="muted" style={{ cursor: "pointer", fontSize: 13 }}>Company replied</summary>
          <div className="notice" style={{ marginTop: 6, whiteSpace: "pre-wrap" }}>{item.owner_reply}</div>
        </details>
      )}
      <div className="row spread muted" style={{ fontSize: 13 }}>
        <span className="row" style={{ gap: 12 }}>
          {item.likes !== null && <span title={item.source.startsWith("reddit") ? "Reddit score (upvotes)" : "Likes"}>{item.source.startsWith("reddit") ? "▲" : "♥"} {compact(item.likes)}</span>}
          {item.views !== null && <span title="Views">▶ {compact(Number(item.views))}</span>}
          {item.comments_count !== null && (
            <span title={item.source.endsWith("_comment") ? "Replies" : item.source === "amazon_product" ? "Ratings" : "Comments"}>
              {item.source === "amazon_product" ? `${fmt(item.comments_count)} ratings` : `💬 ${compact(item.comments_count)}`}
            </span>
          )}
          {item.source === "amazon_product" && rating !== null && <Stars value={rating} />}
        </span>
        {item.url && <a href={item.url} target="_blank" rel="noopener noreferrer nofollow">Open ↗</a>}
      </div>
    </article>
  );
}

/** Everything fetched through Monid for this company: Trustpilot, YouTube, X and Amazon. */
export function MonidTab({ companyId, companyName, canEdit }: { companyId: number; companyName: string; canEdit: boolean }) {
  const [source, setSource] = useState<"" | ItemSource>("");
  const [rating, setRating] = useState("");
  const [sort, setSort] = useState("recent");
  const [input, setInput] = useState("");
  const [q, setQ] = useState("");
  const [tick, setTick] = useState(0);
  const [picked, setPicked] = useState<Set<FetchSource>>(new Set(["trustpilot", "youtube", "x"]));
  const [starting, setStarting] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [extra, setExtra] = useState<MonidItem[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [showRuns, setShowRuns] = useState(false);

  const filters = { source, rating: source === "trustpilot_review" ? rating : "", q, sort };
  const key = JSON.stringify(filters);
  const { data, error } = useApi<MonidResponse>(`/companies/${companyId}/monid${qs({ ...filters, limit: PAGE })}`, [key, tick]);
  useEffect(() => { setExtra([]); }, [key]);

  // Poll while a fetch is running, then once more so the final counts show.
  const running = !!data?.running || starting;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setTick((n) => n + 1), 4000);
    return () => clearInterval(t);
  }, [running]);

  const items = useMemo(() => {
    const seen = new Set<number>();
    return [...(data?.data ?? []), ...extra].filter((i) => (seen.has(i.id) ? false : (seen.add(i.id), true)));
  }, [data, extra]);

  async function startFetch() {
    setStarting(true); setMessage(null);
    try {
      await api(`/companies/${companyId}/monid/fetch`, { method: "POST", body: { sources: [...picked] } });
      setMessage({ kind: "ok", text: "Fetching from Monid… results appear here as each source finishes (usually under a minute)." });
      setTick((n) => n + 1);
    } catch (e) {
      // A used-up free limit is expected, not a failure: show it as a notice.
      setMessage({ kind: (e as { status?: number }).status === 429 ? "ok" : "error", text: (e as Error).message });
    } finally {
      setStarting(false);
    }
  }

  async function loadMore() {
    setLoadingMore(true);
    try {
      const r = await api<MonidResponse>(`/companies/${companyId}/monid${qs({ ...filters, limit: PAGE, offset: items.length })}`);
      setExtra((prev) => [...prev, ...r.data]);
    } finally {
      setLoadingMore(false);
    }
  }

  if (error) return <div className="error">{error}</div>;
  if (!data) return <CollectingLoader name={companyName} title="Loading Monid data…" steps={["Reading saved reviews and posts"]} footnote="" />;

  const c = data.counts;
  const trustTotal = data.ratings.reduce((a, r) => a + r.n, 0);
  const trustAvg = trustTotal ? data.ratings.reduce((a, r) => a + r.stars * r.n, 0) / trustTotal : null;
  const cost = data.sources.filter((s) => picked.has(s.id)).reduce((a, s) => a + s.cost, 0);
  const freeCalls = data.sources.filter((s) => picked.has(s.id)).reduce((a, s) => a + s.freeCalls, 0);
  const lastBatch = data.runs[0]?.batch_id;
  const batchRuns = data.runs.filter((r) => r.batch_id === lastBatch);
  const failed = batchRuns.filter((r) => r.status === "failed");
  const skipped = batchRuns.filter((r) => r.status === "skipped");
  // Monid's free tier: 50 calls per rolling hour (and 200 per day), read from Monid's own rate-limit headers.
  const quota = data.freeQuota;
  const resetMs = quota ? new Date(quota.resetAt).getTime() - Date.now() : 0;
  const resetIn = resetMs > 0 ? (resetMs < 60_000 ? `${Math.ceil(resetMs / 1000)}s` : `${Math.ceil(resetMs / 60_000)} min`) : null;
  const resetClock = quota ? new Date(quota.resetAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
  const freeUsedUp = !!quota && quota.remaining <= 0 && resetMs > 0;
  const pickedFreeOnly = [...picked].every((id) => (data.sources.find((s) => s.id === id)?.cost ?? 0) === 0);
  const blockedByQuota = freeUsedUp && pickedFreeOnly;
  const anyData = Object.values(c).some((x) => (x?.n ?? 0) > 0);

  return (
    <div className="stack">
      <div className="card stack" style={{ gap: 10 }}>
        <div className="row spread">
          <div>
            <h2 style={{ margin: 0 }}>Feedback from outside Reddit</h2>
            <div className="muted" style={{ marginTop: 4 }}>
              Trustpilot reviews, YouTube, X and Amazon, fetched through Monid
              {data.balance !== null ? ` · Monid balance $${data.balance.toFixed(2)}` : ""}
              {data.spent.usd > 0 ? ` · spent on ${companyName}: ${usd(data.spent.usd)}` : ""}
            </div>
          </div>
          {canEdit && data.configured && (
            <button className="btn" disabled={running || picked.size === 0 || blockedByQuota} onClick={() => void startFetch()}
              title={blockedByQuota ? `Monid's free limit is used up; it resets at ${resetClock}` : undefined}>
              {running ? "Fetching…" : blockedByQuota ? `Free limit used · resets in ${resetIn}` : anyData ? "Fetch again" : "Fetch from Monid"}
            </button>
          )}
        </div>

        {!data.configured && <div className="notice">Monid is not set up. Add <code>MONID_API_KEY</code> to <code>.env</code> and restart the API.</div>}

        {data.configured && canEdit && (
          <div className="row" style={{ gap: 14 }}>
            {data.sources.map((s) => (
              <label key={s.id} className="row" style={{ gap: 6 }} title={s.note}>
                <input type="checkbox" checked={picked.has(s.id)} disabled={running}
                  onChange={(e) => setPicked((prev) => { const n = new Set(prev); if (e.target.checked) n.add(s.id); else n.delete(s.id); return n; })} />
                {s.label} <span className="muted">({s.cost ? `$${s.cost.toFixed(4)}` : "free"})</span>
              </label>
            ))}
          </div>
        )}
        {data.configured && canEdit && (
          <div className="muted" style={{ fontSize: 13 }}>
            This fetch: about {usd(cost)}{freeCalls ? ` + up to ${freeCalls} free calls` : ""}.
            {quota && <> <b style={{ color: freeUsedUp ? "var(--s-negative)" : "var(--ink)" }}>Free calls left: {fmt(Math.max(0, quota.remaining))} of {fmt(quota.limit)} this hour</b>{resetIn && quota.remaining < quota.limit ? ` (resets in ${resetIn})` : ""}; 200 per day.</>}
            {data.plan && <> Searches: Trustpilot “{data.plan.trustpilotCompany}”, Reddit {data.plan.redditQueries.map((x) => `“${x}”`).join(" and ")} (last month only), YouTube “{data.plan.youtubeQuery}”, X {data.plan.xQueries.map((x) => `“${x}”`).join(" and ")}, Amazon “{data.plan.amazonKeyword}”.</>}
          </div>
        )}
        {message && <div className={message.kind === "error" ? "error" : "notice"} role="status">{message.text}</div>}
        {running && (
          <CollectingLoader name={companyName} title={`Fetching ${companyName} data from Monid…`} footnote="The list updates automatically."
            steps={batchRuns.length ? batchRuns.map((r) => `${r.endpoint} — ${r.status === "running" ? "working…" : r.status === "failed" ? `failed: ${r.error}` : r.status === "skipped" ? "skipped (free limit reached)" : `${fmt(r.item_count)} items`}`) : ["Starting"]} />
        )}
        {!running && skipped.length > 0 && (
          <div className="notice" role="status">
            <b>Monid's free limit was reached</b> (50 calls per hour, 200 per day), so {skipped.length} of {batchRuns.length} lookups in the last fetch were skipped
            ({[...new Set(skipped.map((r) => r.endpoint.replace("/free/", "")))].join(", ")}). Everything already fetched is saved.
            {resetIn ? ` Fetch again after ${resetClock} (in ${resetIn}) to fill in the rest.` : " You can fetch again now to fill in the rest."}
          </div>
        )}
        {!running && failed.length > 0 && (
          <div className="error">Some lookups failed in the last fetch: {failed.map((r) => `${r.endpoint} (${r.error})`).join("; ")}</div>
        )}
      </div>

      {anyData && (
        <div className="grid grid-cards">
          <div className="card">
            <div className="muted">Trustpilot reviews</div>
            <div className="tnum" style={{ fontSize: 28, fontWeight: 700 }}>{fmt(c.trustpilot_review?.n ?? 0)}</div>
            <div className="muted">{trustAvg !== null ? <>average <b style={{ color: "var(--ink)" }}>{trustAvg.toFixed(1)}</b> / 5 <Stars value={trustAvg} /></> : "none fetched"}</div>
          </div>
          <div className="card">
            <div className="muted">Reddit (via Monid)</div>
            <div className="tnum" style={{ fontSize: 28, fontWeight: 700 }}>{fmt((c.reddit_post?.n ?? 0) + (c.reddit_comment?.n ?? 0))}</div>
            <div className="muted">{fmt(c.reddit_post?.n ?? 0)} posts · {fmt(c.reddit_comment?.n ?? 0)} comments</div>
            {data.appReddit.posts + data.appReddit.comments > 0 && (
              <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                The app's own Reddit collection has {fmt(data.appReddit.posts)} posts and {fmt(data.appReddit.comments)} comments ({fmt(data.appReddit.analysed)} analysed): see the Overview and Feedback tabs.
              </div>
            )}
          </div>
          <div className="card">
            <div className="muted">YouTube</div>
            <div className="tnum" style={{ fontSize: 28, fontWeight: 700 }}>{fmt(c.youtube_comment?.n ?? 0)}</div>
            <div className="muted">comments on {fmt(c.youtube_video?.n ?? 0)} videos</div>
          </div>
          <div className="card">
            <div className="muted">X posts</div>
            <div className="tnum" style={{ fontSize: 28, fontWeight: 700 }}>{fmt(c.x_post?.n ?? 0)}</div>
            <div className="muted">{c.x_post?.newest ? `newest ${ago(c.x_post.newest)}` : "none fetched"}</div>
          </div>
          <div className="card">
            <div className="muted">Amazon products</div>
            <div className="tnum" style={{ fontSize: 28, fontWeight: 700 }}>{fmt(c.amazon_product?.n ?? 0)}</div>
            <div className="muted">{(c.amazon_product?.n ?? 0) ? "listings naming the company" : data.runs.some((r) => r.source === "amazon" && r.status === "completed") ? "no product found on Amazon" : "not searched"}</div>
          </div>
        </div>
      )}

      {trustTotal > 0 && (
        <div className="card">
          <div className="card-head"><h2 style={{ margin: 0 }}>Trustpilot ratings</h2><span className="muted">{fmt(trustTotal)} reviews · click a row to filter</span></div>
          <div className="stack" style={{ gap: 6 }}>
            {[5, 4, 3, 2, 1].map((s) => {
              const n = data.ratings.find((r) => r.stars === s)?.n ?? 0;
              const pct = trustTotal ? (n / trustTotal) * 100 : 0;
              return (
                <button key={s} type="button" className="row" style={{ gap: 10, background: "none", border: 0, padding: 0, cursor: "pointer", color: "inherit", width: "100%" }}
                  onClick={() => { setSource("trustpilot_review"); setRating(String(s)); }} aria-label={`Show ${s}-star reviews (${n})`}>
                  <span style={{ width: 28, textAlign: "right" }}>{s}★</span>
                  <span style={{ flex: 1, height: 12, background: "var(--surface-2)", borderRadius: 4, overflow: "hidden" }}>
                    <span style={{ display: "block", height: "100%", width: `${pct}%`, borderRadius: 4, background: s <= 2 ? "var(--s-negative)" : s >= 4 ? "var(--s-positive)" : "var(--s-neutral, var(--muted))" }} />
                  </span>
                  <span className="tnum muted" style={{ width: 90, textAlign: "left" }}>{fmt(n)} · {Math.round(pct)}%</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {anyData && (
        <div className="card row spread" style={{ gap: 10 }}>
          <div className="seg" role="group" aria-label="Source">
            {FILTERS.map((f) => (
              <button key={f.id || "all"} aria-pressed={source === f.id} onClick={() => { setSource(f.id); if (f.id !== "trustpilot_review") setRating(""); }}>
                {f.label}{f.id ? ` · ${fmt(c[f.id]?.n ?? 0)}` : ""}
              </button>
            ))}
          </div>
          <div className="row" style={{ gap: 8 }}>
            {source === "trustpilot_review" && (
              <select value={rating} onChange={(e) => setRating(e.target.value)} aria-label="Star rating">
                <option value="">All ratings</option>{[5, 4, 3, 2, 1].map((s) => <option key={s} value={s}>{s} star{s > 1 ? "s" : ""}</option>)}
              </select>
            )}
            <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">
              <option value="recent">Newest</option><option value="oldest">Oldest</option><option value="popular">Most liked / viewed</option>
              <option value="rating_low">Lowest rating</option><option value="rating_high">Highest rating</option>
            </select>
            <form onSubmit={(e) => { e.preventDefault(); setQ(input.trim()); }} className="row" style={{ gap: 6 }}>
              <input placeholder="Search text…" value={input} onChange={(e) => setInput(e.target.value)} aria-label="Search Monid data" style={{ width: 180 }} />
              <button className="btn btn-ghost">Search</button>
            </form>
          </div>
        </div>
      )}

      {anyData && <div className="muted">Showing {fmt(items.length)} of {fmt(data.total)}{q ? ` matching “${q}”` : ""}</div>}
      {items.map((i) => <ItemCard key={i.id} item={i} />)}
      {anyData && items.length === 0 && <div className="card muted">Nothing matches these filters.</div>}
      {items.length < data.total && (
        <div><button className="btn btn-ghost" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? "Loading…" : "Load more"}</button></div>
      )}
      {!anyData && !running && (
        <div className="card muted">
          No Monid data for {companyName} yet.{canEdit && data.configured ? " Pick the sources above and press “Fetch from Monid”." : ""}
        </div>
      )}

      {data.runs.length > 0 && (
        <div className="card">
          <button type="button" className="linklike" onClick={() => setShowRuns(!showRuns)}>{showRuns ? "Hide" : "Show"} fetch history ({fmt(data.spent.runs)} runs, {usd(data.spent.usd)})</button>
          {showRuns && (
            <div className="table-wrap" style={{ marginTop: 10 }}>
              <table>
                <thead><tr><th>When</th><th>Endpoint</th><th>Status</th><th className="num">Items</th><th className="num">New</th><th className="num">Cost</th></tr></thead>
                <tbody>
                  {data.runs.map((r) => (
                    <tr key={r.id}>
                      <td title={exact(r.started_at)}>{ago(r.started_at)}</td>
                      <td><code>{r.provider} {r.endpoint}</code></td>
                      <td>{r.status === "failed" ? <span title={r.error ?? ""} style={{ color: "var(--s-negative)" }}>failed: {(r.error ?? "").slice(0, 60)}</span>
                        : r.status === "skipped" ? <span title={r.error ?? ""} className="muted">skipped (free limit)</span> : r.status}</td>
                      <td className="num">{fmt(r.item_count)}</td>
                      <td className="num">{fmt(r.new_count)}</td>
                      <td className="num">{usd(r.cost_usd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
