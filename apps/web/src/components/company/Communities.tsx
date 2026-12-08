/* eslint-disable @next/next/no-img-element */
"use client";
import { useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { compact, fmt } from "@/lib/format";

interface CommunityRow {
  subreddit_name: string; display_name: string; title: string | null; public_description: string | null;
  subscribers: number | null; weekly_visitors: number | null; icon_url: string | null; subreddit_type: string | null;
  over_18: boolean | null; match_type: "exact" | "related"; following: boolean; monitored_id: number | null; collected_posts: number;
}

const BIG = 50_000;

/** Reddit-style "Communities" results for the company; exact-name matches are followed automatically. */
export function Communities({ companyId, tick, canEdit }: { companyId: number; tick: number; canEdit: boolean; onOpen: (sub: string) => void }) {
  const { data, reload } = useApi<{ data: CommunityRow[] }>(`/companies/${companyId}/communities`, [tick]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const all = data?.data ?? [];
  const rows = showAll ? all : all.slice(0, 5);
  if (!all.length) return null;

  async function toggle(c: CommunityRow) {
    const size = c.subscribers ?? (c.weekly_visitors != null ? c.weekly_visitors * 10 : null);
    if (!c.following && c.match_type !== "exact"
      && !window.confirm(`r/${c.display_name}'s name doesn't match this company, so most of its posts are probably about something else. Following it collects ALL of its posts and comments (they will appear in this company's dashboard and use provider/AI credits). Follow anyway?`)) return;
    if (!c.following && (size === null || size > BIG)
      && !window.confirm(`r/${c.display_name} is ${size === null ? "of unknown size" : c.subscribers != null ? `large (${compact(c.subscribers)} members)` : `large (${compact(c.weekly_visitors)} weekly visitors)`}. Following it collects up to ~1,000 of its newest posts plus their comment threads, which uses provider credits. Continue?`)) return;
    setBusy(c.subreddit_name);
    try {
      if (c.following && c.monitored_id) await api(`/subreddits/${c.monitored_id}`, { method: "DELETE" });
      else {
        await api(`/companies/${companyId}/subreddits`, { method: "POST", body: { subredditName: c.subreddit_name, mode: "all_posts" } });
        await api(`/companies/${companyId}/collection/start`, { method: "POST" });
      }
      setError(null);
      await reload();
    } catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  }

  return (
    <div className="card">
      <div className="card-head"><h2>Communities</h2><span className="muted">from Reddit community search</span></div>
      {error && <div className="error">{error}</div>}
      {rows.map((c) => (
        <div className="community" key={c.subreddit_name}>
          {c.icon_url
            ? <img src={c.icon_url} alt="" referrerPolicy="no-referrer" className="community-icon" />
            : <span className="community-icon community-letter" aria-hidden>{c.display_name[0]?.toUpperCase()}</span>}
          <div className="community-body">
            <div className="row" style={{ gap: 8 }}>
              <Link href={`/companies/${companyId}/communities/${c.subreddit_name}`} className="community-name">r/{c.display_name}</Link>
              <a href={`https://www.reddit.com/r/${c.display_name}/`} target="_blank" rel="noopener noreferrer" className="muted" title="Open on reddit.com">reddit ↗</a>
              {c.match_type === "exact" && <span className="chip">name matches company</span>}
              {c.subreddit_type && c.subreddit_type !== "public" && <span className="chip">{c.subreddit_type}</span>}
              {c.over_18 && <span className="chip">NSFW</span>}
            </div>
            {c.public_description && <div className="community-desc">{c.public_description}</div>}
            <div className="muted">
              {[c.subscribers != null ? `${fmt(c.subscribers)} members` : null,
                c.weekly_visitors != null ? `${fmt(c.weekly_visitors)} weekly visitors` : null].filter(Boolean).join(" · ") || "size unknown"}
              {c.following ? ` · ${fmt(c.collected_posts)} posts collected` : ""}
              {c.collected_posts > 0 && <> · <Link href={`/companies/${companyId}/communities/${c.subreddit_name}`}>view posts</Link></>}
            </div>
          </div>
          {canEdit && (
            <button className={c.following ? "btn btn-ghost" : "btn"} disabled={busy === c.subreddit_name} onClick={() => toggle(c)}
              title={c.following ? "Stop collecting every post from this community" : "Collect every post from this community"}>
              {busy === c.subreddit_name ? "…" : c.following ? "Following" : "Follow"}
            </button>
          )}
        </div>
      ))}
      {all.length > 5 && (
        <button className="linklike" style={{ marginTop: 8 }} onClick={() => setShowAll(!showAll)}>
          {showAll ? "Show fewer" : `See ${all.length - 5} more communities`}
        </button>
      )}
    </div>
  );
}
