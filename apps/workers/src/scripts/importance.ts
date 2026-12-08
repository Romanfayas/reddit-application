/** Score negative feedback as important / unimportant now:  pnpm importance:refresh [-- --company 16] */
import { closeDb } from "@rci/database";
import { syncImportance } from "@rci/core";

const i = process.argv.indexOf("--company");
const companyId = i >= 0 ? Number(process.argv[i + 1]) : undefined;
const n = await syncImportance({ companyId });
console.log(`scored ${n} negative items${companyId ? ` for company ${companyId}` : ""}`);
await closeDb();
process.exit(0);
