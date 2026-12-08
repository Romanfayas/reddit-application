import { createApp } from "./app.js";
import { closeQueues } from "@rci/core";
import { closeDb } from "@rci/database";
import { createLogger, env } from "@rci/shared";

const log = createLogger("api");
const server = createApp().listen(env().API_PORT, () => log.info({ port: env().API_PORT }, "API listening"));

async function shutdown() {
  server.close();
  await closeQueues();
  await closeDb();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
