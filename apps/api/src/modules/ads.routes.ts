/**
 * Ads (Reddit promoted posts) for a company, from the provider's Ads Library index.
 *  GET  /companies/:id/ads         stored ads + what a search would do
 *  POST /companies/:id/ads/search  run the search (a few provider calls, $0.0015 each) and store the results
 * The index only holds ads the provider has seen, so "no ads" means "none seen", not "none running".
 */
import { Router } from "express";
import { z } from "zod";
import { db } from "@rci/database";
import { adSearchPlan, MAX_AD_CALLS, redis, searchCompanyAds, searchKeywordAds } from "@rci/core";
import { getRedditProvider, ProviderError, type ProviderAd } from "@rci/reddit-provider";
import { AppError, parse } from "../lib/errors.js";
import { requireAuth } from "../middleware/auth.js";
import { companyAccess } from "../middleware/tenant.js";

const listQuery = z.object({
  filter: z.enum(["all", "own", "other"]).default("all"),
  sort: z.enum(["recent", "first", "sightings"]).default("recent"),
});

export const adsRouter = Router();
adsRouter.use(requireAuth);

adsRouter.get("/companies/:companyId/ads", companyAccess(), async (req, res) => {
  const q = parse(listQuery, req.query);
  const { workspaceId, companyId } = req.tenant!;
  const provider = getRedditProvider();
  const where = ["workspace_id = $1", "company_id = $2"];
  if (q.filter === "own") where.push("is_own");
  if (q.filter === "other") where.push("NOT is_own");
  const order = { recent: "last_seen_at DESC NULLS LAST", first: "first_seen_at ASC NULLS LAST", sightings: "sightings DESC, last_seen_at DESC NULLS LAST" }[q.sort];

  const [ads, totals, last, company] = await Promise.all([
    db().query(
      `SELECT id, provider_ad_id, advertiser, title, outbound_url, domain, call_to_action, post_type, placement, media_url, thumbnail_url,
              permalink, subreddits, ad_created_at, first_seen_at, last_seen_at, sightings, is_own, matched_by
       FROM company_ads WHERE ${where.join(" AND ")} ORDER BY ${order}, id DESC LIMIT 200`, [workspaceId, companyId]),
    db().query(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE is_own)::int AS own, min(first_seen_at) AS first_seen, max(last_seen_at) AS last_seen,
              count(DISTINCT advertiser)::int AS advertisers
       FROM company_ads WHERE workspace_id = $1 AND company_id = $2`, [workspaceId, companyId]),
    db().query(
      `SELECT searched_at, calls, found, kept, new_count, queries, error FROM company_ad_searches
       WHERE workspace_id = $1 AND company_id = $2 ORDER BY searched_at DESC LIMIT 1`, [workspaceId, companyId]),
    db().query("SELECT company_name, brand_aliases, website FROM monitored_companies WHERE id = $1 AND workspace_id = $2", [companyId, workspaceId]),
  ]);
  const plan = adSearchPlan(company.rows[0]);
  res.json({
    data: ads.rows,
    summary: totals.rows[0],
    search: {
      supported: !!provider.capabilities.ads, provider: provider.name,
      queries: plan.queries.map((x) => x.label), maxCalls: MAX_AD_CALLS, estimatedCost: Math.round(plan.queries.length * 0.0015 * 10000) / 10000,
      last: last.rows[0] ?? null,
    },
  });
});

adsRouter.post("/companies/:companyId/ads/search", companyAccess("analyst"), async (req, res) => {
  const { workspaceId } = req.tenant!;
  const companyId = req.tenant!.companyId!;
  const provider = getRedditProvider();
  if (!provider.searchAds) {
    throw new AppError(501, "ads_not_supported", `The current Reddit provider (${provider.name}) has no ads search. Set REDDIT_PROVIDER=redditapis in .env.`);
  }
  // One search at a time per company: each press spends credits.
  const lock = await redis().set(`ads:search:${companyId}`, "1", "EX", 90, "NX");
  if (!lock) throw new AppError(409, "ads_search_running", "An ads search for this company is already running.");
  try {
    const result = await searchCompanyAds(provider, workspaceId, companyId);
    if (result.error && result.calls > 0 && result.found === 0) {
      const quota = /out of credits/i.test(result.error);
      throw new AppError(quota ? 402 : 502, quota ? "quota_exhausted" : "provider_error", result.error);
    }
    res.json(result);
  } catch (err) {
    if (err instanceof ProviderError) throw new AppError(err.code === "quota_exhausted" ? 402 : 502, err.code, err.message);
    throw err;
  } finally {
    await redis().del(`ads:search:${companyId}`).catch(() => undefined);
  }
});

const keywordBody = z.object({
  q: z.string().trim().min(2, "Type at least 2 characters").max(200),
  cursor: z.string().max(2000).nullish(),
});

/** Same shape the stored ads have, so the web page renders both with one component. */
const adRow = (a: ProviderAd) => ({
  provider_ad_id: a.providerAdId, advertiser: a.advertiser, title: a.title, outbound_url: a.outboundUrl, domain: a.domain,
  call_to_action: a.callToAction, post_type: a.postType, placement: a.placement, media_url: a.mediaUrl, thumbnail_url: a.thumbnailUrl,
  permalink: a.permalink, subreddits: a.subreddits, first_seen_at: a.firstSeenAt, last_seen_at: a.lastSeenAt, sightings: a.sightings, is_own: false,
});

/**
 * Ads running with a keyword (matches ad title or advertiser name): 100 per call, $0.0015 each.
 * The company's own ads are split out and saved with its other ads; everyone else's are returned.
 * If the company was never searched, its own ads are fetched first (a few extra calls).
 */
adsRouter.post("/companies/:companyId/ads/keyword", companyAccess("analyst"), async (req, res) => {
  const body = parse(keywordBody, req.body);
  const { workspaceId } = req.tenant!;
  const companyId = req.tenant!.companyId!;
  const provider = getRedditProvider();
  if (!provider.searchAds) {
    throw new AppError(501, "ads_not_supported", `The current Reddit provider (${provider.name}) has no ads search. Set REDDIT_PROVIDER=redditapis in .env.`);
  }
  const lock = await redis().set(`ads:search:${companyId}`, "1", "EX", 90, "NX");
  if (!lock) throw new AppError(409, "ads_search_running", "An ads search for this company is already running.");
  try {
    const r = await searchKeywordAds(provider, workspaceId, companyId, { query: body.q, cursor: body.cursor ?? null });
    res.json({
      query: r.query, calls: r.calls, total: r.total, ownFound: r.ownFound, nextCursor: r.nextCursor,
      companySearch: r.companySearch, others: r.others.map(adRow),
    });
  } catch (err) {
    if (err instanceof ProviderError) throw new AppError(err.code === "quota_exhausted" ? 402 : 502, err.code, err.message);
    throw err;
  } finally {
    await redis().del(`ads:search:${companyId}`).catch(() => undefined);
  }
});
