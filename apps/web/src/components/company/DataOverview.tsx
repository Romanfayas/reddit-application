"use client";
/** Overview without AI: what was collected from Reddit — volumes, engagement, activity, top threads. */
import Link from "next/link";
import { useApi } from "@/lib/useApi";
import { qs } from "@/lib/api";
import type { FeedbackItem, Overview, SubredditRow, TrendPoint } from "@/lib/types";
import { ago, compact, fmt, fullDay, label } from "@/lib/format";
import { StatTile } from "../StatTile";
import { ACTIVITY_SERIES, SeriesLegend, TrendChart, type Interval } from "../TrendChart";
import { FeedbackCard } from "../FeedbackCard";
import { CollectingLoader } from "../Loader";
import { Communities } from "./Communities";

export function DataOverview({ companyId, companyName, range, tick, interval, onBrowse, collecting, canEdit }: {
  companyId: number; companyName: string; range: { from: string; to: string }; tick: number; interval: Interval;
  collecting: boolean; canEdit: boolean;
  onBrowse: (patch: { sort?: string; contentType?: string; subreddit?: string }) => void;
}) {
  const all = { ...range, scope: "all" };
  const overview = useApi<Overview>(`/companies/${companyId}/sentiment/overview${qs(range)}`, [tick]);
  const trends = useApi<{ data: TrendPoint[] }>(`/companies/${companyId}/sentiment/trends${qs({ ...all, interval })}`, [tick]);
  const subs = useApi<{ data: SubredditRow[] }>(`/companies/${companyId}/subreddit-analytics${qs(all)}`, [tick]);
  const feed = (sort: string, contentType: string, limit = 5) =>
    `/companies/${companyId}/feedback${qs({ ...range, relevance: "all", sort, contentType, limit })}`;
  const upvoted = useApi<{ data: FeedbackItem[] }>(feed("score", "post"), [tick]);
  const discussed = useApi<{ data: FeedbackItem[] }>(feed("comments", "post"), [tick]);
  const latest = useApi<{ data: FeedbackItem[] }>(feed("recent", "post"), [tick]);
  const topComments = useApi<{ data: FeedbackItem[] }>(feed("score", "comment"), [tick]);

  const o = overview.data;
  if (overview.error) return <div className="error">{overview.error}</div>;
  if (!o) return <CollectingLoader name={companyName} steps={["Loading dashboard"]} />;
  const c = o.counts;
  const maxSub = Math.max(1, ...(subs.data?.data ?? []).map((r) => r.posts + r.comments));

  const communities = <Communities companyId={companyId} tick={tick} canEdit={canEdit} onOpen={(subreddit) => onBrowse({ subreddit, sort: "recent" })} />;

  if (c.collected_posts === 0) {
    return (
      <div className="stack">
        {collecting
          ? <CollectingLoader name={companyName} />
          : <div className="notice">No Reddit posts mention “{companyName}” in this date range. Try “All”, add keywords or aliases, or follow a community.</div>}
        {communities}
      </div>
    );
  }

  return (
    <div className="stack">
      {collecting && <CollectingLoader name={companyName} steps={["Still collecting — more posts and comments are on the way"]} />}
      <div className="muted">
        Posted {fullDay(o.range.from)} – {fullDay(o.range.to)} (UTC) · oldest post {c.oldest_posted_at ? fullDay(c.oldest_posted_at) : "—"} ·
        newest {ago(c.newest_posted_at)} · sentiment analysis is off — showing raw Reddit data
      </div>

      <div className="grid grid-4">
        <StatTile label="Posts" value={fmt(c.collected_posts)} hint={`across ${fmt(c.collected_subreddits)} subreddits`} />
        <StatTile label="Comments" value={fmt(c.collected_comments)} hint="including replies" />
        <StatTile label="Post upvotes" value={compact(c.collected_post_score)} hint="Reddit score (up − down)" />
        <StatTile label="Comment upvotes" value={compact(c.collected_comment_score)} hint="Reddit score (up − down)" />
      </div>

      {communities}

      <div className="card">
        <div className="card-head"><h2>Activity over time</h2><SeriesLegend series={ACTIVITY_SERIES} /></div>
        {trends.data && <TrendChart data={trends.data.data} from={o.range.from} to={o.range.to} interval={interval} series={ACTIVITY_SERIES} />}
        <div className="muted">{label(interval === "day" ? "daily" : interval === "week" ? "weekly" : "monthly")} posts and comments by when they were posted. Hover a bar for detail.</div>
      </div>

      <div className="grid grid-2">
        <div className="card">
          <div className="card-head"><h2>Most upvoted posts</h2><button className="btn btn-ghost" onClick={() => onBrowse({ sort: "score", contentType: "post" })}>See all</button></div>
          {upvoted.data?.data.map((i) => <FeedbackCard key={i.analysis_id} item={i} companyId={companyId} showSentiment={false} />)}
        </div>
        <div className="card">
          <div className="card-head"><h2>Most discussed posts</h2><button className="btn btn-ghost" onClick={() => onBrowse({ sort: "comments", contentType: "post" })}>See all</button></div>
          {discussed.data?.data.map((i) => <FeedbackCard key={i.analysis_id} item={i} companyId={companyId} showSentiment={false} />)}
        </div>
      </div>

      <div className="grid grid-2">
        <div className="card">
          <div className="card-head"><h2>Latest posts</h2><button className="btn btn-ghost" onClick={() => onBrowse({ sort: "recent", contentType: "post" })}>See all</button></div>
          {latest.data?.data.map((i) => <FeedbackCard key={i.analysis_id} item={i} companyId={companyId} showSentiment={false} />)}
        </div>
        <div className="card">
          <div className="card-head"><h2>Top comments</h2><button className="btn btn-ghost" onClick={() => onBrowse({ sort: "score", contentType: "comment" })}>See all</button></div>
          {topComments.data?.data.length === 0 && <div className="muted">No comments collected yet — comment threads are fetched in the background.</div>}
          {topComments.data?.data.map((i) => <FeedbackCard key={i.analysis_id} item={i} companyId={companyId} showSentiment={false} />)}
        </div>
      </div>

      <div className="card">
        <div className="card-head"><h2>Where it is discussed</h2><SeriesLegend series={ACTIVITY_SERIES} /></div>
        {subs.data?.data.slice(0, 12).map((r) => (
          <div className="hbar-row" key={r.subreddit}>
            <Link className="name" href={`/companies/${companyId}/communities/${r.subreddit}`} title={`Open r/${r.subreddit}`}>r/{r.subreddit}</Link>
            <div className="stackbar" style={{ width: `${((r.posts + r.comments) / maxSub) * 100}%` }}
              title={`r/${r.subreddit}: ${r.posts} posts, ${r.comments} comments`}>
              {r.posts > 0 && <div style={{ flex: r.posts, background: "var(--c-1)" }} />}
              {r.comments > 0 && <div style={{ flex: r.comments, background: "var(--c-2)" }} />}
            </div>
            <span className="tnum muted" style={{ textAlign: "right" }}>{fmt(r.posts + r.comments)}</span>
          </div>
        ))}
        <div className="muted" style={{ marginTop: 8 }}>Posts + comments per subreddit. <Link href="#" onClick={(e) => { e.preventDefault(); onBrowse({}); }}>Browse everything</Link></div>
      </div>
    </div>
  );
}
