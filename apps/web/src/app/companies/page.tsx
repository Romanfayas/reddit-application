"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/api";
import { useRequireSession } from "@/lib/auth";
import { useApi } from "@/lib/useApi";
import type { Company } from "@/lib/types";
import { ago, compact, fmt, signed } from "@/lib/format";

const SUGGESTIONS = ["Notion", "Spotify", "Tesla", "Airbnb", "Duolingo", "Robinhood", "Figma", "Shopify", "Zoom", "Uber", "Canva", "Slack"];
const splitList = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

export default function CompaniesPage() {
  const session = useRequireSession();
  const router = useRouter();
  const wsId = session?.workspace.id;
  const { data, error, reload } = useApi<{ data: Company[] }>(wsId ? `/workspaces/${wsId}/companies` : null);
  const info = useApi<{ ai: { enabled: boolean } }>(wsId ? "/provider" : null);
  const aiOn = info.data?.ai.enabled ?? true;

  const [name, setName] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [keywords, setKeywords] = useState("");
  const [subreddits, setSubreddits] = useState("");
  const [follow, setFollow] = useState("");
  const [aliases, setAliases] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!wsId || !name.trim()) return;
    setBusy(true);
    setFormError(null);
    try {
      const c = await api<Company>(`/workspaces/${wsId}/companies`, {
        method: "POST",
        body: {
          companyName: name.trim(),
          keywords: splitList(keywords),
          subreddits: splitList(subreddits),
          followSubreddits: splitList(follow),
          aliases: splitList(aliases),
          description: description.trim() || undefined,
          startCollection: true,
        },
      });
      router.push(`/companies/${c.id}`);
    } catch (err) {
      setFormError(err instanceof ApiError && err.details?.length ? err.details.map((d) => `${d.path}: ${d.message}`).join("; ") : (err as Error).message);
      setBusy(false);
    }
  }

  function randomCompany() {
    const taken = new Set((data?.data ?? []).map((c) => c.company_name.toLowerCase()));
    const pool = SUGGESTIONS.filter((s) => !taken.has(s.toLowerCase()));
    setName(pool[Math.floor(Math.random() * pool.length)] ?? SUGGESTIONS[0]!);
  }

  if (!session) return null;
  return (
    <main className="container stack">
      <div>
        <h1>Companies</h1>
        <div className="sub">Track what Reddit says about any company: posts, comments, scores, and per-item sentiment.</div>
      </div>

      <form className="card stack" onSubmit={create}>
        <h2>Track a company</h2>
        <div className="row">
          <input style={{ flex: "1 1 240px" }} placeholder="Company name (e.g. Notion) or a subreddit to follow (e.g. r/guardianlink)" value={name} onChange={(e) => setName(e.target.value)} aria-label="Company name" />
          <button type="button" className="btn btn-ghost" onClick={randomCompany}>Random company</button>
          <button className="btn" disabled={busy || !name.trim()}>{busy ? "Starting…" : "Search & track"}</button>
        </div>
        <div className="row" style={{ gap: 6 }}>
          {SUGGESTIONS.slice(0, 8).map((s) => (
            <button type="button" key={s} className="chip" style={{ background: "none", cursor: "pointer" }} onClick={() => setName(s)}>{s}</button>
          ))}
          <button type="button" className="chip" style={{ background: "none", cursor: "pointer" }} onClick={() => setAdvanced(!advanced)}>
            {advanced ? "Hide options" : "More options…"}
          </button>
        </div>
        {advanced && (
          <div className="grid grid-2">
            <label>Keywords (comma-separated; defaults to the company name)
              <input placeholder="Notion, notion pricing, notion support" value={keywords} onChange={(e) => setKeywords(e.target.value)} /></label>
            <label>Subreddits to follow completely — every post (comma-separated)
              <input placeholder="guardianlink, notion" value={follow} onChange={(e) => setFollow(e.target.value)} /></label>
            <label>Subreddits to search for the keywords (comma-separated)
              <input placeholder="productivity, SaaS, notion" value={subreddits} onChange={(e) => setSubreddits(e.target.value)} /></label>
            <label>Brand aliases / spellings
              <input placeholder="notion.so, Notion HQ" value={aliases} onChange={(e) => setAliases(e.target.value)} /></label>
            <label>What the company does (helps the AI ignore same-named things)
              <input placeholder="e.g. NFT legitimacy and creator-protection platform" value={description} onChange={(e) => setDescription(e.target.value)} /></label>
          </div>
        )}
        {formError && <div className="error">{formError}</div>}
      </form>

      {error && <div className="error">{error}</div>}
      {data && data.data.length === 0 && <div className="notice">No companies yet. Add one above to start collecting Reddit feedback.</div>}

      <div className="grid grid-cards">
        {data?.data.map((c) => (
          <Link key={c.id} href={`/companies/${c.id}`} className="card company-card">
            <div className="row spread">
              <h2>{c.company_name}</h2>
              <span className="chip">{c.status}</span>
            </div>
            <div className="grid grid-2" style={{ gap: 8 }}>
              {aiOn ? <>
                <div><div className="muted">Relevant posts</div><div className="tnum" style={{ fontSize: 18, fontWeight: 600 }}>{fmt(c.relevant_posts)}</div></div>
                <div><div className="muted">Relevant comments</div><div className="tnum" style={{ fontSize: 18, fontWeight: 600 }}>{fmt(c.relevant_comments)}</div></div>
                <div><div className="muted">Net sentiment</div><div className="tnum" style={{ fontSize: 18, fontWeight: 600 }}>{signed(c.net_sentiment)}</div></div>
                <div><div className="muted">Pending analysis</div><div className="tnum" style={{ fontSize: 18, fontWeight: 600 }}>{fmt(c.pending)}</div></div>
              </> : <>
                <div><div className="muted">Posts</div><div className="tnum" style={{ fontSize: 18, fontWeight: 600 }}>{fmt(c.collected_posts)}</div></div>
                <div><div className="muted">Comments</div><div className="tnum" style={{ fontSize: 18, fontWeight: 600 }}>{fmt(c.collected_comments)}</div></div>
                <div><div className="muted">Post upvotes</div><div className="tnum" style={{ fontSize: 18, fontWeight: 600 }}>{compact(c.collected_post_score)}</div></div>
                <div><div className="muted">Subreddits</div><div className="tnum" style={{ fontSize: 18, fontWeight: 600 }}>{fmt(c.subreddit_count)} tracked</div></div>
              </>}
            </div>
            <div className="muted">{c.keyword_count} keywords · {c.subreddit_count} subreddits · collected {ago(c.last_collected_at)} · all time</div>
          </Link>
        ))}
      </div>
      {data && aiOn && data.data.some((c) => (c.pending ?? 0) > 0) && (
        <button className="btn btn-ghost" style={{ alignSelf: "flex-start" }} onClick={() => void reload()}>Refresh</button>
      )}
    </main>
  );
}
