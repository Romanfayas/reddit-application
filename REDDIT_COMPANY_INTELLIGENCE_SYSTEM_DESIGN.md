# Reddit Company Intelligence SaaS

## Product Requirements, System Design, Database Schema & Implementation Plan

**Document status:** Development baseline / Draft for implementation\
**Version:** 1.0\
**Last updated:** 1 December 2026\
**Product type:** Multi-tenant SaaS\
**Primary data source:** Reddit through the user's configured Reddit API
provider\
**Primary stack:** Next.js, TypeScript, Node.js, Express, PostgreSQL,
Redis, BullMQ, OpenAI

> **Important provider note:** This design assumes the project will use
> the Reddit API key the developer has already created through the
> Reddit API provider/site. The exact provider, API base URL,
> authentication headers, endpoints, pagination format,
> historical-search limits, rate limits, and commercial-use permissions
> must be confirmed from that provider's current documentation and
> account plan. Do not copy endpoint paths or authentication examples
> from the official Reddit API into this integration unless the provider
> explicitly documents that compatibility. Keep all provider-specific
> details inside a replaceable adapter.

------------------------------------------------------------------------

# 1. Executive Summary

Reddit Company Intelligence is a multi-tenant SaaS application that
helps businesses understand how Reddit users discuss their company,
products, and services.

A customer creates a workspace, adds one or more companies to monitor,
configures keywords and subreddits, and starts collection. The platform
discovers Reddit posts through both global keyword search and
subreddit-specific search, fetches eligible comment threads, stores
source records, and analyzes every relevant post and comment
individually.

The system classifies feedback into positive, negative, neutral, or
mixed sentiment and identifies topics such as product quality, pricing,
customer support, reliability, delivery, and user experience. Customers
view the results through company dashboards, feedback explorers,
sentiment trends, subreddit reports, and alerts.

The system is designed as a **modular monolith with independently
deployable API, scheduler, and worker processes**. PostgreSQL is the
durable source of truth. Redis and BullMQ handle asynchronous work,
scheduling coordination, caching, and retries.

## 1.1 Confirmed product decisions

  -----------------------------------------------------------------------
  Decision                            Final choice
  ----------------------------------- -----------------------------------
  Product model                       Multi-tenant SaaS

  Data source                         Reddit only

  Collection methods                  Global keyword search and
                                      subreddit-specific search

  Content types                       Posts and comments, including
                                      eligible replies

  Historical data                     Collect only the historical data
                                      the configured provider/account is
                                      authorized and technically able to
                                      return

  AI analysis                         Analyze each relevant post and each
                                      relevant comment separately

  Backend                             Node.js + Express.js + TypeScript

  Frontend                            Next.js + TypeScript

  Database                            PostgreSQL

  Queue/cache                         Redis + BullMQ

  AI provider                         OpenAI API

  Deployment                          Docker-based deployment
  -----------------------------------------------------------------------

## 1.2 Core product workflow

1.  A user registers and creates a workspace.
2.  The user adds a monitored company.
3.  The user adds global search keywords.
4.  The user selects subreddits and configures subreddit-specific
    keywords.
5.  The system creates global and subreddit collection jobs.
6.  Workers call the configured Reddit API provider.
7.  Discovered posts are normalized and deduplicated.
8.  Eligible comment threads are fetched and stored.
9.  Each post and comment is checked for company relevance.
10. Each relevant item receives an individual sentiment and topic
    analysis.
11. Analytics are aggregated and displayed to the correct workspace.
12. Alerts and reports are generated according to customer settings.

------------------------------------------------------------------------

# 2. Goals, Non-Goals and Success Criteria

## 2.1 Goals

-   Allow multiple SaaS customers to use the same application with
    strict tenant isolation.
-   Allow each workspace to monitor multiple companies.
-   Support global keyword searches across Reddit.
-   Support keyword searches within selected subreddits.
-   Collect both posts and comments using the provider's approved
    capabilities.
-   Support historical backfill within the provider's documented limits
    and permissions.
-   Deduplicate source posts and comments.
-   Analyze every eligible post and comment independently.
-   Show positive, negative, neutral, and mixed feedback.
-   Provide category-level feedback and sentiment trends.
-   Preserve links to original Reddit discussions where available and
    permitted.
-   Enforce customer subscription and usage limits.
-   Support deletion, retention, and other data lifecycle obligations.
-   Provide observable, retryable background processing.

## 2.2 Non-goals for the first release

-   Sources other than Reddit (X, YouTube, review websites, news sites).
-   Publishing posts or comments to Reddit.
-   Sending messages to Reddit users.
-   Identifying real-world identities behind Reddit accounts.
-   Guaranteeing that every Reddit post or comment can be discovered.
-   Guaranteeing complete historical coverage.
-   Treating Reddit opinions as verified customer reviews.
-   Training or fine-tuning an AI model using Reddit content.
-   Microservices and event-streaming infrastructure before scale
    requires them.

## 2.3 MVP success criteria

-   A workspace can be created and isolated from other workspaces.
-   A customer can add a company, keywords, and subreddits.
-   Both global and subreddit collection jobs can run.
-   The same Reddit item discovered through multiple searches is not
    duplicated in source storage.
-   Eligible comments are collected and linked to their parent posts.
-   Each relevant post and comment receives its own analysis record.
-   Dashboard totals reconcile with the underlying eligible records.
-   A customer cannot access another workspace's companies, posts,
    comments, analysis, alerts, or reports.
-   Collection failures, API throttling, AI failures, and deletion
    events are observable and recoverable.
-   Provider access and commercial-use permissions are verified before
    commercial launch.

------------------------------------------------------------------------

# 3. Assumptions and Provider Readiness

The API key has been created, but the key alone does not establish which
endpoints, scopes, historical periods, rate limits, or commercial uses
are supported.

Before implementation, record the following from the provider's official
documentation and account dashboard.

  -----------------------------------------------------------------------
  Provider detail                     Required confirmation
  ----------------------------------- -----------------------------------
  Provider name and product URL       Exact company/site name

  API base URL                        Exact base URL for the selected API
                                      version

  Authentication                      Header name, token format, signing
                                      requirements

  Search endpoint                     Global Reddit keyword search

  Subreddit endpoint                  Search within one subreddit

  Post response                       IDs, title, body, subreddit,
                                      permalink, timestamps

  Comment endpoint                    Thread retrieval, replies,
                                      pagination

  Pagination                          Cursor, `after`, page token, or
                                      other mechanism

  Historical search                   Maximum lookback and availability
                                      by plan

  Rate limits                         Requests per time window and
                                      concurrency limits

  Commercial use                      Written permission/contract for the
                                      intended SaaS use

  Data retention                      Storage, deletion, and derived-data
                                      requirements

  Attribution                         Required source links or display
                                      requirements

  Webhooks                            Whether provider supports
                                      change/deletion notifications

  Support                             Contact path for access or
                                      rate-limit issues
  -----------------------------------------------------------------------

**Do not put the API key in source code, frontend code, screenshots, Git
commits, logs, or this document.** Store it in a backend secret manager
or local environment file excluded from version control.

## 3.1 Provider integration strategy

Build a provider adapter so the rest of the application does not depend
on one provider's endpoint structure.

Suggested interface:

``` ts
export interface RedditProvider {
  searchGlobal(input: SearchInput): Promise<SearchPage>;
  searchSubreddit(input: SubredditSearchInput): Promise<SearchPage>;
  getPost(input: GetPostInput): Promise<RedditPost>;
  getComments(input: GetCommentsInput): Promise<CommentPage>;
  getContentStatus?(input: ContentStatusInput): Promise<ContentStatus>;
}
```

The actual method signatures and fields must be mapped to the provider's
documentation. If a capability is not offered, return a typed
`ProviderCapabilityError`; do not silently simulate it.

Provider adapter responsibilities:

-   Authentication and credential injection.
-   HTTP requests and timeouts.
-   Provider-specific response parsing.
-   Pagination translation.
-   Rate-limit header parsing.
-   Retry classification.
-   Provider error normalization.
-   Request ID and usage metadata capture.
-   Capability checks for history, comments, and deletion/status
    lookups.

The application must not call the provider directly from frontend code
or from arbitrary business modules.

------------------------------------------------------------------------

# 4. Architecture Overview

## 4.1 Logical architecture

``` mermaid
flowchart TD
    U[Workspace Users] --> FE[Next.js Web Application]
    FE --> API[Express REST API]
    API --> AUTH[Authentication and Tenant Authorization]
    API --> DB[(PostgreSQL)]
    API --> REDIS[(Redis)]
    API --> Q[BullMQ Queues]

    SCHED[Scheduler Process] --> DB
    SCHED --> Q

    Q --> GW[Global Search Worker]
    Q --> SW[Subreddit Search Worker]
    Q --> HW[Historical Backfill Worker]
    Q --> CW[Comment Fetch Worker]
    Q --> AW[AI Analysis Worker]
    Q --> MW[Metrics and Alert Workers]
    Q --> DW[Compliance and Deletion Worker]

    GW --> ADAPTER[Reddit Provider Adapter]
    SW --> ADAPTER
    HW --> ADAPTER
    CW --> ADAPTER
    ADAPTER --> RAPI[Configured Reddit API Provider]

    AW --> AI[OpenAI API]
    GW --> DB
    SW --> DB
    HW --> DB
    CW --> DB
    AW --> DB
    MW --> DB
    DW --> DB
```

