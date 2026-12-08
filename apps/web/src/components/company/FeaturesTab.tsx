"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { api, ApiError } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { ago, fmt, label } from "@/lib/format";
import { PostMedia } from "../PostMedia";
import { SentimentBadge, StackBar } from "../Sentiment";
import { CollectingLoader } from "../Loader";
import type { PostMedia as Media } from "@/lib/types";

interface TopReason { sentiment: string; reason: string; score: number | null; content_type: string; company_post_id: number }
interface Feature {
  id: number; name: string; product: string | null; match_terms: string[]; keyword_id: number | null;
  mentions: number; pending: number; failed: number; about: number; not_about: number;
  positive: number; negative: number; mixed: number; neutral: number; netSentiment: number | null;
  topPositive: TopReason[]; topNegative: TopReason[];
  search: { status: string; error_code: string | null; discovered_count: number; completed_at: string | null } | null;
}

/** Human status of a feature whose mentions are still 0. */
function searchState(f: Feature): { loading: boolean; text: string } {
  const s = f.search;
  if (!f.keyword_id) return { loading: false, text: `No collected post mentions “${f.name}” yet. Add other names it's called, or enable Reddit search.` };
  if (!s || ["pending", "queued", "running", "retry_wait"].includes(s.status)) return { loading: true, text: "" };
  if (s.error_code === "quota_exhausted") return { loading: false, text: "Reddit search failed: the Reddit data provider is out of credits. Top up redditapis.com, then press “Collect now”." };
  if (s.status === "failed" || s.status === "partial") return { loading: false, text: `Reddit search failed (${s.error_code ?? "error"}). It retries on the next collection run.` };
  if (s.discovered_count === 0) return { loading: false, text: `Reddit search found no posts mentioning “${f.name}”. Try a shorter name or add other names it's called.` };
  return { loading: true, text: "" }; // found posts; linking happens right after
}
interface MentionItem {
  analysis_id: number; mention_id: number; content_type: "post" | "comment"; company_post_id: number; subreddit: string;
  title: string; body: string | null; permalink: string | null; item_permalink: string | null; score: number | null;
  comment_count: number | null; posted_at: string; media: Media | null; match_reason: "text" | "search" | "thread";
  feature_status: string; is_about_feature: boolean | null; feature_sentiment: string | null; feature_confidence: number | null; reason: string | null;
}

const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);

/** Per-browser UI memory (collapsed cards, dismissed suggestions). Never required for correctness. */
function useStoredSet(key: string): [Set<string>, (id: string, on: boolean) => void] {
  const [set, setSet] = useState<Set<string>>(new Set());
  useEffect(() => {
    try { setSet(new Set(JSON.parse(localStorage.getItem(key) ?? "[]"))); } catch { /* storage unavailable */ }
  }, [key]);
  const toggle = (id: string, on: boolean) => setSet((prev) => {
    const next = new Set(prev);
    if (on) next.add(id); else next.delete(id);
    try { localStorage.setItem(key, JSON.stringify([...next])); } catch { /* ignore */ }
    return next;
  });
  return [set, toggle];
}
const split = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

