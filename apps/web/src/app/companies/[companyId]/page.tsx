"use client";
import { use, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api";
import { useRequireSession } from "@/lib/auth";
import { useApi } from "@/lib/useApi";
import type { CollectionStatus, Company } from "@/lib/types";
import { ago, fmt } from "@/lib/format";
import { OverviewTab } from "@/components/company/OverviewTab";
import { DataOverview } from "@/components/company/DataOverview";
import { CollectingLoader } from "@/components/Loader";
import { DEFAULT_FILTERS, FeedbackTab, type FeedbackFilters } from "@/components/company/FeedbackTab";
import { ContributorsTab } from "@/components/company/ContributorsTab";
import { AdsTab } from "@/components/company/AdsTab";
import { MonidTab } from "@/components/company/MonidTab";
import { SubredditsTab } from "@/components/company/SubredditsTab";
import { FeaturesTab } from "@/components/company/FeaturesTab";
import { CollectionTab } from "@/components/company/CollectionTab";

const TABS = ["overview", "features", "feedback", "contributors", "subreddits", "ads", "monid", "collection"] as const;
type Tab = (typeof TABS)[number];
/** Days of history; 0 = all time (Reddit launched in 2005). */
const RANGES = [{ days: 7, label: "7d" }, { days: 30, label: "30d" }, { days: 90, label: "90d" }, { days: 365, label: "1y" }, { days: 0, label: "All" }] as const;
const REDDIT_EPOCH = "2005-06-01T00:00:00.000Z";

export default function CompanyPage({ params }: { params: Promise<{ companyId: string }> }) {
  const companyId = Number(use(params).companyId);
  const session = useRequireSession();
  const [tab, setTabState] = useState<Tab>("overview");
  // The tab lives in the URL (?tab=features) so it survives reloads and can be shared.
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("tab") as Tab | null;
    if (t && (TABS as readonly string[]).includes(t)) setTabState(t);
  }, []);
  const setTab = (t: Tab) => {
    setTabState(t);
    const url = new URL(window.location.href);
    if (t === "overview") url.searchParams.delete("tab"); else url.searchParams.set("tab", t);
    window.history.replaceState(null, "", url);
  };
  const [days, setDays] = useState<number>(0);
  const [tick, setTick] = useState(0);
  const [filters, setFilters] = useState<FeedbackFilters>(DEFAULT_FILTERS);
  const [actionError, setActionError] = useState<string | null>(null);

  const company = useApi<Company>(session ? `/companies/${companyId}` : null, [tick]);
  const status = useApi<CollectionStatus>(session ? `/companies/${companyId}/collection/status` : null, [tick]);

  // `to` is the end of the current UTC day, so the range (and every list keyed on it) stays stable
  // while the page auto-refreshes, yet still includes everything posted today.
  const today = new Date().toISOString().slice(0, 10);
  const range = useMemo(() => {
    const to = new Date(`${today}T23:59:59.999Z`);
    return { from: days ? new Date(to.getTime() - days * 86_400_000).toISOString() : REDDIT_EPOCH, to: to.toISOString() };
  }, [days, today]);

  const s = status.data;
  const busy = !!s && ((!s.everCollected && company.data?.status === "active") || (s.jobsLast24h.queued ?? 0) + (s.jobsLast24h.running ?? 0) + (s.jobsLast24h.retry_wait ?? 0)
    + (s.ai?.enabled ? (s.analyses.pending ?? 0) + (s.analyses.processing ?? 0) : 0) + s.threadsPending + (s.ai?.enabled ? s.featurePending ?? 0 : 0) > 0);

  // Live refresh while collection/analysis is in progress.
  // Always refresh while the page is open (fast when work is in progress). This also keeps the
  // "someone is viewing this company" signal alive so the AI analyses this company first.
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), busy ? 5000 : 15000);
    return () => clearInterval(t);
  }, [busy, tab]);

  async function retryAnalyses() {
    try {
      const r = await api<{ requeued: number }>(`/companies/${companyId}/analysis/retry`, { method: "POST" });
      setActionError(r.requeued ? null : "Nothing to retry.");
      setTick((n) => n + 1);
    } catch (e) {
      setActionError((e as Error).message);
    }
  }

  async function act(action: "start" | "pause") {
    try {
      await api(`/companies/${companyId}/collection/${action}`, { method: "POST" });
      setActionError(null);
      setTick((n) => n + 1);
    } catch (e) {
      setActionError((e as Error).message);
    }
  }

  const aiOn = s?.ai?.enabled ?? true;
  /** A Reddit collection run (search/feed jobs) is queued or running right now. */
  const collectingNow = !!s && (s.jobsLast24h.queued ?? 0) + (s.jobsLast24h.running ?? 0) + (s.jobsLast24h.retry_wait ?? 0) > 0;

  if (!session) return null;
  if (company.error) return <main className="container"><div className="error">{company.error}</div><Link href="/companies">← Companies</Link></main>;
  const c = company.data;
  const canEdit = ["owner", "admin", "analyst"].includes(session.workspace.role);

  return (
    <main className="container stack">
      <div className="row spread">
        <div>
          <Link href="/companies" className="sub">← Companies</Link>
          <h1>{c?.company_name ?? "…"}</h1>
          <div className="sub">
            {c?.status === "active" ? "Monitoring" : c?.status === "paused" ? "Paused" : c?.status} · collected {ago(c?.last_collected_at)}
            {collectingNow ? " · collecting from Reddit…" : busy && aiOn ? " · analysing sentiment…" : ""}
          </div>
        </div>
        <div className="row">
          <div className="seg" role="group" aria-label="Date range">
            {RANGES.map((r) => <button key={r.label} aria-pressed={days === r.days} onClick={() => setDays(r.days)}>{r.label}</button>)}
          </div>
          {canEdit && (c?.status === "active"
            ? <>
                {collectingNow
                  ? <button className="btn btn-ghost" disabled title="A collection run is in progress"><span className="spinner spinner-sm" aria-hidden /> Collecting…</button>
                  : <button className="btn btn-ghost" onClick={() => act("start")} title={`Last collected ${ago(c?.last_collected_at)} — runs automatically every 15 minutes`}>Collect now</button>}
                <button className="btn btn-ghost" onClick={() => act("pause")}>Pause</button>
              </>
            : <button className="btn" onClick={() => act("start")}>Start monitoring</button>)}
        </div>
      </div>
      {actionError && <div className="error">{actionError}</div>}
      {s?.lastError && ["auth_failed", "quota_exhausted", "capability_unavailable", "permission_denied"].includes(s.lastError.error_code) && (
        <div className="error">
          <b>Reddit collection is blocked:</b> {s.lastError.error_message}. Fix the provider settings in <code>.env</code> and restart the services, then press “Collect now”.
        </div>
      )}
      {s?.ai && !s.ai.enabled && s.ai.provider !== "none" && s.ai.problem && (
        <div className="notice">Sentiment analysis is configured ({s.ai.provider}) but not running: {s.ai.problem}. Showing raw Reddit data until then.</div>
      )}
      {aiOn && s?.ai?.batch && <AiProgress s={s} />}
      {aiOn && !s?.ai?.batch && s?.lastAnalysisError && ((s.analyses.failed ?? 0) + (s.analyses.pending ?? 0) > 0) && (
        <div className="error row spread">
          <span><b>AI analysis is failing</b> ({fmt((s.analyses.failed ?? 0) + (s.analyses.pending ?? 0))} items waiting): {s.lastAnalysisError.message}</span>
          {canEdit && <button className="btn btn-ghost" onClick={retryAnalyses}>Retry failed analyses</button>}
        </div>
      )}
      {s?.provider.name === "mock" && (
        <div className="notice">Using the offline <b>mock</b> Reddit provider — results are generated demo data. Configure your RapidAPI host to collect real Reddit content.</div>
      )}

      <div className="tabs" role="tablist">
        {TABS.map((t) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{t[0]!.toUpperCase() + t.slice(1)}</button>)}
      </div>

      {tab === "overview" && !s && <CollectingLoader name={c?.company_name ?? "company"} steps={["Loading dashboard"]} />}
      {tab === "overview" && s && !aiOn && <DataOverview companyId={companyId} companyName={c?.company_name ?? ""} range={range} tick={tick}
        collecting={c?.status === "active" && (!s.everCollected || busy)} canEdit={canEdit}
        interval={days > 0 && days <= 90 ? "day" : days > 0 && days <= 365 ? "week" : "month"}
        onBrowse={(patch) => { setFilters({ ...DEFAULT_FILTERS, relevance: "all", ...patch }); setTab("feedback"); }} />}
      {tab === "overview" && s && aiOn && <OverviewTab companyName={c?.company_name ?? ""}
        collecting={c?.status === "active" && (!s.everCollected || busy)}
        aiLabel={`${s.ai.provider}${s.ai.runner?.model ? ` (${s.ai.runner.model})` : ""}`} companyId={companyId} range={range} tick={tick}
        interval={days > 0 && days <= 90 ? "day" : days > 0 && days <= 365 ? "week" : "month"}
        onOpenFeedback={(sentiment) => { setFilters({ ...DEFAULT_FILTERS, sentiment }); setTab("feedback"); }}
        onBrowseCollected={() => { setFilters({ ...DEFAULT_FILTERS, relevance: "all" }); setTab("feedback"); }} />}
      {tab === "feedback" && <FeedbackTab companyId={companyId} range={range} filters={filters} setFilters={setFilters} aiOn={aiOn}
        tick={tick} companyName={c?.company_name ?? ""}
        collecting={c?.status === "active" && !!s && !s.everCollected}
        analysing={(s?.analyses.pending ?? 0) + (s?.analyses.processing ?? 0)} />}
      {tab === "features" && <FeaturesTab companyId={companyId} companyName={c?.company_name ?? ""} tick={tick} canEdit={canEdit} aiOn={aiOn} />}
      {tab === "contributors" && <ContributorsTab companyId={companyId} companyName={c?.company_name ?? ""} range={range} tick={tick} aiOn={aiOn}
        onOpen={(author) => { setFilters({ ...DEFAULT_FILTERS, relevance: "all", author }); setTab("feedback"); }} />}
      {tab === "subreddits" && <SubredditsTab companyId={companyId} range={range} tick={tick} aiOn={aiOn}
        onOpen={(subreddit) => { setFilters({ ...DEFAULT_FILTERS, subreddit }); setTab("feedback"); }} />}
      {tab === "ads" && <AdsTab companyId={companyId} companyName={c?.company_name ?? ""} canEdit={canEdit} />}
      {tab === "monid" && <MonidTab companyId={companyId} companyName={c?.company_name ?? ""} canEdit={canEdit} />}
      {tab === "collection" && <CollectionTab companyId={companyId} status={s} tick={tick} canEdit={canEdit} />}
    </main>
  );
}