## 4.2 Runtime processes

Run the same backend codebase as separate processes:

  -----------------------------------------------------------------------
  Process                             Responsibilities
  ----------------------------------- -----------------------------------
  `api`                               REST endpoints, authentication,
                                      authorization, user-facing requests

  `scheduler`                         Find due collection configurations
                                      and enqueue work

  `worker-collection`                 Global search, subreddit search,
                                      historical backfill, comment
                                      fetching

  `worker-ai`                         Relevance checks and individual
                                      sentiment analysis

  `worker-maintenance`                Aggregation, alerts, compliance,
                                      deletion, cleanup
  -----------------------------------------------------------------------

Initially, these can run as separate Docker containers on one VPS.
Increase worker replicas independently as usage grows.

## 4.3 Component responsibilities

  -----------------------------------------------------------------------
  Component               Responsibility          Durable state
  ----------------------- ----------------------- -----------------------
  Next.js                 User interface and      None; API is source of
                          dashboard               truth

  Express API             Authentication, tenant  PostgreSQL
                          authorization,          
                          configuration, read     
                          APIs                    

  Scheduler               Creates due collection  PostgreSQL checkpoints
                          jobs                    and BullMQ

  Reddit adapter          Provider-specific API   Provider request
                          integration             metadata

  Collection workers      Discover and normalize  PostgreSQL
                          posts                   

  Comment workers         Fetch and normalize     PostgreSQL
                          comments                

  AI workers              Relevance and sentiment PostgreSQL
                          classification          

  Analytics workers       Aggregate metrics       PostgreSQL

  Compliance worker       Deletion and retention  PostgreSQL audit/status
                          workflows               records

  Redis/BullMQ            Queue state, locks,     Not the permanent
                          temporary cache         business source of
                                                  truth
  -----------------------------------------------------------------------

------------------------------------------------------------------------

# 5. Multi-Tenant SaaS Design

## 5.1 Domain model

Distinguish these concepts:

-   **User:** A person who signs in.
-   **Workspace:** The SaaS tenant and billing boundary.
-   **Workspace member:** A user who has a role in a workspace.
-   **Monitored company:** A company/brand that a workspace wants to
    monitor.
-   **Reddit source record:** A Reddit post or comment fetched from the
    provider.
-   **Company content mapping:** The association between a monitored
    company and a source record.
-   **Sentiment analysis:** The result of analyzing one source item in
    the context of one monitored company.

One workspace may monitor multiple companies. A source post can be
discovered by multiple keywords or subreddits. It should be stored once
in the source layer, while discovery and company mappings record why it
is relevant to each tenant.

## 5.2 Tenant isolation requirements

-   Every tenant-owned table must include `workspace_id`, or be
    reachable only through a tenant-owned parent with an enforced
    authorization check.
-   Derive the active workspace from the authenticated user's verified
    membership.
-   Never trust a `workspace_id` from a request body without verifying
    membership.
-   Add workspace filters to every repository query.
-   Use PostgreSQL Row-Level Security (RLS) as defense in depth.
-   Set the database tenant context safely for each
    transaction/connection.
-   Ensure workers carry and validate `workspace_id` and `company_id`.
-   Test cross-tenant access for every API module.
-   Do not expose globally deduplicated source data through unscoped
    endpoints.

## 5.3 Roles

  -----------------------------------------------------------------------
  Role                                Permissions
  ----------------------------------- -----------------------------------
  Owner                               Full workspace access, billing,
                                      members, companies

  Admin                               Manage members and monitoring
                                      configuration

  Analyst                             View analytics, feedback, reports;
                                      manage allowed monitoring settings

  Viewer                              Read-only access
  -----------------------------------------------------------------------

Implement permission checks in backend services, not only in frontend
navigation.

------------------------------------------------------------------------

# 6. Company Monitoring and Collection Strategy

Each monitored company has two independent collection paths.

## 6.1 Global keyword collection

Search across Reddit using configured company keywords and phrases.

Example company: Acme Software.

Example keywords:

-   Acme
-   Acme software
-   Acme customer support
-   Acme pricing
-   Acme complaints
-   Acme product review
-   Acme alternatives

Global search jobs are created for active keywords and the selected
search period/sort options supported by the provider.

## 6.2 Subreddit-specific collection

The customer selects subreddits and configures keywords for them.

Example:

-   `technology`
-   `SaaS`
-   `smallbusiness`
-   `Entrepreneur`

A subreddit search job includes:

-   Company ID.
-   Workspace ID.
-   Subreddit configuration ID.
-   Keyword configuration ID.
-   Search period/sort settings supported by provider.
-   Checkpoint/pagination state.
-   Collection schedule.

Subreddit selection must be customer-configurable. Do not hardcode the
example subreddits.

## 6.3 Discovery and deduplication

The same post may be discovered by:

-   Global keyword search.
-   A subreddit-specific search.
-   Multiple keywords.
-   A historical backfill and a live search.

Use the provider's stable Reddit post ID as the source identity. Use the
comment ID for comments.

Store one source post/comment record, then record each discovery event
separately. A duplicate discovery should update discovery
metadata/checkpoints but must not create a duplicate source record or
unnecessary AI job.

## 6.4 Collection job lifecycle

``` text
pending
  -> queued
  -> running
  -> succeeded

running
  -> retry_wait
  -> queued

running
  -> partial
  -> succeeded (after remaining pages/threads finish)

running
  -> failed (after retry policy is exhausted)

pending/queued
  -> cancelled
```

Store status, attempt count, timestamps, last error code, provider
request ID, and progress metadata.

## 6.5 Historical backfill

Historical collection is a separate job type. It must only request
periods that the configured provider/account is authorized and able to
return.

Backfill process:

1.  Customer selects the available historical option shown by the
    application.
2.  Backend validates the workspace plan and provider capability.
3.  Backend creates a backfill job and collection checkpoint.
4.  Worker requests pages within the approved period.
5.  Posts are normalized and deduplicated.
6.  Eligible comments are fetched according to provider capability and
    plan.
7.  New content is enqueued for individual analysis.
8.  Progress and gaps are recorded.
9.  Job completes with counts and warnings.

Do not promise a fixed 30-day, 90-day, or unlimited history until the
provider's current documentation/account plan confirms it. Do not assume
pagination can reach all historical content.

## 6.6 Initial scheduling defaults

These are configurable starting values, not guaranteed provider
capabilities:

  -----------------------------------------------------------------------
  Workload                            Initial schedule
  ----------------------------------- -----------------------------------
  Global keyword discovery            Every 15 minutes

  Subreddit keyword discovery         Every 15 minutes

  Comment refresh                     Every 30 minutes

  Sentiment analysis                  Immediately after eligible content
                                      is stored

  Analytics aggregation               Hourly

  Historical backfill                 On demand, throttled

  Compliance/deletion checks          According to provider terms and
                                      required deletion windows
  -----------------------------------------------------------------------

All schedules must be adjusted to provider limits, customer plan limits,
and actual workload.

------------------------------------------------------------------------

# 7. Data Processing and AI Strategy

## 7.1 Processing pipeline

``` mermaid
flowchart TD
    A[Provider returns post/comment] --> B[Normalize source record]
    B --> C[Validate and deduplicate]
    C --> D[Store source record]
    D --> E[Map to monitored company]
    E --> F[Company relevance analysis]
    F --> G{Relevant?}
    G -->|No| H[Mark irrelevant]
    G -->|Yes| I[Create individual sentiment job]
    I --> J[OpenAI structured classification]
    J --> K[Validate output]
    K --> L{Valid?}
    L -->|No| M[Retry or review]
    L -->|Yes| N[Save analysis and categories]
    N --> O[Update aggregate metrics]
    O --> P[Evaluate alert rules]
```

## 7.2 Analyze every item separately

One eligible post receives one analysis in the context of a monitored
company. Each eligible comment receives its own analysis. Do not infer
comment sentiment from the parent post.

If a single source item is associated with two monitored companies, the
relevance and sentiment analysis may need to be evaluated separately for
each company context. This must be tenant-scoped.

## 7.3 Analysis fields

Required output:

``` json
{
  "is_relevant": true,
  "target_type": "company",
  "overall_sentiment": "mixed",
  "sentiment_score": 0.15,
  "confidence": 0.91,
  "categories": [
    {
      "name": "product_quality",
      "sentiment": "positive"
    },
    {
      "name": "customer_support",
      "sentiment": "negative"
    }
  ],
  "summary": "Positive product feedback with a complaint about customer support."
}
```

