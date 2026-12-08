/**
 * Analyse the priority posts right now (the AI_PRIORITY_POSTS newest posts of each active
 * company), then exit. The background runner in `pnpm dev` continues with everything else.
 *
 *   pnpm ai:now                 # priority posts only (default 50 per company)
 *   pnpm ai:now -- --all-posts  # every post (still not comments)
 */
import { closeQueues } from "@rci/core";
import { closeDb } from "@rci/database";
import { aiConfigProblem, createLogger, env, usesBatchRunner } from "@rci/shared";
import { startAiRunner } from "../ai-runner.js";

const log = createLogger("ai-now");

async function main() {
  const problem = aiConfigProblem();
  if (problem || !usesBatchRunner()) throw new Error(problem ?? `AI_PROVIDER=${env().AI_PROVIDER} is not a batch provider`);
  const maxTier = process.argv.includes("--all-posts") ? 1 : 0;
  const started = Date.now();
  const runner = startAiRunner(log, {
    maxTier, stopWhenEmpty: true,
    onProgress: (n) => { if (n % 10 === 0) console.log(`  analysed ${n} items…`); },
  });
  await runner.done;
  console.log(`done in ${Math.round((Date.now() - started) / 1000)}s`);
  await closeQueues();
  await closeDb();
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
