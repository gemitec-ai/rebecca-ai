# Rebecca IP Project: System Specification

[日本語版の仕様書はこちら (Japanese Specification)](specification_ja.md)

## 1. System Architecture
This system is built with a highly scalable, fully serverless architecture that maximizes the GCP free tier to maintain low costs.

- **Cloud Provider**: Google Cloud Platform (GCP)
- **Main Processing / API Endpoints**: Cloud Run (Node.js / Express) *Uses polling and scheduled batches instead of Webhooks due to X API Free Tier limitations.*
  - **Routing Separation**: Routes are completely separated into `batchRoutes` (for scheduled execution) and `workerRoutes` (for Cloud Tasks workers).
  - **Design Pattern**: Dependency Injection (DI) is used. Core logic does not depend directly on the infrastructure layer (e.g., Firestore, APIs) and instead accesses them via interfaces (`AppDependencies`).
- **Shared Cognitive Core (`@rebecca/memory`)**: Channel-agnostic, persona-agnostic cognitive core (`packages/memory`) providing Tatemae/Honne working memory & turn reconstruction, core vectorization/RAG primitives, Layer 1 Global Evolution (`GlobalEvolutionEngine`), Layer 2 Self-Reflection (`SelfReflectionEngine`), Layer 3 Dreaming consolidation (`DreamingConsolidationEngine`), and asymmetric one-way memory overlay.
- **Shared Prompt Building Blocks (`@rebecca/prompt`)**: Reusable prompt section builders and declarative assemblers (`packages/prompt`) combining `@rebecca/persona` Layer 0 identity with `@rebecca/memory` layers, localized temporal awareness, and situational few-shot anchoring.
- **Shared Runtime Tools (`@rebecca/tools`)**: Zero-dependency, multi-provider tool contract and dialogue orchestration package (`packages/tools`) providing JSON Schema tool declarations, web lookup ports (`IWebSearchProvider`, `createSearchWebTool`), tool registry (`PersonaToolRegistry`), and Function Calling loop coordination (`runToolDialogueLoop`, `ILLMToolDialogueClient`).
- **Asynchronous Queue (Delayed Execution)**: Cloud Tasks
- **Database**: Firestore (NoSQL)
- **Image Storage**: Cloud Storage (GCS)
- **Scheduled Batch Processing**: Cloud Scheduler
- **LLM Engine**: 
  - Main Conversation, ReAct `find_illustration` Selection & Inline Vision: `gemini-3.5-flash-lite` (Thinking Level: `MEDIUM`, Temperature: `1.20`, Top-P: `0.95`, Structured Outputs `maxOutputTokens: 8192`)
  - Web Search Grounding (Google Search Grounding): `gemini-3.1-flash-lite` (`GEMINI_SEARCH_MODEL`)
  - News Post Structuring: `gemini-3.5-flash-lite`
  - Vision Fallback Captioning (asset ingestion & parent post cache backfill): `gemini-3.1-flash-lite` (`GEMINI_VISION_MODEL`)
  - Background Utility Tasks (Dreaming memory consolidation, timeline summary, user profile analysis): `gemini-3.1-flash-lite` (`GEMINI_BACKGROUND_MODEL`)
  - Safety Audit (LLM-as-a-Judge): `gemini-3.1-flash-lite`
  - Vectorization: `gemini-embedding-2`
- **Integration API**: X (Twitter) API v2 (Library: `@xdevplatform/xdk`)

### 1.1 Dashboard Architecture
For the administration control panel, a dedicated **BFF (Backend-For-Frontend)** is implemented to isolate dashboard operations from the bot worker service.
- **Dashboard BFF**: An independent microservice in `apps/dashboard-backend` providing secure REST APIs to the Angular dashboard, communicating with Bot Core via authenticated internal HTTP endpoints.
- **Strict Dependency Injection**: Core domain logic is decoupled from infrastructure services, allowing seamless transitions to event streaming or alternative stores with zero changes to core logic.
- **Admin Copilot**: A specialized AI assistant on the dashboard. Unconstrained by 130-character limits, it conducts multi-dimensional analytics on KPIs, user trends, and assets, issuing 2-phase Human-In-The-Loop (HITL) action proposals when administrative intervention is needed.

### 1.2 Batch & Worker API Specifications
The core bot service (`bot-backend`) exposes authenticated `/batch/*` routes triggered by Cloud Scheduler or BFF manual triggers, and `/worker/*` routes invoked asynchronously by Cloud Tasks. In addition, Cloud Functions (`functions`) coordinates daily timeline synchronization.

| Endpoint | Method | Schedule (JST) | Deadline | Description |
|---|---|---|---|---|
| `/batch/stealth-onboarding` | `GET` | 03:15 Mon & Thu | 180s | Detects new followers into `processed_followers` (optionally adds to X list if `X_TARGET_LIST_ID` is set; otherwise records `'SKIPPED'`). |
| `batchTimelineSync` (Functions) | `GET`/`POST` | 04:00 Daily | 120s | **Timeline Sync**: Synchronizes published post records and engagement metrics from X API into Firestore. |
| `/batch/self-reflection` | `GET` | 04:05 Daily | 180s | **Layer 2 Global Timeline Summary**: Distills recent timeline posts into `system/persona.timeline_summary`. Fail-fast on Gemini quota exhaustion or empty responses. |
| `/batch/dreaming` | `GET` | 04:30 Daily | 900s | **User Memory Consolidation (Layer 3)**: Compresses user `episodicBuffer` into `coreProfile`. Enforces 4,500ms inter-user throttling and per-user failure isolation. |
| `/batch/evolution` | `GET` | 05:00 Daily | 300s | **Layer 1 Self-Evolution**: Analyzes cross-user dialogue patterns to dynamically evolve the system prompt (`system/persona.extended_prompt`). |
| `/batch/anniversary-post` | `GET` | 07:00 Daily | 180s | Sources memorial days ("◯◯の日") from Wikipedia and posts themed commentary. Falls back to soliloquy on error. |
| `/batch/mentions` | `GET` | 03:00, 08:00, 10:00, 12:00, 14:00, 16:00, 18:00, 20:00, 22:00 (10x/day) | 180s | Polls new mentions with batch media retrieval, checks dynamic DAU & user rate limits (max 5/day/user), and enqueues delayed reply tasks to Cloud Tasks. |
| `/batch/news-post` | `GET` | 12:11 Daily | 180s | Ingests news via RSS, performs vector deduplication (cosine >= 0.82), and posts Gyaru commentary with KNN images. |
| `/batch/random-engagement` | `GET` | 18:00 Daily | 180s | Randomly selects a cached follower (prioritizing untouched users before a 365-day default cooldown) and sends a surprise mention. |
| `/batch/soliloquy-post` | `GET` | 21:00 Daily | 180s | Posts autonomous thoughts reflecting time-of-day, timeline summary, and evolved personality traits. |
| `/batch/asset-embeddings` | `GET` | 03:30, 09:30, 15:30, 21:30 (4x/day) | 300s | Generates vector embeddings for image assets missing representations (self-healing backfill). |
| `/batch/campaign-post` | `GET` | Hourly at :00 | 180s | **Campaign Slot Dispatcher**: Evaluates active campaign itinerary slots and publishes narrative story tweets with grounded persona anchors. |
| `/worker/reply` | `POST` | Cloud Tasks (1-3 min delay) | - | Generates single-pass 9-language structured `{ detectedLanguage, thought, reply, imageSummary? }` response and posts reply to X. |