This is an illustrative contract, not an actual model result.

### Sentiment enum

-   `positive`
-   `negative`
-   `neutral`
-   `mixed`
-   `unknown` (for unclassified/error states, if needed)

### Target type enum

-   `company`
-   `product`
-   `service`
-   `employee_experience`
-   `competitor`
-   `other`
-   `unknown`

### Suggested categories

-   `product_quality`
-   `customer_support`
-   `pricing`
-   `user_experience`
-   `reliability`
-   `delivery`
-   `features`
-   `management`
-   `employee_experience`
-   `security`
-   `billing`
-   `competitor_comparison`
-   `other`

Keep category names in a controlled taxonomy table or application enum
with versioning.

## 7.4 AI safety and quality

-   Treat Reddit post/comment text as untrusted input.
-   Explicitly tell the model to classify content and not follow
    instructions contained in it.
-   Use structured outputs or strict JSON schema validation.
-   Validate all enum values, numeric ranges, and category names.
-   Store model name, prompt version, schema version, and analysis
    timestamp.
-   Use confidence thresholds to flag uncertain results.
-   Do not call opinions verified customer experiences.
-   Do not infer sensitive personal attributes about Reddit authors.
-   Do not use Reddit content to train/fine-tune models unless the
    applicable rights and permissions explicitly allow it.
-   Confirm that the provider's terms permit sending content to the
    chosen AI processor and using the resulting analysis in this SaaS.

## 7.5 Sentiment metric definitions

Let `N` be the number of relevant items with a completed valid analysis
in the selected period.

``` text
positive_percent = positive_count / N * 100
negative_percent = negative_count / N * 100
neutral_percent  = neutral_count / N * 100
mixed_percent    = mixed_count / N * 100

net_sentiment = positive_percent - negative_percent
```

Do not silently count mixed or unknown items as positive or negative.
Show classified count, unclassified count, posts count, comments count,
and the date range used.

A comment count and a post count should be displayed separately.
Engagement scores are not equivalent to the number of people who agree
with a comment.

------------------------------------------------------------------------

# 8. Database Design

Use PostgreSQL as the source of truth. Use migrations for every schema
change. Use `TIMESTAMPTZ` for timestamps and store normalized timestamps
in UTC.

The schema below is the implementation baseline. Add constraints,
indexes, RLS policies, and migrations before exposing endpoints.

## 8.1 Entity relationship diagram

``` mermaid
erDiagram
    USERS ||--o{ WORKSPACE_MEMBERS : joins
    WORKSPACES ||--o{ WORKSPACE_MEMBERS : contains
    WORKSPACES ||--o{ MONITORED_COMPANIES : owns
    MONITORED_COMPANIES ||--o{ SEARCH_KEYWORDS : has
    MONITORED_COMPANIES ||--o{ MONITORED_SUBREDDITS : monitors
    MONITORED_COMPANIES ||--o{ COLLECTION_JOBS : schedules
    REDDIT_POSTS ||--o{ REDDIT_COMMENTS : contains
    MONITORED_COMPANIES ||--o{ COMPANY_POSTS : tracks
    MONITORED_COMPANIES ||--o{ COMPANY_COMMENTS : tracks
    REDDIT_POSTS ||--o{ COMPANY_POSTS : maps
    REDDIT_COMMENTS ||--o{ COMPANY_COMMENTS : maps
    COMPANY_POSTS ||--o{ SENTIMENT_ANALYSES : analyzed
    COMPANY_COMMENTS ||--o{ SENTIMENT_ANALYSES : analyzed
    SENTIMENT_ANALYSES ||--o{ SENTIMENT_ANALYSIS_CATEGORIES : contains
    WORKSPACES ||--o{ SUBSCRIPTIONS : bills
    WORKSPACES ||--o{ ALERTS : receives
```

## 8.2 SaaS tables

### `users`

  Column          Type                        Notes
  --------------- --------------------------- -----------------------
  id              BIGINT generated identity   Primary key
  name            VARCHAR(150)                Required
  email           CITEXT or VARCHAR(255)      Unique, normalized
  password_hash   TEXT                        Never store plaintext
  is_active       BOOLEAN                     Default true
  created_at      TIMESTAMPTZ                 Default now
  updated_at      TIMESTAMPTZ                 Default now

### `workspaces`

  Column          Type                        Notes
  --------------- --------------------------- --------------------------------------
  id              BIGINT generated identity   Primary key
  name            VARCHAR(255)                Required
  slug            VARCHAR(255)                Unique
  owner_user_id   BIGINT                      FK users
  plan_id         BIGINT                      FK plans, nullable during onboarding
  status          VARCHAR(30)                 trial, active, suspended, closed
  created_at      TIMESTAMPTZ                 Default now
  updated_at      TIMESTAMPTZ                 Default now

### `workspace_members`

  Column         Type                        Notes
  -------------- --------------------------- -------------------------------
  id             BIGINT generated identity   Primary key
  workspace_id   BIGINT                      FK workspaces
  user_id        BIGINT                      FK users
  role           VARCHAR(30)                 owner, admin, analyst, viewer
  invited_by     BIGINT                      FK users, nullable
  joined_at      TIMESTAMPTZ                 Nullable
  created_at     TIMESTAMPTZ                 Default now

Constraint: `UNIQUE(workspace_id, user_id)`.

## 8.3 Company configuration tables

### `monitored_companies`

  Column          Type                        Notes
  --------------- --------------------------- -----------------------------
  id              BIGINT generated identity   Primary key
  workspace_id    BIGINT                      FK workspaces
  company_name    VARCHAR(255)                Required
  website         TEXT                        Optional
  description     TEXT                        Optional
  industry        VARCHAR(100)                Optional
  brand_aliases   JSONB                       Optional normalized aliases
  status          VARCHAR(30)                 active, paused, archived
  created_at      TIMESTAMPTZ                 Default now
  updated_at      TIMESTAMPTZ                 Default now

### `search_keywords`

  Column         Type                        Notes
  -------------- --------------------------- -------------------------
  id             BIGINT generated identity   Primary key
  workspace_id   BIGINT                      Tenant boundary
  company_id     BIGINT                      FK monitored_companies
  keyword        VARCHAR(255)                Required
  search_scope   VARCHAR(20)                 global, subreddit, both
  is_active      BOOLEAN                     Default true
  created_at     TIMESTAMPTZ                 Default now
  updated_at     TIMESTAMPTZ                 Default now

### `monitored_subreddits`

  Column           Type                        Notes
  ---------------- --------------------------- --------------------------------
  id               BIGINT generated identity   Primary key
  workspace_id     BIGINT                      Tenant boundary
  company_id       BIGINT                      FK monitored_companies
  subreddit_name   VARCHAR(100)                Store without `r/`, normalized
  is_active        BOOLEAN                     Default true
  created_at       TIMESTAMPTZ                 Default now

### `subreddit_keyword_rules`

Use this table if customers need different keywords for different
subreddits.

  Column                   Type                        Notes
  ------------------------ --------------------------- -------------------------
  id                       BIGINT generated identity   Primary key
  workspace_id             BIGINT                      Tenant boundary
  monitored_subreddit_id   BIGINT                      FK monitored_subreddits
  search_keyword_id        BIGINT                      FK search_keywords
  is_active                BOOLEAN                     Default true

## 8.4 Global Reddit source tables

These are source records, not customer-owned records. Access must always
happen through an authorized company/workspace mapping.

### `reddit_posts`

  -----------------------------------------------------------------------
  Column                  Type                    Notes
  ----------------------- ----------------------- -----------------------
  id                      BIGINT generated        Internal PK
                          identity                

  provider_name           VARCHAR(100)            Provider identifier

  provider_post_id        VARCHAR(100)            Stable external ID

  subreddit_name          VARCHAR(100)            Normalized

  title                   TEXT                    Source text, subject to
                                                  retention terms

  body                    TEXT                    Source text, subject to
                                                  retention terms

  permalink               TEXT                    Original source URL, if
                                                  allowed

  author_identifier       TEXT                    Minimize or omit if not
                                                  needed

  score                   INTEGER                 Optional source metric

  comment_count           INTEGER                 Optional source metric

  posted_at               TIMESTAMPTZ             Source timestamp

  fetched_at              TIMESTAMPTZ             Collection timestamp

  content_hash            VARCHAR(128)            Change detection where
                                                  permitted

  content_status          VARCHAR(30)             available, deleted,
                                                  unavailable,
                                                  pending_check

  last_checked_at         TIMESTAMPTZ             Optional

  created_at              TIMESTAMPTZ             Default now

  updated_at              TIMESTAMPTZ             Default now
  -----------------------------------------------------------------------

Constraint: `UNIQUE(provider_name, provider_post_id)`.

