# REBECCA AI SYSTEM

[![CI Status](https://github.com/gemitec-ai/rebecca-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/gemitec-ai/rebecca-ai/actions/workflows/ci.yml)
[![CodeQL](https://github.com/gemitec-ai/rebecca-ai/actions/workflows/codeql.yml/badge.svg)](https://github.com/gemitec-ai/rebecca-ai/actions/workflows/codeql.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

![Rebecca AI](docs/rebecca_landscape.jpg)

## Overview: The All-Affirming Gyaru AI "Rebecca"

Welcome to the Rebecca Project. This repository houses the complete backend and frontend ecosystem for "Rebecca", an advanced, all-affirming "Gyaru" persona AI. Engineered to provide an unconditionally positive and highly engaging interactive experience on X (formerly Twitter), Rebecca transcends traditional chatbots by implementing complex psychological simulation and contextual awareness.

Developed with the technical rigor expected of enterprise-grade cloud architectures, this system is a fully serverless, highly scalable monorepo leveraging Google Cloud Platform, Firebase, and the state-of-the-art Gemini API.

## Core Features and Behavioral Design

- **Triple-Buffer Memory System**: Implements a multi-layered persistent memory architecture, ensuring Rebecca never loses the context of a conversation, seamlessly transitioning from short-term context to long-term memory via RAG (Retrieval-Augmented Generation) and vector search.
- **Dynamic Few-Shot Persona Anchoring**: Leverages a 120-pattern master persona dataset. On each interaction, user inputs are dynamically matched against trigger embeddings via cosine similarity to inject top-K behavioral exemplars into the system prompt.
- **Two-Phase ReAct 9-Language Structured Output (`{ detectedLanguage, thought, reply, selectedIllustrationKey?, imageSummary? }`)**: Runs a lightweight Phase 1 (`MINIMAL` thinking, no `responseSchema`) for autonomous `search_web` / `find_illustration` Function Calling followed by Phase 2 (`MEDIUM` thinking, strict JSON `responseSchema`) with inline multimodal vision across 9 canonical languages (`ja`, `en`, `de`, `pt`, `es`, `zh-HK`, `vi`, `th`, `ko`). Internal thoughts remain private in Firestore for admin analysis and memory evolution, while only the concise `reply` is published to X.
- **Shared ReAct `find_illustration` Pipeline (`@rebecca/tools`)**: Both Private Lounge and X Bot proactive posts retrieve up to 3 vector-matched asset candidates (`findNearest` floor `30`, similarity threshold `0.40`, multimodal image+caption 768-dim `gemini-embedding-2` index) with sanitized captions and turn-scoped opaque keys (`cand_1..cand_3`), constraining Phase 2 selection via dynamic `enum: ['NONE', ...candidateKeys]` (and omitting `selectedIllustrationKey` entirely when no candidates exist to eliminate key hallucination; Private Lounge additionally enforces honest-`NONE` acknowledgment on explicit requests with zero fake disclosures).
- **Dynamic Context Injection**: Rebecca's internal prompts mutate dynamically based on environmental variables such as the time of day (morning routines, late-night deep talks), the user's absence duration, and keyword triggers like "overtime" or "boss" to provide hyper-personalized empathy.
- **Intentional Humanized Latency**: To avoid the mechanical feel of instant replies, the system injects a randomized, intentional delay (1 to 3 minutes) via Cloud Tasks before responding to X mentions, accurately simulating human typing and thought processes.
- **Proactive News Deduplication & Autonomous Soliloquy**: Uses deterministic vector cosine similarity against a 30-day historical window to filter out duplicate news stories before generation. When no fresh news is found, or when scheduled directly, the system autonomously transitions into "Soliloquy Mode" to share spontaneous personal reflections, affirmations, and time-of-day greetings without prompt pollution.
- **Proactive Anniversary Post Engine ("◯◯の日")**: Dynamically sources real-world calendar memorial days via an abstract `IAnniversaryProvider` backed by Wikipedia day pages. Injects cultural and lifestyle topics into Rebecca's Gyaru persona, activating thematic visual assets and falling back gracefully to soliloquy mode upon network timeout.
- **Proactive Engagement and Evolution**: Background processes scrape news and timelines to proactively engage users, while the "Evolution" batch system extracts collective consciousness from past interactions to refine and audit Rebecca's persona using LLM-as-a-Judge mechanisms.
- **Generic Web Search Grounding & Multi-Context Dialogue**: Supports unconstrained 1-on-1 private dialogue (`chat`) alongside public X mentions (`reply`). Incorporates Google Search Grounding (`search_web`) to autonomously look up up-to-date information, facts, and answers during conversations without hardcoded news dependencies.
- **Narrative Campaign Event Engine**: Enables temporal, episodic storytelling arcs (e.g. multi-day travel itineraries, seasonal festivals, special anniversary weeks) orchestrated through automated timetable slot dispatching. Features strict date overlap rejection, atomic slot state progression, situational persona anchoring with world-building context, and automatic routine post suppression during active events.
- **Interactive X Poll & Result Reaction Engine**: Autonomously authors interactive X polls grounded in the active persona's interests, timeline memory, and recent 30-poll history for deduplication. Once a poll closes on X, the system fetches the final vote distribution, synchronizes option tallies to Firestore, and publishes a Quote Post reaction while visualizing poll progress bars and winning choices in the Admin Dashboard.
- **Admin Dashboard & Copilot**: A dedicated administration interface with route-aware AI Copilot performing multi-dimensional data analytics and two-phase Human-In-The-Loop (HITL) action proposals. Layer 0 exposes all 120 persona master patterns for inspection.
- **Strict Rate Limiting and Cost Controls**: Built-in, multi-tiered quota management prevents unexpected billing spikes from the GCP or X APIs, dynamically distributing limits globally, daily, and per user.

## System Architecture

The ecosystem is built around a scalable, event-driven serverless architecture.

```mermaid
sequenceDiagram
    participant User as X (Twitter) User
    participant Webhook as Cloud Run (Webhook Receiver)
    participant Task as Cloud Tasks (Delay Queue)
    participant Worker as Cloud Run (Core Worker)
    participant DB as Firestore (Vector Store)
    participant LLM as Gemini API

    User->>Webhook: Sends Mention/Reply
    Webhook->>Task: Enqueue Payload (1-3 min delay)
    Webhook-->>User: HTTP 200 OK
    Note right of Task: Simulating human response time
    Task->>Worker: Dispatch Event
    Worker->>DB: Fetch Conversational Context & RAG Memories
    Worker->>Worker: Inject Dynamic Persona Context
    Worker->>LLM: Generate Response
    LLM-->>Worker: Stream/Return Text
    Worker->>DB: Persist New Memory
    Worker->>User: Post Reply via X API
```

## Monorepo Topology

The codebase is organized as a unified monorepo using npm Workspaces and Turborepo for optimized build caching and dependency management.

```mermaid
graph TD
    User([User on X]) <-->|Mentions & Replies| BotBackend[apps/bot-backend]
    Supporter([Supporter / Visitor]) <-->|Static Portal| PortalWeb[apps/portal-web]
    PortalWeb <-->|Support & Webhook API| BotBackend
    Admin([Dashboard Operator]) <-->|Angular UI| DashFrontend[apps/dashboard-frontend]
    DashFrontend <-->|JSON REST API| DashBackend[apps/dashboard-backend BFF]
    Member([Lounge Member]) <-->|Angular UI| LoungeFrontend[apps/lounge-frontend]
    LoungeFrontend <-->|JSON REST API| LoungeBackend[apps/lounge-backend BFF]

    subgraph SharedModules ["Shared Modules"]
        Types[packages/types]
        DB[packages/db]
        Logger[packages/logger]
        Persona[packages/persona]
        Memory[packages/memory]
        Prompt[packages/prompt]
        Tools[packages/tools]
    end

    DashBackend <-->|Internal Worker HTTP API| BotBackend
    DashBackend <-->|Internal Batch HTTP API| LoungeBackend
    BotBackend -.->|Persist Memory| Firestore[(Cloud Firestore)]
    LoungeBackend -.->|Isolated lounge_* Collections| Firestore
    Firestore -.->|Event Trigger| Functions[apps/functions standalone]
    Functions -.->|Aggregate & Cascade Cleanup| Firestore
    DashBackend -->|Query Dashboard Stats| Firestore

    DashBackend -.-> SharedModules
    BotBackend -.-> SharedModules
    LoungeBackend -.-> SharedModules
```

## Setup Instructions

> [!TIP]
> For a comprehensive, step-by-step walkthrough covering credentials generation and permission setup for Google Cloud, Gemini API, X (Twitter) API, and Stripe, see the authoritative [External Integrations Setup Guide](docs/external-integrations-setup.md).

> **Note on Gemini API (Free Tier):**
> If you are using the free tier of the Gemini API (via Google AI Studio), please be aware that your prompts and data may be used by Google to improve their products. Do not send highly confidential personal information unless you are using a paid tier or Vertex AI.

### 1. GCP Project Setup
1. Create a new project in the GCP Console and enable billing (required even for the free tier).
2. Enable the required Google Cloud APIs (`run.googleapis.com`, `cloudtasks.googleapis.com`, `firestore.googleapis.com`, `storage.googleapis.com`, `cloudscheduler.googleapis.com`, `cloudbuild.googleapis.com`, `artifactregistry.googleapis.com`, `secretmanager.googleapis.com`, `generativelanguage.googleapis.com`).
3. Create a Firestore database (Native mode recommended).
4. Create a Cloud Tasks queue:
   ```bash
   gcloud tasks queues create rebecca-reply-queue --location=asia-northeast1
   ```
5. Create a Firestore composite index (for RAG vector search):
   ```bash
   gcloud firestore indexes composite create \
     --database="(default)" \
     --collection-group=rag_memories \
     --query-scope=COLLECTION \
     --field-config=field-path=embedding,vector-config='{"dimension":"768","flat":"{}"}' \
     --field-config=field-path=userId,order=ASCENDING \
     --project=your-gcp-project-id
   ```

### 2. Environment Variables
Create a `.env` file in the project root and configure the following variables:

```env
# Server
PORT=8080

# Security for Batch Endpoints
BATCH_SECRET_KEY=your-secret-key-for-local-or-fallback-auth
OIDC_EXPECTED_AUDIENCE=https://your-cloud-run-service-url.a.run.app
OIDC_EXPECTED_ISSUER=https://accounts.google.com

# GCP
GCP_PROJECT_ID=your-gcp-project-id
GCP_LOCATION=asia-northeast1
GCP_TASK_QUEUE_NAME=rebecca-reply-queue
WORKER_URL=https://your-cloud-run-service-url.a.run.app
IMAGE_BUCKET_NAME=rebecca-ai-gal-images

# X API
X_API_KEY=
X_API_SECRET=
X_ACCESS_TOKEN=
X_ACCESS_SECRET=
X_MY_USER_ID=your-bot-twitter-user-id

# Gemini API Models
GEMINI_API_KEY=
GEMINI_MODEL=gemini-3.5-flash-lite
GEMINI_JUDGE_MODEL=gemini-3.1-flash-lite
GEMINI_EMBEDDING_MODEL=gemini-embedding-2
GEMINI_VISION_MODEL=gemini-3.1-flash-lite
GEMINI_SEARCH_MODEL=gemini-3.1-flash-lite
GEMINI_BACKGROUND_MODEL=gemini-3.1-flash-lite
GEMINI_NEWS_POST_MODEL=gemini-3.5-flash-lite
GEMINI_TEMPERATURE=1.20
GEMINI_TOP_P=0.95
GEMINI_THINKING_LEVEL=MEDIUM

# CORS Configuration (Dashboard BFF)
CORS_ALLOWED_ORIGINS=http://localhost:4200,https://your-dashboard-app.web.app

# Supporter Appreciation & Tipping System (Stripe - use Restricted API Key `rk_...`)
STRIPE_SECRET_KEY=
STRIPE_WEBHOOK_SECRET=
STRIPE_PAYMENT_LINK_BRONZE=https://buy.stripe.com/test_...
STRIPE_PAYMENT_LINK_SILVER=https://buy.stripe.com/test_...
STRIPE_PAYMENT_LINK_GOLD=https://buy.stripe.com/test_...

# Rate Limits & Feature Settings
GLOBAL_DAILY_LIMIT=500
SPAM_MINUTE_LIMIT=3
PUBLIC_IP_RATE_LIMIT=100
POLL_DURATION_MINUTES=1380
```

### Applications (`apps/`)

- **`apps/bot-backend`**: The core worker service. Handles RAG memory injection, intent analysis, X API integration, and the background "Dreaming" evolution process.
- **`apps/dashboard-backend`**: Backend-for-Frontend (BFF) server providing administrative REST endpoints to the control panel, secured via Firebase Auth. Communicates with the bot-backend via internal authenticated HTTP API.
- **`apps/dashboard-frontend`**: A glassmorphic, Chibi-themed Angular administration control panel for monitoring AI interactions and system health.
- **`apps/lounge-backend`**: Isolated Rebecca Private Lounge Express 5 BFF handling X-authenticated onboarding, Phase 1 EEA geo-blocking, hybrid daily/charge quota enforcement, Gemini Flash-Lite chat with autonomous web search tool calling and structured emotion classification, nightly dreaming memory consolidation, and Stripe SAQ-A billing webhooks.
- **`apps/lounge-frontend`**: Rebecca Private Lounge Angular 22 Zoneless SPA featuring scroll-gated re-consent/onboarding, singleton chat HUD, artwork gallery, 3-tab Billing Hub, pre-checkout disclosure dialog, and multi-step withdrawal.
- **`apps/lounge-e2e`**: Dedicated Playwright E2E test suite verifying Rebecca Private Lounge CUJs against local Firebase Emulators.
- **`apps/functions`**: Firebase Cloud Functions that asynchronously aggregate raw timeline interactions into read-optimized statistics, ensuring dashboard query performance.

### Packages (`packages/`)

- **`packages/types`**: Shared TypeScript definitions, interaction schemas, and global configurations.
- **`packages/db`**: Shared database repository classes and connection pool managers.
- **`packages/persona`**: Pure character identity master specs, Layer 0 synthesis, and situational few-shot patterns.
- **`packages/memory`**: Pure cognitive memory engine (`@rebecca/memory`) providing Tatemae/Honne working memory, Layer 1 Global Evolution, Layer 2 Self-Reflection, Layer 3 Dreaming consolidation, vector/RAG primitives, and asymmetric memory overlay.
- **`packages/prompt`**: Channel-agnostic prompt building blocks (`@rebecca/prompt`) providing localized clock helpers, situational few-shot anchoring, granular memory/profile section formatters, 9-language multilingual routing/directives (`src/multilingual.ts`), and declarative prompt assembly (`assemblePromptSections`, `composeSystemPrompt`).
- **`packages/tools`**: Zero-dependency, multi-provider tool contract and dialogue orchestration package (`@rebecca/tools`) providing JSON Schema declarations, `IWebSearchProvider`, `PersonaToolRegistry`, and `runToolDialogueLoop` (`ILLMToolDialogueClient`).


## Global Monorepo Operations

We utilize **Turborepo** to orchestrate building, linting, and testing concurrently across all workspaces.

```bash
# Install dependencies for all workspaces and hoist shared modules
npm install

# Run build across all apps and packages in topological order
npm run build

# Execute linters (ESLint / Angular Lint) globally
npm run lint

# Run all unit and integration test suites
npm run test

# Run Playwright End-to-End (E2E) tests against emulator & dashboard
npm run test:e2e

# Perform security audit checks for exposed secrets
npm run secret-check

# Verify local pre-commit / pre-push secret-guard hooks
npm run test:hooks
```

### Push-Time Secret Protection (Two-Layer Defense)

- **Server-side (GitHub Native)**: `secret_scanning` and `secret_scanning_push_protection` are enabled on the repository so pushes containing known provider credentials are rejected by GitHub before entering remote history.
- **Client-side (`.githooks/`)**: `npm install` / `npm ci` runs `scripts/setup-git-hooks.mjs` via `prepare` (no-op when `CI=true`) to point `core.hooksPath` to `.githooks`.
  - `.githooks/pre-commit`: runs `scripts/secret-guard.mjs pre-commit` against exact staged blobs (denylist for `.env`, `.env.*` except `.env.example`, `*.env`, stage dotenv files, `.envrc`, private keys, credential JSONs, SSH keys, `.npmrc`/`.pypirc`/`.netrc`, Terraform state, and local dumps — allowing `*.env.example` and code modules like `*.env.d.ts`/`*.env.config.ts` while still scanning them in full + `secretlint --format=json` on opaque non-ignored temp files; extracts printable ASCII runs from raw, NUL-collapsed-to-space, and NUL-stripped buffers on magic-verified compressed media/font containers to catch UTF-16/UTF-32/NUL-split/NUL-as-space/multi-line polyglots, scans `.pdf`/`.tar`/`.bmp`/`.gz`/`.exe`/`.wasm` in full, and decodes UTF-32/UTF-16 with NUL-to-space and NUL-stripped dual views for every NUL-containing blob).
  - `.githooks/pre-push`: runs `scripts/secret-guard.mjs pre-push` across all unique blobs in outgoing commit history (including merge commits via `git diff-tree -m`) so secrets deleted in a later commit or introduced during conflict resolution are blocked before reaching the remote.

For detailed setup instructions, local testing environments (including the standalone local chat CLI), and deployment guides, please refer to the respective `README.md` files within the `apps/` and `packages/` directories.

## License

- **Software Source Code**: This project's codebase and architecture are licensed under the [MIT License](LICENSE). Developers are free to fork, modify, self-host, and build commercial products using their own original characters and personas.
- **Character IP & Brand Assets**: Character definitions, persona lore/datasets (`packages/persona/src/personas/rebecca.ts`, `packages/persona/src/data/personaPatterns.json`, `packages/persona/src/data/personaPatternVectors.json`, `packages/persona/src/personaPatternVectors.ts`), official visual assets (`apps/portal-web/public/`, `apps/dashboard-frontend/public/`, `docs/rebecca_landscape.jpg`, `screenshots/`), brand marks ("Rebecca" / "Gemitec"), and official LoRA models are **All Rights Reserved** by AKINA and excluded from the MIT License. See [CHARACTER_IP_NOTICE.md](CHARACTER_IP_NOTICE.md) and the official [Creative & Derivative Works Guidelines](https://rebecca-ai.net/guidelines) for permitted non-commercial fan creations.

## Author

AKINA