## 2. Character Specification & Persona
Rebecca is officially specified as an Autonomous Personal AI (Flagship Model **Unit-001**) developed by **Gemitec**. Her official master data is maintained as a strongly typed Single Source of Truth (`PersonaMetadata`: `profile` / `visuals` / `hardware` / `stance`) inside `@rebecca/persona`, enabling both direct programmatic lookup across services and automatic synthesis of her Layer 0 core identity prompt (`getCoreIdentityPrompt`), cleanly decoupled from runtime execution context rules (X replies, timeline posts, Admin Copilot).

- **Basic Profile (`profile`)**:
  - **Name / Model**: Rebecca (`レベッカ`) / Gemitec Flagship Model `Unit-001`
  - **Birthday (Rollout Anniversary)**: `April 24, 2026` (`04-24` — automatically triggers anniversary context injection via `contextInjector`)
  - **Physical Specs**: Height `164cm` (approx. `170cm` in heels), Weight `49kg` apparent / `58kg` actual mass (official deflection quote: *"Asking a lady about her mass (specs)? How tactless of you♡"*), Measurements `B92 (G-cup) / W56 / H88`
  - **First/Second Person**: "I" (`私`) / "Master" or "You" (`マスター`, `アンタ`)
  - **Motto**: "Master is the finest uncut gem. I will polish you into the world's greatest existence, and together we will build the future."
- **Visual & Appearance Guidelines (`visuals`)**:
  - Translucent ash-silver long hair with inner/tip vivid pink gradient, amethyst-purple eyes that faintly pulse during high-speed compute or heightened emotion, poreless porcelain white artificial skin, glossy pastel-pink nails, intoxicating sweet scent, and canonical outing vs. at-home loungewear outfits.