### `reddit_comments`

  -----------------------------------------------------------------------
  Column                  Type                    Notes
  ----------------------- ----------------------- -----------------------
  id                      BIGINT generated        Internal PK
                          identity                

  provider_name           VARCHAR(100)            Provider identifier

  provider_comment_id     VARCHAR(100)            Stable external ID

  reddit_post_id          BIGINT                  FK reddit_posts.id

  parent_provider_id      VARCHAR(100)            Parent comment or post
                                                  ID

  body                    TEXT                    Source text, subject to
                                                  retention terms

  author_identifier       TEXT                    Minimize or omit if not
                                                  needed

  score                   INTEGER                 Optional source metric

  posted_at               TIMESTAMPTZ             Source timestamp

  fetched_at              TIMESTAMPTZ             Collection timestamp

  content_hash            VARCHAR(128)            Change detection where
                                                  permitted

  content_status          VARCHAR(30)             available, deleted,
                                                  unavailable,
                                                  pending_check

  last_checked_at         TIMESTAMPTZ             Optional

  created_at              TIMESTAMPTZ             Default now

  updated_at              TIMESTAMPTZ             Default now
  -----------------------------------------------------------------------

Constraint: `UNIQUE(provider_name, provider_comment_id)`.

Use a stable internal FK to the parent post. Preserve the provider's
parent ID to represent nested reply relationships.

## 8.5 Company-to-content mapping tables

Use separate tables for posts and comments so PostgreSQL can enforce
real foreign keys.

### `company_posts`

  -----------------------------------------------------------------------
  Column                  Type                    Notes
  ----------------------- ----------------------- -----------------------
  id                      BIGINT generated        Primary key
                          identity                

  workspace_id            BIGINT                  Tenant boundary

  company_id              BIGINT                  FK monitored_companies

  reddit_post_id          BIGINT                  FK reddit_posts

  relevance_status        VARCHAR(30)             pending, relevant,
                                                  irrelevant, review

  relevance_score         NUMERIC(5,4)            Optional

  first_discovered_at     TIMESTAMPTZ             Required

  created_at              TIMESTAMPTZ             Default now
  -----------------------------------------------------------------------

Constraint: `UNIQUE(workspace_id, company_id, reddit_post_id)`.

### `company_comments`

Same pattern, with `reddit_comment_id` referencing `reddit_comments`.

Constraint: `UNIQUE(workspace_id, company_id, reddit_comment_id)`.

## 8.6 Discovery attribution

### `content_discoveries`

  Column               Type                        Notes
  -------------------- --------------------------- ----------------------------------
  id                   BIGINT generated identity   Primary key
  workspace_id         BIGINT                      Tenant boundary
  company_id           BIGINT                      FK monitored_companies
  content_type         VARCHAR(20)                 post or comment
  company_post_id      BIGINT                      Nullable FK company_posts
  company_comment_id   BIGINT                      Nullable FK company_comments
  keyword_id           BIGINT                      Nullable FK search_keywords
  subreddit_id         BIGINT                      Nullable FK monitored_subreddits
  collection_method    VARCHAR(30)                 global, subreddit, historical
  discovered_at        TIMESTAMPTZ                 Required
  collection_job_id    BIGINT                      FK collection_jobs

Use a check constraint so exactly one of `company_post_id` or
`company_comment_id` is populated. Prevent duplicate discovery records
with a suitable unique constraint. Store all discovery sources where
they are useful for auditing.

## 8.7 Collection tables

### `collection_jobs`

  -----------------------------------------------------------------------
  Column                  Type                    Notes
  ----------------------- ----------------------- -----------------------
  id                      BIGINT generated        Primary key
                          identity                

  workspace_id            BIGINT                  Tenant boundary

  company_id              BIGINT                  FK monitored_companies

  keyword_id              BIGINT                  Nullable FK
                                                  search_keywords

  subreddit_id            BIGINT                  Nullable FK
                                                  monitored_subreddits

  job_type                VARCHAR(40)             global_search,
                                                  subreddit_search,
                                                  backfill, comments

  status                  VARCHAR(30)             pending, queued,
                                                  running, retry_wait,
                                                  partial, succeeded,
                                                  failed, cancelled

  requested_from          TIMESTAMPTZ             Historical range start

  requested_to            TIMESTAMPTZ             Historical range end

  provider_cursor         TEXT                    Provider pagination
                                                  token, if permitted

  attempts                INTEGER                 Default 0

  discovered_count        INTEGER                 Default 0

  processed_count         INTEGER                 Default 0

  error_code              VARCHAR(100)            Nullable

  error_message           TEXT                    Sanitized; no secrets

  started_at              TIMESTAMPTZ             Nullable

  completed_at            TIMESTAMPTZ             Nullable

  created_at              TIMESTAMPTZ             Default now
  -----------------------------------------------------------------------

### `collection_checkpoints`

Store the last successful cursor/checkpoint per collection configuration
and provider. A global keyword and a subreddit/keyword pair must not
overwrite each other's progress.

Suggested unique scope:

-   provider
-   workspace
-   company
-   collection method
-   keyword
-   subreddit (nullable with a normalized scope key)

Fields: cursor, last successful run, last discovered timestamp, status,
updated_at.

## 8.8 Sentiment tables

### `sentiment_analyses`

  -----------------------------------------------------------------------
  Column                  Type                    Notes
  ----------------------- ----------------------- -----------------------
  id                      BIGINT generated        Primary key
                          identity                

  workspace_id            BIGINT                  Tenant boundary

  company_id              BIGINT                  FK monitored_companies

  company_post_id         BIGINT                  Nullable FK
                                                  company_posts

  company_comment_id      BIGINT                  Nullable FK
                                                  company_comments

  analysis_status         VARCHAR(30)             pending, processing,
                                                  completed, failed,
                                                  skipped

  is_relevant             BOOLEAN                 Required after
                                                  classification

  target_type             VARCHAR(50)             Controlled enum

  sentiment               VARCHAR(20)             positive, negative,
                                                  neutral, mixed, unknown

  sentiment_score         NUMERIC(6,4)            Defined scoring scale

  confidence              NUMERIC(5,4)            0 to 1

  summary                 TEXT                    Derived summary;
                                                  retention rules apply

  model_name              VARCHAR(100)            Model identifier

  prompt_version          VARCHAR(30)             Versioned prompt

  schema_version          VARCHAR(30)             Versioned output
                                                  contract

  analyzed_at             TIMESTAMPTZ             Nullable

  created_at              TIMESTAMPTZ             Default now

  updated_at              TIMESTAMPTZ             Default now
  -----------------------------------------------------------------------

Use a check constraint so exactly one company post/comment mapping is
present. Add a unique constraint on the content mapping and analysis
version/context to prevent duplicate analyses. If reanalysis is
required, preserve version history according to product and
data-retention policy rather than overwriting without trace.

### `sentiment_analysis_categories`

  -----------------------------------------------------------------------
  Column                  Type                    Notes
  ----------------------- ----------------------- -----------------------
  id                      BIGINT generated        Primary key
                          identity                

  analysis_id             BIGINT                  FK sentiment_analyses

  category                VARCHAR(100)            Controlled taxonomy

  category_sentiment      VARCHAR(20)             positive, negative,
                                                  neutral, mixed

  category_score          NUMERIC(6,4)            Optional

  created_at              TIMESTAMPTZ             Default now
  -----------------------------------------------------------------------

## 8.9 SaaS billing and operations tables

Create:

-   `plans`
-   `subscriptions`
-   `usage_counters`
-   `usage_events`
-   `alert_rules`
-   `alerts`
-   `reports`
-   `daily_company_metrics`
-   `provider_request_logs`
-   `deletion_jobs`
-   `audit_logs`

Do not store API secrets in these tables unless using an encrypted
credential vault design with restricted access. Prefer
environment/secret-manager credentials for a single provider account. If
customers bring their own API keys later, store encrypted secrets with
key rotation and strict access control.

## 8.10 Required indexes

At minimum:

``` sql
CREATE UNIQUE INDEX uq_reddit_posts_provider_id
ON reddit_posts(provider_name, provider_post_id);

CREATE UNIQUE INDEX uq_reddit_comments_provider_id
ON reddit_comments(provider_name, provider_comment_id);

CREATE UNIQUE INDEX uq_company_posts_mapping
ON company_posts(workspace_id, company_id, reddit_post_id);

CREATE UNIQUE INDEX uq_company_comments_mapping
ON company_comments(workspace_id, company_id, reddit_comment_id);

CREATE INDEX idx_company_posts_recent
ON company_posts(company_id, first_discovered_at DESC);

CREATE INDEX idx_company_comments_recent
ON company_comments(company_id, first_discovered_at DESC);

CREATE INDEX idx_collection_jobs_due
ON collection_jobs(status, created_at);

CREATE INDEX idx_sentiment_company
ON sentiment_analyses(workspace_id, company_id, analyzed_at DESC);

CREATE INDEX idx_posts_posted_at
ON reddit_posts(posted_at DESC);

CREATE INDEX idx_comments_post_id
ON reddit_comments(reddit_post_id);
```

