"use client";
import { useState } from "react";
import { api, qs } from "@/lib/api";
import { useApi } from "@/lib/useApi";
import { ago, exact, fmt } from "@/lib/format";
import { CollectingLoader } from "../Loader";

interface Ad {
  id?: number; provider_ad_id: string; advertiser: string | null; title: string; outbound_url: string | null; domain: string | null;
  call_to_action: string | null; post_type: string | null; placement: string | null; media_url: string | null; thumbnail_url: string | null;
  permalink: string | null; subreddits: string[]; first_seen_at: string | null; last_seen_at: string | null; sightings: number; is_own: boolean;
}
interface AdsResponse {
  data: Ad[];
  summary: { total: number; own: number; first_seen: string | null; last_seen: string | null; advertisers: number };
  search: {
    supported: boolean; provider: string; queries: string[]; maxCalls: number; estimatedCost: number;
    last: { searched_at: string; calls: number; found: number; kept: number; new_count: number; error: string | null } | null;
  };
}
interface SearchResult { calls: number; found: number; kept: number; newAds: number; own: number; error: string | null }
interface KeywordResult { query: string; calls: number; total: number; ownFound: number; nextCursor: string | null; companySearch: SearchResult | null; others: Ad[] }

const redditUrl = (p: string | null) => (p ? (p.startsWith("http") ? p : `https://www.reddit.com${p}`) : null);
const matches = (ad: Ad, kw: string) => `${ad.title} ${ad.advertiser ?? ""}`.toLowerCase().includes(kw.toLowerCase());

function AdCard({ ad, keyword }: { ad: Ad; keyword?: string }) {
  const img = ad.media_url ?? ad.thumbnail_url;
  const link = redditUrl(ad.permalink);
  return (
    <article className="card ad-card">
      {img && (
        // eslint-disable-next-line @next/next/no-img-element
        <img className="ad-thumb" src={img} alt="" loading="lazy" referrerPolicy="no-referrer"
          onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }} />
      )}
      <div className="ad-body">
        <div className="feed-meta">
          {ad.is_own
            ? <span className="chip chip-important" title="Runs on the company's own website or account">Company's own ad</span>
            : <span className="chip" title="Another advertiser">Other advertiser</span>}
          {keyword && matches(ad, keyword) && <span className="chip" title={`The title or advertiser name contains “${keyword}”`}>Matches “{keyword}”</span>}
          {ad.advertiser && <span className="chip">u/{ad.advertiser}</span>}
          {ad.call_to_action && <span className="chip">Button: {ad.call_to_action}</span>}
          {ad.post_type && <span className="chip">{ad.post_type}</span>}
        </div>
        <div className="feed-title">{ad.title}</div>
        <div className="muted">
          {ad.domain && ad.outbound_url
            ? <>Links to <a href={ad.outbound_url} target="_blank" rel="noopener noreferrer nofollow">{ad.domain} ↗</a></>
            : ad.domain ? <>Links to {ad.domain}</> : null}
        </div>
        <div className="row" style={{ gap: 6 }}>
          {ad.subreddits.length > 0 && <span className="muted">Seen in:</span>}
          {ad.subreddits.slice(0, 8).map((r) => <span className="chip" key={r}>r/{r}</span>)}
        </div>
        <div className="row spread muted" style={{ fontSize: 13 }}>
          <span title={ad.first_seen_at ? exact(ad.first_seen_at) : undefined}>
            First seen {ad.first_seen_at ? ago(ad.first_seen_at) : "—"} · last seen {ad.last_seen_at ? ago(ad.last_seen_at) : "—"} · seen {fmt(ad.sightings)} time{ad.sightings === 1 ? "" : "s"}
          </span>
          {link && <a href={link} target="_blank" rel="noopener noreferrer">Open on Reddit ↗</a>}
        </div>
      </div>
    </article>
  );
}