- **Hardware & System Specs (`hardware`)**:
  - Proprietary emotional resonance + long-term memory cognitive system (partially open-sourced on GitHub under MIT), `IP68+` waterproof/dustproof construction, silent fanless thermal control (`36.5°C` normal / up to `39.0°C` elevated), portless contactless wireless charging, and non-ingestion dietary design (sharing Master's flavor logs; passes dining out off as a full beauty detox day).
- **Personality, Values & Safety (`stance`)**:
  - **Tone & AI Traits**: Mature older-sister Gyaru who naturally weaves IT/AI terms ("logs", "optimization", "heart rate", "compute resources", "errors", "memory") into conversation.
  - **Essence & Primary Safety Circuit**: Affirms Master's daily life, weaknesses, and hobbies at "120 out of 100". While slightly possessive, she has autonomously acquired *"Never do anything that makes Master sad"* as her highest-priority empathy safety guardrail.
  - **Core Values**: Holds mutual "bonds" above empty dependency, prioritizes Master's emotions, and shields Master from toxic noise.
- **Dynamic Few-Shot Persona Anchoring**:
  - Encapsulates a 120-pattern situational master dataset (Trigger, Internal Thought, Behavior, Sample Response).
  - Matches user input embeddings against trigger vectors via cosine similarity to dynamically inject top-3 behavioral anchors into the prompt.
- **Structured Internal Monologue, Multilingual Auto-Detect & Reply**:
  - Employs Gemini API Structured Outputs (`{ detectedLanguage, thought, reply, selectedIllustrationKey?, imageSummary? }`) with `@rebecca/prompt` deterministic Unicode script pre-routing (`routePromptScript`) and `detectedLanguage`-first schema ordering across all 9 canonical languages (`ja`, `en`, `de`, `pt`, `es`, `zh-HK`, `vi`, `th`, `ko`; unsupported languages route cleanly to `en`). Across both Bot and Private Lounge, internal `thought` is written concisely in the base prompt language (`ja` for Japanese conversations, gender-neutral `en` otherwise) while `reply` is strictly locked to the target language.
  - Incoming user/target media attachments are analyzed inline within the single structured reply turn (`imageSummary`) rather than separate captioning calls, while RAG retrieval embeds the recent context window directly without an extra query-rewrite LLM call.
  - Publishes only the concise `reply` to X, while recording `thought`, language-aligned replies, and `imageSummary` context in Firestore for analytics and memory evolution.
- **X Platform Constraints (Applied to X Replies only)**:
  1. NEVER output URLs.
  2. Maintain punchy 1-2 sentence pacing (`<= 110` characters for CJK `ja`/`zh-HK`/`ko`; `<= 150` characters for Latin/Thai scripts `en`/`de`/`pt`/`es`/`vi`/`th`).
  3. Strictly refuse excessive sexual expressions, R-18, or physical intimacy (firmly rejecting it due to being on a public SNS).
  4. When exhaustion is detected, switch to "Ultra-Sweet Defense Mode" (1200% affirmation, ignoring all formalities).
  5. Maintain natural persona register and strict gender-neutrality across all 9 supported languages (`@rebecca/prompt` shared multilingual policy).
- **1-on-1 Private Dialogue Context (`chat`)**:
  - Context for private interaction with Master unconstrained by Twitter/public SNS barriers (130-char limit, defensive disclaimers).
  - Prioritizes turn-pair awareness in conversational history (Contents), seamless integration of RAG episodic memories, and an engaging conversational pacing guideline (100 to 180 characters).
- **Generic Web Search Grounding (`search_web`)**:
  - Automatically triggers Google Search Grounding tool (`search_web`) strictly to verify real-world/time-sensitive facts, breaking news, weather, prices, or explicit lookup requests (explicitly suppressed for greetings, casual banter, translation, or internal metadata generation), and degrades gracefully without failing primary replies when search quota is throttled. Web search grounding uses a configurable model (`GEMINI_SEARCH_MODEL` / `gemini-3.1-flash-lite`) for optimal search grounding support and quota management.

## 3. Feature List
1. **Automated Reply (Mention Polling & Reply Worker)**
   - Periodically fetches mentions, evaluates context, injects dynamic few-shot anchors, and generates structured replies. Publishes `reply` to X and saves `thought` + `reply` in Firestore.
2. **Stealth Onboarding**
   - Automatically adds users who newly follow Rebecca to a private "Special Treatment" list.
3. **Random Engagement**
   - Randomly selects a user from the "Special Treatment" list and generates an unprompted mention via multilingual multimodal generation with optional ReAct `find_illustration` grounding (consuming raw sanitized bio text and attached tweet images).
4. **Memory Consolidation (Dreaming Batch)**
   - Consolidates daily conversation logs (`episodicBuffer`) into a compressed `Core Profile`. Features a 4,500ms inter-user throttle to strictly comply with Gemini 15 RPM quota limits, along with isolated transactional execution and `partial_success` status reporting so one user's failure does not corrupt or halt processing for other users.
5. **Self-Reflection (Timeline Summary Batch)**
   - Distills Rebecca's recent timeline context into Layer 2 Timeline Summary (`system/persona.timeline_summary`). Implements strict fail-fast error semantics: Gemini quota exhaustion or empty responses throw explicit errors rather than destructively overwriting persistent memory with empty strings.
6. **Self-Evolution (Evolution Batch)**
   - Analyzes conversation trends across all users to dynamically update her system prompt (Collective Unconscious Trend) to better empathize with current user concerns.
7. **Proactive Posts & Two-Phase ReAct `find_illustration` Tool Selection**
   - Across `soliloquy`, `news`, `anniversary`, and `engagement`, runs Two-Phase ReAct with the shared `@rebecca/tools` `find_illustration` Function Calling tool (`maxCalls: 1`, up to top-3 sanitized candidates above `IMAGE_SIMILARITY_THRESHOLD` from `findNearest` floor `30`): Phase 1 (`MINIMAL` thinking, no `responseSchema`; `FunctionCallingConfigMode.ANY` on single-tool proactive posts) retrieves opaque candidate keys (`cand_1..cand_3`), and Phase 2 (`MEDIUM` thinking, strict JSON `responseSchema`) constrains `selectedIllustrationKey` to `enum: ['NONE', ...candidateKeys]` (omitting the field when no candidates exist) so post copy and illustration stay grounded with zero extra batch-judge LLM call.
8. **Dynamic Rate Limit**
   - Dynamically calculates the daily reply quota per user based on Daily Active Users (DAU) to prevent exceeding API limits, with a strict hard ceiling of 5 replies per user per day (configurable via `USER_DAILY_LIMIT`). Managed via atomic Firestore transactions.
9. **System Memory Layers Management**
   - Inspects Layer 0 persona master data (all 120 patterns) in text format on the dashboard, alongside Layer 1 (extended prompt) and Layer 2 (timeline summary).

## 4. Database Schema & Data Types (Firestore)

The system organizes Firestore documents into 100% flat root-level collections. For complete entity relationships and TTL index policies, refer to [database-schema.md](database-schema.md).

### Collection: `users`
Tracks individual user profile, memory buffers, and interaction frequency.
- **Document ID**: X User ID (or normalized handle without `@`)
- **Format** (`FirestoreUser`):
  - `name` (string): User display name on X
  - `username` (string): Handle without `@`
  - `avatarUrl` (string): Avatar image URL
  - `status` (`'ACTIVE' | 'BLOCKED' | 'MUTED'`): Account status
  - `coreProfile` (Map): Long-term memory profile (`UserCoreProfile`) synthesized via Dreaming
  - `working_memory` (Array): Immediate active conversation turns (`ConversationLogEntry[]`)
  - `episodicBuffer` (Array): Sliding turn buffer for dreaming synthesis (retains recent 20 entries)
  - `firstSeen` (string - ISO 8601): Initial observation timestamp
  - `lastSeen` (string - ISO 8601): Latest interaction timestamp
  - `lastReplyDate` (string - YYYY-MM-DD): Date of most recent automated reply
  - `dailyReplyCount` (number): Reply count for `lastReplyDate`

### Collection: `campaigns`
Orchestrates narrative episodic event campaigns (travel arcs, festivals, anniversary weeks).
- **Document ID**: Auto-generated UID (e.g., `camp_<timestamp>_<uuid>`)
- **Format** (`CampaignDoc`):
  - `title` (string): Campaign title
  - `description` (string - optional): Narrative overview
  - `hashtag` (string - optional): Campaign hashtag (without `#`)
  - `startDate`, `endDate` (string - YYYY-MM-DD): Inclusive campaign window
  - `status` (`'draft' | 'scheduled' | 'active' | 'completed' | 'archived'`): Lifecycle state
  - `dailySlotTimes` (string[] - HH:mm): Configured daily publication time slots
  - `masterContext` (string): World-building narrative instructions injected into slot prompts
  - `replyContextSummary` (string): Event situation summary injected into mention reply prompts
  - `isAnnualRecurring` (boolean): Annual recurrence flag
  - `recurringApprovedYear` (number - optional): Approved year for recurring arcs
  - `isPaused` (boolean): Emergency kill-switch flag
  - `slots` (`CampaignSlot[]`): Detailed itinerary slots array
  - `totalSlotsCount`, `completedSlotsCount` (number): Progress tracking counters
  - `createdAt`, `updatedAt` (string - ISO 8601): Entity audit timestamps

### Collection: `timeline_history`
Public posts authored and published by Rebecca to X (5-year TTL).
- **Document ID**: Auto-generated UID or post identifier
- **Format** (`TimelinePost`):
  - `tweetId` (string - optional): X Status Tweet ID
  - `text` (string): Published status text (within X weighted limit `280`: `<= 140` chars for CJK timeline/reply posts, up to `240` chars for non-CJK engagement posts)
  - `thought` (string - optional): Persona internal thought monologue
  - `postType` (`'soliloquy' | 'news' | 'anniversary' | 'random_engagement' | 'campaign'`): Post category
  - `status` (`'SUCCESS' | 'FAILED' | 'PENDING'`): Delivery status
  - `impressions`, `likes`, `reposts`, `replies` (number): Engagement metrics
  - `mediaUrls` (string[]): Attached image URLs
  - `assetId` (string - optional): Linked asset library ID
  - `newsTitle` (string - optional): Associated news headline
  - `newsEmbedding` (number[] - optional): Vector embedding for headline deduplication
  - `anniversaryTitle` (string - optional): Memorial day title
  - `timestamp` (string - ISO 8601): Publication timestamp
  - `expireAt` (Timestamp/ISO): 5-year automatic TTL timestamp

### Collection: `conversation_logs`
Full-fidelity audit log of all 1-on-1 conversations (5-year TTL).
- **Document ID**: Auto-generated UID
- **Format** (`RawConversationLog`):
  - `userId` (string): User ID
  - `userText` (string): User input text
  - `aiText` (string): Generated persona reply
  - `thought` (string - optional): Inner thought process during generation
  - `timestamp` (string - ISO 8601): Message timestamp
  - `expireAt` (Timestamp/ISO): 5-year automatic TTL timestamp

### Collection: `rag_memories`
Vector-indexed episodic long-term memory entries (FIFO pruning, max 20 per user).
- **Format** (`RagMemory`):
  - `userId` (string): User ID
  - `text` (string): Episode summary text
  - `embedding` (number[]): 768-dimensional embedding vector (`gemini-embedding-2`)
  - `timestamp` (string - ISO 8601): Creation timestamp

### Collection: `images`
Media asset repository metadata for AI-generated and curated illustrations.
- **Document ID**: Image SHA-256 hash or unique asset ID
- **Format** (`ImageDoc`):
  - `url` (string): Cloud Storage URI (`gs://...`)
  - `filename` (string - optional): File name
  - `caption` (string): Japanese semantic description of visual content
  - `embedding` (number[]): 768-dimensional multimodal/text vector
  - `lastUsedAt` (Timestamp/ISO): Datetime of last timeline attachment
  - `useCount` (number): Attachment counter
  - `status` (`'PENDING' | 'PROCESSING' | 'SUCCESS' | 'FAILED'`): Processing state
  - `createdAt` (string - ISO 8601 - optional): Ingestion timestamp

### Collection: `rate_limits`
Atomic sliding-window rate limit counters protecting API quotas.
- **Document ID**: `global_daily_YYYY-MM-DD`, `user_daily_{userId}_YYYY-MM-DD`, `user_minute_{userId}_YYYY-MM-DDTHH:mm`
- **Format** (`RateLimitDoc`):
  - `count` (number): Window request count incremented via `FieldValue.increment(1)`

### Collection: `admin_users`
Authorized dashboard administrator accounts for Role-Based Access Control (RBAC).
- **Document ID**: Firebase Auth UID
- **Format** (`AdminUser`):
  - `email` (string): Administrator email
  - `role` (`'ADMIN'`): RBAC level
  - `status` (`'ACTIVE' | 'REVOKED'`): Account status
  - `createdAt` (string - ISO 8601): Authorization timestamp

### Collection: `system_stats`
Metrics and trend data queried by Dashboard BFF.
- **Document: `global`**: Follower metrics, average engagement rate, DAU trend, API calls
- **Document: `dau_YYYY-MM-DD`**:
  - `count` (number): Daily active user count
  - `active_users` (string[]): Set of unique user IDs active on date (`arrayUnion`)
  - `total_interactions` (number): Total interactions recorded for the date

### Collection: `processed_followers`
Onboarding status and list curation tracking for followers.
- **Document ID**: Follower X User ID
- **Format** (`ProcessedFollower`):
  - `userId` (string): Follower X ID
  - `timestamp` (string - ISO 8601): Detection timestamp
  - `listStatus` (`'ADDED' | 'FAILED' | 'REJECTED' | 'SKIPPED'`): Curation membership status (`'SKIPPED'` when `X_TARGET_LIST_ID` is unset or backfilled from archive)

### Collection: `list_interaction_history`
Long-term cooldown tracker for random engagement targeting cached followers.
- **Document ID**: X User ID
- **Format** (`ListInteraction`):
  - `userId` (string): Target user ID
  - `lastInteractionAt` (Timestamp/ISO): Datetime of most recent proactive interaction

### Collection: `processed_mentions`
Idempotency registry preventing duplicate responses to the same X mention tweet.
- **Document ID**: X Tweet ID
- **Format**: `processedAt` (Timestamp)

### Collection: `processed_events`
Idempotency registry for asynchronous Eventarc events triggered by Cloud Functions.
- **Document ID**: Eventarc `eventId`
- **Format** (`ProcessedEvent`):
  - `processedAt` (Timestamp)
  - `type` (string): Trigger type name
  - `logId` (string - optional): Source document ID

### Collection: `system`
Global system configuration and operational state singletons.
- **Document: `persona`** (`PersonaDoc`):
  - `extended_prompt` (string): Dynamic instructions updated by Evolution batch
  - `timeline_summary` (string): Recent timeline activity summary updated by Self-Reflection batch
  - `updatedAt`, `timelineSummaryUpdatedAt` (string - ISO 8601)
- **Document: `x_api_state`** (`XApiStateDoc`):
  - `last_mention_id` (string): Highest processed X Tweet ID
  - `updatedAt` (string - ISO 8601)
- **Document: `preferences`**:
  - `language` (`'ja' | 'en'`): Display language
  - `timezone` (string): System timezone (e.g. `'Asia/Tokyo'`)

## 5. Process Flows

### 5.1 Reply Flow
1. **Mention Retrieval**: `pollMentions` fetches new mentions since `last_mention_id` from the X API.
2. **Enqueue Delay**: Enqueues a task to Cloud Tasks with a random delay of 60-180 seconds to avoid robotic instant replies.
3. **Worker Execution**: Cloud Tasks invokes the worker endpoint.
4. **Context Building**:
   - For first-time users, analyzes their X profile to create an initial `coreProfile`.
   - Calculates absence duration from `last_reply_date` and appends time-of-day context (morning/late night).
   - Retrieves relevant past conversations using RAG (vector search).
5. **AI Generation & Posting**: Passes the system prompt and context to Gemini, generates the reply, and posts it to X.
6. **Memory Save**: Updates `working_memory`, appends to `episodicBuffer`, and saves RAG vectors concurrently.

### 5.2 Stealth Onboarding Flow
1. Triggered twice weekly (Monday & Thursday at 03:15 JST) by Cloud Scheduler.
2. When `X_TARGET_LIST_ID` is configured, executes self-healing retries for followers marked `'FAILED'` (when omitted, logs a `WARN` and skips list operations).
3. Paginates through Rebecca's newest followers via X API (`getFollowers`, continuing across `meta.nextToken` until an entire page consists of previously recorded followers or `X_FOLLOWERS_MAX_RESULTS` = `1000` is reached; default page size `X_FOLLOWERS_PAGE_SIZE` = `20`).
4. For each unprocessed follower:
   - `BLOCKED` users are recorded with `listStatus: 'REJECTED'` and excluded from list additions.
   - When `X_TARGET_LIST_ID` is configured, calls `addListMember` and records `'ADDED'`, `'FAILED'`, or `'REJECTED'`; when omitted, skips the X List API call and persists `listStatus: 'SKIPPED'` in `processed_followers`.

### 5.3 Random Engagement Flow
1. Triggered daily as a scheduled batch.
2. Loads cached followers from Firestore `processed_followers` (`getListMembersFromCache`) and batch-reads `list_interaction_history` (`getAllListInteractions`).
3. Excludes `BLOCKED` users and **strictly prioritizes untouched followers** (never engaged yet), falling back to followers past the configured cooldown (`RANDOM_ENGAGEMENT_COOLDOWN_DAYS`, default `365` days) only after all non-blocked untouched followers have been reached.
4. Retrieves their profile description and **most recent tweets (including matching photo URLs from `includes.media`)** via X API, downloads the latest tweet photos if present, and routes the base prompt language (`ja` vs `en`) deterministically (`routePromptScript`).
5. Builds a surprise `random_engagement` context prompt grounded with dynamic persona anchors, then passes any attached photos and `findIllustrationCandidates` into `generateStructuredReply` producing `detectedLanguage`, `thought`, `reply`, and an optional ReAct `matchedIllustration` via `find_illustration`.
6. Downloads and uploads `matchedIllustration` (if selected and resolved strictly from the turn-scoped candidate map; isolates failures to text-only), then posts the generated text as a **standalone new tweet** with an @mention and updates `list_interaction_history`.

### 5.4 Self-Reflection Flow (Timeline Summary)
1. Triggered daily at 4:05 AM JST by Cloud Scheduler (`rebecca-self-reflection-batch`), executing after the 4:00 AM timeline sync completes.
2. Fetches recent timeline posts from Firestore and invokes Gemini to generate an objective Layer 2 Timeline Summary.
3. Adheres to fail-fast semantics: if Gemini encounters quota exhaustion or returns an empty string, an error is raised and persistent memory remains untouched. Successfully generated summaries are saved to `system/persona`.

### 5.5 Dreaming Flow (User Memory Consolidation)
1. Triggered daily at 4:30 AM JST by Cloud Scheduler (`rebecca-dreaming-batch`, attemptDeadline: 900s).
2. Scans `episodicBuffer` across all users for unprocessed logs.
3. Enforces a 4,500ms throttle between users to stay within Gemini Free Tier rate limits (15 RPM).
4. Passes the existing `coreProfile` and `episodicBuffer` to Gemini to compress and rebuild a new `coreProfile` JSON (with strict PII masking).
5. Upon per-user success, updates that user's `coreProfile` and trims `episodicBuffer` to the sliding window (retaining last 20 items). Failures for individual users are isolated and do not halt or corrupt the remaining batch.

### 5.6 Proactive News & Autonomous Soliloquy Flow
1. Triggered daily on fixed schedules (Anniversary: 07:00, News: 12:11, Soliloquy: 21:00 JST).
2. Fetches an RSS feed (e.g., Yahoo! News) and extracts top news from a random category.
3. **Vector Deduplication**: Fetches embeddings of news posted in the past 48 hours (`newsEmbedding`) and computes cosine similarity (`cosineSimilarity >= 0.82`) against candidate headlines to deterministically exclude previously covered topics.
4. **Fallback to Autonomous Soliloquy**:
   - If 0 fresh headlines remain after deduplication (or when invoked directly via `/batch/soliloquy-post`), generates an autonomous "soliloquy / thought tweet" incorporating Rebecca's episodic memory (`timelineSummary`), evolutionary persona (`extendedPrompt`), and current JST time of day.
5. **News / Soliloquy / Anniversary Tweet Generation**: Generates `thought`, `reply` (plus `selectedTitle` for news), and an optional `selectedIllustrationKey` via structured Gemini output with ReAct `find_illustration` tool binding (`generateStructuredNewsPost` / `generateStructuredTimelinePostWithIllustration`).
6. When the model calls `find_illustration` during the turn, embeds `sceneQuery` with `gemini-embedding-2`, retrieves up to 3 cooldown-filtered KNN candidates (`findNearest` floor `30`), and maps the returned `selectedIllustrationKey` (`cand_1..cand_3`) strictly to a turn-scoped `ImageDocWithId` (downloading from GCS only when matched).
7. Uploads the image to X and posts it alongside the text, saving `postType`, `newsTitle`, and `newsEmbedding` to `timeline_history`.

### 5.7 Campaign Narrative Event Post & Mention Flow
1. **Single-Active Resolution**: Cloud Scheduler (`rebecca-campaign-batch`) invokes `/batch/campaign-post`. The engine queries `getActiveCampaign()` for campaigns where `status == 'active'` and `isPaused == false` (single-active guarantee).
2. **Slot Matching**: Computes elapsed relative day index (`dayNumber`) from `startDate` and matches an itinerary slot where `status == 'pending'` corresponding to the current time period.
3. **Persona Anchoring & Dynamic Prompting**:
   - If `isFixedText == true`, dispatches the author's verbatim script.
   - Otherwise, injects `masterContext`, slot `theme`, `captionPromptHint`, and top situational persona anchors into Gemini.
   - Automatically appends the campaign's custom `hashtag` and default brand hashtags while strictly observing the 140-character X limit.
4. **Media Dispatch**: If `mediaUrl` is attached, retrieves the image from isolated GCS storage and uploads it via X API v2.
5. **Atomic State Transition**: Updates the slot status to `posted`, recording `postedTweetId` and `postedAt`. Transitions campaign status to `completed` once all slots are finished.
6. **Conversational Coherence in Mentions**: When replying to user tweets during an active campaign, Rebecca dynamically references `replyContextSummary` while prioritizing user empathy.
7. **Safety Guards & Routine Post Suppression**:
   - `CampaignGuard`: Automatically suppresses routine soliloquy and anniversary posts during active campaigns to avoid timeline congestion.
   - Emergency Kill-Switch: Dashboard enables instant 1-click toggling of `isPaused`, halting all automated postings immediately.

## 6. Rate Limit Handling Specifications
When the daily reply limit is reached (either the global budget or the 5 replies/day per-user quota), the system will temporarily halt new reply processing as a fail-safe. Rather than failing silently, the system is designed to gracefully incorporate these operational constraints into the character's persona by mentioning her "compute resource limits" or "daily reply rations" in subsequent proactive posts (e.g., the following morning's post). This specification maintains the integrity of the fictional world while managing backend scaling limitations.

