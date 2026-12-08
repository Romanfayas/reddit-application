/**
 * Removes all demo content produced by the offline mock provider, so dashboards
 * only show real provider data after switching REDDIT_PROVIDER. Deleting source
 * posts cascades to comments, company mappings, discoveries and analyses.
 */
import { closeDb, tx } from "./index.js";

async function main() {
  const counts = await tx(async (c) => {
    const posts = await c.query("DELETE FROM reddit_posts WHERE provider_name = 'mock'");
    const orphanComments = await c.query("DELETE FROM reddit_comments WHERE provider_name = 'mock'");
    const checkpoints = await c.query("DELETE FROM collection_checkpoints WHERE provider_name = 'mock'");
    const logs = await c.query("DELETE FROM provider_request_logs WHERE provider_name = 'mock'");
    // Let the scheduler re-collect immediately with the real provider.
    await c.query("UPDATE monitored_companies SET last_collected_at = NULL");
    return { posts: posts.rowCount, orphanComments: orphanComments.rowCount, checkpoints: checkpoints.rowCount, logs: logs.rowCount };
  });
  console.log("purged mock data:", counts);
  await closeDb();
}
main().catch((e) => { console.error(e); process.exit(1); });
