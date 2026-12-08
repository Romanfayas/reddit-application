"use client";
import { use, useState } from "react";
import { api } from "@/lib/api";
import Link from "next/link";
import { useRequireSession } from "@/lib/auth";
import { useApi } from "@/lib/useApi";
import type { FeedbackItem } from "@/lib/types";
import { ago, exact, fmt, label } from "@/lib/format";
import { PostMedia } from "@/components/PostMedia";
import { SentimentBadge } from "@/components/Sentiment";
import { SourceLinks } from "@/components/FeedbackCard";

type Comment = FeedbackItem & { provider_comment_id: string; parent_provider_id: string; depth: number };

function Analysis({ item }: { item: FeedbackItem }) {
  if (item.analysis_status !== "completed") return <span className="badge">{label(item.analysis_status)}</span>;
  return (
    <div className="row" style={{ gap: 6 }}>
      <SentimentBadge sentiment={item.is_relevant ? item.sentiment : "not relevant"} confidence={item.confidence} />
      {item.categories.map((c) => <span className="chip" key={c.name}>{label(c.name)} · {c.sentiment}</span>)}
    </div>
  );
}

function Thread({ comments, parentId, companyId, aiOn }: { comments: Comment[]; parentId: string; companyId: number; aiOn: boolean }) {
  const children = comments.filter((c) => c.parent_provider_id === parentId);
  if (!children.length) return null;
  return (
    <>
      {children.map((c) => (
        <div className="comment" key={c.analysis_id}>
          <div className="feed-meta">
            <span className="tnum">▲ {fmt(c.score)}</span><span title={exact(c.posted_at)}>{ago(c.posted_at)}</span>
            {c.item_permalink && c.item_permalink !== c.permalink && <a href={c.item_permalink} target="_blank" rel="noopener noreferrer">link ↗</a>}
            {aiOn && <Analysis item={c} />}
          </div>
          <div className="feed-body">{c.content_status === "deleted" ? <i className="muted">[deleted]</i> : c.body}</div>
          {aiOn && c.summary && c.is_relevant && <div className="summary">AI: {c.summary}</div>}
          <Thread comments={comments} parentId={c.provider_comment_id} companyId={companyId} aiOn={aiOn} />
        </div>
      ))}
    </>
  );
}

interface ServerInfo { ai: { enabled: boolean } }

export default function PostPage({ params }: { params: Promise<{ companyId: string; postId: string }> }) {
  const p = use(params);
  const companyId = Number(p.companyId);
  const session = useRequireSession();
  const [refreshing, setRefreshing] = useState<string | null>(null);
  const { data, error, reload } = useApi<{ post: FeedbackItem & { comments_fetched_at: string | null }; comments: Comment[] }>(
    session ? `/companies/${companyId}/posts/${p.postId}` : null);
  const info = useApi<ServerInfo>(session ? "/provider" : null);
  const aiOn = info.data?.ai.enabled ?? false;

  if (!session) return null;
  if (error) return <main className="container"><div className="error">{error}</div></main>;
  if (!data) return <main className="container muted">Loading…</main>;
  const { post, comments } = data;
  const ids = new Set(comments.map((c) => c.provider_comment_id));
  // Top-level = parent is the post or a parent we did not fetch.
  const rootParents = [...new Set(comments.filter((c) => !ids.has(c.parent_provider_id)).map((c) => c.parent_provider_id))];
  const relevant = comments.filter((c) => c.is_relevant);
  const counts = (s: string) => relevant.filter((c) => c.sentiment === s).length;

  return (
    <main className="container stack">
      <Link href={`/companies/${companyId}`} className="sub">← Back to dashboard</Link>
      <article className="card stack">
        <div className="feed-meta">
          <span>r/{post.subreddit}</span><span className="tnum">▲ {fmt(post.score)}</span>
          {post.upvote_ratio != null && <span>{Math.round(post.upvote_ratio * 100)}% upvoted</span>}
          <span>💬 {fmt(post.comment_count)}</span><span title={`Posted ${exact(post.posted_at)}`}>posted {ago(post.posted_at)}</span>
          <SourceLinks item={post} companyId={companyId} showThread={false} />
          <button className="btn btn-ghost" style={{ padding: "2px 10px" }} disabled={refreshing === "busy"} onClick={async () => {
            setRefreshing("busy");
            try {
              await api(`/companies/${companyId}/posts/${p.postId}/refresh`, { method: "POST" });
              setRefreshing("Refreshing from Reddit…");
              setTimeout(() => { void reload(); setRefreshing(null); }, 12000);
            } catch (e) { setRefreshing((e as Error).message); }
          }}>Refresh from Reddit</button>
          {refreshing && refreshing !== "busy" && <span className="muted">{refreshing}</span>}
        </div>
        <h1>{post.title}</h1>
        {post.body && <div className="feed-body">{post.body}</div>}
        <PostMedia media={post.media} href={post.permalink} />
        {aiOn && <Analysis item={post} />}
        {aiOn && post.summary && <div className="summary">AI summary: {post.summary}</div>}
      </article>

      <section className="card">
        <div className="card-head">
          <h2>Comments ({comments.length})</h2>
          <span className="muted">{!aiOn ? `${comments.filter((c) => c.content_status === "available").length} visible · sorted oldest first` : <>
            {relevant.length} about the company: {counts("positive")} positive · {counts("negative")} negative · {counts("mixed")} mixed · {counts("neutral")} neutral</>}
          </span>
        </div>
        {!post.comments_fetched_at && (post.comment_count ?? 0) > 0 && <div className="notice">Comments are being fetched in the background — check back shortly.</div>}
        {rootParents.map((pid) => <Thread key={pid} comments={comments} parentId={pid} companyId={companyId} aiOn={aiOn} />)}
      </section>
    </main>
  );
}
