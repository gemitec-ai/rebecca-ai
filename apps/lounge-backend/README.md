# Private Lounge Backend (`apps/lounge-backend`)

Express 5 Backend-for-Frontend (BFF) service powering **Rebecca Private Lounge** (`PORT=8083`). Built with Clean / Hexagonal Vertical Slicing (`auth`, `account`, `session`, `gallery`, `billing`, `batch`), isolated `lounge_*` Firestore persistence, Stripe SAQ-A delegation, and Gemini Flash-Lite conversational orchestration.

## Architecture & Core Capabilities

- **Isolated Firestore Persistence (10 `lounge_*` Collections)**:
  `lounge_users`, `lounge_sessions`, `lounge_messages`, `lounge_rag_memories`, `lounge_gallery`, `lounge_subscriptions`, `lounge_credit_lots`, `lounge_quota_ledger`, `lounge_processed_events`, and `lounge_trial_grants`.
- **Hybrid Quota Engine & Anti-Abuse Ledger**:
  - **Daily Allowance**: `FREE: 3` turns/day, `STANDARD: 50` turns/day (non-rollover; timezone-change-only 24-hour clamp).
  - **60-Day Credit Lots**: `WELCOME_BONUS_20` (one-time welcome grant), `TRIAL_TICKET_50` (one-time per X account), and `CHARGE_TICKET_100`, consumed FIFO within `LOUNGE_CREDIT_LOT_VALIDITY_DAYS=60` (legacy persisted lots retain their stored `expiresAt`).
  - **Versioned HMAC Trial Tracking**: `lounge_trial_grants` stores keyed HMAC-SHA256 digests (`LOUNGE_TRIAL_HMAC_KEYS` / `LOUNGE_TRIAL_HMAC_SECRET_V1`) retained for 3 calendar years (`LOUNGE_TRIAL_GRANT_RETENTION_YEARS=3`) with zero PII.
- **Stripe SAQ-A Billing & Webhooks**:
  - Multi-currency server-locked catalog (`JPY` tax-inclusive / `USD`) from a single configured trusted Geo-IP header (`LOUNGE_TRUSTED_GEO_HEADER`, default `x-client-country`), with Phase-2 EEA/UK/CH gating (`LOUNGE_PHASE2_EEA_ENABLED`) and a purchase-pause switch (`LOUNGE_NEW_PURCHASES_PAUSED=true` blocks new Checkout creation and subscription resumes with `409 NEW_PURCHASES_PAUSED` while keeping existing lots, active/canceling subscriptions, Customer Portal, receipts, withdrawals, and webhooks active). **Deployment prerequisite:** the header is spoofable unless Cloud Run is reachable only via a Load Balancer that overwrites it; the production deploy pipeline (Hosting/Cloud Run) is not yet implemented (skeleton stage).
  - Delegates payment capture and recurring self-service to Stripe Checkout & Customer Portal (`isAllowedStripeRedirectUrl` validated), verifies `stripe-signature` against raw payloads at `/api/v1/lounge/webhooks/stripe` (`90`-day idempotent ledger), and fails closed if `sk_live_`/`rk_live_`/`pk_live_` keys are supplied outside `NODE_ENV=production`.
