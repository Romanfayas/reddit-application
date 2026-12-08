import { aiApiKeyEntries, env, usesBatchRunner } from "@rci/shared";
import { CompatBatchClassifier } from "./compat.js";
import { LexiconClassifier } from "./lexicon.js";
import { OpenAIClassifier } from "./openai.js";
import type { Classifier } from "./schema.js";

export * from "./schema.js";
export { SYSTEM_PROMPT, buildUserPrompt } from "./prompt.js";
export { OpenAIClassifier } from "./openai.js";
export { LexiconClassifier } from "./lexicon.js";
export * from "./compat.js";
export { BATCH_SYSTEM_PROMPT, FEATURE_SYSTEM_PROMPT, buildBatchPrompt, buildFeaturePrompt, type BatchItem } from "./prompt.js";

/** Defaults per free/OpenAI-compatible provider; AI_BASE_URL / AI_MODEL / AI_API_KEY override. */
export const AI_PRESETS = {
  // Verified on this account (Dec 2026): llama-3.1-8b-instant is retired; free tier = 1,000 req/day, 8K tokens/min.
  groq: { baseURL: "https://api.groq.com/openai/v1", model: "openai/gpt-oss-20b" },
  gemini: { baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/", model: "gemini-2.5-flash" },
  ollama: { baseURL: "http://localhost:11434/v1", model: "qwen2.5:3b" },
  openai_compatible: { baseURL: "", model: "" },
} as const;

/** Groq free-tier limits apply per model, so extra models add daily capacity when the main one is exhausted. */
const DEFAULT_FALLBACKS: Partial<Record<keyof typeof AI_PRESETS, string[]>> = {
  groq: ["qwen/qwen3.8-27b", "openai/gpt-oss-120b"],
};

let batch: CompatBatchClassifier[] | undefined;
/** Main model first, then fallbacks (AI_FALLBACK_MODELS, or provider defaults). */
export function getBatchClassifiers(): CompatBatchClassifier[] {
  if (!usesBatchRunner()) return [];
  if (batch) return batch;
  const e = env();
  const p = e.AI_PROVIDER as keyof typeof AI_PRESETS;
  const preset = AI_PRESETS[p];
  const keys = aiApiKeyEntries();
  if (!keys.length) keys.push({ name: "", key: p === "ollama" ? "ollama" : "none" });
  const main = e.AI_MODEL || preset.model;
  const fallbacks = e.AI_FALLBACK_MODELS !== undefined
    ? e.AI_FALLBACK_MODELS.split(",").map((m) => m.trim()).filter(Boolean)
    : DEFAULT_FALLBACKS[p] ?? [];
  const models = [...new Set([main, ...fallbacks])];
  // One lane per key × model: free-tier limits apply per account and model, so each added key adds capacity.
  batch = keys.flatMap(({ name, key: apiKey }) => models.map((model) => new CompatBatchClassifier({
    provider: p, apiKey, baseURL: e.AI_BASE_URL || preset.baseURL, model, maxInputChars: e.AI_MAX_INPUT_CHARS,
    keyLabel: keys.length > 1 ? name : undefined,
  })));
  return batch;
}
export function getBatchClassifier(): CompatBatchClassifier | null {
  return getBatchClassifiers()[0] ?? null;
}

let instance: Classifier | undefined;
export function getClassifier(): Classifier {
  if (instance) return instance;
  const e = env();
  if (usesBatchRunner()) throw new Error(`AI_PROVIDER=${e.AI_PROVIDER} is served by the batch runner, not the per-item classifier`);
  if (e.AI_PROVIDER === "openai") {
    if (!e.OPENAI_API_KEY || e.OPENAI_API_KEY.startsWith("replace_")) throw new Error("AI_PROVIDER=openai requires OPENAI_API_KEY");
    instance = new OpenAIClassifier(e.OPENAI_API_KEY, e.OPENAI_MODEL);
  } else {
    instance = new LexiconClassifier();
  }
  return instance;
}
