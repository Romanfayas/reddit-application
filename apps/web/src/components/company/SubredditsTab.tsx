"use client";
import Link from "next/link";
import { useApi } from "@/lib/useApi";
import { qs } from "@/lib/api";
import type { SubredditRow } from "@/lib/types";
import { ago, fmt, signed } from "@/lib/format";
import { SentimentLegend, StackBar } from "../Sentiment";

export function SubredditsTab({ companyId, range, tick, onOpen, aiOn = true }: { companyId: number; range: { from: string; to: string }; tick: number; onOpen: (sub: string) => void; aiOn?: boolean }) {
  const { data, error } = useApi<{ data: (SubredditRow & { comment_score_total?: number; last_posted_at?: string })[] }>(
    `/companies/${companyId}/subreddit-analytics${qs({ ...range, scope: aiOn ? "relevant" : "all" })}`, [tick]);
  if (error) return <div className="error">{error}</div>;
  return (
    <div className="card">
      <div className="card-head"><h2>Where the company is discussed</h2>{aiOn && <SentimentLegend />}</div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Subreddit</th><th className="num">Posts</th><th className="num">Comments</th>
            {aiOn ? <><th style={{ minWidth: 160 }}>Sentiment</th><th className="num">Net</th></> : <><th className="num">Comment upvotes</th><th>Latest post</th></>}
            <th className="num">Post upvotes</th></tr></thead>
          <tbody>
            {data?.data.map((r) => (
              <tr key={r.subreddit}>
                <td><Link className="chip" href={`/companies/${companyId}/communities/${r.subreddit}`}>r/{r.subreddit}</Link></td>
                <td className="num">{fmt(r.posts)}</td>
                <td className="num">{fmt(r.comments)}</td>
                {aiOn ? <>
                  <td><StackBar counts={r} title={`r/${r.subreddit} — ${r.total} items`} /></td>
                  <td className="num">{signed(r.netSentiment)}</td>
                </> : <>
                  <td className="num">{fmt(r.comment_score_total ?? 0)}</td>
                  <td>{r.last_posted_at ? ago(r.last_posted_at) : "—"}</td>
                </>}
                <td className="num">{fmt(r.post_score_total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data?.data.length === 0 && <div className="muted" style={{ marginTop: 8 }}>Nothing collected in this range yet.</div>}
    </div>
  );
}
