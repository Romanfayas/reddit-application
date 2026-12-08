# Reddit Company Intelligence

Track what Reddit says about any company. Collect posts and comment threads through keyword searches, both across all of Reddit and inside chosen subreddits. Classify **every post and every comment individually** as positive / negative / neutral / mixed, with topic categories. Then explore the results in a dashboard.

The design reference is [REDDIT_COMPANY_INTELLIGENCE_SYSTEM_DESIGN.md](REDDIT_COMPANY_INTELLIGENCE_SYSTEM_DESIGN.md). This repo is the **MVP slice** of that design: Phases 0–6, plus parts of Phase 7.

## Quick start (local)

Requirements: Node 22+, pnpm 10, Docker.

```bash
cp .env.example .env            # then edit secrets (see below)
pnpm install
pnpm db:up                      # Postgres :5433 + Redis :6380 in Docker
pnpm db:migrate
pnpm dev                        # api :4000, workers, scheduler, web :3000
```

Open http://localhost:3000, create an account, type a company name (or click **Random company**) and press **Search & track**. The dashboard fills in live as collection and analysis run.

By default `.env.example` uses `REDDIT_PROVIDER=mock`, which generates realistic, deterministic **demo data** for any company. The UI labels it "Demo data" and never shows source links for it. Set `AI_PROVIDER=openai` with your `OPENAI_API_KEY` for real classification. `AI_PROVIDER=lexicon` is an offline keyword heuristic for development only, and its results are stored as model `lexicon-dev`.

Full Docker stack: `docker compose --profile app up -d --build`.

## Connecting redditapis.com (current provider)

1. Create a key at https://redditapis.com/dashboard/api-keys. Keys look like `reddit-api-<48 hex>`; a RapidAPI key will not work.
2. In `.env`, set `REDDIT_PROVIDER=redditapis` and `REDDITAPIS_API_KEY=<key>`.
3. Restart `pnpm dev`. `.env` is only read at startup.
4. Verify with `pnpm provider:check guardianlink`. It runs one search and one comment fetch, and prints no secrets.
5. If demo data was collected earlier, run `pnpm db:purge-mock`, then press **Collect now** in the dashboard.

Cost: $0.0015 per read call. One collection run makes about (keywords × (1 + subreddits) × `REDDIT_MAX_SEARCH_PAGES`) search calls, plus one comment call per relevant post. Comment threads of recent relevant posts are re-fetched every 30 minutes. Raise `COLLECTION_INTERVAL_MINUTES` to spend less.

## Using Monid for Reddit (free tier)

Set `REDDIT_PROVIDER=monid` and `MONID_API_KEY=monid_live_...` in `.env`, then restart `pnpm dev`. Collection then uses Monid's free Reddit endpoints (search, subreddit posts, comments).

- It costs $0, but calls are limited to 50 an hour and 200 a day per Monid workspace. That limit is shared with the Monid tab's free YouTube, X and Reddit fetches. When it runs out, jobs are deferred, not failed.
- Search only covers the last month, 10 posts per call, with no paging. Subreddit listings return 25 posts without body text. Comments return up to 50 per post.
- There is no community discovery and no ads search. The Ads tab needs `REDDIT_PROVIDER=redditapis`.
- To stay under the limit, use `COLLECTION_INTERVAL_MINUTES=120` or more. Comment threads are refreshed every 4 hours, instead of every 30 minutes.

The **Monid** tab on each company also fetches Trustpilot reviews, YouTube, X, Reddit and Amazon results through Monid, whatever `REDDIT_PROVIDER` is set to.

## Connecting a RapidAPI Reddit key

RapidAPI has many different "Reddit" APIs, and each one has its own paths and parameters. All provider-specific details live in **one file**: [packages/reddit-provider/src/adapters/rapidapi.endpoints.ts](packages/reddit-provider/src/adapters/rapidapi.endpoints.ts).

