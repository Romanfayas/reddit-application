import { db } from "@rci/database";
import { compactTerm, mentionsAny } from "@rci/shared";
import { ProviderError, type ProviderAd, type RedditProvider } from "@rci/reddit-provider";

/** Hard cap on provider calls per press of "Search for ads" ($0.0015 each). */
export const MAX_AD_CALLS = 8;
const MAX_PAGES_PER_QUERY = 3;

export interface AdQuery { label: string; q?: string; domain?: string }
export interface AdPlan {
  queries: AdQuery[];
  /** Names that must appear in an ad (title, advertiser, domain) for it to count as "mentioning" the company. */
  mentionTerms: string[];
  host: string | null;
  companyKey: string;
  brandKey: string;
}

export interface CompanyForAds { company_name: string; brand_aliases: unknown; website: string | null }

const TLD_TAIL = /\.(ai|com|io|app|co|net|org|dev|xyz|so|tv|gg)$/i;
export const hostOf = (website: string | null | undefined): string | null => {
  if (!website?.trim()) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(website.trim()) ? website.trim() : `https://${website.trim()}`);
    return u.hostname.replace(/^www\./i, "").toLowerCase() || null;
  } catch { return null; }
};

/** What gets searched: the name, its name without ".ai"/".com", aliases, and the company's own domain. */
export function adSearchPlan(c: CompanyForAds): AdPlan {
  const aliases = (Array.isArray(c.brand_aliases) ? c.brand_aliases : []).filter((a): a is string => typeof a === "string" && !!a.trim());
  const brand = c.company_name.replace(TLD_TAIL, "").trim();
  const host = hostOf(c.website) ?? (TLD_TAIL.test(c.company_name.trim()) && !/\s/.test(c.company_name.trim()) ? c.company_name.trim().toLowerCase() : null);
  const names = [c.company_name, ...(brand.length >= 3 && brand !== c.company_name ? [brand] : []), ...aliases.slice(0, 3)];
  const seen = new Set<string>();
  const queries: AdQuery[] = [];
  for (const n of names) {
    const k = n.trim().toLowerCase();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    queries.push({ label: `name “${n.trim()}”`, q: n.trim() });
  }
  if (host) queries.push({ label: `website ${host}`, domain: host });
  return {
    queries: queries.slice(0, MAX_AD_CALLS),
    mentionTerms: [c.company_name, ...aliases],
    host,
    companyKey: compactTerm(c.company_name),
    brandKey: compactTerm(brand),
  };
}

/** Run by the company itself: lands on its website, or the advertiser account is named after it. */
export function isOwnAd(ad: ProviderAd, plan: AdPlan): boolean {
  if (plan.host && ad.domain && (ad.domain === plan.host || ad.domain.endsWith(`.${plan.host}`))) return true;
  const adv = compactTerm(ad.advertiser ?? "");
  if (!adv) return false;
  if (adv === plan.companyKey || (plan.brandKey.length >= 4 && adv === plan.brandKey)) return true;
  return plan.companyKey.length >= 5 && adv.includes(plan.companyKey);
}

/** Fuzzy provider search also returns unrelated ads ("venice" the city): keep own ads and those naming the company. */
export function keepAd(ad: ProviderAd, plan: AdPlan): boolean {
  return isOwnAd(ad, plan) || mentionsAny(`${ad.title}\n${ad.advertiser ?? ""}\n${ad.domain ?? ""}\n${ad.outboundUrl ?? ""}`, plan.mentionTerms);
}

export interface AdSearchResult {
  calls: number; found: number; kept: number; newAds: number; own: number; queries: string[]; error: string | null;
}

