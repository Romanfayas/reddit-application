import { config } from "dotenv";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { z } from "zod";

// Load the monorepo root .env regardless of which app is running.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
config({ path: path.join(root, ".env") });

const schema = z.object({
  NODE_ENV: z.string().default("development"),
  LOG_LEVEL: z.string().default("info"),
  WEB_URL: z.string().default("http://localhost:3000"),
  API_PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string(),
  REDIS_URL: z.string().default("redis://localhost:6380"),
  JWT_ACCESS_SECRET: z.string().min(16, "JWT_ACCESS_SECRET must be at least 16 chars"),
  JWT_ACCESS_TTL: z.string().default("7d"),
  REDDIT_PROVIDER: z.enum(["mock", "rapidapi", "redditapis", "monid"]).default("mock"),
  REDDITAPIS_API_KEY: z.string().optional(),
  /** monid.ai key (monid_live_...): Trustpilot, YouTube, X and Amazon data for the Monid tab. */
  MONID_API_KEY: z.string().optional(),
  MONID_BASE_URL: z.string().url().default("https://api.monid.ai"),
  REDDITAPIS_BASE_URL: z.string().url().default("https://api.redditapis.com"),
  REDDIT_RAPIDAPI_KEY: z.string().optional(),
  REDDIT_RAPIDAPI_HOST: z.string().optional(),
  REDDIT_REQUEST_TIMEOUT_MS: z.coerce.number().default(60000),
  REDDIT_MAX_SEARCH_PAGES: z.coerce.number().int().min(1).default(2),
  REDDIT_MAX_COMMENTS_PER_POST: z.coerce.number().int().min(0).default(100),
  REDDIT_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).default(60),
  COLLECTION_INTERVAL_MINUTES: z.coerce.number().int().min(1).default(15),
  AI_PROVIDER: z.enum(["openai", "groq", "gemini", "ollama", "openai_compatible", "lexicon", "none"]).default("openai"),
  GROQ_API_KEY: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  /** Overrides for the OpenAI-compatible providers (groq / gemini / ollama / openai_compatible). */
  AI_BASE_URL: z.string().optional(),
  AI_API_KEY: z.string().optional(),
  AI_MODEL: z.string().optional(),
  /** Comma-separated models used when the main model hits its (per-model) daily limit. */
  AI_FALLBACK_MODELS: z.string().optional(),
  /** Items classified per request for batch providers (amortises the instructions → fewer tokens). */
  AI_BATCH_SIZE: z.coerce.number().int().min(1).max(20).default(10),
  /** The N newest posts of each company are analysed before everything else. */
  AI_PRIORITY_POSTS: z.coerce.number().int().min(0).default(50),
  AI_MAX_INPUT_CHARS: z.coerce.number().int().min(200).max(8000).default(600),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_MODEL: z.string().default("gpt-4o-mini"),
  AI_CONCURRENCY: z.coerce.number().int().min(1).default(4),
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;
export function env(): Env {
  if (!cached) {
    const parsed = schema.safeParse(process.env);
    if (!parsed.success) {
      throw new Error(`Invalid environment: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    }
    cached = parsed.data;
  }
  return cached;
}

const realKey = (k?: string) => !!k && !/^replace_|^your_/i.test(k.trim());

/** Providers served by the batch runner (OpenAI-compatible chat endpoints, paced by rate-limit headers). */
export const BATCH_AI_PROVIDERS = ["groq", "gemini", "ollama", "openai_compatible"] as const;
export const usesBatchRunner = () => (BATCH_AI_PROVIDERS as readonly string[]).includes(env().AI_PROVIDER);

/**
 * Every usable API key for the selected provider, in order: AI_API_KEY (explicit override), then
 * GROQ_API_KEY / GROQ_API_KEY_1 … _9 (or the GEMINI_ equivalents). Blank and placeholder values are
 * skipped and duplicates removed, so keys can be added to .env one at a time. Each key gets its own lanes
 * because free-tier limits apply per account.
 */
export function aiApiKeyEntries(): { name: string; key: string }[] {
  const e = env();
  const base = e.AI_PROVIDER === "groq" ? "GROQ_API_KEY" : e.AI_PROVIDER === "gemini" ? "GEMINI_API_KEY" : null;
  const names = ["AI_API_KEY", ...(base ? [base, ...Array.from({ length: 9 }, (_, i) => `${base}_${i + 1}`)] : [])];
  const seen = new Set<string>();
  const out: { name: string; key: string }[] = [];
  for (const name of names) {
    const key = process.env[name]?.trim();
    if (key && realKey(key) && !seen.has(key)) { seen.add(key); out.push({ name, key }); }
  }
  return out;
}
export const aiApiKeys = () => aiApiKeyEntries().map((k) => k.key);

/** Why AI is not running, or null when it is configured. */
export function aiConfigProblem(): string | null {
  const e = env();
  switch (e.AI_PROVIDER) {
    case "none": return "AI_PROVIDER=none";
    case "openai": return realKey(e.OPENAI_API_KEY) ? null : "OPENAI_API_KEY is not set";
    case "groq": return aiApiKeys().length ? null : "GROQ_API_KEY is not set — create a free key at console.groq.com/keys";
    case "gemini": return aiApiKeys().length ? null : "GEMINI_API_KEY is not set — create a free key at aistudio.google.com/apikey";
    case "openai_compatible": return e.AI_BASE_URL && e.AI_MODEL ? null : "AI_BASE_URL and AI_MODEL are required";
    default: return null; // ollama, lexicon
  }
}

/** AI analysis runs only when a provider is selected AND configured; otherwise the app stays in data-only mode. */
export const aiEnabled = () => aiConfigProblem() === null;
