import { test } from "node:test";
import assert from "node:assert/strict";
import { AiFatalError, AiRateLimitError, CompatBatchClassifier, parseDuration } from "./compat.js";
import { coerceAnalysis, validateAnalysis } from "./schema.js";

const company = { name: "GuardianLink", aliases: [], description: "NFT legitimacy platform" };
const items = [
  { id: "1", contentType: "post" as const, subreddit: "nft", title: "Guardian Link raised $12M", text: "Great news for NFT creators" },
  { id: "2", contentType: "post" as const, subreddit: "medtronic780g", title: "Guardian Link 3 sensor fell off", text: "CGM question" },
  { id: "3", contentType: "comment" as const, subreddit: "nft", parentPostTitle: "Guardian Link raised $12M", text: "lol" },
];

function fakeFetch(status: number, body: unknown, headers: Record<string, string> = {}) {
  const seen: { url: string; body: any }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    seen.push({ url: String(url), body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  }) as unknown as typeof fetch;
  return { seen, f };
}
const completion = (content: string) => ({
  id: "x", object: "chat.completion", created: 1, model: "llama-3.1-8b-instant",
  choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }],
  usage: { prompt_tokens: 900, completion_tokens: 240, total_tokens: 1140 },
});

test("parseDuration handles Groq header formats", () => {
  assert.equal(parseDuration("7.66s"), 7660);
  assert.equal(parseDuration("2m59.56s"), 179560);
  assert.equal(parseDuration("120ms"), 120);
  assert.equal(parseDuration("1h2m"), 3720000);
  assert.equal(parseDuration("30"), 30000);
  assert.equal(parseDuration(undefined), undefined);
});

test("coerceAnalysis repairs near-miss output from small models", () => {
  const r = validateAnalysis(coerceAnalysis({ is_relevant: "true", overall_sentiment: "Very Positive", sentiment_score: 1.4, confidence: "0.8",
    target_type: "Company", categories: ["Customer Support", { name: "vibes", sentiment: "positive" }, { category: "pricing", sentiment: "bad" }], summary: "ok" }));
  assert.equal(r.overall_sentiment, "positive");
  assert.equal(r.sentiment_score, 1);
  assert.deepEqual(r.categories.map((c) => c.name), ["customer_support", "pricing"]);
  assert.equal(r.categories[1]!.sentiment, "positive"); // invalid category sentiment falls back to overall
});

test("batch: one request for many items, per-item validation, rate headers surfaced", async () => {
  const content = JSON.stringify({ results: [
    { id: "1", is_relevant: true, overall_sentiment: "positive", sentiment_score: 0.7, confidence: 0.9, target_type: "company", categories: [{ name: "features", sentiment: "positive" }], summary: "Funding news." },
    { id: "2", is_relevant: false, overall_sentiment: "neutral", sentiment_score: 0, confidence: 0.95, target_type: "other", categories: [], summary: "About a medical device." },
  ] });
  const { seen, f } = fakeFetch(200, completion(content), {
    "x-ratelimit-limit-requests": "14400", "x-ratelimit-limit-tokens": "6000",
    "x-ratelimit-remaining-requests": "14399", "x-ratelimit-remaining-tokens": "4860", "x-ratelimit-reset-tokens": "11.4s", "x-ratelimit-reset-requests": "6s",
  });
  const c = new CompatBatchClassifier({ provider: "groq", baseURL: "https://api.groq.com/openai/v1", apiKey: "k", model: "llama-3.1-8b-instant", maxInputChars: 800, fetchImpl: f });
  const out = await c.classifyBatch(company, items);
  assert.equal(seen.length, 1);
  assert.match(seen[0]!.url, /api\.groq\.com\/openai\/v1\/chat\/completions/);
  assert.equal(seen[0]!.body.response_format.type, "json_object");
  assert.match(seen[0]!.body.messages[1].content, /About: NFT legitimacy platform/);
  assert.equal(out.results.get("1")?.overall_sentiment, "positive");
  assert.equal(out.results.get("2")?.is_relevant, false);
  assert.equal(out.invalid.get("3"), "missing from model output");
  assert.deepEqual(out.rate, { limitRequests: 14400, limitTokens: 6000, remainingRequests: 14399, remainingTokens: 4860, resetRequestsMs: 6000, resetTokensMs: 11400 });
});

