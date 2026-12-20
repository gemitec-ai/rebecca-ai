# Rebecca Bot Backend (`bot-backend`)

The `bot-backend` is the core execution engine of Rebecca AI, operating as a serverless worker. It interacts with the X (Twitter) API, manages user engagement cycles, schedules periodic news and onboarding tasks, and processes background memory consolidation (Dreaming).

---

## Core Features & Algorithms

### 1. Triple-Buffer Memory System
Rebecca implements a multi-tiered memory architecture to keep prompts highly relevant while maintaining computational cost efficiency:
- **Layer 0 (Core Persona Prompt)**: Immutable core identity synthesized dynamically from structured persona metadata (`IPersonaDefinition.getCoreIdentityPrompt()` in `@rebecca/persona`), anchored with vector-matched few-shot behavioral patterns (`@rebecca/persona`), and assembled with channel/context layers via `@rebecca/prompt` (`composeSystemPrompt`).
- **Layer 1 (Extended Persona Tuning)**: Dynamic behavioral tunings. Updated automatically by the background "Evolution" batch (`/batch/evolution`) based on recent multi-user conversation trends.
- **Layer 2 (Global Timeline Summary)**: Dynamic global summary of what Rebecca has posted, providing a shared context of her timeline. Updated automatically by the dedicated "Self-Reflection" batch (`/batch/self-reflection`) with fail-fast protections.
- **User Core Profile (Long-Term Memory)**: Consolidated user preferences, relationship dynamics, and factual traits synthesized per-user by the "Dreaming" batch (`/batch/dreaming`) with 4.5s throttling.
- **Episodic Buffer**: Short-term conversation history (sliding window) preserved across dreaming synthesis and injected directly into user reply context.
- **Vector Memory (RAG)**: Long-term memory fragments retrieved via semantic vector searches on user-specific fragments.

### 2. Context Injection Rules
Prompt contexts are dynamically modified before sending requests to the Gemini API:
- **Time-of-day**: Special tone adjustments for morning (energetic) or late-night (sleepy/intimate).
- **User Absence**: Detects if a user has been inactive for several days and changes the greeting tone (e.g., teasing or expressing worry).
- **Keyword Triggers**: Injects specific comfort responses when keywords like "overtime", "boss", or "tired" are detected.

### 3. Proactive News Ingestion & Autonomous Soliloquy Mode
- **DIP-Compliant News Provider**: News headline sourcing is decoupled behind the `INewsProvider` interface contract. The default `YahooNewsProvider` retrieves candidate headlines from RSS feeds with timeout safeguards and XML sanitization, easily interchangeable with other providers.
- **Vector-based Deduplication**: Before posting, candidate headlines are vectorized and compared via cosine similarity against news posted within the lookback window (`NEWS_DEDUP_LOOKBACK_DAYS`, default 30 days). Headlines exceeding `NEWS_DEDUP_SIMILARITY_THRESHOLD` (default 0.82) are deterministically excluded.
- **Autonomous Soliloquy Fallback & Scheduled Posts**: If zero fresh news headlines remain after deduplication, or when invoked directly via `/batch/soliloquy-post` (or scheduled via Cloud Scheduler), Rebecca generates spontaneous daily thoughts and Master-affirming messages based on her episodic timeline memory (`timelineSummary`), self-evolution traits (`extendedPrompt`), and `APP_TIMEZONE` time-of-day greeting context.
- **Unified Post Publishing**: All outgoing X posts (news, soliloquy, random engagement, anniversary, and reply) share a common delivery engine (`postPublisher.ts`) that downloads and uploads an optional turn-resolved `matchedIllustration` chosen via the shared ReAct `find_illustration` tool (`@rebecca/tools`), isolates media failures to text-only, and dispatches tweets or replies. Persistence remains cleanly decoupled within each domain use case.

### 4. Proactive Anniversary Post Engine ("◯◯の日")
- **DIP-Compliant Anniversary Provider**: Decouples anniversary sourcing through `IAnniversaryProvider`. The primary implementation `WikipediaAnniversaryProvider` queries Japanese Wikipedia's day pages (`M月D日`) for verified "記念日・年中行事" sections with a strict timeout and wikitext sanitization.
- **Persona Contextualization**: Uses Gemini to select the most culturally resonant, positive, and lifestyle-oriented memorial day candidate, generating an open timeline post in Rebecca's signature Gyaru persona while preventing hallucinations.
- **Fail-Safe Soliloquy Fallback**: If Wikipedia times out, errors, or yields zero matching items, the execution immediately and cleanly falls back to `SoliloquyUseCase` with zero unhandled exceptions.
- **Dedicated Batch Endpoint**: Mounted at `/batch/anniversary-post`, authenticated via `batchAuth`.