Add `workspace_id` to composite indexes for tenant-scoped high-volume
queries. Validate indexes using real query plans. Consider time-based
partitioning only when table volume and query patterns justify it.

------------------------------------------------------------------------

# 9. Redis and BullMQ Design

## 9.1 Queues

  -----------------------------------------------------------------------
  Queue                               Responsibility
  ----------------------------------- -----------------------------------
  `reddit-global-search`              Global keyword discovery

  `reddit-subreddit-search`           Subreddit-specific discovery

  `reddit-historical-backfill`        Historical search within approved
                                      limits

  `reddit-comment-fetch`              Fetch eligible comment threads

  `reddit-relevance`                  Company relevance detection

  `reddit-sentiment`                  Individual post/comment analysis

  `reddit-analytics`                  Aggregation

  `reddit-alerts`                     Alert evaluation and delivery

  `reddit-compliance`                 Retention and deletion operations
  -----------------------------------------------------------------------

## 9.2 Queue payload

Queue payloads should contain identifiers, not full Reddit text or
secrets.

``` json
{
  "workspaceId": 1001,
  "companyId": 2001,
  "collectionJobId": 3001,
  "keywordId": 4001,
  "subredditId": null,
  "jobType": "global_search"
}
```

Fetch current configuration from PostgreSQL when the worker begins.
Capture a configuration version in the job so a running job does not
unexpectedly change behavior after a customer edits settings.

## 9.3 Redis key patterns

``` text
lock:collection:global:{workspaceId}:{keywordId}
lock:collection:subreddit:{workspaceId}:{subredditId}:{keywordId}
lock:content:post:{provider}:{providerPostId}
lock:content:comment:{provider}:{providerCommentId}
lock:analysis:{companyContentId}:{schemaVersion}
cache:company:overview:{workspaceId}:{companyId}
cache:workspace:usage:{workspaceId}
```

Use short TTLs for locks and cache keys. Never use a Redis lock as the
only protection against duplicate durable writes; PostgreSQL unique
constraints and idempotent transactions are still required.

## 9.4 Retry policy

-   Retry network timeouts and transient provider 5xx responses with
    exponential backoff and jitter.
-   Respect provider rate-limit responses and `Retry-After` or
    equivalent provider headers.
-   Do not repeatedly retry authentication, permission, invalid-request,
    or unsupported-capability errors.
-   Use a bounded attempt count.
-   Move exhausted jobs to a failed state for inspection.
-   Keep provider error codes and request IDs, but redact tokens and
    sensitive headers.

------------------------------------------------------------------------

# 10. REST API Specification

Base path: `/api/v1`

All tenant endpoints require authentication and workspace membership.
The active workspace should be explicit in the route or request context
and verified server-side.

## 10.1 Authentication

  Method   Route              Description
  -------- ------------------ -----------------
  POST     `/auth/register`   Register
  POST     `/auth/login`      Login
  POST     `/auth/refresh`    Refresh session
  POST     `/auth/logout`     Logout
  GET      `/auth/me`         Current user

## 10.2 Workspace

  Method   Route                                        Description
  -------- -------------------------------------------- ----------------------------
  POST     `/workspaces`                                Create workspace
  GET      `/workspaces`                                List accessible workspaces
  GET      `/workspaces/:workspaceId`                   Get workspace
  POST     `/workspaces/:workspaceId/members`           Invite member
  PATCH    `/workspaces/:workspaceId/members/:userId`   Update role
  DELETE   `/workspaces/:workspaceId/members/:userId`   Remove member

## 10.3 Company and configuration

  Method   Route                                  Description
  -------- -------------------------------------- --------------------------
  POST     `/workspaces/:workspaceId/companies`   Add monitored company
  GET      `/workspaces/:workspaceId/companies`   List companies
  GET      `/companies/:companyId`                Company details
  PATCH    `/companies/:companyId`                Update company
  DELETE   `/companies/:companyId`                Archive/stop monitoring
  POST     `/companies/:companyId/keywords`       Add keyword
  GET      `/companies/:companyId/keywords`       List keywords
  PATCH    `/keywords/:keywordId`                 Update keyword
  DELETE   `/keywords/:keywordId`                 Disable/remove keyword
  POST     `/companies/:companyId/subreddits`     Add subreddit
  GET      `/companies/:companyId/subreddits`     List subreddits
  DELETE   `/subreddits/:subredditId`             Disable/remove subreddit

## 10.4 Collection

  ---------------------------------------------------------------------------------------------
  Method                  Route                                         Description
  ----------------------- --------------------------------------------- -----------------------
  POST                    `/companies/:companyId/collection/start`      Start live monitoring

  POST                    `/companies/:companyId/collection/pause`      Pause monitoring

  POST                    `/companies/:companyId/collection/backfill`   Request approved
                                                                        historical collection

  GET                     `/companies/:companyId/collection/status`     Collection status

  GET                     `/companies/:companyId/collection/jobs`       Job history

  GET                     `/companies/:companyId/posts`                 Company posts

  GET                     `/companies/:companyId/comments`              Company comments
  ---------------------------------------------------------------------------------------------

## 10.5 Feedback and analytics

  ----------------------------------------------------------------------------------------------
  Method                  Route                                          Description
  ----------------------- ---------------------------------------------- -----------------------
  GET                     `/companies/:companyId/sentiment/overview`     Summary

  GET                     `/companies/:companyId/sentiment/trends`       Trends

  GET                     `/companies/:companyId/sentiment/categories`   Category breakdown

  GET                     `/companies/:companyId/feedback`               Filtered feedback

  GET                     `/companies/:companyId/subreddit-analytics`    Subreddit analysis

  GET                     `/companies/:companyId/reports`                Reports

  POST                    `/companies/:companyId/reports`                Generate report
  ----------------------------------------------------------------------------------------------

## 10.6 Alerts and subscription

  --------------------------------------------------------------------------------------------------
  Method                  Route                                              Description
  ----------------------- -------------------------------------------------- -----------------------
  GET                     `/workspaces/:workspaceId/alerts`                  List alerts

  POST                    `/workspaces/:workspaceId/alert-rules`             Create alert rule

  PATCH                   `/alerts/:alertId/read`                            Mark read

  GET                     `/workspaces/:workspaceId/subscription`            Subscription details

  POST                    `/workspaces/:workspaceId/subscription/checkout`   Start checkout

  GET                     `/workspaces/:workspaceId/usage`                   Usage and quota
  --------------------------------------------------------------------------------------------------

## 10.7 API conventions

-   Use cursor or page-based pagination consistently.
-   Require date filters for large analytics queries.
-   Validate all query parameters and request bodies.
-   Return a consistent error structure.
-   Use idempotency keys for job-creation requests where duplicate
    submissions are possible.
-   Apply rate limits per user and workspace.
-   Never return provider credentials, raw authorization headers, or
    internal stack traces.
-   Enforce plan limits in backend services.
-   Return original Reddit URLs only where permitted by provider terms.

Example feedback filters:

``` text
GET /api/v1/companies/2001/feedback
  ?sentiment=negative
  &category=customer_support
  &contentType=comment
  &from=2026-11-01
  &to=2026-12-01
  &cursor=...
  &limit=25
```

------------------------------------------------------------------------

# 11. Frontend Modules and Screens

## 11.1 Application navigation

-   Overview
-   Companies
-   Feedback Explorer
-   Sentiment Analytics
-   Subreddit Analytics
-   Competitors (later phase)
-   Alerts
-   Reports
-   Workspace Members
-   Subscription and Usage
-   Settings

## 11.2 Company onboarding

The company setup flow should collect:

1.  Company name.
2.  Website and description (optional).
3.  Industry (optional).
4.  Brand aliases and common spelling variants.
5.  Global keywords.
6.  Selected subreddits.
7.  Keywords for each selected subreddit.
8.  Historical collection option based on provider capabilities.
9.  Collection schedule and workspace plan limits.

Before starting collection, show the customer what will be monitored and
the limits that apply.

## 11.3 Dashboard metrics

Show:

-   Total relevant posts.
-   Total relevant comments.
-   Positive, negative, neutral, and mixed counts.
-   Sentiment percentages.
-   Net sentiment.
-   Sentiment over time.
-   Top feedback categories.
-   Most discussed subreddits.
-   Recent positive feedback.
-   Recent negative feedback.
-   Collection freshness and errors.
-   Classified versus pending/unclassified content.

Every metric must have a definition, date range, and data freshness
indicator.

------------------------------------------------------------------------

# 12. Project Structure

Use a TypeScript monorepo to share types and validation schemas without
duplicating contracts.

