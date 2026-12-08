"use client";
import { useState } from "react";
import { api } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import type { CollectionStatus } from "@/lib/types";
import { ago, fmt, label } from "@/lib/format";

interface Keyword { id: number; keyword: string; search_scope: string; is_active: boolean }
interface Subreddit { id: number; subreddit_name: string; mode: "search" | "all_posts"; is_active: boolean }
interface Job { id: number; job_type: string; status: string; keyword: string | null; subreddit_name: string | null; discovered_count: number; new_count: number; error_code: string | null; created_at: string; completed_at: string | null }

function AboutCompany({ companyId, canEdit }: { companyId: number; canEdit: boolean }) {
  const company = useApi<{ description: string | null; industry: string | null; website: string | null; aliases: string[] }>(`/companies/${companyId}`);
  const [draft, setDraft] = useState<{ description: string; industry: string; aliases: string } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const c = company.data;
  if (!c) return null;
  const d = draft ?? { description: c.description ?? "", industry: c.industry ?? "", aliases: (c.aliases ?? []).join(", ") };
  async function save(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api(`/companies/${companyId}`, { method: "PATCH", body: {
        description: d.description.trim() || undefined, industry: d.industry.trim() || undefined,
        aliases: d.aliases.split(",").map((x) => x.trim()).filter(Boolean),
      } });
      setMsg("Saved — applies to newly analysed items.");
      setDraft(null);
      await company.reload();
    } catch (err) { setMsg((err as Error).message); }
  }
  return (
    <form className="card stack" onSubmit={save}>
      <div className="card-head"><h2>About the company</h2><span className="muted">used by the AI to ignore same-named products, people or things</span></div>
      <div className="grid grid-2">
        <label>Description<input disabled={!canEdit} value={d.description} placeholder="e.g. NFT legitimacy and creator-protection platform" onChange={(e) => setDraft({ ...d, description: e.target.value })} /></label>
        <label>Industry<input disabled={!canEdit} value={d.industry} placeholder="e.g. Web3 / NFTs" onChange={(e) => setDraft({ ...d, industry: e.target.value })} /></label>
        <label>Aliases (comma-separated)<input disabled={!canEdit} value={d.aliases} onChange={(e) => setDraft({ ...d, aliases: e.target.value })} /></label>
      </div>
      {canEdit && <div className="row"><button className="btn" disabled={!draft}>Save</button>{msg && <span className="muted">{msg}</span>}</div>}
    </form>
  );
}