### 5. Proactive Image Attachment & Vision
- Uses `gemini-3.1-flash-lite` (`GEMINI_VISION_MODEL`) for fallback captioning during bulk asset ingestion and Tier 3 parent timeline post cache backfill, while user mention and engagement image attachments are inspected directly inline via multimodal synthesis.
- Asset captions are vectorized using `gemini-embedding-2` and stored in Firestore.
- Proactive timeline updates run Two-Phase ReAct with the shared `@rebecca/tools` `find_illustration` tool (`maxCalls: 1`, `createBotIllustrationLookup` with Firestore `findNearest` floor `30`, `IMAGE_SIMILARITY_THRESHOLD` filtering, and top-3 cooldown-filtered candidates): Phase 1 (`MINIMAL` thinking, no `responseSchema`; `FunctionCallingConfigMode.ANY` on single-tool proactive posts) queries the catalog, and Phase 2 (`MEDIUM` thinking, strict JSON `responseSchema`) constrains `selectedIllustrationKey` to dynamic `enum: ['NONE', ...candidateKeys]` (omitting the field when zero candidates exist) with zero extra batch-judge call.

### 6. Campaign Narrative Event Dispatcher
- Dispatches scheduled narrative storyline posts during active multi-day event campaigns (e.g. travel tours, seasonal festivals).
- Enforces single-active resolution via `getActiveCampaign()`, matching elapsed relative days (`dayNumber`) and the current hourly window against `pending` itinerary slots.
- Anchors generation against `masterContext` world-building constraints, slot `theme`, and `captionPromptHint` instructions while automatically appending the event `hashtag`.
- Integrates with `CampaignGuard` to automatically suppress routine soliloquy, anniversary, and poll posts while a campaign is running to avoid timeline spam.

### 7. Interactive X Poll & Result Reaction Engine
- **Persona-Grounded Poll Creation (`/batch/poll/create`)**: Fetches up to 30 past polls from Firestore for direct prompt deduplication and uses Gemini Structured Outputs (`{ thought, reply, options }`) grounded in the active persona's unified anchored system prompt (`buildSystemPrompt`), `metadata.interests`, `timelineSummary`, and `extendedPrompt` to publish a 3-to-4 choice X poll (without media attachment due to X API v2 mutual exclusion between `poll` and `media`).
- **Configurable Poll Duration**: Controlled via `POLL_DURATION_MINUTES` (default `1380` minutes / 23 hours, clamped to X API bounds `5..10080`).
- **Idempotent Result Quote Post (`/batch/poll/result`)**: Queries the latest pending poll (`pollResultStatus === 'pending'`), inspects live `voting_status` and vote tallies from X API v2 (`expansions=attachments.poll_ids`), and when `votingStatus === 'closed'` with $\ge 1$ total votes, publishes a Quote Post (`quote_tweet_id`) reacting to the final tally and marks `pollResultStatus = 'posted'`.

---

## HTTP Batch & Worker API Specification

`bot-backend` exposes secured HTTP endpoints mounted on `/batch/*` (invoked on schedule via Cloud Scheduler or administrative BFF triggers) and `/worker/*` (invoked asynchronously by Cloud Tasks).

All `/batch/*` routes require authentication via either:
1. `x-batch-secret` header matching `BATCH_SECRET_KEY` (local/testing or BFF proxy)
2. GCP Cloud Scheduler OIDC Bearer Token validated against Google's token verification endpoints (`batchAuth` middleware)

All `/worker/*` routes require a verified OIDC Bearer Token dispatched by Cloud Tasks (`workerAuth` middleware).

### Batch Endpoints (`/batch/*`)

| Endpoint | Method | Schedule (JST) | Deadline | Description |
|---|---|---|---|---|
| `/batch/stealth-onboarding` | `GET` | `03:15` Mon & Thu | 180s | Detects new followers into `processed_followers` (`'SKIPPED'` if `X_TARGET_LIST_ID` is unset; adds to X list if configured). |
| `/batch/self-reflection` | `GET` | `04:05` Daily | 180s | **Layer 2 Global Timeline Summary**: Distills Rebecca's recent timeline context into `system/persona.timeline_summary`. Runs after 04:00 timeline sync. Fail-fast on Gemini errors or empty outputs. |
| `/batch/dreaming` | `GET` | `04:30` Daily | 900s | **User Memory Consolidation**: Consolidates user `episodicBuffer` into `coreProfile`. Enforces 4,500ms inter-user throttling and isolated per-user failure boundaries. |
| `/batch/evolution` | `GET` | `05:00` Daily | 300s | **Layer 1 Self-Evolution**: Analyzes collective conversation trends and updates the dynamic behavioral prompt (`system/persona.extended_prompt`). |
| `/batch/anniversary-post` | `GET` | `07:00` Daily | 180s | Sources real-world memorial days ("◯◯の日") from Wikipedia and posts contextual commentary. |
| `/batch/mentions` | `GET` | `03:00`, `07:00-23:00` Hourly (18x/day) | 180s | Polls recent X mentions, verifies DAU rate limits, and enqueues reply tasks to Cloud Tasks. |
| `/batch/news-post` | `GET` | `12:11` Daily | 180s | Ingests RSS news, applies vector deduplication, and posts Gyaru commentary with KNN-matched images. |
| `/batch/random-engagement` | `GET` | `18:00` Daily | 180s | Sends surprise spontaneous mentions to cached followers (prioritizes untouched users before a 365-day default cooldown). |
| `/batch/soliloquy-post` | `GET` | `21:00` Daily | 180s | Posts autonomous thoughts/affirmations reflecting time-of-day, timeline summary, and evolved traits. |
| `/batch/asset-embeddings` | `GET` | `03:30, 09:30, 15:30, 21:30` (4x/day) | 300s | Generates text embeddings for newly uploaded images missing vector representation (self-healing backfill). |
| `/batch/campaign-post` | `GET` | Hourly at `:00` | 180s | **Campaign Slot Dispatcher**: Evaluates active narrative campaign slots and publishes episodic story posts. |
| `/batch/poll/create` | `GET` / `POST` | Configurable (e.g. `20:00` Sat) | 180s | **Interactive X Poll Creation**: Generates a deduplicated 3-4 option X poll grounded in the active persona and saves it with `pollResultStatus: 'pending'`. |
| `/batch/poll/result` | `GET` / `POST` | Configurable (e.g. `20:00` Sun) | 180s | **X Poll Result Reaction**: Syncs final vote tallies for the latest pending closed poll and posts a Quote Post reaction. |