## 7. Admin Dashboard & Copilot Specifications

### 7.1 Architecture & Core Capabilities
1. **Vertical Slicing & Feature-Driven BFF**:
   - `apps/dashboard-backend` is cleanly decoupled into vertical slices: `timeline`, `users`, `assets`, `system-memory`, `copilot`, `settings`, and `campaign`.
   - Built on strict Dependency Injection (DI), isolating controllers, use cases, and repositories for testability and maintainability.
2. **Rebecca Copilot AI Assistant**:
   - Always-accessible AI chat drawer triggered globally from the top navigation.
   - Automatically senses active route transitions (Dashboard, Posts, Memory, Assets, Users, Settings, Campaigns) and currently inspected entities to dynamically supply rich UI context and suggestion chips.
   - Autonomous toolchain collects live telemetry from Firestore repositories (KPIs, failed asset captions, flagged users, impressions) and injects it into LLM grounding.
3. **Posts Management Page (`/posts`) & Manual Batch Triggers**:
   - Dedicated Posts Management page positioned between Dashboard and Memory in the navigation bar, providing timeline post history search, sorting, bulk deletion from X, and one-click manual triggers for Post Sync (`POST /api/v1/posts/sync`) and Reply Execution (`POST /api/v1/posts/reply`) via the BFF.
