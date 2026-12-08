export type ProviderErrorCode =
  | "rate_limited" | "auth_failed" | "permission_denied" | "invalid_request"
  | "not_found" | "quota_exhausted" | "capability_unavailable" | "timeout" | "server_error" | "network_error" | "bad_response";

export class ProviderError extends Error {
  constructor(
    public readonly code: ProviderErrorCode,
    message: string,
    public readonly retryable: boolean,
    public readonly retryAfterMs?: number,
    public readonly statusCode?: number,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export class ProviderCapabilityError extends ProviderError {
  constructor(capability: string, detail?: string) {
    super("capability_unavailable", `Provider capability unavailable: ${capability}${detail ? ` (${detail})` : ""}`, false);
    this.name = "ProviderCapabilityError";
  }
}

/** Map an HTTP status to a normalized, retry-classified error (design doc §9.4). */
export function errorFromStatus(status: number, retryAfterHeader: string | null): ProviderError {
  if (status === 429) {
    const seconds = retryAfterHeader ? Number(retryAfterHeader) : NaN;
    return new ProviderError("rate_limited", "Provider rate limit reached", true, Number.isFinite(seconds) ? seconds * 1000 : 60_000, status);
  }
  if (status === 401) return new ProviderError("auth_failed", "Provider authentication failed — check API key", false, undefined, status);
  if (status === 403) return new ProviderError("permission_denied", "Provider denied access — check plan/subscription", false, undefined, status);
  if (status === 404) return new ProviderError("not_found", "Provider resource not found", false, undefined, status);
  if (status >= 400 && status < 500) return new ProviderError("invalid_request", `Provider rejected request (${status})`, false, undefined, status);
  return new ProviderError("server_error", `Provider server error (${status})`, true, undefined, status);
}