1. In `.env`, set `REDDIT_RAPIDAPI_KEY` and `REDDIT_RAPIDAPI_HOST`. The host is the `X-RapidAPI-Host` value from your API's Playground page.
2. Probe an endpoint. The probe prints status, rate-limit headers and the response *shape*, never your key:
   ```bash
   pnpm provider:probe /search query=notion sort=new
   ```
   It also shows how many posts, comments and which cursor the tolerant parser found. Most Reddit wrappers return Reddit's native `data.children[].data` shape, which is parsed automatically.
3. Fill in `searchGlobal`, `searchSubreddit` and `getComments` in `rapidapi.endpoints.ts`, and set `maxHistoryDays` only if the provider documents it.
4. Set `REDDIT_PROVIDER=rapidapi`, and set `REDDIT_REQUESTS_PER_MINUTE` from your plan.

Any operation that isn't mapped fails with a clear `ProviderCapabilityError` instead of guessing. Before a commercial launch, confirm the provider's commercial-use, retention and attribution terms (design doc §3, §17).

## Layout

```
apps/
  api/         Express REST API (/api/v1): auth, tenant + role checks, companies, keywords,
               subreddits, collection, feedback explorer, analytics
  workers/     BullMQ workers: global search, subreddit search, comment threads, AI sentiment
  scheduler/   enqueues due collections (15 min) and comment refreshes (30 min); Redis leader lock
  web/         Next.js dashboard
packages/
  shared/      env, enums/taxonomy, queue contracts, logger
  database/    SQL migrations + runner, pg pool
  reddit-provider/  RedditProvider interface, RapidAPI adapter, mock provider, tolerant parsers
  ai/          OpenAI structured-output classifier, strict validation, prompt v1, dev fallback
  core/        queues, collection orchestration, idempotent ingestion (dedupe + attribution)
```

## How the pipeline works

1. **Start collection.** One `collection_job` is created per active keyword (global search) and per subreddit × keyword pair (subreddit search).
2. **Search workers.** These page through the provider and upsert `reddit_posts`, which are unique per provider ID. They map each post to the company (`company_posts`, unique per workspace + company) and record every discovery path in `content_discoveries`. A post found by several searches is stored once.
3. **Sentiment.** Each *new* mapping gets one `sentiment_analyses` row (unique per item and prompt/schema version) and a sentiment job.
4. **Classification.** The AI worker checks relevance and sentiment in one structured call. Reddit text is treated as untrusted and wrapped in delimiters. The output is validated (enums, ranges, taxonomy) and stored with model, prompt version and token counts. Results with confidence below 0.5 are marked `review`.
5. **Comments.** Comment threads are fetched **only for posts the AI marks as relevant**. Nested replies keep their parent IDs. Each comment is then analysed on its own; the parent post title is given as context only. Deleted comments are kept in the thread but skipped by the AI.
6. **Analytics.** These are computed from the `v_company_feedback` view. N counts relevant, completed items only, and net sentiment = positive% − negative%. Posts and comments are always counted separately. "Score" is the Reddit score (up − down votes).

All provider calls go through a Redis-backed limiter (`REDDIT_REQUESTS_PER_MINUTE`). Errors are classified as follows:
- A 429 defers the job by `Retry-After`.
- 5xx and timeout errors back off exponentially.
- Auth, permission and invalid-request errors fail fast and are not retried.

## Tests

```bash
pnpm test        # provider contract tests + AI validation tests
pnpm typecheck
```

An end-to-end check against the mock provider verified the following:
- Two workspaces cannot read each other's companies, feedback, analytics or threads (all return 404).
- A post found by multiple searches is stored once, with all discovery paths kept.
- No duplicate analyses are created.
- Dashboard totals reconcile with the database.

## Not yet built (later phases in the design doc)

- PostgreSQL row-level security (isolation is currently enforced in middleware plus queries scoped by `workspace_id`).
- Refresh-token rotation and httpOnly cookies (the MVP uses a Bearer access token).
- Member invitations.
- Historical backfill (the endpoint returns 501 until provider lookback is confirmed).
- Alerts, reports, billing and usage quotas.
- The compliance/deletion worker and `daily_company_metrics` rollups.