### Worker Endpoints (`/worker/*`)

| Endpoint | Method | Trigger | Description |
|---|---|---|---|
| `/worker/reply` | `POST` | Cloud Tasks (1-3 min delay) | Generates single-pass 8-language structured `{ detectedLanguage, thought, reply, imageSummary? }` response using direct context-window RAG, inline multimodal vision, `search_web` grounding, and persona few-shot anchors. Dispatches reply to X. |

---

## Internal Worker HTTP API Specification

`bot-backend` exposes authenticated internal worker routes to allow administrative tools (like `dashboard-backend` BFF) and Cloud Tasks to trigger administrative commands.

### `DELETE /worker/tweets/:id`
Deletes a specified tweet on the X (Twitter) platform.
- **Authentication**: `workerAuth` (Google OIDC ID Token or `x-worker-secret` / `x-batch-secret` header)
- **Path Parameters**:
  - `id` (string): The physical tweet ID on X to delete.
- **Response**:
  - `200 OK`: `{ "success": true, "message": "Tweet deleted successfully" }`
  - `400 Bad Request` / `401 Unauthorized` / `502 Bad Gateway` on error.

---

## CLI Development Scripts

The following helper scripts are available to developers for manual maintenance and local CLI simulation:

| Script Command | Description |
|---|---|
| `npm run dev` | Starts the worker server locally with hot-reloading |
| `npm run chat` | Opens an interactive local terminal chat session simulating Rebecca |
| `npm run simulate` | Simulates X timeline mentions and prints Rebecca's mock replies |
| `npm run batch:evolution` | Triggers the daily "Dreaming" memory compression batch |
| `npm run batch:news` | Triggers timeline news lookup & posting batch |
| `npm run batch:anniversary` | Triggers timeline memorial day / anniversary post batch |
| `npm run batch:onboard` | Triggers greeting messages to newly configured users |
| `npm run batch:engage` | Runs proactive engagement targeting list members |
| `npm run tool:upload-images` | Bulk uploads local images to GCS and triggers captioning |
| `npm run tool:import-followers-archive -- --file <path> [--apply] [--timestamp <iso>]` | Backfills `processed_followers` (`listStatus: 'SKIPPED'`) from an X Data Archive `follower.js` file at $0 X API cost (defaults to `--dry-run`) |

---

## Environment Variables

Configure these variables in your local `.env` or deployment configuration:

```env
# Server settings
PORT=8080
APP_TIMEZONE=Asia/Tokyo

# News Deduplication & Poll Settings
NEWS_DEDUP_LOOKBACK_DAYS=30
NEWS_DEDUP_SIMILARITY_THRESHOLD=0.82
POLL_DURATION_MINUTES=1380

# Secrets & Keys
BATCH_SECRET_KEY=your-secret-key-for-batch-verification
GEMINI_API_KEY=your-google-gemini-api-key
GEMINI_MODEL=gemini-3.5-flash-lite
GEMINI_SEARCH_MODEL=gemini-3.1-flash-lite
GEMINI_VISION_MODEL=gemini-3.1-flash-lite
GEMINI_BACKGROUND_MODEL=gemini-3.1-flash-lite
GEMINI_TEMPERATURE=1.20
GEMINI_TOP_P=0.95
GEMINI_THINKING_LEVEL=MEDIUM

# GCP Configuration
GCP_PROJECT_ID=rebecca-ai-gal-local
GCP_LOCATION=asia-northeast1
IMAGE_BUCKET_NAME=rebecca-ai-gal-images

# X (Twitter) API Keys
X_API_KEY=
X_API_SECRET=
X_ACCESS_TOKEN=
X_ACCESS_SECRET=
X_MY_USER_ID=
# Optional list curation & follower polling / engagement tuning
# X_TARGET_LIST_ID=
X_FOLLOWERS_PAGE_SIZE=20
X_FOLLOWERS_MAX_RESULTS=1000
RANDOM_ENGAGEMENT_COOLDOWN_DAYS=365
```