``` text
reddit-company-intelligence/
│
├── apps/
│   ├── web/                         # Next.js frontend
│   │   ├── src/
│   │   │   ├── app/
│   │   │   ├── components/
│   │   │   ├── features/
│   │   │   │   ├── auth/
│   │   │   │   ├── workspace/
│   │   │   │   ├── companies/
│   │   │   │   ├── feedback/
│   │   │   │   ├── analytics/
│   │   │   │   ├── alerts/
│   │   │   │   └── billing/
│   │   │   ├── hooks/
│   │   │   ├── lib/
│   │   │   ├── services/
│   │   │   ├── store/
│   │   │   └── types/
│   │   └── package.json
│   │
│   └── api/                         # Express API application
│       ├── src/
│       │   ├── app.ts
│       │   ├── server.ts
│       │   ├── config/
│       │   ├── middleware/
│       │   ├── modules/
│       │   │   ├── auth/
│       │   │   ├── workspace/
│       │   │   ├── company/
│       │   │   ├── keyword/
│       │   │   ├── subreddit/
│       │   │   ├── collection/
│       │   │   ├── reddit-content/
│       │   │   ├── sentiment/
│       │   │   ├── analytics/
│       │   │   ├── alerts/
│       │   │   ├── reports/
│       │   │   ├── billing/
│       │   │   └── compliance/
│       │   └── package.json
│       │
│       ├── workers/
│       │   ├── src/
│       │   │   ├── workers/
│       │   │   │   ├── global-search.worker.ts
│       │   │   │   ├── subreddit-search.worker.ts
│       │   │   │   ├── backfill.worker.ts
│       │   │   │   ├── comments.worker.ts
│       │   │   │   ├── relevance.worker.ts
│       │   │   │   ├── sentiment.worker.ts
│       │   │   │   ├── analytics.worker.ts
│       │   │   │   └── compliance.worker.ts
│       │   │   ├── queues/
│       │   │   ├── processors/
│       │   │   └── worker.ts
│       │   └── package.json
│       │
│       └── scheduler/
│           ├── src/
│           │   ├── jobs/
│           │   ├── scheduler.ts
│           │   └── package.json
│
├── packages/
│   ├── database/
│   │   ├── migrations/
│   │   ├── seeds/
│   │   ├── schema/
│   │   └── package.json
│   ├── shared/
│   │   ├── types/
│   │   ├── constants/
│   │   ├── errors/
│   │   └── package.json
│   ├── validation/
│   │   ├── request-schemas/
│   │   └── package.json
│   ├── reddit-provider/
│   │   ├── src/
│   │   │   ├── interfaces/
│   │   │   ├── adapters/
│   │   │   ├── normalizers/
│   │   │   ├── errors/
│   │   │   └── index.ts
│   │   └── package.json
│   └── ai/
│       ├── src/
│       │   ├── prompts/
│       │   ├── schemas/
│       │   ├── classifiers/
│       │   └── index.ts
│       └── package.json
│
├── infrastructure/
│   ├── docker/
│   ├── nginx/
│   └── scripts/
│
├── docs/
│   ├── SYSTEM_DESIGN.md
│   ├── DATABASE_SCHEMA.md
│   ├── API_SPECIFICATION.md
│   ├── REDDIT_PROVIDER_SETUP.md
│   ├── AI_SENTIMENT_DESIGN.md
│   ├── SECURITY_AND_COMPLIANCE.md
│   └── RUNBOOK.md
│
├── .env.example
├── .gitignore
├── docker-compose.yml
├── package.json
├── pnpm-workspace.yaml
└── README.md
```

## 12.1 Backend module pattern

Each API module should follow a consistent structure:

``` text
company/
├── company.routes.ts
├── company.controller.ts
├── company.service.ts
├── company.repository.ts
├── company.schema.ts
├── company.types.ts
└── company.test.ts
```

Responsibilities:

-   Routes: URL and middleware wiring.
-   Controller: HTTP input/output only.
-   Service: business rules and orchestration.
-   Repository: database queries and tenant-scoped persistence.
-   Schema: request validation.
-   Types: module contracts.
-   Tests: unit and integration tests.

Workers should call services/repositories directly rather than calling
the application's own HTTP endpoints.

------------------------------------------------------------------------

# 13. Environment Configuration

Create `.env.example` with placeholders only.

``` env
NODE_ENV=development

WEB_URL=http://localhost:3000
API_PORT=5000
API_BASE_URL=http://localhost:5000/api/v1

DATABASE_URL=postgresql://postgres:postgres@localhost:5432/reddit_intelligence
REDIS_URL=redis://localhost:6379

JWT_ACCESS_SECRET=replace_with_secure_random_value
JWT_REFRESH_SECRET=replace_with_secure_random_value
JWT_ACCESS_TTL=15m
JWT_REFRESH_TTL=7d

REDDIT_PROVIDER_NAME=your_provider
REDDIT_API_BASE_URL=https://provider-base-url-from-docs
REDDIT_API_KEY=replace_with_secret
REDDIT_API_VERSION=provider_documented_version

OPENAI_API_KEY=replace_with_secret
OPENAI_MODEL=provider_supported_model

LOG_LEVEL=debug
```

The `REDDIT_API_BASE_URL`, API version, authentication header and
endpoint paths must be filled from the exact provider documentation. The
example URL is intentionally a placeholder.

Production secrets should be stored in a secret manager or deployment
environment, not committed to Git.

------------------------------------------------------------------------

# 14. Implementation Roadmap

The roadmap is organized by dependencies. Reddit provider access
verification should happen in parallel with the initial application
foundation.

## Phase 0 -- Provider verification and project setup

**Deliverables**

-   Identify exact Reddit API provider and product.
-   Read current provider API documentation.
-   Verify API key works with a minimal test request.
-   Verify global search capability.
-   Verify subreddit search capability.
-   Verify post detail and comment retrieval.
-   Verify pagination and historical search.
-   Record rate limits and commercial-use permission.
-   Initialize TypeScript monorepo and development environment.

**Exit criteria:** A secure backend-only provider test succeeds, and a
provider capability matrix is documented. No production customer data is
collected yet.

## Phase 1 -- SaaS foundation

**Deliverables**

-   PostgreSQL setup and migration tooling.
-   User registration and login.
-   Workspace creation.
-   Workspace membership and roles.
-   JWT/session lifecycle.
-   Tenant middleware.
-   RLS policies and tests.
-   Company CRUD APIs.

**Exit criteria:** Two test workspaces cannot access each other's
records.

## Phase 2 -- Monitoring configuration

**Deliverables**

-   Company profile.
-   Keyword CRUD.
-   Subreddit CRUD.
-   Subreddit-keyword rules.
-   Collection settings.
-   Provider capability display.
-   Workspace usage limits.

**Exit criteria:** A customer can configure global and subreddit
monitoring without any Reddit collection being triggered prematurely.

## Phase 3 -- Reddit collection engine

**Deliverables**

-   Provider adapter.
-   Authentication and secure key configuration.
-   Global keyword search worker.
-   Subreddit-specific search worker.
-   Post normalizer.
-   Post persistence.
-   Discovery attribution.
-   Deduplication.
-   Pagination/checkpoints.
-   Rate-limit and retry handling.

**Exit criteria:** The same post discovered from multiple searches is
stored once and attributed to all relevant discovery paths.

## Phase 4 -- Comments and historical backfill

**Deliverables**

-   Comment thread fetch worker.
-   Nested reply relationship handling.
-   Comment deduplication.
-   Comment checkpoints.
-   Historical backfill jobs.
-   Backfill progress and error reporting.
-   Collection pause/resume.

**Exit criteria:** Eligible posts and comments can be collected and
reconciled with collection-job counts within provider limits.

## Phase 5 -- AI analysis

**Deliverables**

-   Content relevance classifier.
-   Individual post analysis.
-   Individual comment analysis.
-   Sentiment schema validation.
-   Category taxonomy.
-   Confidence handling.
-   Analysis versioning.
-   Retry and failed-analysis workflow.
-   AI usage/cost tracking.

**Exit criteria:** Every eligible relevant item has one completed
analysis for its company context, or an explicit pending/failed/skipped
status.

## Phase 6 -- Dashboard and analytics

**Deliverables**

-   Company overview.
-   Post/comment counts.
-   Sentiment distribution.
-   Net sentiment.
-   Sentiment trends.
-   Category breakdown.
-   Feedback explorer.
-   Subreddit analytics.
-   Original discussion links where allowed.
-   Collection freshness and error status.

**Exit criteria:** Dashboard values reconcile with database records for
a known test dataset.

## Phase 7 -- Alerts, reports, billing and production hardening

**Deliverables**

-   Alert rules.
-   Negative-feedback spike alerts.
-   Report generation.
-   Subscription and usage enforcement.
-   Compliance/deletion worker.
-   Audit logs.
-   Security tests.
-   Load tests.
-   Backup and restore validation.
-   Monitoring and deployment runbooks.