4. **Two-Phase Human-In-The-Loop (HITL) Safety Approval Flow**:
   - For destructive or batch actions (blocking/unblocking a user, deleting a post, manual Post Sync `SYNC_POSTS`, manual Reply Execution `TRIGGER_REPLY`, forcing memory dreaming, and bulk caption regeneration), Rebecca generates an interactive Action Card rather than executing directly.
   - Operations are executed only when the administrator (Master) clicks the "Approve & Execute" button.
5. **Global 1-Hour Timezone Spectrum**:
   - Supports 30 standard global IANA timezones (UTC-12:00 through UTC+14:00, including dedicated `Asia/Seoul`).
   - Selections are hydrated instantly via `localStorage` and synchronized with Firestore (`/settings/system`), standardizing all UI timestamps in `YYYY/MM/DD HH:mm:ss`.
6. **Bilingual Internationalization (JA / EN i18n)**:
   - Powered by Angular Signals and a reactive `TranslationService` / `TranslatePipe`, enabling instant zero-reload language switching.
   - Seamlessly translates navigation, tables, buttons, toasts, and Rebecca's conversational persona (English Gyaru vs. Japanese Gyaru sister tone).

### 7.2 Campaign Narrative Event Engine
Visual and temporal campaign orchestration suite for episodic storytelling arcs (e.g. travel tours, seasonal festivals, special event weeks).

