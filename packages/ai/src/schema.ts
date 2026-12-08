import { z } from "zod";
import { CATEGORIES, TARGET_TYPES } from "@rci/shared";

export const PROMPT_VERSION = "v2";
export const SCHEMA_VERSION = "1";

const ITEM_SENTIMENTS = ["positive", "negative", "neutral", "mixed"] as const;

/** Contract sent to the model (design doc §7.3). */
export const AnalysisSchema = z.object({
  is_relevant: z.boolean(),
  target_type: z.enum(TARGET_TYPES),
  overall_sentiment: z.enum(ITEM_SENTIMENTS),
  sentiment_score: z.number().describe("-1 (very negative) to 1 (very positive)"),
  confidence: z.number().describe("0 to 1"),
  categories: z.array(z.object({ name: z.enum(CATEGORIES), sentiment: z.enum(ITEM_SENTIMENTS) })),
  summary: z.string().describe("One neutral sentence, max 200 characters"),
  features_mentioned: z.array(z.string()).describe("Up to 3 short product-feature names explicitly discussed"),
});
export type AnalysisResult = z.infer<typeof AnalysisSchema>;

export class InvalidAnalysisError extends Error {
  constructor(message: string) { super(message); this.name = "InvalidAnalysisError"; }
}

const SENTIMENT_SYNONYMS: Record<string, string> = {
  positive: "positive", pos: "positive", "very positive": "positive", favorable: "positive",
  negative: "negative", neg: "negative", "very negative": "negative", unfavorable: "negative",
  neutral: "neutral", none: "neutral", objective: "neutral",
  mixed: "mixed", "both": "mixed", ambivalent: "mixed",
};
const CATEGORY_SET = new Set<string>(CATEGORIES);
const TARGET_SET = new Set<string>(TARGET_TYPES);
const clamp = (n: unknown, lo: number, hi: number, dflt: number) => {
  const v = typeof n === "string" ? Number(n) : n;
  return typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt;
};

/**
 * Small/free models often return near-miss JSON ("Positive", "customer support", score 1.2).
 * Normalise those into the contract before strict validation; anything unrecognisable still fails.
 */
export function coerceAnalysis(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null) return raw;
  const r = raw as Record<string, unknown>;
  const sent = (v: unknown) => SENTIMENT_SYNONYMS[String(v ?? "").toLowerCase().trim()] ?? v;
  const overall = sent(r.overall_sentiment ?? r.sentiment);
  const relevant = r.is_relevant === true || r.is_relevant === "true" || r.relevant === true;
  const cats = Array.isArray(r.categories) ? r.categories : [];
  return {
    is_relevant: relevant,
    target_type: (() => { const t = String(r.target_type ?? "").toLowerCase().trim().replace(/\s+/g, "_"); return TARGET_SET.has(t) ? t : relevant ? "company" : "unknown"; })(),
    overall_sentiment: relevant ? overall : "neutral",
    sentiment_score: relevant ? clamp(r.sentiment_score ?? r.score, -1, 1, 0) : 0,
    confidence: clamp(r.confidence, 0, 1, 0.5),
    categories: relevant ? cats.map((c) => {
      const o = (typeof c === "string" ? { name: c } : c) as Record<string, unknown>;
      const name = String(o.name ?? o.category ?? "").toLowerCase().trim().replace(/[\s-]+/g, "_");
      const cs = sent(o.sentiment);
      return CATEGORY_SET.has(name) ? { name, sentiment: ["positive", "negative", "neutral", "mixed"].includes(String(cs)) ? cs : overall } : null;
    }).filter(Boolean) : [],
    summary: typeof r.summary === "string" ? r.summary : "",
    features_mentioned: Array.isArray(r.features_mentioned) ? r.features_mentioned.filter((f) => typeof f === "string") : [],
  };
}

/** Per-feature verdict: how one item feels about ONE tracked feature. */
export const FeatureVerdictSchema = z.object({
  is_about_feature: z.boolean(),
  sentiment: z.enum(["positive", "negative", "neutral", "mixed"]),
  sentiment_score: z.number().min(-1).max(1),
  confidence: z.number().min(0).max(1),
  reason: z.string(),
});
export type FeatureVerdict = z.infer<typeof FeatureVerdictSchema>;

export function coerceFeatureVerdict(raw: unknown): FeatureVerdict {
  const r = (raw ?? {}) as Record<string, unknown>;
  const about = r.is_about_feature === true || r.is_about_feature === "true" || r.about === true;
  const s = SENTIMENT_SYNONYMS[String(r.sentiment ?? "").toLowerCase().trim()] ?? "neutral";
  const parsed = FeatureVerdictSchema.safeParse({
    is_about_feature: about,
    sentiment: about ? s : "neutral",
    sentiment_score: about ? clamp(r.sentiment_score ?? r.score, -1, 1, 0) : 0,
    confidence: clamp(r.confidence, 0, 1, 0.5),
    reason: typeof r.reason === "string" ? r.reason.trim().slice(0, 240) : "",
  });
  if (!parsed.success) throw new InvalidAnalysisError(parsed.error.issues.map((i) => i.message).join("; "));
  return parsed.data;
}

/** Strict validation of model output: enums, ranges, and taxonomy (§7.4). */
export function validateAnalysis(raw: unknown): AnalysisResult {
  const parsed = AnalysisSchema.safeParse(raw);
  if (!parsed.success) throw new InvalidAnalysisError(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const r = parsed.data;
  if (r.sentiment_score < -1 || r.sentiment_score > 1) throw new InvalidAnalysisError(`sentiment_score out of range: ${r.sentiment_score}`);
  if (r.confidence < 0 || r.confidence > 1) throw new InvalidAnalysisError(`confidence out of range: ${r.confidence}`);
  // de-duplicate categories, keep first occurrence
  const seen = new Set<string>();
  const categories = r.categories.filter((c) => (seen.has(c.name) ? false : (seen.add(c.name), true)));
  const feats = [...new Set(r.features_mentioned.map((f) => f.trim().replace(/\s+/g, " ").slice(0, 60)).filter((f) => f.length >= 2))].slice(0, 3);
  return { ...r, categories, summary: r.summary.slice(0, 300), features_mentioned: feats };
}

export interface ClassifyInput {
  companyName: string;
  aliases: string[];
  /** Disambiguation context, e.g. "NFT legitimacy platform" vs a same-named medical device. */
  companyDescription?: string | null;
  industry?: string | null;
  website?: string | null;
  contentType: "post" | "comment";
  subreddit: string;
  title?: string | null;
  text: string;
  /** For comments: parent post title, as context only. */
  parentPostTitle?: string | null;
}

export interface ClassifyOutput {
  result: AnalysisResult;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
}

export interface Classifier {
  readonly name: string;
  classify(input: ClassifyInput): Promise<ClassifyOutput>;
}