- **Gemini 3 Flash-Lite & Nightly Dreaming**:
  - Uses `gemini-3.5-flash-lite` (default `LOUNGE_GEMINI_THINKING_LEVEL=MEDIUM`, `LOUNGE_MAX_OUTPUT_TOKENS=2048` capped at `4096`, `finishReason=MAX_TOKENS` fail-fast) with Two-Phase ReAct: Phase 1 (compact single-round parallel dispatch, `maxToolRounds <= 1`, `MINIMAL` thinking, `maxOutputTokens: 256`, no `responseSchema`, stripped history without inner thoughts/archival image captions) dispatches `search_web` (`LOUNGE_GEMINI_SEARCH_MODEL` defaulting to `gemini-3.1-flash-lite`, capped daily at `FREE: 2`, `PAID_OR_STANDARD: 3`) and/or `find_illustration` (capped at `1` call/turn, executed concurrently via `Promise.all`) while enforcing selective spontaneous illustration pacing (`SPONTANEOUS_ILLUSTRATION_COOLDOWN_TURNS = 2`, user-photo spotlight suppression, explicit requests always allowed), and Phase 2 (full persona/memory prompt & thought-aware history, `MEDIUM` thinking, strict JSON `responseSchema`) synthesizes `{ thought, reply, emotion, selectedIllustrationKey? }` with dynamic `enum: ['NONE', ...candidateKeys]` only when Phase 1 returned candidates (omitted otherwise; `"NONE"` framed as the healthy default unless strongly matching). `find_illustration` queries `images` via multimodal image+caption `gemini-embedding-2` vectors (`LOUNGE_IMAGE_SIMILARITY_THRESHOLD=0.40`, top-3 opaque keys `cand_1..cand_3`, `findNearest` floor `30`) with `LoungeUpstreamUnavailableError` fault isolation, enforces honest-`NONE` acknowledgment on explicit/implied user requests without fake disclosures or teasing loops, persists assistant `imageCaption` internally for multi-turn memory continuity (stripped from public DTOs), applies `503` bounded exponential backoff retry (`429` fail-fast), and runs `gemini-embedding-2` vector RAG within global circuit breakers (`LOUNGE_GLOBAL_DAILY_SIGNUP_CAP=2000`, `LOUNGE_GLOBAL_DAILY_TURN_CAP=50000`).
  - Nightly memory consolidation exposed via OIDC-protected `/api/v1/lounge/batch` (`/batch/dreaming`, alias `/batch/lounge-dreaming`, `LOUNGE_GEMINI_DREAMING_MODEL` defaulting to `gemini-3.1-flash-lite`, `maxOutputTokens: 2048`). Provision or update the Cloud Scheduler job with `npm run setup:lounge-scheduler` (or `npm run setup:scheduler` inside `apps/lounge-backend`).
- **Cascade Account Deletion (`502 STRIPE_CANCELLATION_FAILED` Guard)**:
  Cancels active Stripe subscriptions and deletes the Stripe customer before wiping user, session, message, memory, gallery, and subscription records locally.

## API Route Groups (`/api/v1/lounge`)

- `GET /api/v1/lounge/health` & `GET /api/v1/lounge/config`
- `/api/v1/lounge/auth` (BFF-managed X OAuth 2.0 PKCE via `/x/authorize` + `/x/exchange` with `HttpOnly` AES-256-GCM `__session` cookie, `/signup`, `/login`, `/logout`)
- `/api/v1/lounge/account`
- `/api/v1/lounge/session`
- `/api/v1/lounge/gallery`
- `/api/v1/lounge/billing`
- `POST /api/v1/lounge/webhooks/stripe` (raw body signature verification)
- `/api/v1/lounge/batch`

## Key Environment Variables

Use placeholders and `sk_test_` / `pk_test_` keys in non-production environments (see root `.env.example`):

- `PORT` (default `8083`), `NODE_ENV`, `GCP_PROJECT_ID`, `LOUNGE_PUBLIC_ORIGIN`, `CORS_ALLOWED_ORIGINS`
- `LOUNGE_STRIPE_SECRET_KEY` / `STRIPE_SECRET_KEY`, `LOUNGE_STRIPE_PUBLISHABLE_KEY` / `STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET`
- `STRIPE_PRICE_TRIAL_JPY`, `STRIPE_PRICE_TRIAL_USD`, `STRIPE_PRICE_CHARGE_JPY`, `STRIPE_PRICE_CHARGE_USD`, `STRIPE_PRICE_STANDARD_JPY`, `STRIPE_PRICE_STANDARD_USD`
- `LOUNGE_TRIAL_HMAC_KEYS` (JSON version map, e.g. `{"1":"<secret>"}`) / `LOUNGE_TRIAL_HMAC_SECRET_V1`
- `LOUNGE_GEMINI_CHAT_MODEL`, `LOUNGE_GEMINI_SEARCH_MODEL`, `LOUNGE_GEMINI_DREAMING_MODEL`, `LOUNGE_GEMINI_EMBEDDING_MODEL`, `LOUNGE_GEMINI_PAID_TIER`, `LOUNGE_PHASE2_EEA_ENABLED`, `LOUNGE_TRUSTED_GEO_HEADER`
- `LOUNGE_BATCH_OIDC_AUDIENCE`, `LOUNGE_BATCH_OIDC_SERVICE_ACCOUNT_EMAIL` (required in production / Cloud Run for OIDC batch authentication)
- `LOUNGE_SERVICE_URL` (optional Cloud Run origin override for `scripts/setup-scheduler.ts`; falls back to `LOUNGE_BATCH_OIDC_AUDIENCE` origin), `LOUNGE_DREAMING_SCHEDULE` (optional cron override, default `45 4 * * *` in `APP_TIMEZONE`)
- `BATCH_SECRET_KEY` (non-production local batch testing only)