export function FeaturesTab({ companyId, companyName, tick, canEdit, aiOn }: { companyId: number; companyName: string; tick: number; canEdit: boolean; aiOn: boolean }) {
  const features = useApi<{ data: Feature[] }>(`/companies/${companyId}/features`, [tick]);
  const suggestions = useApi<{ data: { name: string; mentions: number }[] }>(`/companies/${companyId}/feature-suggestions`, [tick]);
  const [name, setName] = useState("");
  const [product, setProduct] = useState("");
  const [also, setAlso] = useState("");
  const [search, setSearch] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [collapsed, setCollapsed] = useStoredSet(`rci.features.collapsed.${companyId}`);
  const [dismissed, setDismissed] = useStoredSet(`rci.features.dismissed.${companyId}`);
  const visibleSuggestions = (suggestions.data?.data ?? []).filter((s) => !dismissed.has(s.name.toLowerCase()));

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      await api(`/companies/${companyId}/features`, { method: "POST", body: { name, product: product || undefined, matchTerms: split(also), searchReddit: search } });
      setName(""); setAlso(""); setError(null);
      await features.reload(); await suggestions.reload();
    } catch (err) {
      setError(err instanceof ApiError && err.details?.length ? err.details.map((d) => `${d.path}: ${d.message}`).join("; ") : (err as Error).message);
    } finally { setBusy(false); }
  }

  async function remove(f: Feature) {
    if (!window.confirm(`Stop tracking “${f.name}”? Its feature-level results will be hidden.`)) return;
    await api(`/features/${f.id}`, { method: "DELETE" });
    await features.reload();
  }

  const list = features.data?.data ?? [];
  return (
    <div className="stack">
      {canEdit && (
        <form className="card stack" onSubmit={add}>
          <div className="card-head"><h2>Track a feature</h2><span className="muted">positive and negative feedback is measured for each feature separately</span></div>
          <div className="grid grid-4" style={{ gridTemplateColumns: "2fr 1.5fr 2fr auto", alignItems: "end" }}>
            <label>Feature<input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Curved display" required /></label>
            <label>Product (optional)<input value={product} onChange={(e) => setProduct(e.target.value)} placeholder="e.g. iPhone 20" /></label>
            <label>Also called (comma-separated)<input value={also} onChange={(e) => setAlso(e.target.value)} placeholder="curved screen, edge display" /></label>
            <button className="btn" disabled={busy || !name.trim()}>{busy ? "Adding…" : "Track feature"}</button>
          </div>
          <label style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <input type="checkbox" checked={search} onChange={(e) => setSearch(e.target.checked)} />
            Also search Reddit for “{(product || companyName) + " " + (name || "feature")}” (finds posts about it; uses provider credits)
          </label>
          {visibleSuggestions.length > 0 && (
            <div className="row" style={{ gap: 6 }}>
              <span className="muted">People are discussing:</span>
              {visibleSuggestions.slice(0, 12).map((s) => (
                <span key={s.name} className="chip chip-x">
                  <button type="button" className="linklike" style={{ color: "inherit" }} onClick={() => setName(s.name)} title="Use as feature name">{s.name} · {s.mentions}</button>
                  <button type="button" className="chip-close" aria-label={`Dismiss ${s.name}`} title="Dismiss suggestion" onClick={() => setDismissed(s.name.toLowerCase(), true)}>×</button>
                </span>
              ))}
              {dismissed.size > 0 && <button type="button" className="linklike muted" onClick={() => dismissed.forEach((d) => setDismissed(d, false))}>show dismissed ({dismissed.size})</button>}
            </div>
          )}
          {error && <div className="error">{error}</div>}
        </form>
      )}

      {!aiOn && list.length > 0 && <div className="notice">Feature sentiment needs AI analysis (set AI_PROVIDER in .env). Mentions are being collected meanwhile.</div>}
      {features.data && list.length === 0 && (
        <div className="notice">
          {visibleSuggestions.length > 0
            ? <>No features tracked yet. The chips above (“People are discussing”) are only <b>suggestions</b> found in the analysed posts. Click one to fill in the name, then press <b>Track feature</b> to see its positive and negative feedback separately.</>
            : <>No features tracked yet. Add one above — for example “Curved display” on “iPhone 20” — to see its positive and negative feedback separately.</>}
        </div>
      )}

      {list.map((f) => {
        const judged = f.positive + f.negative + f.mixed + f.neutral;
        const analysed = f.about + f.not_about;
        const isCollapsed = collapsed.has(String(f.id));
        return (
          <section className="card stack" key={f.id}>
            <div className="row spread">
              <div className="row" style={{ gap: 10, alignItems: "flex-start", flexWrap: "nowrap" }}>
                <button className="collapse-btn" aria-expanded={!isCollapsed} aria-label={isCollapsed ? `Expand ${f.name}` : `Collapse ${f.name}`}
                  onClick={() => { setCollapsed(String(f.id), !isCollapsed); if (!isCollapsed && open === f.id) setOpen(null); }}>{isCollapsed ? "▸" : "▾"}</button>
                <div>
                <h2 style={{ fontSize: 18 }}>{f.name}{f.product && <span className="muted" style={{ fontWeight: 400 }}> · {f.product}</span>}
                  {isCollapsed && judged > 0 && <span className="muted tnum" style={{ fontWeight: 400, fontSize: 14 }}> · <span style={{ color: "var(--s-positive)" }}>●</span> {fmt(f.positive)} positive · <span style={{ color: "var(--s-negative)" }}>●</span> {fmt(f.negative)} negative</span>}
                </h2>
                <div className="muted">
                  {fmt(f.mentions)} mentions found · {fmt(analysed)} analysed · {fmt(f.about)} about this feature
                  {f.pending ? ` · ${fmt(f.pending)} waiting for AI` : ""}{f.failed ? ` · ${fmt(f.failed)} failed` : ""}
                  {f.match_terms?.length ? ` · also matches: ${f.match_terms.join(", ")}` : ""}
                </div>
                </div>
              </div>
              <div className="row" style={{ gap: 8 }}>
                {f.netSentiment !== null && <span className="badge tnum" title="positive % − negative %">net {f.netSentiment > 0 ? "+" : ""}{f.netSentiment}</span>}
                {canEdit && <button className="btn btn-ghost" onClick={() => remove(f)}>Stop tracking</button>}
              </div>
            </div>

            {isCollapsed ? null : f.mentions === 0 ? (
              searchState(f).loading
                ? <CollectingLoader name={f.name} title={`Searching Reddit for “${f.name}”…`} steps={["Collecting posts that mention it", "Then analysing how people feel about it"]} footnote="New posts are linked to this feature automatically." />
                : <div className="notice">{searchState(f).text}</div>
            ) : judged === 0 ? (
              aiOn ? <CollectingLoader name={f.name} title={`Analysing feedback on “${f.name}”…`} steps={[`${fmt(f.pending)} mentions waiting for AI (tracked features go first)`]} footnote="Results appear here automatically." />
                : <div className="muted">{fmt(f.mentions)} mentions waiting for AI analysis.</div>
            ) : (
              <>
                <StackBar counts={{ positive: f.positive, mixed: f.mixed, neutral: f.neutral, negative: f.negative }} title={`${f.name} — ${judged} opinions`} height={16} />
                <div className="grid grid-2">
                  <ReasonColumn kind="positive" count={f.positive} total={judged} reasons={f.topPositive} companyId={companyId} onAll={() => setOpen(f.id)} />
                  <ReasonColumn kind="negative" count={f.negative} total={judged} reasons={f.topNegative} companyId={companyId} onAll={() => setOpen(f.id)} />
                </div>
                <div className="row spread">
                  <span className="muted">{fmt(f.mixed)} mixed · {fmt(f.neutral)} neutral (questions/news) · {fmt(f.not_about)} mentions not really about it</span>
                  <button className="btn btn-ghost" onClick={() => setOpen(open === f.id ? null : f.id)}>{open === f.id ? "Hide feedback" : "View all feedback"}</button>
                </div>
                {open === f.id && <FeatureFeedback companyId={companyId} feature={f} tick={tick} onClose={() => setOpen(null)} />}
              </>
            )}
          </section>
        );
      })}
    </div>
  );
}

