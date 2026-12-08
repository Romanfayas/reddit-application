import { createApp } from "./app.js";
import { closeQueues, recoverMonidFetches, redis } from "@rci/core";
import { closeDb } from "@rci/database";
import { createLogger, env } from "@rci/shared";

const log = createLogger("api");
const server = createApp().listen(env().API_PORT, () => log.info({ port: env().API_PORT }, "API listening"));
// Monid fetches run in this process; any left "running" by the previous process were cut off.
void recoverMonidFetches(redis())
  .then((n) => { if (n) log.warn({ runs: n }, "marked interrupted Monid runs as failed"); })
  .catch((err) => log.error({ err: err instanceof Error ? err.message : err }, "could not recover Monid runs"));

async function shutdown() {
  server.close();
  await closeQueues();
  await closeDb();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
