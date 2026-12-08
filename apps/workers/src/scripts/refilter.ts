/**
 * Re-applies the strict mention filter to already-collected posts (one-off cleanup after
 * the filter was introduced). Posts collected from followed subreddits are always kept.
 * Removing a company_posts mapping cascades to its comments, discoveries and analyses;
 * shared source rows (reddit_posts) are left untouched.
 *
 *   pnpm --filter @rci/workers refilter            # dry run
 *   pnpm --filter @rci/workers refilter -- --apply
 */
import { closeDb, db } from "@rci/database";
import { mentionsAny } from "@rci/shared";

const apply = process.argv.includes("--apply");
const isSub = (s: string) => /^\/?r\/[a-z0-9_]{2,21}\/?$/i.test(s.trim());

async function main() {
  const { rows: companies } = await db().query(
    `SELECT c.id, c.company_name, c.brand_aliases,
            COALESCE(array_agg(k.keyword) FILTER (WHERE k.is_active), '{}') AS keywords
     FROM monitored_companies c LEFT JOIN search_keywords k ON k.company_id = c.id
     WHERE c.status <> 'archived' GROUP BY c.id ORDER BY c.id`,
  );
  for (const c of companies) {
    const textKeywords = (c.keywords as string[]).filter((k) => !isSub(k));
    const terms = [...textKeywords, ...(isSub(c.company_name) ? [] : [c.company_name]), ...(c.brand_aliases ?? [])];
    const { rows: posts } = await db().query(
      `SELECT cp.id, rp.title, rp.body,
              EXISTS (SELECT 1 FROM content_discoveries d WHERE d.company_post_id = cp.id AND d.collection_method = 'subreddit_feed') AS from_feed
       FROM company_posts cp JOIN reddit_posts rp ON rp.id = cp.reddit_post_id WHERE cp.company_id = $1`,
      [c.id],
    );
    // No text terms (a subreddit-only company): only followed-subreddit posts belong to it.
    const drop = posts.filter((p) => !p.from_feed && (terms.length === 0 || !mentionsAny(`${p.title}\n${p.body ?? ""}`, terms)));
    console.log(`company ${c.id} "${c.company_name}" terms=[${terms.join(", ")}]: ${posts.length} posts, ${drop.length} do not mention it`);
    if (apply && drop.length) await db().query("DELETE FROM company_posts WHERE id = ANY($1)", [drop.map((p) => p.id)]);
  }
  console.log(apply ? "applied" : "dry run — pass --apply to delete");
  await closeDb();
}
main().catch((e) => { console.error(e); process.exit(1); });
