/**
 * Batch classifier for any OpenAI-compatible endpoint (Groq, Google Gemini, Ollama, …).
 * Uses JSON mode (widely supported) + lenient coercion + strict validation per item,
 * and surfaces the provider's rate-limit headers so the caller can pace itself.
 */
import OpenAI from "openai";
import { BATCH_SYSTEM_PROMPT, FEATURE_SYSTEM_PROMPT, buildBatchPrompt, buildFeaturePrompt, type BatchItem } from "./prompt.js";
import { coerceAnalysis, coerceFeatureVerdict, validateAnalysis, type AnalysisResult, type FeatureVerdict } from "./schema.js";

export interface CompatConfig {
  provider: string;
  baseURL: string;
  apiKey: string;
  model: string;
  maxInputChars: number;
  /** Set when several API keys are in use: the .env variable name, e.g. "GROQ_API_KEY_2". */
  keyLabel?: string;
  fetchImpl?: typeof fetch;
}

export interface RateInfo {
  limitRequests?: number;
  limitTokens?: number;
  remainingRequests?: number;
  remainingTokens?: number;
  resetRequestsMs?: number;
  resetTokensMs?: number;
}

export interface BatchOutcome {
  results: Map<string, AnalysisResult>;
  invalid: Map<string, string>;   // id -> reason
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  rate: RateInfo;
}

export class AiRateLimitError extends Error {
  constructor(public retryAfterMs: number, message: string) { super(message); this.name = "AiRateLimitError"; }
  /** "per day" limits (TPD/RPD) last hours; per-minute ones seconds. */
  get daily() { return /per day|TPD|RPD/i.test(this.message); }
  /** The single request exceeds a per-minute cap (e.g. Qwen's 1,000 output tokens/min) — send fewer items. */
  get tooLarge() { return /request too large|Requested \d+.*Limit \d+/i.test(this.message) && !this.daily; }
}
export class AiFatalError extends Error {
  /** True for 401/403: the API key itself is rejected, so every lane using it should stop. */
  constructor(message: string, public badKey = false) { super(message); this.name = "AiFatalError"; }
}

/** "2m59.56s" | "7.66s" | "120ms" | "1h2m" -> ms */
export function parseDuration(v: string | null | undefined): number | undefined {
  if (!v) return undefined;
  if (/^\d+(\.\d+)?$/.test(v)) return Number(v) * 1000;
  let ms = 0, matched = false;
  for (const [, n, unit] of v.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)) {
    matched = true;
    ms += Number(n) * (unit === "h" ? 3_600_000 : unit === "m" ? 60_000 : unit === "s" ? 1000 : 1);
  }
  return matched ? Math.ceil(ms) : undefined;
}

const num = (v: string | null) => (v !== null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined);

export function rateFromHeaders(h: Headers): RateInfo {
  return {
    limitRequests: num(h.get("x-ratelimit-limit-requests")),
    limitTokens: num(h.get("x-ratelimit-limit-tokens")),
    remainingRequests: num(h.get("x-ratelimit-remaining-requests")),
    remainingTokens: num(h.get("x-ratelimit-remaining-tokens")),
    resetRequestsMs: parseDuration(h.get("x-ratelimit-reset-requests")),
    resetTokensMs: parseDuration(h.get("x-ratelimit-reset-tokens")),
  };
}

export class CompatBatchClassifier {
  readonly name: string;
  private readonly client: OpenAI;

  constructor(private readonly cfg: CompatConfig) {
    this.name = cfg.provider;
    this.client = new OpenAI({ apiKey: cfg.apiKey, baseURL: cfg.baseURL, maxRetries: 0, timeout: 120_000, fetch: cfg.fetchImpl });
  }

  get model() { return this.cfg.model; }
  /** Unique lane name: the model, plus the key when several keys are configured. */
  /** Which key this lane uses (undefined with a single key). */
  get keyLabel() { return this.cfg.keyLabel; }
  get laneId() { return this.cfg.keyLabel ? `${this.cfg.model} · ${this.cfg.keyLabel}` : this.cfg.model; }