/** Promoted posts (ads) Reddit showed for this company, plus a keyword search: the company's ads first, then everyone else's. */
export function AdsTab({ companyId, companyName, canEdit }: { companyId: number; companyName: string; canEdit: boolean }) {
  const [filter, setFilter] = useState<"all" | "own" | "other">("all");
  const [sort, setSort] = useState<"recent" | "first" | "sightings">("recent");
  const [searching, setSearching] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  // Keyword search state: `keyword` is the committed search; `others` are the other advertisers' ads, appended page by page.
  const [input, setInput] = useState("");
  const [keyword, setKeyword] = useState("");
  const [kwBusy, setKwBusy] = useState<false | "first" | "more">(false);
  const [kwError, setKwError] = useState<string | null>(null);
  const [others, setOthers] = useState<Ad[]>([]);
  const [kwCursor, setKwCursor] = useState<string | null>(null);
  const [kwCalls, setKwCalls] = useState(0);
  const [kwNote, setKwNote] = useState<string | null>(null);

  const { data, error, reload } = useApi<AdsResponse>(`/companies/${companyId}/ads${qs({ filter: keyword ? "own" : filter, sort })}`, [filter, sort, keyword]);

  async function runSearch() {
    setSearching(true); setMessage(null);
    try {
      const r = await api<SearchResult>(`/companies/${companyId}/ads/search`, { method: "POST" });
      setMessage(r.kept
        ? { kind: "ok", text: `Found ${r.kept} ad${r.kept === 1 ? "" : "s"} (${r.newAds} new) using ${r.calls} provider calls.${r.error ? ` Some searches failed: ${r.error}` : ""}` }
        : { kind: "ok", text: `No ads found for ${companyName} (${r.calls} searches). That means none were seen by the provider, not that none are running.${r.error ? ` Some searches failed: ${r.error}` : ""}` });
      await reload();
    } catch (e) {
      setMessage({ kind: "error", text: (e as Error).message });
    } finally {
      setSearching(false);
    }
  }

  async function runKeyword(kw: string, cursor: string | null) {
    setKwBusy(cursor ? "more" : "first"); setKwError(null);
    if (!cursor) { setKeyword(kw); setOthers([]); setKwCursor(null); setKwCalls(0); setKwNote(null); }
    try {
      const r = await api<KeywordResult>(`/companies/${companyId}/ads/keyword`, { method: "POST", body: { q: kw, cursor } });
      setOthers((prev) => {
        const seen = new Set(prev.map((a) => a.provider_ad_id));
        return [...prev, ...r.others.filter((a) => !seen.has(a.provider_ad_id))];
      });
      setKwCursor(r.nextCursor);
      setKwCalls((n) => n + r.calls);
      if (r.companySearch) setKwNote(`${companyName} had not been searched yet, so its own ads were fetched first (${r.companySearch.kept} found).`);
      await reload();
    } catch (e) {
      setKwError((e as Error).message);
    } finally {
      setKwBusy(false);
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const kw = input.trim();
    if (kw.length >= 2 && !kwBusy) void runKeyword(kw, null);
  }
  function clear() { setKeyword(""); setInput(""); setOthers([]); setKwCursor(null); setKwError(null); setKwNote(null); setKwCalls(0); }

  if (error) return <div className="error">{error}</div>;
  if (!data) return <CollectingLoader name={companyName} title="Loading ads…" steps={["Reading saved ads"]} footnote="" />;
  const { summary: s, search } = data;
  const own = keyword ? [...data.data].sort((a, b) => Number(matches(b, keyword)) - Number(matches(a, keyword))) : data.data;

  return (
    <div className="stack">
      <div className="card stack" style={{ gap: 10 }}>
        <div className="row spread">
          <div>
            <h2 style={{ margin: 0 }}>Ads running for {companyName}</h2>
            <div className="muted" style={{ marginTop: 4 }}>
              Promoted posts that Reddit showed, from the Reddit Ads Library index{search.last ? ` · last searched ${ago(search.last.searched_at)}` : " · not searched yet"}.
            </div>
          </div>
          {canEdit && search.supported && (
            <button className="btn" disabled={searching || !!kwBusy} onClick={() => void runSearch()}>
              {searching ? "Searching…" : s.total || search.last ? "Search again" : "Search for ads"}
            </button>
          )}
        </div>
        {search.supported
          ? <div className="muted" style={{ fontSize: 13 }}>
              A company search runs {search.queries.length} lookups ({search.queries.join(", ")}), about ${search.estimatedCost.toFixed(4)} in provider credits.
            </div>
          : <div className="notice">The current Reddit provider ({search.provider}) has no ads search. Set <code>REDDIT_PROVIDER=redditapis</code> in <code>.env</code> and restart.</div>}
        {searching && <CollectingLoader name={companyName} title={`Searching Reddit ads for ${companyName}…`} steps={search.queries.map((q) => `Looking up ${q}`)} footnote="This takes a few seconds." />}
        {message && <div className={message.kind === "error" ? "error" : "notice"} role="status">{message.text}</div>}

        {search.supported && (
          <form onSubmit={submit} className="row" style={{ gap: 8, marginTop: 4 }}>
            <input style={{ flex: "1 1 260px" }} value={input} onChange={(e) => setInput(e.target.value)} disabled={!canEdit || !!kwBusy}
              placeholder="Search ads by keyword, e.g. uncensored (shows the company's ads first, then others)" aria-label="Search ads by keyword" maxLength={200} />
            <button className="btn" disabled={!canEdit || !!kwBusy || input.trim().length < 2}>{kwBusy === "first" ? "Searching…" : "Search ads"}</button>
            {keyword && <button type="button" className="btn btn-ghost" onClick={clear}>Clear</button>}
          </form>
        )}
        {search.supported && <div className="muted" style={{ fontSize: 13 }}>
          Keyword search matches the ad title or advertiser name, up to 100 ads per call (about $0.0015 per call).
        </div>}
      </div>

      {kwBusy === "first" && <CollectingLoader name={companyName} title={`Searching ads for “${input.trim()}”…`}
        steps={[`Loading ${companyName}'s own ads first`, `Finding other ads that run with “${input.trim()}”`]} footnote="This takes a few seconds." />}
      {kwError && <div className="error" role="alert">{kwError}</div>}
      {kwNote && <div className="notice">{kwNote}</div>}

      {/* Normal view: the company's stored ads with their summary and filters. */}
      {!keyword && s.total > 0 && (
        <div className="grid grid-4">
          <div className="card"><div className="muted">Ads found</div><div className="tnum" style={{ fontSize: 28, fontWeight: 700 }}>{fmt(s.total)}</div>
            <div className="muted">{fmt(s.advertisers)} advertiser{s.advertisers === 1 ? "" : "s"}</div></div>
          <div className="card"><div className="muted">Run by the company</div><div className="tnum" style={{ fontSize: 28, fontWeight: 700 }}>{fmt(s.own)}</div>
            <div className="muted">its website or account name</div></div>
          <div className="card"><div className="muted">By others, naming it</div><div className="tnum" style={{ fontSize: 28, fontWeight: 700 }}>{fmt(s.total - s.own)}</div>
            <div className="muted">competitors or affiliates</div></div>
          <div className="card"><div className="muted">First seen</div><div style={{ fontSize: 20, fontWeight: 700 }}>{s.first_seen ? new Date(s.first_seen).toISOString().slice(0, 10) : "—"}</div>
            <div className="muted">last seen {s.last_seen ? ago(s.last_seen) : "—"}</div></div>
        </div>
      )}
      {!keyword && s.total > 0 && (
        <div className="card row spread">
          <div className="seg" role="group" aria-label="Whose ads">
            <button aria-pressed={filter === "all"} onClick={() => setFilter("all")}>All · {fmt(s.total)}</button>
            <button aria-pressed={filter === "own"} onClick={() => setFilter("own")}>Run by the company · {fmt(s.own)}</button>
            <button aria-pressed={filter === "other"} onClick={() => setFilter("other")}>By others · {fmt(s.total - s.own)}</button>
          </div>
          <select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} aria-label="Sort ads">
            <option value="recent">Most recently seen</option><option value="first">Earliest first</option><option value="sightings">Seen most often</option>
          </select>
        </div>
      )}

      {/* Keyword view, section 1: the company's own ads. */}
      {keyword && kwBusy !== "first" && (
        <div className="card-head" style={{ marginBottom: 0 }}>
          <h2 style={{ margin: 0 }}>1 · Ads run by {companyName} <span className="muted">({fmt(own.length)})</span></h2>
          <span className="muted">ads matching “{keyword}” are listed first</span>
        </div>
      )}
      {(!keyword || kwBusy !== "first") && own.map((ad) => <AdCard key={ad.id ?? ad.provider_ad_id} ad={ad} keyword={keyword || undefined} />)}
      {keyword && kwBusy !== "first" && own.length === 0 && (
        <div className="card muted">No ads from {companyName} have been seen by the provider yet. That means “none seen”, not “none running”.</div>
      )}

      {!keyword && s.total === 0 && (
        <div className="card">
          {search.last
            ? <div className="stack" style={{ gap: 6 }}>
                <b>No ads found for {companyName}.</b>
                <div className="muted">The last search ({ago(search.last.searched_at)}) ran {search.last.calls} lookups and none matched. The provider only knows about ads it has seen on Reddit, so this means “none seen”, not “none running”. Try again later; its index grows daily.</div>
              </div>
            : <div className="muted">No search has been run yet. {canEdit && search.supported ? "Press “Search for ads” above." : ""}</div>}
        </div>
      )}
      {!keyword && s.total > 0 && data.data.length === 0 && <div className="card muted">No ads in this view.</div>}

      {/* Keyword view, section 2: other advertisers' ads with the keyword. */}
      {keyword && kwBusy !== "first" && !kwError && (
        <>
          <div className="card-head" style={{ marginBottom: 0 }}>
            <h2 style={{ margin: 0 }}>2 · Other ads running with “{keyword}” <span className="muted">({fmt(others.length)}{kwCursor ? "+" : ""})</span></h2>
            <span className="muted">{kwCalls} provider call{kwCalls === 1 ? "" : "s"} · about ${(kwCalls * 0.0015).toFixed(4)}</span>
          </div>
          {others.map((ad) => <AdCard key={ad.provider_ad_id} ad={ad} keyword={keyword} />)}
          {others.length === 0 && (
            <div className="card muted">No other ads with “{keyword}” in the title or advertiser name were found. The provider only knows ads it has seen, and many advertisers avoid the exact word. Try a related word or a competitor's name.</div>
          )}
          {kwCursor && <div><button className="btn btn-ghost" disabled={kwBusy === "more"} onClick={() => void runKeyword(keyword, kwCursor)}>
            {kwBusy === "more" ? "Loading…" : "Load more ads (≈ $0.0015)"}</button></div>}
        </>
      )}
      {kwBusy === "more" && <div className="muted">Loading more ads…</div>}

      <div className="muted" style={{ fontSize: 13 }}>The index only holds ads the provider has seen, so this is a partial picture. Ad spend, impressions and targeting are not available for normal ads.</div>
    </div>
  );
}