export function CollectionTab({ companyId, status, tick, canEdit }: { companyId: number; status: CollectionStatus | null; tick: number; canEdit: boolean }) {
  const keywords = useApi<{ data: Keyword[] }>(`/companies/${companyId}/keywords`);
  const subs = useApi<{ data: Subreddit[] }>(`/companies/${companyId}/subreddits`);
  const jobs = useApi<{ data: Job[] }>(`/companies/${companyId}/collection/jobs`, [tick]);
  const [kw, setKw] = useState("");
  const [sub, setSub] = useState("");
  const [subMode, setSubMode] = useState<"all_posts" | "search">("all_posts");
  const [error, setError] = useState<string | null>(null);

  async function run(fn: () => Promise<unknown>, reload: () => Promise<void>) {
    try { await fn(); setError(null); await reload(); } catch (e) { setError((e as Error).message); }
  }

  return (
    <div className="stack">
      {status && (
        <div className="grid grid-4">
          <div className="card stat"><div className="label">Provider</div><div className="value" style={{ fontSize: 18 }}>{status.provider.name}</div>
            <div className="hint">history: {status.provider.capabilities.maxHistoryDays ?? "unconfirmed"} days</div></div>
          <div className="card stat"><div className="label">Last successful run</div><div className="value" style={{ fontSize: 18 }}>{ago(status.lastSuccessfulRunAt)}</div></div>
          <div className="card stat"><div className="label">Threads waiting for comments</div><div className="value" style={{ fontSize: 18 }}>{fmt(status.threadsPending)}</div>
            <div className="hint">rate-limited fetch queue</div></div>
          <div className="card stat"><div className="label">Analyses</div><div className="value" style={{ fontSize: 18 }}>{fmt(status.analyses.completed ?? 0)} done</div>
            <div className="hint">{fmt((status.analyses.pending ?? 0) + (status.analyses.processing ?? 0))} pending · {fmt(status.analyses.failed ?? 0)} failed · {fmt(status.analyses.skipped ?? 0)} skipped</div></div>
        </div>
      )}
      <AboutCompany companyId={companyId} canEdit={canEdit} />
      {status?.lastError && <div className="error">Last error ({ago(status.lastError.created_at)}): {status.lastError.error_code} — {status.lastError.error_message}</div>}
      {error && <div className="error">{error}</div>}

      <div className="grid grid-2">
        <div className="card">
          <div className="card-head"><h2>Keywords</h2><span className="muted">searched globally + in subreddits</span></div>
          {keywords.data?.data.map((k) => (
            <div className="row spread" key={k.id} style={{ padding: "4px 0", opacity: k.is_active ? 1 : 0.5 }}>
              <span>{k.keyword} <span className="muted">· {k.search_scope}{k.is_active ? "" : " · disabled"}</span></span>
              {canEdit && k.is_active && <button className="btn btn-ghost" onClick={() => run(() => api(`/keywords/${k.id}`, { method: "DELETE" }), keywords.reload)}>Disable</button>}
            </div>
          ))}
          {canEdit && (
            <form className="row" style={{ marginTop: 8 }} onSubmit={(e) => { e.preventDefault(); if (kw.trim()) void run(() => api(`/companies/${companyId}/keywords`, { method: "POST", body: { keyword: kw } }), keywords.reload).then(() => setKw("")); }}>
              <input placeholder="Add keyword, e.g. brand pricing" value={kw} onChange={(e) => setKw(e.target.value)} style={{ flex: 1 }} />
              <button className="btn btn-ghost">Add</button>
            </form>
          )}
        </div>
        <div className="card">
          <div className="card-head"><h2>Subreddits</h2><span className="muted">follow = every post · search = keyword matches only</span></div>
          {subs.data?.data.length === 0 && <div className="muted">None — only global search is running.</div>}
          {subs.data?.data.map((s) => (
            <div className="row spread" key={s.id} style={{ padding: "4px 0", opacity: s.is_active ? 1 : 0.5 }}>
              <span>r/{s.subreddit_name} <span className="chip">{s.mode === "all_posts" ? "follow: all posts" : "keyword search"}</span>{s.is_active ? "" : <span className="muted"> · disabled</span>}</span>
              {canEdit && s.is_active && (
                <span className="row" style={{ gap: 6 }}>
                  <button className="btn btn-ghost" onClick={() => run(() => api(`/subreddits/${s.id}`, { method: "PATCH", body: { mode: s.mode === "all_posts" ? "search" : "all_posts" } }), subs.reload)}>
                    {s.mode === "all_posts" ? "Switch to search" : "Follow all posts"}
                  </button>
                  <button className="btn btn-ghost" onClick={() => run(() => api(`/subreddits/${s.id}`, { method: "DELETE" }), subs.reload)}>Disable</button>
                </span>
              )}
            </div>
          ))}
          {canEdit && (
            <form className="row" style={{ marginTop: 8 }} onSubmit={(e) => { e.preventDefault(); if (sub.trim()) void run(() => api(`/companies/${companyId}/subreddits`, { method: "POST", body: { subredditName: sub, mode: subMode } }), subs.reload).then(() => setSub("")); }}>
              <input placeholder="Add subreddit, e.g. r/guardianlink" value={sub} onChange={(e) => setSub(e.target.value)} style={{ flex: 1 }} />
              <select value={subMode} onChange={(e) => setSubMode(e.target.value as "all_posts" | "search")} aria-label="Subreddit mode">
                <option value="all_posts">Follow: all posts</option><option value="search">Keyword search</option>
              </select>
              <button className="btn btn-ghost">Add</button>
            </form>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-head"><h2>Collection jobs</h2><span className="muted">latest 100</span></div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Created</th><th>Type</th><th>Keyword</th><th>Subreddit</th><th>Status</th><th className="num">Found</th><th className="num">New</th><th>Error</th></tr></thead>
            <tbody>
              {jobs.data?.data.map((j) => (
                <tr key={j.id}>
                  <td>{ago(j.created_at)}</td><td>{label(j.job_type)}</td><td>{j.keyword ?? "—"}</td>
                  <td>{j.subreddit_name ? `r/${j.subreddit_name}` : "global"}</td><td>{j.status}</td>
                  <td className="num">{fmt(j.discovered_count)}</td><td className="num">{fmt(j.new_count)}</td><td className="muted">{j.error_code ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