  /** One JSON-mode chat call; maps 429 → AiRateLimitError and auth/model errors → AiFatalError. */
  private async chatJson(system: string, user: string) {
    let data: OpenAI.Chat.Completions.ChatCompletion;
    let headers: Headers;
    try {
      // gpt-oss models reason before answering; "low" keeps that short (fewer tokens on free tiers).
      const reasoning = /gpt-oss|^o\d/i.test(this.cfg.model) ? { reasoning_effort: "low" as const } : {};
      const res = await this.client.chat.completions.create({
        model: this.cfg.model,
        temperature: 0,
        ...reasoning,
        response_format: { type: "json_object" },
        messages: [{ role: "system", content: system }, { role: "user", content: user }],
      }).withResponse();
      data = res.data;
      headers = res.response.headers;
    } catch (err) {
      const e = err as { status?: number; headers?: Headers | Record<string, string>; message?: string; code?: string };
      const get = (k: string) => (e.headers instanceof Headers ? e.headers.get(k) : (e.headers as Record<string, string> | undefined)?.[k]) ?? null;
      if (e.status === 429) {
        const wait = parseDuration(get("retry-after")) ?? parseDuration(get("x-ratelimit-reset-tokens")) ?? parseDuration(get("x-ratelimit-reset-requests")) ?? 60_000;
        throw new AiRateLimitError(wait, e.message ?? "rate limited");
      }
      if (e.status === 401 || e.status === 403 || e.code === "invalid_api_key" || e.status === 404) {
        throw new AiFatalError(`${this.cfg.provider}: ${e.message ?? "authentication/model error"}`, e.status !== 404);
      }
      throw err; // transient (5xx, network) — caller retries later
    }
    const text = data.choices[0]?.message?.content ?? "";
    let byId: Map<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ""));
      const list = Array.isArray(parsed?.results) ? parsed.results : Array.isArray(parsed) ? parsed : [];
      byId = new Map();
      for (const r of list) if (r && typeof r === "object" && "id" in r) byId.set(String((r as { id: unknown }).id), r);
    } catch { /* non-JSON → every item invalid */ }
    return {
      byId, model: data.model ?? this.cfg.model,
      inputTokens: data.usage?.prompt_tokens, outputTokens: data.usage?.completion_tokens, rate: rateFromHeaders(headers),
    };
  }

  async classifyBatch(company: Parameters<typeof buildBatchPrompt>[0], items: BatchItem[]): Promise<BatchOutcome> {
    const res = await this.chatJson(BATCH_SYSTEM_PROMPT, buildBatchPrompt(company, items, this.cfg.maxInputChars));
    const results = new Map<string, AnalysisResult>();
    const invalid = new Map<string, string>();
    for (const i of items) {
      const r = res.byId?.get(i.id);
      if (!res.byId) { invalid.set(i.id, "model returned non-JSON output"); continue; }
      if (!r) { invalid.set(i.id, "missing from model output"); continue; }
      try { results.set(i.id, validateAnalysis(coerceAnalysis(r))); }
      catch (e) { invalid.set(i.id, (e as Error).message.slice(0, 200)); }
    }
    return { results, invalid, model: res.model, inputTokens: res.inputTokens, outputTokens: res.outputTokens, rate: res.rate };
  }

  /** Sentiment of each item toward ONE feature (separate from the item's overall sentiment). */
  async classifyFeatureBatch(
    company: Parameters<typeof buildFeaturePrompt>[0], feature: Parameters<typeof buildFeaturePrompt>[1], items: BatchItem[],
  ): Promise<Omit<BatchOutcome, "results"> & { results: Map<string, FeatureVerdict> }> {
    const res = await this.chatJson(FEATURE_SYSTEM_PROMPT, buildFeaturePrompt(company, feature, items, this.cfg.maxInputChars));
    const results = new Map<string, FeatureVerdict>();
    const invalid = new Map<string, string>();
    for (const i of items) {
      const r = res.byId?.get(i.id);
      if (!res.byId) { invalid.set(i.id, "model returned non-JSON output"); continue; }
      if (!r) { invalid.set(i.id, "missing from model output"); continue; }
      try { results.set(i.id, coerceFeatureVerdict(r)); }
      catch (e) { invalid.set(i.id, (e as Error).message.slice(0, 200)); }
    }
    return { results, invalid, model: res.model, inputTokens: res.inputTokens, outputTokens: res.outputTokens, rate: res.rate };
  }
}