test("non-JSON output marks the batch invalid instead of throwing", async () => {
  const { f } = fakeFetch(200, completion("Sure! Here are the results: ..."));
  const c = new CompatBatchClassifier({ provider: "groq", baseURL: "https://x/v1", apiKey: "k", model: "m", maxInputChars: 800, fetchImpl: f });
  const out = await c.classifyBatch(company, items);
  assert.equal(out.results.size, 0);
  assert.equal(out.invalid.size, 3);
});

test("429 becomes AiRateLimitError with retry-after; 401 is fatal", async () => {
  const rl = fakeFetch(429, { error: { message: "Rate limit reached for tokens per day" } }, { "retry-after": "1620" });
  const c1 = new CompatBatchClassifier({ provider: "groq", baseURL: "https://x/v1", apiKey: "k", model: "m", maxInputChars: 800, fetchImpl: rl.f });
  await assert.rejects(c1.classifyBatch(company, items), (e: unknown) => e instanceof AiRateLimitError && e.retryAfterMs === 1_620_000);
  const bad = fakeFetch(401, { error: { message: "Invalid API Key", code: "invalid_api_key" } });
  const c2 = new CompatBatchClassifier({ provider: "groq", baseURL: "https://x/v1", apiKey: "bad", model: "m", maxInputChars: 800, fetchImpl: bad.f });
  await assert.rejects(c2.classifyBatch(company, items), AiFatalError);
});

test("feature batch: verdict per item toward one feature, with reasons", async () => {
  const content = JSON.stringify({ results: [
    { id: "a", is_about_feature: true, sentiment: "Negative", sentiment_score: -0.8, confidence: 0.9, reason: "Says curved edges cause accidental touches" },
    { id: "b", is_about_feature: false, sentiment: "positive", sentiment_score: 0.5, confidence: 0.8, reason: "Likes the battery" },
  ] });
  const { seen, f } = fakeFetch(200, completion(content));
  const c = new CompatBatchClassifier({ provider: "groq", baseURL: "https://x/v1", apiKey: "k", model: "openai/gpt-oss-20b", maxInputChars: 800, fetchImpl: f });
  const out = await c.classifyFeatureBatch({ name: "Apple" }, { name: "Curved display", product: "iPhone 20", terms: ["curved screen"] }, [
    { id: "a", contentType: "comment", subreddit: "iphone", parentPostTitle: "iPhone 20 gets a curved display", text: "Hate it, my palm keeps touching the edge" },
    { id: "b", contentType: "comment", subreddit: "iphone", parentPostTitle: "iPhone 20 gets a curved display", text: "Battery looks great though" },
  ]);
  assert.match(seen[0]!.body.messages[1].content, /Feature: Curved display \(on iPhone 20\)/);
  assert.match(seen[0]!.body.messages[1].content, /Also called: curved screen/);
  assert.equal(seen[0]!.body.reasoning_effort, "low");
  assert.equal(out.results.get("a")?.sentiment, "negative");
  assert.equal(out.results.get("b")?.is_about_feature, false);
  assert.equal(out.results.get("b")?.sentiment, "neutral"); // not about the feature → neutral regardless of model text
});

test("rate-limit errors know whether they are daily or a too-large request", () => {
  const daily = new AiRateLimitError(60_000, "Rate limit reached for model on tokens per day (TPD): Limit 200000");
  assert.equal(daily.daily, true);
  assert.equal(daily.tooLarge, false);
  const big = new AiRateLimitError(2_000, "Request too large for model on output tokens per minute (OTPM): Limit 1000, Requested 1450");
  assert.equal(big.tooLarge, true);
  assert.equal(big.daily, false);
});