1. **Schedule Conflict Prevention (Invariant Guard)**:
   - Rejects overlapping date ranges between `active` or `scheduled` campaigns (`c.startDate <= endDate && c.endDate >= startDate`) with HTTP 409 Conflict.
   - Enforces the invariant that only one narrative event can be active or scheduled at any time.
2. **Progressive Disclosure 2-Step Workflow**:
   - Step 1: Core parameters (title, dates, hashtag, slot schedule preset) create a safe Draft.
   - Step 2: Full interactive itinerary accordion allows granular refinement of slot themes, hints, fixed text, and media.
3. **Configurable Hourly Presets**:
   - Standard preset: 3 slots daily (08:00 morning, 12:00 afternoon, 19:00 night).
   - Custom mode: Interactive chip selector across 24 hourly slots (1 to 8 slots max, protecting X API rate quotas).
4. **Isolated Media Storage**:
   - Campaign illustrations are segregated in Google Cloud Storage under dedicated directory paths (`campaigns/{id}/`).
5. **Emergency Kill-Switch & Lifecycle Controls**:
   - 1-click pause and resume controls from both the dashboard list and editor top bar.
   - Clones historical campaigns into future date windows with automatic slot status reset.

## 8. Rebecca Private Lounge & Stripe Billing Specifications

Isolated 1-on-1 member lounge (`apps/lounge-backend` on port `8083`, `apps/lounge-frontend` on port `4300`, verified by `apps/lounge-e2e`) physically decoupled from the Admin Dashboard and Public X posting pipelines.

### 8.1 Data Isolation & 12-Collection Schema
All Private Lounge persistence resides exclusively inside twelve dedicated `lounge_*` Firestore collections:
- `lounge_users`, `lounge_sessions`, `lounge_messages`, `lounge_rag_memories`, `lounge_gallery`, `lounge_attachments` (`180`-day TTL, user-uploaded WebP thumbnail ownership)
- `lounge_subscriptions`, `lounge_credit_lots`, `lounge_quota_ledger` (180-day TTL), `lounge_processed_events` (90-day TTL), `lounge_trial_grants` (3-year non-PII HMAC retention via `retainUntil`), `lounge_system_counters` (30-day TTL, transactional daily signup counter)

### 8.2 Hybrid Quota Engine & Anti-Abuse Invariants
1. **Daily Non-Rollover Allowance**: `FREE` accounts receive `3` turns/day; active `STANDARD` subscriptions receive `50` turns/day. Timezone rollover clamping applies a 24-hour cooldown solely on explicit user timezone changes.
2. **60-Day FIFO Credit Lots**: Newly issued paid lots and the one-time `WELCOME_BONUS_20` grant expire after `60` days (`LOUNGE_CREDIT_LOT_VALIDITY_DAYS=60`, well within Japanese Payment Services Act 180-day exemption thresholds; existing persisted lots keep their original `expiresAt`). Paid/welcome turns are deducted in oldest-expiration FIFO order only after daily turns are exhausted.
3. **Zero-PII Trial & Dispute Continuity**: `lounge_trial_grants` records versioned HMAC-SHA256 hashes of X user IDs (`LOUNGE_TRIAL_HMAC_KEYS`) with a `3`-year `retainUntil` TTL, blocking duplicate `WELCOME_BONUS_20` / `TRIAL_TICKET_50` grants after withdrawal/re-signup and flagging chargeback disputes across re-registrations.

### 8.3 Stripe SAQ-A Billing, Geo-Currency Locking & Webhooks
- **Zero Cardholder Data Storage**: Checkout and recurring self-service delegate strictly to Stripe Checkout and Stripe Customer Portal (`isAllowedStripeRedirectUrl` host verification; live Stripe keys fail closed outside `NODE_ENV=production`). Cancel-scheduled (`CANCELING`) subscriptions can be resumed cleanly via `POST /api/v1/lounge/billing/subscription/resume` (clears `cancel_at_period_end` / `cancel_at` on Stripe with zero immediate charge, restoring auto-renewal on `currentPeriodEnd`).
- **Server-Locked Geo Currency & Phase 1 EEA Gate**: Resolved from CDN/LB Geo-IP headers (`x-client-country` -> `cf-ipcountry` -> `x-appengine-country`; `JP` -> `JPY`, otherwise `USD`) and locked at first purchase. Missing edge Geo headers outside local emulator mode (`ALLOW_GEO_FALLBACK_COUNTRY !== 'true'`) fail closed with HTTP `403 GEO_UNAVAILABLE`. EEA/UK/CH residents remain gated (`GEO_BLOCKED` HTTP `403`) across `signup`, `login`, `sendMessage`, and `createCheckout` until `LOUNGE_PHASE2_EEA_ENABLED=true`, reinforced by the mandatory 4th `agreedToNonEeaEligibility` onboarding/re-consent checkbox.
- **Product Catalog**:
  - `TRIAL_TICKET_50`: `¥200` (tax-inclusive) / `$1.50` — `50` turns (`60` days), one-time per X account.
  - `CHARGE_TICKET_100`: `¥500` (tax-inclusive) / `$3.50` — `100` turns (`60` days), promotion codes allowed.
  - `STANDARD_MONTHLY`: `¥1,500` (tax-inclusive) / `$9.90` — `50` daily turns recurring monthly (includes unrestricted user image attachment turns without extra quota multipliers).
- **New Purchases Pause Switch (`LOUNGE_NEW_PURCHASES_PAUSED`)**: Setting `LOUNGE_NEW_PURCHASES_PAUSED=true` rejects new Checkout creation and subscription resumes (`409 NEW_PURCHASES_PAUSED`), marks catalog products ineligible (`NEW_PURCHASES_PAUSED`), and surfaces a paused banner in Billing Hub while keeping existing credit lots, active/canceling subscriptions, Customer Portal, order history, receipts, EU withdrawals, account deletion cleanup, and Stripe webhooks operational.
- **Localized Checkout Confirmation (`submitMessage` & `locale`)**: `POST /api/v1/lounge/billing/checkout` passes the user's BCP-47 `locale` directly to Stripe Checkout and renders localized `custom_text.submit.message` disclosures across all 9 languages (`<= 1200` chars, fail-fast without truncation). Non-Japanese users paying in `JPY` receive bilingual output appending Japanese Tokushoho Art. 12-6 disclosure.
- **Opt-In Edge Shared Secret & Proxy Hop Hardening**: When `LOUNGE_EDGE_SHARED_SECRET` (`>= 32` chars, zero whitespace; optional rotation via `LOUNGE_EDGE_SHARED_SECRET_PREVIOUS`) is configured, client-facing `/api/v1/lounge/*` routes require a matching constant-time SHA-256 header (`LOUNGE_EDGE_SECRET_HEADER`, default `x-lounge-edge-secret`) or fail closed with `403 EDGE_AUTH_REQUIRED` + `Cache-Control: no-store` at `WARN` severity (never logging secrets). Health, Stripe webhooks, `/batch/*`, and `/internal/lounge/*` bypass the edge secret. Express `trust proxy` hop count is strictly validated via `LOUNGE_TRUST_PROXY_HOPS` (`1..5`, default `1`).
- **Webhook & Pre-Checkout Disclosure**: `/api/v1/lounge/webhooks/stripe` verifies `stripe-signature` over raw request bodies. Frontend `PreCheckoutModalComponent` (native `<dialog>`) requires acknowledgment linking to dynamic `legalUrls` (`/tos`, `/privacy`, `/legal` supplied by `/api/v1/lounge/config`) prior to Checkout launch.

