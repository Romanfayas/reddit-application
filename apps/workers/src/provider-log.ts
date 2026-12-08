import { db } from "@rci/database";
import { ProviderError, type RequestMeta } from "@rci/reddit-provider";

export async function logProviderRequest(entry: {
  provider: string; operation: string; meta?: RequestMeta; error?: unknown; workspaceId?: number; collectionJobId?: number; durationMs?: number;
}) {
  const err = entry.error instanceof ProviderError ? entry.error : undefined;
  await db().query(
    `INSERT INTO provider_request_logs (provider_name, operation, status_code, duration_ms, error_code,
       provider_request_id, rate_limit_remaining, workspace_id, collection_job_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [entry.provider, entry.operation, entry.meta?.statusCode ?? err?.statusCode ?? null,
      entry.meta?.durationMs ?? entry.durationMs ?? null, err?.code ?? (entry.error ? "unknown" : null),
      entry.meta?.requestId ?? null, entry.meta?.rateLimitRemaining ?? null,
      entry.workspaceId ?? null, entry.collectionJobId ?? null],
  ).catch(() => undefined); // logging must never fail a job
}
