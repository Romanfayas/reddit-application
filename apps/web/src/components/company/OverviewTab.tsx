"use client";
import { useApi } from "@/lib/useApi";
import { qs } from "@/lib/api";
import type { CategoryRow, FeedbackItem, Overview, TrendPoint } from "@/lib/types";
import { ago, compact, fmt, fullDay, label, signed } from "@/lib/format";
import { StatTile } from "../StatTile";
import { SentimentLegend, StackBar } from "../Sentiment";
import { TrendChart, sentimentExtra } from "../TrendChart";
import { FeedbackCard } from "../FeedbackCard";
import { CollectingLoader } from "../Loader";

export function OverviewTab({ companyId, companyName, range, tick, interval, onOpenFeedback, onBrowseCollected, collecting, aiLabel }: {
  companyId: number; companyName: string; range: { from: string; to: string }; tick: number; interval: "day" | "week" | "month";
  onOpenFeedback: (sentiment: string) => void; onBrowseCollected: () => void; collecting: boolean; aiLabel: string;
}) {
  const r = qs(range);
  const overview = useApi<Overview>(`/companies/${companyId}/sentiment/overview${r}`, [tick]);
  const trends = useApi<{ data: TrendPoint[] }>(`/companies/${companyId}/sentiment/trends${qs({ ...range, interval })}`, [tick]);
  const cats = useApi<{ data: CategoryRow[] }>(`/companies/${companyId}/sentiment/categories${r}`, [tick]);
  const pos = useApi<{ data: FeedbackItem[] }>(`/companies/${companyId}/feedback${qs({ ...range, sentiment: "positive", sort: "score", limit: 3 })}`, [tick]);
  const neg = useApi<{ data: FeedbackItem[] }>(`/companies/${companyId}/feedback${qs({ ...range, sentiment: "negative", sort: "score", limit: 3 })}`, [tick]);
  const top = useApi<{ data: FeedbackItem[] }>(`/companies/${companyId}/feedback${qs({ ...range, contentType: "post", sort: "score", limit: 5 })}`, [tick]);

  const o = overview.data;
  if (overview.error) return <div className="error">{overview.error}</div>;
  if (!o) return <CollectingLoader name={companyName} steps={["Loading dashboard"]} />;
  const c = o.counts;
  const empty = c.classified === 0;

  return (
    <div className="stack">
      <div className="muted">
        Content posted {fullDay(o.range.from)} – {fullDay(o.range.to)} (UTC) ·
        {" "}{fmt(c.classified)} relevant items classified · {fmt(c.pending)} pending · {fmt(c.irrelevant)} not about the company
        {c.failed ? ` · ${c.failed} failed` : ""} · last analysed {ago(c.last_analyzed_at)}
      </div>

      <div className="grid grid-4">
        <StatTile label="Relevant posts" value={fmt(c.relevant_posts)} hint={`of ${fmt(c.collected_posts)} collected · ${c.subreddit_count} subreddits`} />
        <StatTile label="Relevant comments" value={fmt(c.relevant_comments)} hint={`of ${fmt(c.collected_comments)} collected · each analysed separately`} />
        <StatTile label="Net sentiment" value={o.netSentiment === null ? "—" : signed(o.netSentiment)}
          hint="positive % − negative %" tone={o.netSentiment === null ? undefined : o.netSentiment >= 0 ? "good" : "bad"} />
        <StatTile label="Post score (upvotes)" value={compact(empty ? c.collected_post_score : c.post_score_total)}
          hint={empty ? "all collected posts (not yet analysed)" : `relevant posts · + ${compact(c.comment_score_total)} on comments`} />
      </div>

      {empty ? (
        c.collected_posts + c.collected_comments === 0
          ? (collecting
              ? <CollectingLoader name={companyName} />
              : <div className="notice">No Reddit posts mention “{companyName}” in this date range. Try “All”, add keywords or aliases, or follow a community.</div>)
          : c.pending > 0
            ? (
              <div className="stack">
                <CollectingLoader name={companyName} title={`Analysing sentiment for ${companyName}…`} footnote="The first results usually appear within a minute; the page updates automatically." steps={[
                  `${fmt(c.collected_posts)} posts and ${fmt(c.collected_comments)} comments collected from Reddit`,
                  `Analysing sentiment with ${aiLabel} — ${fmt(c.pending)} items waiting (posts first)`,
                  "Charts appear here as soon as the first results arrive",
                ]} />
                <div><button className="btn btn-ghost" onClick={onBrowseCollected}>Browse collected posts meanwhile</button></div>
              </div>
            )
            : (
              <div className="notice row spread">
                <span>{fmt(c.collected_posts)} posts and {fmt(c.collected_comments)} comments collected, but none were classified as being about {companyName}{c.failed ? ` (${fmt(c.failed)} failed — use “Retry failed analyses”)` : ""}.</span>
                <button className="btn btn-ghost" onClick={onBrowseCollected}>Browse collected posts</button>
              </div>
            )
      ) : (
        <>
          <div className="card">
            <div className="card-head"><h2>Sentiment distribution</h2><span className="muted">N = {fmt(c.classified)}</span></div>
            <StackBar counts={c} title="All relevant feedback" height={22} />
            <div className="row spread" style={{ marginTop: 10 }}>
              <div className="legend">
                {(["positive", "mixed", "neutral", "negative"] as const).map((s) => (
                  <button key={s} className="chip" style={{ background: "none", cursor: "pointer" }} onClick={() => onOpenFeedback(s)}>
                    <i className="swatch" style={{ background: `var(--s-${s})`, marginRight: 6 }} />
                    {label(s)} <b className="tnum">{fmt(c[s])}</b> · {o.percentages[s]}%
                  </button>
                ))}
              </div>
              {c.low_confidence > 0 && <span className="muted">{c.low_confidence} low-confidence results</span>}
            </div>
          </div>

          <div className="card">
            <div className="card-head"><h2>Sentiment over time</h2><SentimentLegend /></div>
            {trends.data && <TrendChart data={trends.data.data} from={o.range.from} to={o.range.to} interval={interval} extra={sentimentExtra} />}
            <div className="muted">{label(interval === "day" ? "daily" : interval === "week" ? "weekly" : "monthly")} count of relevant posts + comments by when they were posted. Hover a bar for detail.</div>
          </div>

          <div className="grid grid-2">
            <div className="card">
              <div className="card-head"><h2>Feedback topics</h2><span className="muted">mentions · net</span></div>
              {cats.data?.data.length === 0 && <div className="muted">No topics detected yet.</div>}
              {cats.data?.data.map((row) => (
                <div className="hbar-row" key={row.category}>
                  <span className="name" title={label(row.category)}>{label(row.category)}</span>
                  <StackBar counts={row} title={`${label(row.category)} — ${row.total} mentions`} />
                  <span className="tnum muted" style={{ textAlign: "right" }}>{signed(row.netSentiment)}</span>
                </div>
              ))}
              <div className="row" style={{ marginTop: 8 }}><SentimentLegend /></div>
            </div>

            <div className="card">
              <div className="card-head"><h2>Most upvoted posts</h2><span className="muted">by Reddit score</span></div>
              {top.data?.data.map((i) => <FeedbackCard key={i.analysis_id} item={i} companyId={companyId} />)}
            </div>
          </div>

          <div className="grid grid-2">
            <div className="card">
              <div className="card-head"><h2>Top positive feedback</h2><button className="btn btn-ghost" onClick={() => onOpenFeedback("positive")}>See all</button></div>
              {pos.data?.data.length === 0 && <div className="muted">None in this range.</div>}
              {pos.data?.data.map((i) => <FeedbackCard key={i.analysis_id} item={i} companyId={companyId} />)}
            </div>
            <div className="card">
              <div className="card-head"><h2>Top negative feedback</h2><button className="btn btn-ghost" onClick={() => onOpenFeedback("negative")}>See all</button></div>
              {neg.data?.data.length === 0 && <div className="muted">None in this range.</div>}
              {neg.data?.data.map((i) => <FeedbackCard key={i.analysis_id} item={i} companyId={companyId} />)}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