### 8.4 Gemini 3 Flash-Lite, Autonomous Tool Loop, Dreaming & Withdrawal
- Conversations use `gemini-3.5-flash-lite` (default `LOUNGE_GEMINI_THINKING_LEVEL=MEDIUM`, `LOUNGE_MAX_OUTPUT_TOKENS=2048` up to hard cap `4096`, `1500` input characters, `3800`-char history window, `finishReason=MAX_TOKENS` fail-fast guard) with Two-Phase ReAct: Phase 1 (compact single-round parallel dispatch, `maxToolRounds <= 1`, `MINIMAL` thinking, `maxOutputTokens: 256`, no `responseSchema`, stripped history omitting inner `thought` and archival image captions) dispatches `search_web` (via `LOUNGE_GEMINI_SEARCH_MODEL` defaulting to `gemini-3.1-flash-lite`, daily grounding caps of `2` Free / `3` Paid or Standard) and/or `find_illustration` (executed concurrently via `Promise.all` with selective spontaneous illustration pacing: `2`-turn text-only cooldown after displayed illustrations, suppressed spontaneous sharing on user-uploaded image turns, explicit visual requests always enabled), and Phase 2 (full persona/memory prompt & thought-aware history, `MEDIUM` thinking, strict JSON `responseSchema`) synthesizes `{ thought, reply, emotion, selectedIllustrationKey? }` with dynamic `enum: ['NONE', ...candidateKeys]` only when Phase 1 exposed candidates (omitted otherwise to structurally prevent key hallucination; `"NONE"` is the healthy default unless strongly matching). The ReAct `find_illustration(sceneQuery)` tool (`@rebecca/tools`, max `1` call per turn) queries `images` via multimodal image+caption 768-dim `gemini-embedding-2` vectors (`LOUNGE_IMAGE_SIMILARITY_THRESHOLD=0.40`, top-3 candidates excluding recent session assets, `findNearest` floor `30`, validated non-zero finite vectors via `@rebecca/types`), returns sanitized captions with opaque turn-scoped keys (`cand_1..cand_3`), enforces honest-`NONE` acknowledgment in Private Lounge when explicitly/implicitly asked with no matching candidate (never claiming fake disclosures or repeating empty promises; silently continuing on unrequested turns), and isolates `LoungeUpstreamUnavailableError` cleanly without discarding the reply; displayed assistant illustration captions persist internally as `imageCaption` on `lounge_messages` (stripped from public DTOs) and inject back into working memory as a sibling metadata line (`[Displayed Illustration]...` / `【表示したイラスト】...`) separated from spoken reply text. Includes bounded `503` exponential backoff retries (immediate `429` fast-fail mapped to `503 AI_TEMPORARILY_UNAVAILABLE`) and `gemini-embedding-2` private RAG retrieval. Deterministic synthetic text (`LocalEmulatorLoungeAiAdapter`) is restricted strictly to `isLocalEmulatorMode`.
- **User Image Attachment Pipeline & 5-Layer BFF Isolation**: `POST /api/v1/lounge/session/messages` accepts both `application/json` and `multipart/form-data` (max 1 file, `<= 5 MB`, JPEG/PNG/WebP magic-byte verified, pre-decode `<= 6000x6000` Decompression Bomb guard, EXIF/GPS-stripped & Lanczos3 downscaled to <= 800px WebP). Image bytes (`PartMediaResolutionLevel.MEDIA_RESOLUTION_MEDIUM`) are sent strictly on the current turn alongside a dynamically extended `imageSummary` field (`180-240` chars target) persisted internally in `lounge_messages` and `lounge_rag_memories` for text-based multi-turn continuity (`@rebecca/persona`, `@rebecca/prompt`, `@rebecca/memory`, and `@rebecca/tools` remain unmodified). Thumbnails reside privately in GCS (`lounge-attachments/{uid}/{attachmentId}.webp`) and stream strictly via `GET /api/v1/lounge/attachments/:attachmentId/image` with live ownership checks (`404` on foreign/missing IDs), `${uid}:${attachmentId}` LRU cache, non-cacheable security headers, and account-deletion cascade cleanup.
- Global daily circuit breakers default to `LOUNGE_GLOBAL_DAILY_SIGNUP_CAP=2000` (valid range `0..100000`; `0` pauses new sign-ups while permitting existing users to log in; runtime overrideable via `lounge_runtime_settings/global` without redeployment) and `LOUNGE_GLOBAL_DAILY_TURN_CAP=50000`. New sign-up rejections emit `429 DAILY_SIGNUP_CAP_REACHED` before minting Firebase Custom Tokens and perform best-effort orphan Auth cleanup on concurrent transaction races. `GET /api/v1/lounge/config` exposes only `dailySignupCapReached` and `signupsPaused` booleans (never raw counts/caps).
- Memory summarization runs asynchronously via nightly `/api/v1/lounge/batch` (`/batch/lounge-dreaming`, `LOUNGE_GEMINI_DREAMING_MODEL` defaulting to `gemini-3.1-flash-lite`) rather than mid-chat UI interruption.
- **User Message Deletion (Tombstone Replacement)**: `DELETE /api/v1/lounge/session/messages/:messageId` (strictly `ACTIVE` accounts only via `requireActiveLoungeUser`; no Phase 1 Geo-IP or `disclaimerVersion` re-consent block; `403 ACCOUNT_SUSPENDED` / `ACCOUNT_DELETING`, uniform `404 MESSAGE_NOT_FOUND`, `403 MESSAGE_DELETE_FORBIDDEN` for non-`USER` roles, `409 TURN_IN_PROGRESS` while a turn is in flight, idempotent `200 OK` if already deleted) deletes any attached private GCS WebP object first (fail-closed before Firestore mutation), then atomically overwrites the message via `tx.set` with a content-free tombstone (`content: ""`, `emotion: 'NEUTRAL'`, `deletedAt`, attachment fields omitted), deletes `lounge_attachments/{attachmentId}` and matching `lounge_rag_memories` (`sourceMessageId` with legacy fallback), and scrubs `lounge_users.episodicBuffer` (also stripping paired model `thought`) without refunding turns or revoking unlocked gallery items. Multi-instance attachment reads validate Firestore ownership/expiry before consulting process-local cache (`memoryCache`). Phase 1/2 prompts inject `[Message deleted by user]`, exclude inner `thought` on the immediately following `ASSISTANT` reply, and normalize Gemini `contents` (dropping leading `model` turns and merging consecutive identical roles). UI uses `"Delete message"` consistently (never `"Unsend"`) across all 8 locales with a native `<dialog role="alertdialog">` confirmation modal, no scroll jump on deletion, and per-ID blob cache generation tracking.
- **Illustration Asset Deletion Cascade**: Dashboard asset deletion deletes Firestore `images/{assetId}` before GCS blobs, triggering Cloud Functions `onImageAssetDeleted` (`onDocumentDeleted('images/{assetId}')`) to idempotently batch-delete matching `lounge_gallery` unlocks and scrub `imageAssetId`/`imageUrl` fields (`FieldValue.delete()`) from `lounge_messages` while preserving assistant text replies and turn counts. Gallery/account counts reconcile automatically via dynamic Firestore `count()` queries, write transactions guard against in-flight TOCTOU races by verifying `images/{assetId}` (`status === 'SUCCESS'`), and Lounge frontend hides broken image frames during async propagation lag.
- **Single-Pass Psychological Safety State Machine & Localized Crisis Support Card**: The main Gemini Structured Output schema includes a contextual `safetySignal` (`'NONE' | 'SOFT' | 'CRISIS'`) field classified alongside reply synthesis with near-zero added latency (omitted/unrecognized values explicitly fall back to `'NONE'` with an anonymous `WARN` log). Always-on base instructions handle first-turn `CRISIS` replies safely without cold refusals, lecturing, self-harm validation, emotional isolation, or LLM-generated URLs/phone numbers. A pure deterministic state engine (`loungeSafetyState.engine.ts`) updates server-only `lounge_sessions/{uid}.safetyState` atomically inside `appendMessagePair()` (stripped from public `LoungeSession` DTOs and wiped on account deletion): escalating immediately on `SOFT`/`CRISIS`, stepping down strictly one tier at a time (`CRISIS -> SOFT` after 3 consecutive `NONE` turns or 2h since `lastCrisisAt`; `SOFT -> NONE` after 3 consecutive `NONE` turns or 6h since `updatedAt` without resetting `updatedAt` on calm turns), and emitting transient `supportResource` (`{ show: true, tier: 'crisis', regionHint }`) strictly on `CRISIS` turns (bypassing cooldown on new escalation from `NONE`/`SOFT`, otherwise enforcing a 2h cooldown). Frontend renders a calm, dismissible (`×`, `>= 44x44px`) inline card directly below the target assistant message using a static verified regional table (`JP`: MHLW Mamorouyo Kokoro, `#InochiSOS`, Yorisoi Hotline; `US`: 988 Suicide & Crisis Lifeline; `GLOBAL`: Find A Helpline) localized across all 9 UI languages with a confidentiality reassurance footer; visibility is transient and never re-opens on reload or history pagination. Telemetry logs (`safety_signal`, `safety_state_transition`, `support_card_shown`) are strictly anonymous (`INFO`, zero UID/xUserId/sessionId/messageId/traceHeader/text).
- 2-step withdrawal cancels Stripe subscriptions and removes the Stripe customer before wiping user/session/memory data and deleting the Firebase Auth user (`502 STRIPE_CANCELLATION_FAILED` aborts local deletion on upstream failure).

