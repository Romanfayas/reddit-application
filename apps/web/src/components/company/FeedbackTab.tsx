"use client";
import { useEffect, useState } from "react";
import { api, qs } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import type { FeedbackItem } from "@/lib/types";
import { fmt, label } from "@/lib/format";
import { FeedbackCard } from "../FeedbackCard";
import { CollectingLoader } from "../Loader";

const CATEGORIES = ["product_quality", "customer_support", "pricing", "user_experience", "reliability", "delivery", "features",
  "management", "employee_experience", "security", "billing", "competitor_comparison", "other"];

export interface FeedbackFilters { sentiment: string; contentType: string; category: string; subreddit: string; q: string; sort: string; relevance: string; author: string; importance: string }
export const DEFAULT_FILTERS: FeedbackFilters = { sentiment: "", contentType: "", category: "", subreddit: "", q: "", sort: "recent", relevance: "relevant", author: "", importance: "" };

export function FeedbackTab({ companyId, range, filters: rawFilters, setFilters, aiOn = true, tick = 0, collecting = false, analysing = 0, companyName = "" }: {
  companyId: number; range: { from: string; to: string }; filters: FeedbackFilters; setFilters: (f: FeedbackFilters) => void; aiOn?: boolean;
  /** Bumped by the page while work is in progress; used to refresh an empty list. */
  tick?: number; collecting?: boolean; analysing?: number; companyName?: string;
}) {
  // Without AI there is nothing to filter by sentiment/topic/relevance: show every collected item.
  const filters = aiOn ? rawFilters : { ...rawFilters, sentiment: "", category: "", relevance: "all" };
  const [items, setItems] = useState<FeedbackItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState(filters.q);

  const params = { ...range, ...filters, limit: 20 };
  const key = JSON.stringify(params);

  async function load(next: string | null) {
    setLoading(true);
    try {
      const res = await api<{ data: FeedbackItem[]; nextCursor: string | null }>(`/companies/${companyId}/feedback${qs({ ...params, cursor: next })}`);
      setItems((prev) => (next ? [...prev, ...res.data] : res.data));
      setCursor(res.nextCursor);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  const [loadedOnce, setLoadedOnce] = useState(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setLoadedOnce(false); void load(null).then(() => setLoadedOnce(true)); }, [key, companyId]);
  // While collection/analysis is running, refresh an EMPTY list so results appear without a reload
  // (a non-empty list is left alone so "Load more" pagination isn't disturbed).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (tick && items.length === 0 && (collecting || analysing > 0)) void load(null); }, [tick]);

  const set = (patch: Partial<FeedbackFilters>) => setFilters({ ...filters, ...patch });
  // Negative feedback is split into important / unimportant; the buttons below apply that filter.
  const counts = useApi<{ important: number; unimportant: number }>(aiOn ? `/companies/${companyId}/importance${qs(range)}` : null, [tick, key]);
  const pickImportance = (v: string) => set(v ? { importance: v, sentiment: "negative", relevance: "relevant", sort: filters.sort === "recent" ? "priority" : filters.sort } : { importance: "" });

  return (
    <div className="stack">
      <div className="card row" style={{ gap: 10 }}>
        {aiOn && <div className="seg" role="group" aria-label="Sentiment">
          {["", "positive", "mixed", "neutral", "negative"].map((s) => (
            <button key={s || "all"} aria-pressed={filters.sentiment === s} onClick={() => set({ sentiment: s })}>
              {s && <i className="swatch" style={{ background: `var(--s-${s})`, marginRight: 6 }} />}{s ? label(s) : "All"}
            </button>
          ))}
        </div>}
        {aiOn && <div className="seg" role="group" aria-label="Negative feedback importance" title="Negative feedback only">
          <button aria-pressed={!filters.importance} onClick={() => pickImportance("")}>Any importance</button>
          <button aria-pressed={filters.importance === "important"} onClick={() => pickImportance("important")}>▲ Important{counts.data ? ` · ${fmt(counts.data.important)}` : ""}</button>
          <button aria-pressed={filters.importance === "unimportant"} onClick={() => pickImportance("unimportant")}>Unimportant{counts.data ? ` · ${fmt(counts.data.unimportant)}` : ""}</button>
        </div>}
        <select value={filters.contentType} onChange={(e) => set({ contentType: e.target.value })} aria-label="Content type">
          <option value="">Posts + comments</option><option value="post">Posts only</option><option value="comment">Comments only</option>
        </select>
        {aiOn && <select value={filters.category} onChange={(e) => set({ category: e.target.value })} aria-label="Topic">
          <option value="">All topics</option>
          {CATEGORIES.map((c) => <option key={c} value={c}>{label(c)}</option>)}
        </select>}
        {aiOn && <select value={filters.relevance} onChange={(e) => set({ relevance: e.target.value })} aria-label="Relevance">
          <option value="relevant">Relevant only</option><option value="irrelevant">Not about company</option>
          <option value="pending">Pending / failed</option><option value="all">Everything</option>
        </select>}
        <select value={filters.sort} onChange={(e) => set({ sort: e.target.value })} aria-label="Sort">
          <option value="recent">Newest</option><option value="oldest">Oldest</option>{aiOn && <option value="priority">Most important first</option>}<option value="score">Most upvoted</option><option value="comments">Most comments (posts)</option>
        </select>
        <input placeholder="r/subreddit" style={{ width: 130 }} value={filters.subreddit} onChange={(e) => set({ subreddit: e.target.value })} aria-label="Subreddit" />
        <form onSubmit={(e) => { e.preventDefault(); set({ q }); }} className="row" style={{ gap: 6, flex: "1 1 200px" }}>
          <input placeholder="Search text…" style={{ flex: 1 }} value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search text" />
          <button className="btn btn-ghost">Search</button>
        </form>
      </div>

      {filters.author && (
        <div className="row" style={{ gap: 8 }}>
          <span className="chip chip-x">Written by u/{filters.author.replace(/^u\//i, "")}
            <button type="button" className="chip-close" aria-label="Clear user filter" title="Clear user filter" onClick={() => set({ author: "" })}>×</button>
          </span>
        </div>
      )}
      {error && <div className="error">{error}</div>}
      <div className="card">
        {items.length === 0 && (!loadedOnce
          ? <CollectingLoader name={companyName || "feedback"} steps={["Loading"]} />
          : collecting
            ? <CollectingLoader name={companyName} />
            : aiOn && analysing > 0 && filters.relevance !== "all"
              ? (
                <div className="stack">
                  <CollectingLoader name={companyName} title={`Analysing sentiment for ${companyName}…`} footnote="Results appear here automatically." steps={[
                    `Analysing sentiment — ${analysing} items waiting (posts first)`,
                    "Classified feedback appears here automatically as results arrive",
                  ]} />
                  <div><button className="btn btn-ghost" onClick={() => set({ relevance: "all", sentiment: "", category: "" })}>Show all collected posts meanwhile</button></div>
                </div>
              )
              : <div className="muted">Nothing matches these filters.</div>)}
        {items.length > 0 && <div className="muted" style={{ marginBottom: 4 }}>Showing {items.length}{cursor ? "+" : ""} items</div>}
        {items.map((i) => <FeedbackCard key={i.analysis_id} item={i} companyId={companyId} showSentiment={aiOn} />)}
        {cursor && <button className="btn btn-ghost" disabled={loading} onClick={() => void load(cursor)} style={{ marginTop: 12 }}>{loading ? "Loading…" : "Load more"}</button>}
      </div>
    </div>
  );
}
