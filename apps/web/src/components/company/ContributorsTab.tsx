"use client";
import { useState } from "react";
import { useApi } from "@/lib/useApi";
import { qs } from "@/lib/api";
import { ago, fmt } from "@/lib/format";
import { CollectingLoader } from "../Loader";
import { SentimentLegend, StackBar } from "../Sentiment";

interface Contributor {
  author: string; posts: number; comments: number; total: number; score: number;
  positive: number; negative: number; neutral: number; mixed: number; last_active: string;
}
interface ContributorsResponse { data: Contributor[]; totalUsers: number; items: number; itemsWithAuthor: number }

const SORTS = [
  { value: "total", label: "Most active (posts + comments)" },
  { value: "comments", label: "Most comments" },
  { value: "posts", label: "Most posts" },
  { value: "score", label: "Most upvotes" },
];

/** Reddit users ranked by how much they wrote about the company in the collected threads. */
export function ContributorsTab({ companyId, companyName, range, tick, aiOn = true, onOpen }: {
  companyId: number; companyName: string; range: { from: string; to: string }; tick: number; aiOn?: boolean;
  /** Open this user's posts and comments in the Feedback tab. */
  onOpen: (author: string) => void;
}) {
  const [sort, setSort] = useState("total");
  const [bots, setBots] = useState(false);
  const { data, error } = useApi<ContributorsResponse>(
    `/companies/${companyId}/contributors${qs({ ...range, sort, includeBots: bots ? "true" : "false", limit: 50 })}`, [tick, sort, bots, range.from, range.to]);
  if (error) return <div className="error">{error}</div>;
  if (!data) return <CollectingLoader name={companyName} title="Ranking contributors…" steps={["Counting posts and comments per user"]} />;
  const missing = data.items - data.itemsWithAuthor;

  return (
    <div className="stack">
      <div className="card row spread" style={{ gap: 10 }}>
        <span><b className="tnum">{fmt(data.totalUsers)}</b> Reddit users wrote about {companyName || "this company"} in this range</span>
        <div className="row" style={{ gap: 10 }}>
          <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Rank by">
            {SORTS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={bots} onChange={(e) => setBots(e.target.checked)} /> Include AutoModerator</label>
        </div>
      </div>

      {missing > 0 && data.itemsWithAuthor > 0 && (
        <div className="notice">Usernames are known for {fmt(data.itemsWithAuthor)} of {fmt(data.items)} collected items. Older items get their username when their thread is refreshed, so this list becomes more complete over time.</div>
      )}
      {data.itemsWithAuthor === 0 && data.items > 0 && (
        <div className="notice">No usernames stored yet. They are saved from now on as posts and threads are collected or refreshed (press <b>Collect now</b>), and the ranking fills in.</div>
      )}

      <div className="card">
        <div className="card-head"><h2>Top contributors</h2>{aiOn && <SentimentLegend />}</div>
        <div className="table-wrap">
          <table>
            <thead><tr>
              <th className="num">#</th><th>User</th><th className="num">Posts</th><th className="num">Comments</th><th className="num">Total</th>
              {aiOn && <th style={{ minWidth: 150 }}>Sentiment</th>}<th className="num">Upvotes</th><th>Last active</th>
            </tr></thead>
            <tbody>
              {data.data.map((u, i) => (
                <tr key={u.author}>
                  <td className="num muted">{i + 1}</td>
                  <td>
                    <button type="button" className="linklike" onClick={() => onOpen(u.author)} title={`Show everything u/${u.author} wrote about ${companyName}`}>u/{u.author}</button>
                    {" "}<a className="muted" href={`https://www.reddit.com/user/${encodeURIComponent(u.author)}`} target="_blank" rel="noreferrer noopener" title="Open the Reddit profile" aria-label={`Open u/${u.author} on Reddit`}>↗</a>
                  </td>
                  <td className="num">{fmt(u.posts)}</td>
                  <td className="num">{fmt(u.comments)}</td>
                  <td className="num"><b>{fmt(u.total)}</b></td>
                  {aiOn && <td><StackBar counts={u} title={`u/${u.author} — ${u.total} items`} /></td>}
                  <td className="num">{fmt(u.score)}</td>
                  <td>{ago(u.last_active)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data.data.length === 0 && <div className="muted" style={{ marginTop: 8 }}>No users to show in this range yet.</div>}
      </div>
    </div>
  );
}