function ReasonColumn({ kind, count, total, reasons, companyId, onAll }: { kind: "positive" | "negative"; count: number; total: number; reasons: TopReason[]; companyId: number; onAll: () => void }) {
  return (
    <div className="feature-col" style={{ borderTopColor: `var(--s-${kind})` }}>
      <div className="row spread">
        <span className="badge"><span className="dot" style={{ background: `var(--s-${kind})` }} />{label(kind)}</span>
        <span className="tnum"><b style={{ fontSize: 20 }}>{fmt(count)}</b> <span className="muted">· {pct(count, total)}%</span></span>
      </div>
      {reasons.length === 0 && <div className="muted">No {kind} feedback yet.</div>}
      <ul className="reasons">
        {reasons.map((r, i) => (
          <li key={i}>
            <span>“{r.reason}”</span>{" "}
            <Link href={`/companies/${companyId}/posts/${r.company_post_id}`} className="muted">{r.content_type} · ▲{fmt(r.score)}</Link>
          </li>
        ))}
      </ul>
      {count > reasons.length && <button className="linklike" onClick={onAll}>See all {fmt(count)} {kind}</button>}
    </div>
  );
}

const FILTERS = ["positive", "negative", "mixed", "neutral", "not_about", "pending"] as const;

function FeatureFeedback({ companyId, feature, tick, onClose }: { companyId: number; feature: Feature; tick: number; onClose: () => void }) {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>(feature.positive >= feature.negative ? "positive" : "negative");
  const [items, setItems] = useState<MentionItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const counts: Record<string, number> = { positive: feature.positive, negative: feature.negative, mixed: feature.mixed, neutral: feature.neutral, not_about: feature.not_about, pending: feature.pending + feature.failed };

  async function load(offset: number) {
    setLoading(true);
    try {
      const res = await api<{ data: MentionItem[]; hasMore: boolean }>(`/companies/${companyId}/features/${feature.id}/feedback?sentiment=${filter}&offset=${offset}&limit=20`);
      setItems((prev) => (offset ? [...prev, ...res.data] : res.data));
      setHasMore(res.hasMore);
    } finally { setLoading(false); }
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(0); }, [filter, feature.id]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (items.length === 0) void load(0); }, [tick]);

  return (
    <div className="stack" style={{ borderTop: "1px solid var(--grid)", paddingTop: 12 }}>
      <div className="row spread">
      <div className="seg" role="group" aria-label="Feature sentiment">
        {FILTERS.map((k) => (
          <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)}>
            {["positive", "negative", "mixed", "neutral"].includes(k) && <i className="swatch" style={{ background: `var(--s-${k})`, marginRight: 6 }} />}
            {k === "not_about" ? "Not about it" : k === "pending" ? "Waiting" : label(k)} <span className="muted tnum">{fmt(counts[k])}</span>
          </button>
        ))}
      </div>
      <button className="btn btn-ghost" onClick={onClose} aria-label="Close feedback list">× Close</button>
      </div>
      {!loading && items.length === 0 && <div className="muted">Nothing here yet.</div>}
      {items.map((i) => (
        <article className="feed-item" key={i.mention_id}>
          <div className="feed-meta">
            {i.feature_status === "completed" && i.is_about_feature
              ? <SentimentBadge sentiment={i.feature_sentiment} confidence={i.feature_confidence} />
              : <span className="badge">{i.feature_status === "completed" ? "Not about this feature" : "Waiting for AI"}</span>}
            <span className="chip">{i.content_type === "post" ? (i.match_reason === "search" ? "Post found by feature search" : "Post") : i.match_reason === "thread" ? "Comment in a thread about it" : "Comment"}</span>
            <Link href={`/companies/${companyId}/communities/${i.subreddit}`} className="muted">r/{i.subreddit}</Link>
            <span className="tnum">▲ {fmt(i.score)}</span>
            <span>{ago(i.posted_at)}</span>
          </div>
          {i.reason && <div className="feature-reason">{i.reason}</div>}
          {i.content_type === "post" ? <div className="feed-title">{i.title}</div> : <div className="muted">on post “{i.title}”</div>}
          {i.body && <div className="feed-body">{i.body.length > 400 ? `${i.body.slice(0, 400)}…` : i.body}</div>}
          {i.content_type === "post" && <PostMedia media={i.media} compact href={i.permalink} />}
          <div className="row" style={{ gap: 10, justifyContent: "flex-end" }}>
            <Link href={`/companies/${companyId}/posts/${i.company_post_id}`}>View thread</Link>
            {(i.item_permalink ?? i.permalink) && <a href={(i.item_permalink ?? i.permalink)!} target="_blank" rel="noopener noreferrer">Open on Reddit ↗</a>}
          </div>
        </article>
      ))}
      {hasMore && <button className="btn btn-ghost" disabled={loading} onClick={() => void load(items.length)}>{loading ? "Loading…" : "Load more"}</button>}
    </div>
  );
}