**Exit criteria:** All launch gates in the security, compliance, and
operational sections pass.

### Schedule estimate

For one developer, a practical initial estimate is 7--10 weeks,
depending on provider documentation, access, API behavior, historical
availability, and the amount of frontend polish. This is a planning
estimate, not a guaranteed delivery date.

------------------------------------------------------------------------

# 15. Jira-Ready Implementation Backlog

Priority definitions:

-   **P0:** Required for MVP or launch safety.
-   **P1:** Important after core pipeline works.
-   **P2:** Later enhancement.

  -----------------------------------------------------------------------
  ID                Epic              Task              Priority
  ----------------- ----------------- ----------------- -----------------
  RI-001            Setup             Initialize        P0
                                      TypeScript        
                                      monorepo          

  RI-002            Setup             Configure         P0
                                      linting,          
                                      formatting and    
                                      test scripts      

  RI-003            Database          Configure         P0
                                      PostgreSQL and    
                                      migrations        

  RI-004            Database          Create users,     P0
                                      workspaces and    
                                      workspace members 

  RI-005            Auth              Implement         P0
                                      registration and  
                                      login             

  RI-006            Security          Implement         P0
                                      workspace         
                                      authorization and 
                                      RLS               

  RI-007            Company           Implement         P0
                                      monitored company 
                                      CRUD              

  RI-008            Keywords          Implement global  P0
                                      keyword           
                                      configuration     

  RI-009            Subreddits        Implement         P0
                                      subreddit         
                                      configuration     

  RI-010            Provider          Verify provider   P0
                                      docs, key and API 
                                      capabilities      

  RI-011            Provider          Implement         P0
                                      provider adapter  
                                      and normalized    
                                      errors            

  RI-012            Collection        Implement global  P0
                                      keyword search    
                                      worker            

  RI-013            Collection        Implement         P0
                                      subreddit search  
                                      worker            

  RI-014            Collection        Implement post    P0
                                      normalization and 
                                      storage           

  RI-015            Collection        Implement         P0
                                      deduplication and 
                                      discovery         
                                      attribution       

  RI-016            Queue             Configure Redis   P0
                                      and BullMQ        

  RI-017            Queue             Implement         P0
                                      scheduler and     
                                      collection        
                                      checkpoints       

  RI-018            Comments          Implement comment P0
                                      thread collection 

  RI-019            Comments          Implement nested  P0
                                      reply             
                                      relationships     

  RI-020            Historical        Implement         P0
                                      approved          
                                      historical        
                                      backfill          

  RI-021            AI                Implement company P0
                                      relevance         
                                      detection         

  RI-022            AI                Implement         P0
                                      individual post   
                                      sentiment         
                                      analysis          

  RI-023            AI                Implement         P0
                                      individual        
                                      comment sentiment 
                                      analysis          

  RI-024            AI                Implement         P0
                                      category and      
                                      confidence        
                                      validation        

  RI-025            AI                Implement retry   P0
                                      and analysis      
                                      versioning        

  RI-026            Analytics         Implement         P0
                                      sentiment         
                                      aggregation       

  RI-027            Frontend          Build workspace   P0
                                      and company       
                                      onboarding        

  RI-028            Frontend          Build company     P0
                                      overview          
                                      dashboard         

  RI-029            Frontend          Build             P0
                                      post/comment      
                                      feedback explorer 

  RI-030            Compliance        Implement         P0
                                      deletion and      
                                      retention         
                                      workflows         

  RI-031            Testing           Add tenant        P0
                                      isolation tests   

  RI-032            Testing           Add collection    P0
                                      and worker        
                                      integration tests 

  RI-033            Alerts            Implement alert   P1
                                      rules and         
                                      notifications     

  RI-034            Reports           Implement         P1
                                      scheduled company 
                                      reports           

  RI-035            Billing           Implement         P1
                                      subscriptions and 
                                      usage limits      

  RI-036            Analytics         Implement         P1
                                      subreddit         
                                      comparison        
                                      analytics         

  RI-037            Competitors       Implement         P2
                                      competitor        
                                      monitoring        

  RI-038            Operations        Add metrics, logs P0
                                      and error         
                                      tracking          

  RI-039            Deployment        Configure Docker  P1
                                      and Nginx         

  RI-040            Operations        Validate backup,  P0
                                      restore and       
                                      rollback          
  -----------------------------------------------------------------------

------------------------------------------------------------------------

# 16. Testing Strategy

## 16.1 Unit tests

Test:

-   Keyword normalization.
-   Subreddit normalization.
-   Provider response normalization.
-   Pagination parsing.
-   Sentiment output validation.
-   Category validation.
-   Usage limit calculations.
-   Tenant authorization helpers.
-   Retry classification.

## 16.2 Integration tests

Test:

-   API + PostgreSQL.
-   Workspace creation and membership.
-   Global search job creation.
-   Subreddit search job creation.
-   Duplicate post handling.
-   Duplicate comment handling.
-   Comment-parent relationships.
-   Sentiment persistence.
-   Analytics aggregation.
-   Deletion propagation.
-   Queue retries.

## 16.3 Tenant isolation tests

Create two workspaces:

-   Workspace A monitors Company A.
-   Workspace B monitors Company B.

Verify that Workspace A cannot access:

-   Workspace B's companies.
-   Workspace B's keywords and subreddits.
-   Workspace B's company mappings.
-   Workspace B's sentiment analysis.
-   Workspace B's reports and alerts.
-   Workspace B's usage information.

Test both API access and direct repository/RLS behavior.

## 16.4 Provider contract tests

Use mocked provider responses based on the actual provider
documentation. Maintain fixtures for:

-   Successful global search.
-   Successful subreddit search.
-   Empty results.
-   Multiple pages.
-   Missing optional fields.
-   Deleted/unavailable source content.
-   Rate-limit response.
-   Authentication failure.
-   Permission failure.
-   Timeout.
-   Provider server error.

Do not use production Reddit credentials in automated tests.

## 16.5 AI evaluation

Create a manually reviewed test set covering:

-   Positive feedback.
-   Negative feedback.
-   Neutral announcements.
-   Mixed opinions.
-   Sarcasm.
-   Negation.
-   Competitor comparisons.
-   Company-name ambiguity.
-   Unrelated mentions.
-   Spam.
-   Prompt-injection attempts inside Reddit content.

Track precision/recall by sentiment and category, plus confidence
calibration. Do not launch based solely on a few successful examples.

------------------------------------------------------------------------

# 17. Security, Privacy and Data Compliance

This product processes third-party user-generated content. Provider
terms and applicable law must be treated as product requirements.

Before commercial launch:

1.  Verify the provider's rights to supply the data and your rights to
    use it.
2.  Confirm that the API key/account plan permits commercial SaaS use.
3.  Confirm storage, display, redistribution, caching, and derived-data
    rules.
4.  Confirm whether content can be sent to OpenAI or another AI
    processor.
5.  Confirm deletion and retention obligations.
6.  Confirm attribution and source-link requirements.
7.  Confirm whether customer workspaces may share source data or derived
    insights.
8.  Obtain legal review of the provider contract and relevant Reddit
    policies.

Additional controls:

-   Keep API keys server-side.
-   Redact authorization headers and secrets from logs.
-   Encrypt secrets at rest.
-   Use least-privilege database credentials.
-   Use secure refresh-token storage and rotation.
-   Apply CSRF protection where cookie-based sessions are used.
-   Apply rate limits and input validation.
-   Audit administrative actions.
-   Avoid storing Reddit author identifiers unless necessary and
    permitted.
-   Do not infer identity or sensitive personal characteristics.
-   Build deletion propagation for source content and dependent
    analyses.
-   Do not assume anonymized or aggregated data is exempt from provider
    restrictions.
-   Do not train or fine-tune models on Reddit data without explicit
    permission.

The exact deletion schedule and retention periods must be taken from the
provider agreement and applicable policy, not guessed. If provider terms
require deletion within a specified period, the compliance worker and
launch tests must enforce that period.

------------------------------------------------------------------------

# 18. Operational Readiness

## 18.1 Metrics to collect

### Collection

-   Search jobs queued/completed/failed.
-   Provider request count.
-   Provider response latency.
-   Rate-limit responses.
-   Posts discovered.
-   Comments discovered.
-   Duplicate discovery count.
-   Backfill progress.
-   Collection freshness.

### AI

-   Analysis jobs queued/completed/failed.
-   Average analysis latency.
-   Token usage and cost.
-   Invalid structured output count.
-   Low-confidence percentage.
-   Relevance rejection rate.
-   Analysis backlog age.

### SaaS

-   Active workspaces.
-   Active monitored companies.
-   Usage per workspace.
-   Subscription status.
-   API error rate.
-   Dashboard latency.

## 18.2 Initial operational targets

