/**
 * Offline DEVELOPMENT fallback (AI_PROVIDER=lexicon). Keyword heuristics only —
 * results are stored with model_name "lexicon-dev" so they are never confused
 * with real model output. Not for production analytics.
 */
import type { Category } from "@rci/shared";
import { validateAnalysis, type Classifier, type ClassifyInput, type ClassifyOutput } from "./schema.js";

const POS = ["great", "love", "excellent", "best", "fair", "reliable", "friendly", "fixed", "solved", "recommend", "useful", "perfect", "happy", "smooth", "transparent", "responsive", "helpful", "works great", "credit where"];
const NEG = ["nightmare", "terrible", "awful", "worst", "down", "outage", "timeout", "crash", "broke", "disappointed", "no reply", "never responded", "double charge", "charged", "lost", "avoid", "confusing", "outdated", "steep", "damaged", "delays", "price increase", "raised prices", "waited", "pushed me away"];

const CATEGORY_WORDS: Record<Category, string[]> = {
  customer_support: ["support", "ticket", "agent", "customer service", "reply", "response", "contacting"],
  pricing: ["price", "pricing", "expensive", "cheap", "discount", "cost", "steep"],
  billing: ["billing", "billed", "charged", "invoice", "refund", "double charge"],
  reliability: ["down", "outage", "timeout", "crash", "reliable", "reliability", "lost our data", "broke"],
  product_quality: ["product quality", "product is", "product itself", "solid", "quality"],
  user_experience: ["ui", "onboarding", "app", "confusing", "docs", "login"],
  features: ["feature", "integration", "automation"],
  delivery: ["shipping", "delivery", "arrived", "ordered"],
  management: ["management"],
  employee_experience: ["employee", "on-call", "culture", "working at"],
  security: ["security", "password", "breach"],
  competitor_comparison: ["competitor", "alternative", "switched", "vs "],
  other: [],
};

const count = (text: string, words: string[]) => words.filter((w) => text.includes(w)).length;

export class LexiconClassifier implements Classifier {
  readonly name = "lexicon";

  async classify(input: ClassifyInput): Promise<ClassifyOutput> {
    const text = `${input.title ?? ""} ${input.text}`.toLowerCase();
    const names = [input.companyName, ...input.aliases].map((n) => n.toLowerCase()).filter(Boolean);
    const mentions = names.some((n) => text.includes(n));
    const coincidence = /\b(pet|cat|dog)\b.*named|named after|nothing to do with the company/.test(text);
    const cats = (Object.keys(CATEGORY_WORDS) as Category[]).filter((c) => count(text, CATEGORY_WORDS[c]) > 0);
    const relevant = !coincidence && (mentions || (input.contentType === "comment" && cats.length > 0));
    const p = count(text, POS);
    const n = count(text, NEG);
    const sentiment = !relevant ? "neutral" : p && n ? "mixed" : p ? "positive" : n ? "negative" : "neutral";
    const score = !relevant ? 0 : Math.max(-1, Math.min(1, (p - n) / Math.max(1, p + n)));
    const result = validateAnalysis({
      is_relevant: relevant,
      target_type: relevant ? (cats.includes("employee_experience") ? "employee_experience" : "company") : "unknown",
      overall_sentiment: sentiment,
      sentiment_score: Math.round(score * 1000) / 1000,
      confidence: relevant ? (p + n > 0 ? 0.6 : 0.4) : 0.5,
      categories: relevant ? cats.slice(0, 4).map((name) => ({
        name,
        sentiment: count(text, POS) && !count(text, NEG) ? "positive" : count(text, NEG) && !count(text, POS) ? "negative" : sentiment === "mixed" ? "mixed" : "neutral",
      })) : [],
      summary: relevant ? `Heuristic (dev) ${sentiment} mention of ${input.companyName}.` : "Not about the monitored company (heuristic).",
      features_mentioned: [],
    });
    return { result, model: "lexicon-dev" };
  }
}