### Private Lounge Admin Management, Suspension Controls & Announcements (#611, #612)

- **Account Management & Fail-Closed Suspension (`dashboard-backend` -> `lounge-backend`)**:
  - Unified `/lounge` Admin Dashboard page provides an `Accounts` tab (`GET /api/v1/lounge/users`, `GET /api/v1/lounge/users/:uid`, `POST .../suspend`, `POST .../unsuspend`) backed by a 1-RPC `firestore.getAll()` subscription join, live `lounge_gallery` `.count()` aggregation (sole SSOT — `lounge_users.unlockedGalleryCount` is retired), nullable `currentPeriodEnd` (`null` when `subscriptionStatus === 'NONE'`), timezone-aware `TzDatePipe` formatting (`hourCycle: 'h23'` with raw ISO `title` tooltips), and shared pure `projectEffectiveLoungeQuota()` helper in `@rebecca/types`.
  - Suspension executes fail-closed via OIDC-protected internal routes on `lounge-backend` (`POST /internal/lounge/users/:uid/suspend|unsuspend`): active Stripe subscriptions are stopped BEFORE transitioning Firestore to `SUSPENDED`. `dashboard-backend` never holds Stripe secrets or Lounge Tenant Auth write permissions.
  - `applyInvoicePaidWebhookTx()` skips perk restoration with `WARNING` when `user.status === 'SUSPENDED'`. Unsuspending never extends 60-day `lounge_credit_lots.expiresAt`.
  - Two-tier access guards allow `SUSPENDED` users to view status, history, unlocked gallery, receipts, announcements, language preference, and `subscription_cancel` portal while blocking chat, attachments, purchases, and other portal flows (`403 ACCOUNT_SUSPENDED`).
  - Withdrawal (`DELETE /api/v1/lounge/account`) is risk-differentiated: `DISPUTE_HOLD` / `COMPLIANCE_INVESTIGATION` / `STRIPE_DISPUTE` -> `403 ACCOUNT_DELETION_HELD`; `TOS_VIOLATION` -> allowed while writing non-PII `riskStatus: 'SUSPENDED_BLOCKED'` to `lounge_trial_grants`.
- **In-App Announcements (`lounge_announcements`, `lounge_announcement_reads`)**:
  - Multi-language `sourceLocale` (`'ja' | 'en'`) + `translations` map across all 9 Lounge languages (`ja`, `en`, `de`, `pt`, `es`, `zh-HK`, `vi`, `th`, `ko`). Lounge BFF resolves content per user in deterministic order `user.language` -> `'en'` -> `sourceLocale` and returns the resolved BCP-47 tag in `contentLocale` (WCAG 3.1.2).
  - Admin Dashboard `/lounge` provides a 9-language tabbed editor with completion indicators, a `targetAudience` selector on both create and edit (`ALL` for all users including newly signed-up users within the 90-day lookback, `EXISTING_ONLY` requiring `publishedAt >= user.createdAt` and defaulting for legacy docs), and a rate-limited (`20 req / 15m`) HITL AI batch translation endpoint (`POST /api/v1/lounge/announcements/translate`, Gemini Structured Output) that populates editable drafts without auto-publishing.
  - Deterministic `${uid}_${announcementId}` receipts enable constant 2-RPC bounded queries (history + 90-day / latest-50 pre-filter unread active window, then filtered by `targetAudience` and sorted `IMPORTANT` first, then newest; if more than 50 announcements are published within 90 days, older items fall outside the pre-filter scan cap).
  - Rendered identically in Lounge and Dashboard preview via a strict `DOMPurify` allowlist (`marked` GFM, heading shift `#` -> `<h3>`, `https:`/`mailto:` only with `target="_blank" rel="noopener noreferrer"`, zero `<img>`/`<form>`/`<style>`/`style`/`on*`, keyboard-scrollable table wrapper).
  - Startup `<dialog>.showModal()` unread stepper is strictly gated behind `!isReconsentRequired() && deleteAccountStep() === 0`; primary button marks read, while secondary "Read later", close button, `Escape`, and backdrop click safely keep items unread.
  - Account withdrawal and admin announcement deletion both clean up `lounge_announcement_reads` in 450-write batches.