export async function searchCompanyAds(provider: RedditProvider, workspaceId: number, companyId: number): Promise<AdSearchResult> {
  if (!provider.searchAds) throw new Error(`Provider ${provider.name} has no ads search`);
  const { rows: [company] } = await db().query(
    "SELECT company_name, brand_aliases, website FROM monitored_companies WHERE id = $1 AND workspace_id = $2", [companyId, workspaceId]);
  if (!company) throw new Error("company not found");
  const plan = adSearchPlan(company);
  const result: AdSearchResult = { calls: 0, found: 0, kept: 0, newAds: 0, own: 0, queries: plan.queries.map((q) => q.label), error: null };
  const keptById = new Map<string, { ad: ProviderAd; labels: Set<string> }>();

  outer: for (const query of plan.queries) {
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES_PER_QUERY && result.calls < MAX_AD_CALLS; page++) {
      const started = Date.now();
      let res;
      try {
        res = await provider.searchAds({ query: query.q, domain: query.domain, cursor, limit: 100 });
      } catch (err) {
        result.calls++;
        const e = err instanceof ProviderError ? err : null;
        await logCall(provider.name, workspaceId, null, e?.code ?? "unknown", Date.now() - started);
        result.error = e?.message ?? (err instanceof Error ? err.message : String(err));
        if (e && (e.code === "quota_exhausted" || e.code === "auth_failed")) break outer; // nothing else will work either
        continue outer;
      }
      result.calls++;
      await logCall(provider.name, workspaceId, res.meta.statusCode ?? 200, null, res.meta.durationMs);
      result.found += res.ads.length;
      for (const ad of res.ads) {
        if (!keepAd(ad, plan)) continue;
        const entry = keptById.get(ad.providerAdId) ?? { ad, labels: new Set<string>() };
        entry.labels.add(query.label);
        keptById.set(ad.providerAdId, entry);
      }
      cursor = res.nextCursor;
      if (!cursor) break;
    }
  }

  const saved = await saveCompanyAds(workspaceId, companyId, plan, [...keptById.values()]);
  result.kept = saved.kept; result.own = saved.own; result.newAds = saved.newAds;

  await db().query(
    `INSERT INTO company_ad_searches (workspace_id, company_id, calls, found, kept, new_count, queries, error) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [workspaceId, companyId, result.calls, result.found, result.kept, result.newAds, result.queries, result.error]);
  return result;
}

async function logCall(provider: string, workspaceId: number, status: number | null, errorCode: string | null, durationMs: number) {
  await db().query(
    `INSERT INTO provider_request_logs (provider_name, operation, status_code, duration_ms, error_code, workspace_id) VALUES ($1,'ads_search',$2,$3,$4,$5)`,
    [provider, status, durationMs, errorCode, workspaceId]).catch(() => undefined);
}

/** Insert/refresh ads for a company; `own` is decided per ad from the company's domain / account name. */
export async function saveCompanyAds(
  workspaceId: number, companyId: number, plan: AdPlan, entries: { ad: ProviderAd; labels: Set<string> }[],
): Promise<{ kept: number; own: number; newAds: number }> {
  const out = { kept: 0, own: 0, newAds: 0 };
  for (const { ad, labels } of entries) {
    const own = isOwnAd(ad, plan);
    const { rows: [row] } = await db().query(
      `INSERT INTO company_ads (workspace_id, company_id, provider_ad_id, campaign_id, advertiser, advertiser_id, ad_type, title, outbound_url, domain,
         call_to_action, post_type, language, placement, media_url, thumbnail_url, permalink, subreddits, ad_created_at, first_seen_at, last_seen_at,
         sightings, is_own, matched_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)
       ON CONFLICT (workspace_id, company_id, provider_ad_id) DO UPDATE SET
         title = EXCLUDED.title, outbound_url = COALESCE(EXCLUDED.outbound_url, company_ads.outbound_url),
         call_to_action = COALESCE(EXCLUDED.call_to_action, company_ads.call_to_action),
         media_url = COALESCE(EXCLUDED.media_url, company_ads.media_url), thumbnail_url = COALESCE(EXCLUDED.thumbnail_url, company_ads.thumbnail_url),
         subreddits = (SELECT COALESCE(array_agg(DISTINCT s), '{}') FROM unnest(company_ads.subreddits || EXCLUDED.subreddits) s),
         first_seen_at = LEAST(company_ads.first_seen_at, EXCLUDED.first_seen_at), last_seen_at = GREATEST(company_ads.last_seen_at, EXCLUDED.last_seen_at),
         sightings = GREATEST(company_ads.sightings, EXCLUDED.sightings), is_own = EXCLUDED.is_own,
         matched_by = (SELECT COALESCE(array_agg(DISTINCT m), '{}') FROM unnest(company_ads.matched_by || EXCLUDED.matched_by) m), fetched_at = now()
       RETURNING (xmax = 0) AS inserted`,
      [workspaceId, companyId, ad.providerAdId, ad.campaignId, ad.advertiser, ad.advertiserId, ad.adType, ad.title, ad.outboundUrl, ad.domain,
        ad.callToAction, ad.postType, ad.language, ad.placement, ad.mediaUrl, ad.thumbnailUrl, ad.permalink, ad.subreddits, ad.createdAt, ad.firstSeenAt,
        ad.lastSeenAt, ad.sightings, own, [...labels]],
    );
    out.kept++;
    if (own) out.own++;
    if (row?.inserted) out.newAds++;
  }
  return out;
}

export interface KeywordAdResult {
  query: string; calls: number; total: number; others: ProviderAd[]; ownFound: number; nextCursor: string | null;
  /** Set when the company had never been searched, so its own ads were fetched first. */
  companySearch: AdSearchResult | null;
}

/**
 * Ads running with a keyword. The company's own ads are separated from everyone else's (and saved with the company's other ads);
 * if the company has never been searched, its own ads are fetched first so they can be shown on top.
 */
export async function searchKeywordAds(
  provider: RedditProvider, workspaceId: number, companyId: number, input: { query: string; cursor?: string | null },
): Promise<KeywordAdResult> {
  if (!provider.searchAds) throw new Error(`Provider ${provider.name} has no ads search`);
  const { rows: [company] } = await db().query(
    "SELECT company_name, brand_aliases, website FROM monitored_companies WHERE id = $1 AND workspace_id = $2", [companyId, workspaceId]);
  if (!company) throw new Error("company not found");
  const plan = adSearchPlan(company);
  let companySearch: AdSearchResult | null = null;
  if (!input.cursor) {
    const { rows: [prior] } = await db().query("SELECT 1 FROM company_ad_searches WHERE workspace_id = $1 AND company_id = $2 LIMIT 1", [workspaceId, companyId]);
    if (!prior) companySearch = await searchCompanyAds(provider, workspaceId, companyId);
  }
  const started = Date.now();
  let res;
  try {
    res = await provider.searchAds({ query: input.query, cursor: input.cursor ?? null, limit: 100 });
  } catch (err) {
    await logCall(provider.name, workspaceId, null, err instanceof ProviderError ? err.code : "unknown", Date.now() - started);
    throw err;
  }
  await logCall(provider.name, workspaceId, res.meta.statusCode ?? 200, null, res.meta.durationMs);
  const own = res.ads.filter((a) => isOwnAd(a, plan));
  if (own.length) await saveCompanyAds(workspaceId, companyId, plan, own.map((ad) => ({ ad, labels: new Set([`keyword “${input.query}”`]) })));
  return {
    query: input.query, calls: 1 + (companySearch?.calls ?? 0), total: res.ads.length,
    others: res.ads.filter((a) => !own.includes(a)), ownFound: own.length, nextCursor: res.nextCursor, companySearch,
  };
}