function AiProgress({ s }: { s: CollectionStatus }) {
  const done = s.analyses.completed ?? 0;
  const waiting = (s.analyses.pending ?? 0) + (s.analyses.processing ?? 0);
  const failed = s.analyses.failed ?? 0;
  const total = done + waiting + failed;
  const r = s.ai.runner;
  if (!total || (waiting === 0 && failed === 0 && !s.featurePending)) return null;
  const pct = total ? Math.round((done / total) * 100) : 0;
  const lanes = r?.lanes ?? [];
  const working = lanes.filter((l) => l.state === "running").length;
  const untilSecs = r?.until ? Math.round((new Date(r.until).getTime() - Date.now()) / 1000) : null;
  const state = !r ? "starting…"
    : r.state === "running" || (r.state === "waiting" && (untilSecs ?? 0) <= 5)
      ? `analysing now${working > 1 ? ` · ${working} models in parallel` : ""}`
    : r.state === "waiting" ? (untilSecs !== null && untilSecs < 120
        ? `short pause for the per-minute limit · ${untilSecs}s`
        : `daily free-tier limit reached · resumes at ${new Date(r.until!).toLocaleTimeString()}`)
    : r.state === "error" ? `error: ${r.message ?? "unknown"}`
    : r.state === "disabled" ? `not running: ${r.message ?? ""}` : "idle";
  const perMin = s.aiItemsPerMinute;
  const eta = perMin > 0 && waiting > 0 ? Math.ceil((waiting + s.featurePending) / perMin) : null;
  return (
    <div className="card" role="status">
      <div className="row spread">
        <span><b>Sentiment analysis</b> · {s.ai.provider} · {state}</span>
        <span className="muted tnum">{perMin > 0 ? `~${perMin} items/min` : ""}{eta ? ` · ~${eta < 60 ? `${eta} min` : `${Math.round(eta / 60)} h`} left for this company` : ""}</span>
      </div>
      <div className="progress" aria-hidden><div style={{ width: `${pct}%` }} /></div>
      <Phases s={s} />
      <div className="row spread muted">
        <span>Posts &amp; comments: <b className="tnum">{fmt(done)} / {fmt(total)}</b> analysed ({pct}%){failed ? ` · ${fmt(failed)} failed` : ""}</span>
        <span>Tracked features: {s.featurePending ? <b className="tnum">{fmt(s.featurePending)} mentions waiting (analysed first)</b> : "all analysed ✓"}</span>
      </div>
    </div>
  );
}

/** The two-step order: newest posts first (what you see on load), everything else in the background. */
function Phases({ s }: { s: CollectionStatus }) {
  const p = s.phases;
  if (!p) return null;
  const rest = { done: p.rest.done + p.comments.done, total: p.rest.total + p.comments.total };
  const first = p.priority.total > 0 && p.priority.done >= p.priority.total ? "done" : "running";
  const background = rest.total === 0 ? "none" : rest.done >= rest.total ? "done" : first === "running" ? "queued" : "running";
  const mark = (st: string) => st === "done" ? "✓" : st === "running" ? "●" : st === "queued" ? "○" : "–";
  return (
    <div className="row spread muted" style={{ fontSize: 13 }}>
      <span>{mark(first)} <b>Step 1</b> · newest {p.priorityLimit} posts: <b className="tnum">{fmt(p.priority.done)} / {fmt(p.priority.total)}</b></span>
      <span>{mark(background)} <b>Step 2</b> · older posts &amp; comments (background): <b className="tnum">{fmt(rest.done)} / {fmt(rest.total)}</b></span>
    </div>
  );
}
