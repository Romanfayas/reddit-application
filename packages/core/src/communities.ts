import { db } from "@rci/database";
import type { RedditProvider } from "@rci/reddit-provider";
import { compactTerm } from "@rci/shared";
import { enqueueCompanyCollection } from "./collection.js";

/** Communities bigger than this are only suggested, never auto-followed (following collects every post). */
export const AUTO_FOLLOW_MAX_SUBSCRIBERS = 50_000;

/**
 * Best size estimate. Reddit's search sometimes omits member counts (HTML fallback), so weekly
 * visitors are used as a proxy (members are typically ≥10× weekly visitors). Unknown → null.
 */
export function estimatedMembers(c: { subscribers: number | null; weeklyVisitors: number | null }): number | null {
  if (c.subscribers != null) return c.subscribers;
  if (c.weeklyVisitors != null) return c.weeklyVisitors * 10;
  return null;
}

/** Only small, known-size, SFW communities whose name is the company are followed automatically. */
export function shouldAutoFollow(c: { subscribers: number | null; weeklyVisitors: number | null; over18: boolean | null }, exact: boolean): boolean {
  const size = estimatedMembers(c);
  return exact && c.over18 !== true && size !== null && size <= AUTO_FOLLOW_MAX_SUBSCRIBERS;
}

/**
 * Search Reddit's communities for the company (like reddit.com search → Communities), store them,
 * and auto-follow a community whose name IS the company (e.g. "guardianlink" → r/guardianlink).
 */
export async function discoverCommunities(
  provider: RedditProvider, workspaceId: number, companyId: number, query: string, terms: string[],
): Promise<{ found: number; followed: string[] }> {
  if (!provider.capabilities.communitySearch) return { found: 0, followed: [] };
  const { communities } = await provider.searchCommunities({ query, limit: 10 });
  const targets = new Set(terms.map(compactTerm).filter(Boolean));
  const followed: string[] = [];
  for (const [rank, c] of communities.entries()) {
    const sub = c.name.toLowerCase();
    const exact = targets.has(compactTerm(c.name));
    await db().query(
      `INSERT INTO company_communities (workspace_id, company_id, subreddit_name, display_name, title, public_description,
         subscribers, weekly_visitors, icon_url, subreddit_type, over_18, community_created_at, match_type, rank)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       ON CONFLICT (company_id, subreddit_name) DO UPDATE SET
         title = EXCLUDED.title, public_description = EXCLUDED.public_description, subscribers = EXCLUDED.subscribers,
         weekly_visitors = EXCLUDED.weekly_visitors, icon_url = EXCLUDED.icon_url, subreddit_type = EXCLUDED.subreddit_type,
         over_18 = EXCLUDED.over_18, match_type = EXCLUDED.match_type, rank = EXCLUDED.rank, found_at = now()`,
      [workspaceId, companyId, sub, c.name, c.title, c.publicDescription, c.subscribers, c.weeklyVisitors, c.iconUrl,
        c.type, c.over18, c.createdAt, exact ? "exact" : "related", rank],
    );
    // The official community's blurb is the best description we have — use it to disambiguate
    // same-name things (e.g. GuardianLink NFT vs Medtronic Guardian Link) when none was entered.
    if (exact && c.publicDescription) {
      await db().query(
        `UPDATE monitored_companies SET description = $3, updated_at = now()
         WHERE id = $1 AND workspace_id = $2 AND (description IS NULL OR description = '')`,
        [companyId, workspaceId, `From its official community r/${c.name}: ${c.publicDescription}`.slice(0, 2000)],
      );
    }
    if (shouldAutoFollow(c, exact)) {
      const r = await db().query(
        `INSERT INTO monitored_subreddits (workspace_id, company_id, subreddit_name, mode) VALUES ($1,$2,$3,'all_posts')
         ON CONFLICT (company_id, subreddit_name) DO NOTHING RETURNING id`,
        [workspaceId, companyId, sub],
      );
      if (r.rowCount) followed.push(sub);
    }
  }
  if (followed.length) await enqueueCompanyCollection(workspaceId, companyId);
  return { found: communities.length, followed };
}
