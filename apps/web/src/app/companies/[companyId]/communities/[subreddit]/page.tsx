/* eslint-disable @next/next/no-img-element */
"use client";
import { use, useEffect, useState } from "react";
import Link from "next/link";
import { api, qs } from "@/lib/api";
import { useRequireSession } from "@/lib/auth";
import { useApi } from "@/lib/useApi";
import type { FeedbackItem } from "@/lib/types";
import { ago, compact, fmt, fullDay } from "@/lib/format";
import { FeedbackCard } from "@/components/FeedbackCard";
import { CollectingLoader } from "@/components/Loader";

interface CommunityDetail {
  subreddit: string;
  community: {
    display_name: string; title: string | null; public_description: string | null; subscribers: number | null;
    weekly_visitors: number | null; icon_url: string | null; subreddit_type: string | null; over_18: boolean | null;
    community_created_at: string | null; match_type: "exact" | "related";
  } | null;
  monitored: { id: number; mode: "search" | "all_posts"; active: boolean } | null;
  following: boolean;
  stats: { posts: number; comments: number; post_score: number; oldest_post: string | null; newest_post: string | null };
}

const BIG = 50_000;
const ALL_TIME = "2005-06-01T00:00:00.000Z";

export default function CommunityPage({ params }: { params: Promise<{ companyId: string; subreddit: string }> }) {
  const p = use(params);
  const companyId = Number(p.companyId);
  const session = useRequireSession();
  const [tick, setTick] = useState(0);
  const detail = useApi<CommunityDetail>(session ? `/companies/${companyId}/communities/${p.subreddit}` : null, [tick]);
  const company = useApi<{ company_name: string }>(session ? `/companies/${companyId}` : null);
  const info = useApi<{ ai: { enabled: boolean } }>(session ? "/provider" : null);
  const [sort, setSort] = useState("recent");
  const [contentType, setContentType] = useState("post");
  const [items, setItems] = useState<FeedbackItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const d = detail.data;
  const name = d?.community?.display_name ?? p.subreddit;
  const canEdit = !!session && ["owner", "admin", "analyst"].includes(session.workspace.role);
  const collecting = !!d?.following && d.stats.posts === 0;

  async function load(next: string | null) {
    setLoading(true);
    try {
      const res = await api<{ data: FeedbackItem[]; nextCursor: string | null }>(`/companies/${companyId}/feedback${qs({
        from: ALL_TIME, to: new Date().toISOString(), relevance: "all", subreddit: p.subreddit, contentType, sort, limit: 20, cursor: next,
      })}`);
      setItems((prev) => (next ? [...prev, ...res.data] : res.data));
      setCursor(res.nextCursor);
    } catch (e) { setError((e as Error).message); } finally { setLoading(false); }
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (session) void load(null); }, [session, sort, contentType, tick]);

  // While a newly followed community is being collected, refresh every 5s.
  useEffect(() => {
    if (!collecting) return;
    const t = setInterval(() => setTick((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, [collecting]);

  async function toggleFollow() {
    if (!d) return;
    const c = d.community;
    const size = c?.subscribers ?? (c?.weekly_visitors != null ? c.weekly_visitors * 10 : null);
    if (!d.following && c?.match_type !== "exact"
      && !window.confirm(`r/${name}'s name doesn't match this company, so most of its posts are probably about something else. Following it collects ALL of its posts and comments (they will appear in this company's dashboard and use provider/AI credits). Follow anyway?`)) return;
    if (!d.following && (size === null || size > BIG)
      && !window.confirm(`r/${name} is ${size === null ? "of unknown size" : "large"}. Following collects up to ~1,000 of its newest posts plus their comment threads, which uses provider credits. Continue?`)) return;
    setBusy(true);
    try {
      if (d.following && d.monitored) await api(`/subreddits/${d.monitored.id}`, { method: "DELETE" });
      else {
        await api(`/companies/${companyId}/subreddits`, { method: "POST", body: { subredditName: p.subreddit, mode: "all_posts" } });
        await api(`/companies/${companyId}/collection/start`, { method: "POST" });
      }
      setError(null);
      setTick((n) => n + 1);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  if (!session) return null;
  if (detail.error) return <main className="container"><div className="error">{detail.error}</div></main>;

  return (
    <main className="container stack">
      <Link href={`/companies/${companyId}`} className="sub">← Back to {company.data?.company_name ?? "dashboard"}</Link>

      <section className="card community-hero">
        {d?.community?.icon_url
          ? <img src={d.community.icon_url} alt="" referrerPolicy="no-referrer" className="community-icon" style={{ width: 64, height: 64 }} />
          : <span className="community-icon community-letter" style={{ width: 64, height: 64, fontSize: 24 }} aria-hidden>{name[0]?.toUpperCase()}</span>}
        <div className="community-body">
          <div className="row" style={{ gap: 8 }}>
            <h1>r/{name}</h1>
            {d?.community?.match_type === "exact" && <span className="chip">name matches company</span>}
            {d?.community?.subreddit_type && d.community.subreddit_type !== "public" && <span className="chip">{d.community.subreddit_type}</span>}
            {d?.community?.over_18 && <span className="chip">NSFW</span>}
          </div>
          {d?.community?.title && <div style={{ fontWeight: 600 }}>{d.community.title}</div>}
          {d?.community?.public_description && <div className="feed-body">{d.community.public_description}</div>}
          <div className="muted">
            {[d?.community?.subscribers != null ? `${fmt(d.community.subscribers)} members` : null,
              d?.community?.weekly_visitors != null ? `${fmt(d.community.weekly_visitors)} weekly visitors` : null,
              d?.community?.community_created_at ? `created ${fullDay(d.community.community_created_at)}` : null,
            ].filter(Boolean).join(" · ")}
          </div>
          {d && (
            <div className="muted">
              Collected here: {fmt(d.stats.posts)} posts · {fmt(d.stats.comments)} comments · {compact(d.stats.post_score)} post upvotes
              {d.stats.newest_post ? ` · newest post ${ago(d.stats.newest_post)}` : ""}
              {d.following ? " · following (all posts)" : d.monitored?.active ? " · keyword search only" : " · only posts that mention the company"}
            </div>
          )}
        </div>
        <div className="stack" style={{ gap: 8, alignItems: "flex-end" }}>
          {canEdit && d && (
            <button className={d.following ? "btn btn-ghost" : "btn"} disabled={busy} onClick={toggleFollow}>
              {busy ? "…" : d.following ? "Following" : "Follow"}
            </button>
          )}
          <a className="muted" href={`https://www.reddit.com/r/${name}/`} target="_blank" rel="noopener noreferrer">View on Reddit ↗</a>
        </div>
      </section>
      {error && <div className="error">{error}</div>}

      <div className="card row" style={{ gap: 10 }}>
        <div className="seg" role="group" aria-label="Content type">
          <button aria-pressed={contentType === "post"} onClick={() => setContentType("post")}>Posts</button>
          <button aria-pressed={contentType === "comment"} onClick={() => setContentType("comment")}>Comments</button>
        </div>
        <div className="seg" role="group" aria-label="Sort">
          <button aria-pressed={sort === "recent"} onClick={() => setSort("recent")}>New</button>
          <button aria-pressed={sort === "score"} onClick={() => setSort("score")}>Top</button>
          {contentType === "post" && <button aria-pressed={sort === "comments"} onClick={() => setSort("comments")}>Most comments</button>}
        </div>
      </div>

      {collecting && <CollectingLoader name={`r/${name}`} steps={[`Collecting posts from r/${name}`, "Fetching comment threads"]} />}
      <div className="card">
        {!loading && items.length === 0 && !collecting && (
          <div className="stack" style={{ gap: 8 }}>
            <div className="muted">Nothing collected from r/{name} yet.</div>
            {canEdit && d && !d.following && <div><button className="btn" onClick={toggleFollow} disabled={busy}>Follow r/{name} to collect its posts</button></div>}
          </div>
        )}
        {items.map((i) => <FeedbackCard key={i.analysis_id} item={i} companyId={companyId} showSentiment={info.data?.ai.enabled ?? false} />)}
        {cursor && <button className="btn btn-ghost" disabled={loading} onClick={() => void load(cursor)} style={{ marginTop: 12 }}>{loading ? "Loading…" : "Load more"}</button>}
      </div>
    </main>
  );
}