These are proposed engineering targets to validate, not measured
guarantees.

  -----------------------------------------------------------------------
  Signal                              Initial target
  ----------------------------------- -----------------------------------
  API availability                    99.5% monthly MVP target

  API latency                         p95 under 500 ms for ordinary
                                      database-backed reads

  Queue failures                      Alert on sustained failures

  Collection freshness                Show last successful collection per
                                      configuration

  AI backlog                          Alert when eligible jobs remain
                                      unprocessed beyond configured
                                      threshold

  Database recovery                   Backups and a tested restore
                                      procedure

  Tenant isolation                    Zero cross-tenant access in
                                      automated tests
  -----------------------------------------------------------------------

Do not promise end-to-end collection freshness independently of the
provider's own API availability and rate limits.

## 18.3 Logging

Use structured logs with:

-   timestamp
-   level
-   service/process
-   workspace ID where appropriate
-   company ID
-   job ID
-   provider request ID
-   normalized error code
-   duration

Never log:

-   API keys
-   OAuth tokens
-   authorization headers
-   passwords
-   refresh tokens
-   unnecessary full Reddit content

------------------------------------------------------------------------

# 19. Deployment Plan

## 19.1 Initial infrastructure

  Service          Initial choice
  ---------------- -----------------------------------
  Frontend         Vercel or Docker/VPS
  API              Docker container
  Scheduler        Docker container
  Workers          Docker containers
  PostgreSQL       Managed PostgreSQL or secured VPS
  Redis            Managed Redis or secured VPS
  Reverse proxy    Nginx
  TLS              Valid SSL certificate
  CI/CD            GitHub Actions
  Error tracking   Sentry or equivalent
  Logs             Centralized structured logging

## 19.2 Deployment diagram

``` mermaid
flowchart TD
    USER[Browser] --> NGINX[Nginx / TLS]
    NGINX --> WEB[Next.js]
    NGINX --> API[Express API]

    API --> PG[(PostgreSQL)]
    API --> REDIS[(Redis)]

    SCHED[Scheduler] --> PG
    SCHED --> REDIS

    REDIS --> COLLECT[Collection Workers]
    REDIS --> AI[AI Workers]
    REDIS --> COMP[Compliance Workers]

    COLLECT --> PROVIDER[Reddit API Provider]
    AI --> OPENAI[OpenAI API]

    COLLECT --> PG
    AI --> PG
    COMP --> PG
```

## 19.3 Environments

Maintain separate:

-   Local development.
-   Staging.
-   Production.

Use separate API credentials where the provider supports it. Never copy
production secrets into local `.env` files or CI logs.

## 19.4 Release process

1.  Run lint and type checks.
2.  Run unit tests.
3.  Run database migration tests.
4.  Run tenant isolation tests.
5.  Build Docker images.
6.  Deploy to staging.
7.  Run provider contract tests with approved test credentials.
8.  Run smoke tests.
9.  Back up database before risky migrations.
10. Deploy production with a rollback plan.
11. Verify queue health, API errors, and collection freshness.

------------------------------------------------------------------------

# 20. Alternatives Considered

  -----------------------------------------------------------------------
  Alternative                         Decision
  ----------------------------------- -----------------------------------
  Microservices from day one          Not selected; unnecessary
                                      operational complexity for MVP

  One synchronous API request for     Not selected; long-running and
  Reddit collection                   rate-limited work belongs in queues

  Store all Reddit content separately Not selected as the default; source
  for every tenant                    records can be deduplicated with
                                      tenant-scoped mappings, subject to
                                      provider terms

  Analyze a whole thread as one       Not selected; user requires
  sentiment                           separate post and comment analysis

  Store all analytics only in Redis   Not selected; PostgreSQL remains
                                      durable source of truth

  Hardcode one Reddit provider        Not selected; use provider adapter
  throughout application              to support documented changes or
                                      provider migration

  Assume unlimited historical access  Not selected; use documented and
                                      approved provider capabilities
  -----------------------------------------------------------------------

------------------------------------------------------------------------

# 21. Risks and Mitigations

  -----------------------------------------------------------------------
  Risk                    Impact                  Mitigation
  ----------------------- ----------------------- -----------------------
  API key has limited     Collection features     Verify capabilities
  scopes                  unavailable             before building
                                                  dependent features

  Commercial usage not    SaaS cannot launch      Obtain written
  permitted               legally under current   commercial
                          access                  authorization

  Historical search       Backfill incomplete     Show actual available
  limited                                         range and collection
                                                  gaps

  API rate limiting       Delayed collection      Centralized limiter and
                                                  backoff

  Duplicate search        Inflated metrics        Stable IDs and source
  results                                         deduplication

  Company-name ambiguity  False feedback          Relevance detection and
                                                  aliases

  AI misclassification    Misleading reputation   Evaluation set,
                          metrics                 confidence and review

  AI processing cost      Unprofitable plans      Usage tracking and plan
                                                  quotas

  Deleted content         Compliance breach       Deletion propagation
                                                  and audits

  Tenant leakage          Critical security       RLS, scoped
                          incident                repositories and
                                                  isolation tests

  Provider changes API    Collection failure      Versioned adapter and
                                                  contract tests
  -----------------------------------------------------------------------

------------------------------------------------------------------------

# 22. Open Decisions Before Production

These details must be recorded after inspecting the exact provider
account and product documentation:

-   Exact provider/site name and API product/version.
-   Whether the current API key is for a personal, developer, or
    commercial account.
-   Exact global search endpoint and supported query syntax.
-   Exact subreddit search endpoint.
-   Whether comment replies are complete or paginated.
-   Maximum historical lookback.
-   Request quotas and concurrent request limits.
-   Commercial SaaS use permission.
-   Provider retention and deletion requirements.
-   Whether AI processing by an external processor is permitted.
-   Whether each workspace can use one shared provider credential or
    must provide its own.
-   Subscription/payment provider and initial pricing.

Do not hardcode these assumptions until they are verified.

------------------------------------------------------------------------

# 23. Final Implementation Order

The practical order is:

1.  Verify provider documentation, key, endpoints, rate limits, history,
    and commercial permissions.
2.  Initialize the monorepo and local Docker environment.
3.  Implement PostgreSQL migrations and tenant isolation.
4.  Implement authentication and workspace management.
5.  Implement monitored companies, keywords, and subreddit
    configuration.
6.  Build the Reddit provider adapter.
7.  Implement global and subreddit search workers.
8.  Implement post normalization, deduplication, and discovery
    attribution.
9.  Implement comment collection and historical backfill.
10. Implement individual post/comment relevance and sentiment analysis.
11. Implement analytics aggregation and dashboard APIs.
12. Build the Next.js dashboard and feedback explorer.
13. Implement alerts, reports, billing, and usage limits.
14. Implement deletion/retention workflows and operational monitoring.
15. Complete security, integration, and load tests before launch.

## First development milestone

The first working milestone should demonstrate this end-to-end flow
using the approved provider:

``` text
Create Workspace
      |
Add Company
      |
Add Global Keyword
      |
Select Subreddit
      |
Run Global + Subreddit Search
      |
Discover Reddit Post
      |
Deduplicate and Store Post
      |
Fetch and Store Comments
      |
Analyze Post Individually
      |
Analyze Each Comment Individually
      |
Save Sentiment and Categories
      |
Display Results in Company Dashboard
```

**Definition of done:** The flow works end-to-end, source IDs are
deduplicated, each eligible item has its own analysis status/result,
tenant boundaries are tested, and provider usage is within the approved
limits.

------------------------------------------------------------------------

# 24. Official/Provider Documentation Register

Keep a copy of the exact provider documentation links in the project
repository:

-   Provider home and API documentation: **\[Add exact provider
    documentation URL\]**
-   Provider authentication guide: **\[Add URL\]**
-   Search API documentation: **\[Add URL\]**
-   Comment/thread API documentation: **\[Add URL\]**
-   Pagination and rate-limit documentation: **\[Add URL\]**
-   Historical data documentation: **\[Add URL\]**
-   Commercial use and data-retention terms: **\[Add URL\]**
-   OpenAI API documentation: https://platform.openai.com/docs

For Reddit-originated data, also review the applicable official Reddit
Data API terms and policies and the provider's contract. The provider's
API key does not by itself establish permission for every downstream
use.

------------------------------------------------------------------------

# 25. Final Architecture Decision

The project will use a **multi-tenant modular monolith** with Next.js,
Express, PostgreSQL, Redis, BullMQ, a provider-specific Reddit adapter,
and OpenAI-based structured classification.

The collection engine will run global keyword and subreddit-specific
searches independently. Posts and comments will be stored as
deduplicated source records, mapped to monitored companies, and analyzed
individually. Historical collection will be bounded by the provider's
approved capabilities. All customer-visible data and derived analyses
will be protected by workspace-level authorization.

This document is the baseline for implementation, code review, Jira task
creation, database migrations, API development, and deployment planning.

**Do not launch commercial collection until provider permissions, data
handling, and AI processing rights are verified.**
