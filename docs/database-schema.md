# Firestore Database Schema & 3-Tier Memory Architecture

## 1. Overview & Architectural Principles

This document defines the comprehensive database schema, indexing strategy, data lifecycle, and multi-tier memory architecture for **Rebecca AI**.

### Core Tenets
1. **Single Source of Truth (SSOT)**:
   - TypeScript interface definitions reside in `@rebecca/types` (`packages/types/src/index.ts`).
   - Collection names and `FirestoreDataConverter<T>` instances reside in `@rebecca/db` (`packages/db/src/index.ts`).
2. **Framework & Driver Agnostic Models**:
   - Application domain models never directly import `@google-cloud/firestore` or `firebase-admin/firestore`.
   - Date and time representations in domain models are strictly serialized as **ISO 8601 strings** (`YYYY-MM-DDTHH:mm:ss.sssZ`).
   - The `@rebecca/db` converter layer bridges disk representations (such as Firestore `Timestamp` or `VectorValue`) with memory models.
3. **Security by Default**:
   - `firestore.rules` enforces `allow read, write: if false;` for all direct client requests.
   - All database reads and writes are gated through authenticated microservices (Cloud Run, Cloud Functions) executing under least-privilege IAM service accounts.

---

## 2. 3-Tier Conversational Memory Architecture

Rebecca AI implements a hierarchical 3-tier memory model inspired by human cognitive memory systems, ensuring temporal consistency, continuity, and scalable storage:

```mermaid
graph TD
    subgraph Tier1["1. Working Memory (Short-Term Grounding)"]
        WM["Gemini contents (Turns)<br/>+ users.working_memory"]
        WM_FMT["Format: [YYYY-MM-DD HH:mm TZ] Role: Text<br/>Scope: Immediate 0-10 min active turn dialogue"]
        WM --- WM_FMT
    end

    subgraph Tier2["2. Episodic Buffer (Sliding Window)"]
        EB["users.episodicBuffer"]
        EB_DESC["Recent session turns (Retains 10 turn-pairs / 20 items)<br/>Sliding window preserved across dreaming synthesis"]
        EB --- EB_DESC
    end

    subgraph DreamingPipeline["Async Memory Consolidation (Batch)"]
        DREAM["Global Dreaming Batch (Cloud Run Job)"]
    end

    subgraph Tier3["3. Long-Term Memory (Consolidation & Retrieval)"]
        CP["Core Profile (users.coreProfile)<br/>Semantic profile (preferences, traits, facts)<br/>Injected into System Prompt as JSON schema"]
        RAG["RAG Memories (rag_memories)<br/>Vector-indexed episodes (768-dim, Cosine)<br/>findNearest(userId, embedding)<br/>Timestamped: [YYYY-MM-DD HH:mm TZ] in Prompt<br/>FIFO pruning: Max 20 memories per user"]
    end

    WM -->|"Turn append"| EB
    EB -->|"Triggered by batch"| DREAM
    DREAM -->|"Synthesize & update"| CP
    DREAM -->|"Retain sliding window (20 items)"| EB
    WM -.->|"Embedding vector query"| RAG
    RAG -.->|"Inject past episodes"| WM
    CP -.->|"Inject persona context"| WM
```

### Entity Relationship Diagram (ERD)

```mermaid
erDiagram
    USERS ||--o{ CONVERSATION_LOGS : "generates (1:N)"
    USERS ||--o{ RAG_MEMORIES : "owns (1:N, max 20)"
    USERS ||--o{ RATE_LIMITS : "tracked by (1:N)"
    USERS ||--o| LIST_INTERACTION_HISTORY : "curated as (1:1)"
    USERS {
        string id PK "Normalized X Handle or User ID"
        string name "Display Name"
        string username "Handle without @"
        string avatarUrl "Avatar URL"
        string status "ACTIVE | BLOCKED | MUTED"
        json coreProfile "Consolidated Profile JSON"
        array working_memory "Ephemeral active turns"
        array episodicBuffer "Sliding buffer (20 entries)"
        string firstSeen "ISO 8601"
        string lastSeen "ISO 8601"
        string lastReplyDate "YYYY-MM-DD"
        int dailyReplyCount "Daily reply quota count"
        float affinityScore "Intimacy 0.0 - 1.0"
        int interactions "Lifetime interactions"
    }

    RAG_MEMORIES {
        string id PK "Auto-generated UID"
        string userId FK "Target user id"
        string text "Memory episode content"
        vector embedding "768-dim embedding (Cosine)"
        string timestamp "ISO 8601 datetime"
    }

    CONVERSATION_LOGS {
        string id PK "Auto-generated UID"
        string userId FK "Target user id"
        string userText "User input text"
        string aiText "Rebecca reply text"
        string thought "Persona internal monologue"
        string timestamp "ISO 8601 datetime"
        timestamp expireAt "TTL managed (5-year expiry)"
    }

    TIMELINE_HISTORY {
        string id PK "Auto-generated UID"
        string tweetId "X status ID"
        string text "Published post text"
        string thought "Persona monologue"
        string postType "soliloquy | news | anniversary | random_engagement | campaign"
        string status "SUCCESS | FAILED | PENDING"
        int impressions "Impression count"
        int likes "Likes count"
        int reposts "Reposts count"
        int replies "Replies count"
        array mediaUrls "Image URLs"
        string assetId "Optional image asset ID"
        string authorId "Optional author user ID"
        string authorName "Optional author name"
        string authorHandle "Optional author handle"
        string authorAvatarUrl "Optional author avatar URL"
        string newsTitle "Optional news headline"
        string anniversaryTitle "Optional memorial day title"
        string timestamp "ISO 8601 datetime"
        timestamp expireAt "TTL managed (5-year expiry)"
    }

    IMAGES {
        string id PK "SHA-256 Hash or Asset ID"
        string url "GCS URI gs://..."
        string filename "File name"
        string caption "Japanese semantic description"
        vector embedding "768-dim multimodal/text vector"
        timestamp lastUsedAt "Last timeline attachment"
        int useCount "Usage counter"
        string status "PENDING | PROCESSING | SUCCESS | FAILED"
        string createdAt "ISO 8601 creation datetime"
    }

    PROCESSED_FOLLOWERS {
        string id PK "Follower X user ID"
        string userId "Follower X user ID"
        string username "Follower handle"
        string timestamp "ISO 8601 detected"
        string processedAt "ISO 8601 onboarded"
        string source "auto_sync"
        string listStatus "ADDED | REJECTED | FAILED | SKIPPED"
    }

    LIST_INTERACTION_HISTORY {
        string id PK "X User ID"
        string userId FK "X User ID"
        timestamp lastInteractionAt "Last interaction datetime"
    }

    CAMPAIGNS {
        string id PK "Auto-generated UID"
        string title "Campaign title"
        string description "Narrative overview"
        string hashtag "Optional common hashtag"
        string startDate "YYYY-MM-DD"
        string endDate "YYYY-MM-DD"
        string status "draft | scheduled | active | completed | archived"
        array dailySlotTimes "Array of HH:mm slot times"
        string masterContext "Event world-building context"
        string replyContextSummary "Context injected into replies"
        boolean isAnnualRecurring "Annual recurrence flag"
        int recurringApprovedYear "Optional approved annual recurring year"
        boolean isPaused "Emergency kill-switch flag"
        array slots "Array of CampaignSlot objects"
        int totalSlotsCount "Total configured slots"
        int completedSlotsCount "Completed (posted) slots"
        string createdAt "ISO 8601 datetime"
        string updatedAt "ISO 8601 datetime"
    }

    ADMIN_USERS {
        string id PK "Firebase Auth UID"
        string email "Admin email address"
        string role "ADMIN"
        string status "ACTIVE | REVOKED"
        string createdAt "ISO 8601 datetime"
    }

    PROCESSED_EVENTS {
        string id PK "Eventarc Event ID"
        timestamp processedAt "Execution timestamp"
        string type "Event type (e.g. conversation_log_created)"
        string logId "Source document ID"
    }

    PROCESSED_MENTIONS {
        string id PK "X Mention Tweet ID"
        timestamp processedAt "Execution timestamp"
    }

    RATE_LIMITS {
        string id PK "global_date | user_date | user_minute"
        int count "Request count within window"
    }

    SYSTEM_STATS {
        string id PK "global | dau_YYYY-MM-DD"
        int total_followers "Global stats"
        float avg_engagement_rate "Global stats"
        int dau "Global stats"
        int count "DAU count"
        array active_users "Array of unique userIds"
        int total_interactions "Daily interaction count"
    }

    SYSTEM {
        string id PK "persona | preferences | x_api_state"
        string extended_prompt "system/persona"
        string timeline_summary "system/persona"
        string language "system/preferences"
        string timezone "system/preferences"
        string last_mention_id "system/x_api_state"
    }
```

---

## 3. Collections Reference

All collections are mapped to constants in `COLLECTIONS` (`packages/db/src/schema.ts`).

| Collection Name Constant | Collection Path | Primary Role | TTL Policy |
| :--- | :--- | :--- | :--- |
| `COLLECTIONS.USERS` | `/users` | User profile, affinity, and 3-tier memory buffers | None (Permanent) |
| `COLLECTIONS.RAG_MEMORIES` | `/rag_memories` | 768-dim vector embeddings for past conversation retrieval | FIFO Pruning (Max 20/user) |
| `COLLECTIONS.CONVERSATION_LOGS` | `/conversation_logs` | Complete 1-on-1 chat history audit logs | 5-Year TTL on `expireAt` |
| `COLLECTIONS.TIMELINE_HISTORY` | `/timeline_history` | Public post history, engagement metrics, thoughts | 5-Year TTL on `expireAt` |
| `COLLECTIONS.IMAGES` | `/images` | Generated illustrations & 768-dim image embeddings | None |
| `COLLECTIONS.PROCESSED_FOLLOWERS` | `/processed_followers` | Follower onboarding status & list curation idempotency | None |
| `COLLECTIONS.LIST_INTERACTION_HISTORY` | `/list_interaction_history` | Cooldown tracker for list member interactions | None |
| `COLLECTIONS.RATE_LIMITS` | `/rate_limits` | Sliding window rate limits (daily global, user per-min) | Daily rollover |
| `COLLECTIONS.ADMIN_USERS` | `/admin_users` | Authorized dashboard administrators & RBAC roles | None |
| `COLLECTIONS.PROCESSED_EVENTS` | `/processed_events` | Eventarc event idempotency tracker for Cloud Functions | None |
| `COLLECTIONS.PROCESSED_MENTIONS` | `/processed_mentions` | X tweet mention idempotency filter | None |
| `COLLECTIONS.SYSTEM` | `/system` | System singletons (`persona`, `preferences`, `x_api_state`) | None |
| `COLLECTIONS.SYSTEM_STATS` | `/system_stats` | Dashboard KPIs (`global`) & DAU trends (`dau_YYYY-MM-DD`) | None |
| `COLLECTIONS.LOUNGE_USERS` | `/lounge_users` | Isolated Private Lounge users & scroll-verified consent | None |
| `COLLECTIONS.LOUNGE_SUBSCRIPTIONS` | `/lounge_subscriptions` | Isolated Private Lounge plan tiers, Stripe customer/sub IDs & hybrid quotas | None |
| `COLLECTIONS.LOUNGE_SESSIONS` | `/lounge_sessions` | Isolated Private Lounge conversation threads | None |
| `COLLECTIONS.LOUNGE_MESSAGES` | `/lounge_messages` | Isolated Private Lounge turn logs & token metering | None |
| `COLLECTIONS.LOUNGE_RAG_MEMORIES` | `/lounge_rag_memories` | Isolated Private Lounge episodic memories (no X write-back) | None |
| `COLLECTIONS.LOUNGE_GALLERY` | `/lounge_gallery` | Isolated Private Lounge unlocked Bot illustration gallery | None |
| `COLLECTIONS.LOUNGE_PROCESSED_EVENTS` | `/lounge_processed_events` | Isolated Private Lounge webhook & async task idempotency | 90 days (`expireAt`) |
| `COLLECTIONS.LOUNGE_CREDIT_LOTS` | `/lounge_credit_lots` | Promotional welcome & paid ticket credit lots (FIFO expiry buckets) | None |
| `COLLECTIONS.LOUNGE_QUOTA_LEDGER` | `/lounge_quota_ledger` | Operational hybrid quota mutation & refund audit ledger | 180 days (`expireAt`) |
| `COLLECTIONS.LOUNGE_TRIAL_GRANTS` | `/lounge_trial_grants` | Non-PII HMAC anti-fraud welcome/trial eligibility registry | `retainUntil` (3y policy) |
| `COLLECTIONS.LOUNGE_ATTACHMENTS` | `/lounge_attachments` | Isolated Private Lounge user-uploaded WebP thumbnail ownership metadata | 180 days (`expireAt`) |
| `COLLECTIONS.LOUNGE_SYSTEM_COUNTERS` | `/lounge_system_counters` | Distributed UTC daily counters (e.g. `daily_signups_YYYY-MM-DD`) | 30 days (`expireAt`) |
| `COLLECTIONS.LOUNGE_RUNTIME_SETTINGS` | `/lounge_runtime_settings` | Persistent runtime overrides singleton (`global`, e.g. daily sign-up cap) | None |
| `COLLECTIONS.LOUNGE_ANNOUNCEMENTS` | `/lounge_announcements` | Admin-authored localized Private Lounge announcements | None |
| `COLLECTIONS.LOUNGE_ANNOUNCEMENT_READS` | `/lounge_announcement_reads` | Per-user Private Lounge announcement read receipts | None |

---

## 4. Collection Details & Schemas

### 4.1 `users`
Primary user document containing identity, affinity metrics, rate limits, and conversational buffers.
- **Document ID**: User's X User ID or Handle (normalized without `@`).
- **Converter**: `userConverter` in `@rebecca/db`.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `id` | `string` | Unique identifier (matches document ID). |
| `name` | `string` | User's display name on X. |
| `username` | `string` | User's handle (without `@`). |
| `avatarUrl` | `string` | Profile image URL (or avatar fallback). |
| `status` | `'ACTIVE' \| 'BLOCKED' \| 'MUTED'` | Account lifecycle status. |
| `coreProfile` | `UserCoreProfile` (object) | Evolving character knowledge base synthesized via Dreaming. |
| `working_memory` | `ConversationLogEntry[]` | Ephemeral active memory buffer. |
| `episodicBuffer` | `ConversationLogEntry[]` | Sliding turn buffer for dreaming synthesis. Retains 20 items. |
| `firstSeen` | `string` (ISO 8601) | Timestamp of first observed interaction. |
| `lastSeen` | `string` (ISO 8601) | Timestamp of latest interaction. |
| `lastReplyDate` | `string` (`YYYY-MM-DD`) | Date of most recent automated reply (for daily quotas). |
| `dailyReplyCount` | `number` | Counter of automated replies issued on `lastReplyDate`. |
| `affinityScore` | `number` (float 0.0 - 1.0) | Calculated affinity/intimacy metric with Rebecca. |
| `interactions` | `number` | Cumulative lifetime interaction count. |

---

### 4.2 `rag_memories`
Vector-indexed episodic long-term memory entries for retrieval-augmented generation.
- **Document ID**: Auto-generated UID.
- **Converter**: `ragMemoryConverter` in `@rebecca/db`.
- **Vector Index**: 768 dimensions, Cosine distance, queryScope `COLLECTION`.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `userId` | `string` | Target user ID (indexed for user-scoped filtering). |
| `text` | `string` | Memory text representation / episode summary. |
| `embedding` | `VectorValue` (`number[]`) | 768-dimensional embedding vector (`text-embedding-004`). |
| `timestamp` | `string` (ISO 8601) | Original interaction datetime (indexed ascending). |

---

### 4.3 `conversation_logs`
Full-fidelity audit log of all raw 1-on-1 conversations between users and Rebecca.
- **Document ID**: Auto-generated UID.
- **Converter**: `conversationLogConverter` in `@rebecca/db`.
- **TTL**: Managed by Cloud Firestore TTL policy on `expireAt`.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `userId` | `string` | User's unique identifier. |
| `userText` | `string` | User input message. |
| `aiText` | `string` | Generated persona reply text. |
| `thought` | `string \| null` | Model internal chain-of-thought rationale. |
| `timestamp` | `string` (ISO 8601) | Datetime of conversation turn. |
| `expireAt` | `Timestamp` (stored) / `string` (code) | Expiration datetime (5-year retention). |

---

### 4.4 `timeline_history`
Public posts authored and published by Rebecca to the X timeline.
- **Document ID**: Auto-generated UID or post identifier.
- **Converter**: `timelinePostConverter` in `@rebecca/db`.
- **TTL**: Managed by Cloud Firestore TTL policy on `expireAt`.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `tweetId` | `string \| undefined` | X Status Tweet ID. |
| `text` | `string` | Published status text (<= 140 chars). |
| `thought` | `string \| null` | Internal persona monologue behind the post. |
| `postType` | `'soliloquy' \| 'news' \| 'anniversary' \| 'random_engagement' \| 'campaign'` | Post classification origin. |
| `status` | `'SUCCESS' \| 'FAILED' \| 'PENDING'` | Delivery status. |
| `impressions` | `number` | Total impression metric. |
| `likes` | `number` | Like count. |
| `reposts` | `number` | Repost count. |
| `replies` | `number` | Reply count. |
| `mediaUrls` | `string[]` | Attached image URLs. |
| `assetId` | `string \| undefined` | Associated image asset ID. |
| `authorId` | `string \| undefined` | Author user ID. |
| `authorName` | `string \| undefined` | Author display name. |
| `authorHandle` | `string \| undefined` | Author handle without @. |
| `authorAvatarUrl` | `string \| undefined` | Author avatar image URL. |
| `newsTitle` | `string \| undefined` | Associated news headline (if postType == 'news'). |
| `newsEmbedding` | `number[] \| undefined` | Semantic headline embedding vector for deduplication. |
| `anniversaryTitle` | `string \| undefined` | Associated memorial day title (if postType == 'anniversary'). |
| `timestamp` | `string` (ISO 8601) | Post creation timestamp. |
| `expireAt` | `Timestamp` (stored) / `string` (code) | Expiration datetime. |

---

### 4.5 `images`
Media asset repository metadata for AI-generated or curated illustration assets.
- **Document ID**: Image asset hash (SHA-256) or unique asset ID (`a1`, `a2`...).
- **Converter**: `imageDocConverter` in `@rebecca/db`.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `url` | `string` | Google Cloud Storage URI (`gs://...`). |
| `filename` | `string` | File name and extension. |
| `caption` | `string` | Japanese semantic description of visual content. |
| `embedding` | `number[]` | 768-dimensional multimodal/text embedding vector. |
| `lastUsedAt` | `Timestamp \| null` | Datetime of last timeline attachment (for cooldowns). |
| `useCount` | `number` | Number of times attached to a post. |
| `status` | `'PENDING' \| 'PROCESSING' \| 'SUCCESS' \| 'FAILED'` | Asset readiness state. |
| `createdAt` | `string \| undefined` (ISO 8601) | Creation datetime. |

---

### 4.6 `admin_users`
Authorized administrator accounts for Role-Based Access Control (RBAC) in Dashboard BFF and Firebase Auth Blocking Functions.
- **Document ID**: Firebase Auth UID (`local-dev-admin`, etc.).
- **Converter**: `adminUsers` in `getCollections(db)`.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `email` | `string` | Administrator email address (case-insensitive lookup). |
| `role` | `'ADMIN'` | RBAC authorization level. |
| `status` | `'ACTIVE' \| 'REVOKED'` | Access status. Revoked users are blocked at auth stage. |
| `createdAt` | `string` (ISO 8601) | Account authorization timestamp. |

---

### 4.7 `processed_events`
Idempotency registry for asynchronous Eventarc events triggered by Cloud Functions (e.g., `onConversationLogCreated`).
- **Document ID**: Eventarc `eventId`.
- **Converter**: `processedEvents` in `getCollections(db)`.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `processedAt` | `Timestamp` | Server execution timestamp. |
| `type` | `string` | Trigger type name (e.g., `conversation_log_created`). |
| `logId` | `string` | Target document ID. |

---

### 4.8 `system_stats`
Metrics and trend data queried by Dashboard BFF.
- **`system_stats/global`**: System overview metrics.
  - `total_followers`: Current follower count.
  - `followers_trend`, `followers_history`: Growth metrics.
  - `avg_engagement_rate`, `engagement_trend`: Overall engagement.
  - `dau`, `dau_trend`, `dau_history`: Active user summary.
  - `api_calls_today`, `api_trend_status`, `api_calls_history`: Quota consumption.
- **`system_stats/dau_YYYY-MM-DD`**: Daily breakdown updated automatically by Cloud Functions and bot reply tasks.
  - `count`: Active user count for the day.
  - `active_users`: Array of unique user IDs.
  - `total_interactions`: Total interactions recorded for the day.

---

### 4.9 `processed_followers`
Onboarding status and list curation idempotency tracking for account followers.
- **Document ID**: Follower's X User ID (`userId`).
- **Converter**: `processedFollowerConverter` in `@rebecca/db`.
- **Composite Index**: `listStatus` ASC + `timestamp` ASC (`firestore.indexes.json`).

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `userId` | `string` | Target follower's X user ID (matches document ID). |
| `timestamp` | `string` (ISO 8601) | Timestamp when follower was detected and onboarded. |
| `listStatus` | `'ADDED' \| 'FAILED' \| 'REJECTED' \| 'SKIPPED'` | Curation list membership status (`'SKIPPED'` when `X_TARGET_LIST_ID` is unset or backfilled from archive). |

*Self-healing*: When `X_TARGET_LIST_ID` is configured, followers with `listStatus == 'FAILED'` are automatically retried via `getFailedFollowers` during batch cycles.

---

### 4.10 `list_interaction_history`
Cooldown tracker for automated interactions with cached followers in `RandomEngagementUseCase` (default cooldown: 365 days via `RANDOM_ENGAGEMENT_COOLDOWN_DAYS`, strictly prioritizing untouched followers first).
- **Document ID**: Target member's X User ID (`userId`).
- **Converter**: `listInteractionConverter` in `@rebecca/db`.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `userId` | `string` | Target user's X ID (matches document ID). |
| `lastInteractionAt` | `Timestamp` (stored) / `string` (code) | Datetime of most recent proactive interaction. |

---

### 4.11 `rate_limits`
Atomic sliding-window rate limit counters to protect API quotas and prevent spam.
- **Document ID**: Formatted key indicating window and target:
  - Global daily: `global_{type}_{YYYY-MM-DD}` (e.g. `global_daily_2026-07-14`)
  - User daily: `user_daily_{userId}_{YYYY-MM-DD}`
  - User per-minute: `user_minute_{userId}_{YYYY-MM-DDTHH:mm}`
- **Converter**: `rateLimitConverter` (`makePassThroughConverter<RateLimitDoc>`) in `@rebecca/db`.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `count` | `number` | Request count incremented atomically via `FieldValue.increment(1)`. |

*Enforcement Order*:
1. User per-minute spam guard (`user_minute_...`).
2. Global daily system cap (`global_daily_...`).
3. Dynamic per-user daily quota derived from `globalDaily / DAU` (`user_daily_...`, minimum 3).

---

### 4.12 `processed_mentions`
Idempotency registry preventing duplicate responses to the same X mention tweet.
- **Document ID**: X Tweet ID (`tweetId`).
- **Converter**: `makePassThroughConverter` in `@rebecca/db`.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `processedAt` | `Timestamp` | Server execution timestamp set via `FieldValue.serverTimestamp()`. |

---

### 4.13 `system`
Global system configuration and operational state singletons.
- **Document ID**: Singleton identifier (`persona`, `x_api_state`, `preferences`).
- **Converter**: `personaConverter`, `xApiStateConverter`, or pass-through in `@rebecca/db`.

#### Document: `/system/persona`
| Field Name | Type | Description |
| :--- | :--- | :--- |
| `extended_prompt` | `string` | Dynamic character instructions prepended to Gemini system prompt. |
| `updatedAt` | `string` (ISO 8601) | Last update timestamp of extended prompt. |
| `timeline_summary` | `string` | Summarized recent timeline activity for contextual awareness. |
| `timelineSummaryUpdatedAt` | `string` (ISO 8601) | Timestamp when timeline summary was refreshed. |

#### Document: `/system/x_api_state`
| Field Name | Type | Description |
| :--- | :--- | :--- |
| `last_mention_id` | `string \| null` | Highest X Tweet ID processed during mention polling. |
| `updatedAt` | `string` (ISO 8601) | Timestamp of last mention sync. |

#### Document: `/system/preferences`
| Field Name | Type | Description |
| :--- | :--- | :--- |
| `language` | `'ja' \| 'en'` | Default language for Dashboard display. |
| `timezone` | `string` (IANA) | System timezone (e.g. `'Asia/Tokyo'`). |
| `updatedAt` | `string` (ISO 8601) | Last modification timestamp. |

---

### 4.14 Collection: `campaigns`

Manages episodic narrative event campaigns (e.g. Kyoto trip, summer festivals, Valentine's arc).
Documents are indexed at the root collection level and serialized via `@rebecca/db` (`campaignsConverter`).

- **Document ID**: Auto-generated UID (or user-defined slug, e.g. `camp_kyoto_2026`).
- **Access Pattern**:
  - `getActiveCampaign`: Queries `status == 'active'` and `isPaused == false`, then verifies current date is within `[startDate, endDate]`.
  - `findOverlapping`: Queries `status IN ['active', 'scheduled']` to reject overlapping schedules.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `title` | `string` | Human-readable campaign title. |
| `description` | `string \| undefined` | High-level summary of the narrative arc. |
| `hashtag` | `string \| undefined` | Optional event-specific hashtag appended to generated posts (without leading `#`). |
| `startDate` | `string` (YYYY-MM-DD) | Inclusive campaign start date in app timezone. |
| `endDate` | `string` (YYYY-MM-DD) | Inclusive campaign end date in app timezone. |
| `status` | `'draft' \| 'scheduled' \| 'active' \| 'completed' \| 'archived'` | Lifecycle state of the campaign. |
| `dailySlotTimes` | `string[]` (HH:mm) | Configured daily delivery slot times (e.g. `['08:00', '12:00', '19:00']`). |
| `masterContext` | `string` | World-building narrative instructions injected into Gemini prompt for slot posts. |
| `replyContextSummary` | `string` | Compact situation summary injected into mention reply prompts during the event. |
| `isAnnualRecurring` | `boolean` | Flag indicating whether this campaign repeats annually. |
| `recurringApprovedYear` | `number \| undefined` | Approved annual recurrence cycle year. |
| `isPaused` | `boolean` | Emergency kill-switch flag. If `true`, halts slot posts and suppresses prompt injection. |
| `slots` | `CampaignSlot[]` | Array of configured itinerary slot entities. |
| `totalSlotsCount` | `number` | Total number of generated itinerary slots across the date range. |
| `completedSlotsCount` | `number` | Total number of slots successfully posted to X. |
| `createdAt` | `string` (ISO 8601) | Creation timestamp. |
| `updatedAt` | `string` (ISO 8601) | Last modification timestamp. |

---

### 4.15 Collection: `reward_images`

Manages digital reward illustration assets randomly distributed to sponsors upon successful tipping checkout.
Documents are indexed at the root collection level and serialized via `@rebecca/db` (`rewardImagesConverter`).

- **Document ID**: Auto-generated UID (or slug, e.g. `reward_202610_halloween`).
- **Access Pattern**:
  - `getActiveReward`: Queries `isActive == true` to find the currently active digital wallpaper to grant upon checkout.
  - `getAllRewards`: Queries ordered by `createdAt` DESC for dashboard reward management.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `title` | `string` | Display title for the digital reward illustration. |
| `imageUrl` | `string` | Cloud Storage URL or CDN download URL for the reward asset. |
| `storagePath` | `string` | Internal GCS storage object path (e.g. `rewards/filename.png`). |
| `isActive` | `boolean` | Flag indicating whether this reward is currently active for newly completed donations. |
| `distributedCount` | `number` | Counter tracking total downloads/distributions to supporters. |
| `createdAt` | `string` (ISO 8601) | Creation timestamp. |
| `updatedAt` | `string` (ISO 8601) | Last modification timestamp. |

---

### 4.16 Collection: `support_transactions`

Stores financial donation/tipping records initiated through the official sponsor portal and Stripe Checkout.
Tracks fulfillment lifecycle, automated X gratitude post status, and Hall of Fame credit display settings.
Documents are indexed at the root collection level and serialized via `@rebecca/db` (`supportTransactionsConverter`).

- **Document ID**: Deterministic non-reversible SHA-256 hash of the Stripe Checkout Session ID (`tx_<32-hex>`, via `deriveSupportTransactionId`); legacy records may use auto-generated IDs or historical prefixes.
- **Access Pattern**:
  - `getTransactions`: Filterable by `status` and `tier`, ordered by `createdAt` DESC for Dashboard supporter ledger.
  - `getHallOfFameSupporters`: Queries `status == 'completed'`, `isBanned == false`, and `creditVisibility == 'show'` to populate the public Hall of Fame.
  - `getByStripeSessionId`: Lookup by unique Stripe Checkout Session ID to guarantee idempotent webhook fulfillment.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `stripeSessionId` | `string` | Stripe Checkout Session ID (`cs_...`) for audit and idempotency. |
| `stripePaymentIntentId` | `string \| undefined` | Stripe Payment Intent ID (`pi_...`). |
| `rawName` | `string` | Raw supporter nickname submitted by donor at checkout. |
| `safeName` | `string` | Sanitized, XSS-safe supporter name for public display. |
| `isNameSanitized` | `boolean` | Flag indicating whether profanity or HTML characters were filtered. |
| `creditVisibility` | `'show' \| 'hide'` | Supporter's preference for public Hall of Fame credits. |
| `amount` | `number` | Donation amount in Japanese Yen (JPY). |
| `currency` | `'jpy'` | Currency code (strictly JPY). |
| `tier` | `'bronze' \| 'silver' \| 'gold'` | Supporter badge tier derived from donation amount. |
| `itemLabel` | `string` | Display name of the purchased tier option. |
| `rewardImageId` | `string` | Reference ID to granted `reward_images` document. |
| `status` | `'pending' \| 'completed' \| 'failed' \| 'manual'` | Fulfillment lifecycle state of transaction and X gratitude post. |
| `isBanned` | `boolean` | Producer moderation flag to suppress display from Hall of Fame. |
| `tweetId` | `string \| undefined` | Published X status ID of the automated thank-you post. |
| `tweetUrl` | `string \| undefined` | Public URL of the thank-you post on X. |
| `tweetText` | `string \| undefined` | Generated text content of the thank-you post. |
| `errorMessage` | `string \| undefined` | Failure reason if X posting or webhook fulfillment failed. |
| `createdAt` | `string` (ISO 8601) | Timestamp of transaction initiation. |
| `processedAt` | `string \| undefined` (ISO 8601) | Timestamp of webhook fulfillment completion. |
| `updatedAt` | `string \| undefined` (ISO 8601) | Last status or producer override update timestamp. |

---

### 4.17 Nested Substructures

#### `CampaignSlot` (Used in `campaigns.slots`)
Individual scheduled narrative post slot within a campaign itinerary.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `slotId` | `string` | Unique slot identifier (e.g. `slot-1-0800`). |
| `dayNumber` | `number` | Relative day index within the campaign (1-indexed). |
| `timePeriod` | `'morning' \| 'afternoon' \| 'evening' \| 'night'` | Canonical time period classification. |
| `scheduledTime` | `string` (ISO 8601) | Scheduled target publication timestamp. |
| `theme` | `string` | Topic or narrative focus for this slot. |
| `captionPromptHint` | `string \| undefined` | Fine-grained scene or framing guidance for AI text generation. |
| `status` | `'pending' \| 'posted' \| 'skipped' \| 'failed'` | Execution status of this slot. |
| `isFixedText` | `boolean` | If `true`, uses fixedTextOverride instead of AI generation. |
| `fixedTextOverride` | `string \| undefined` | Author-crafted exact text to post. |
| `mediaUrl` | `string \| undefined` | URL of attached illustration asset in GCS (proxied via `/api/v1/campaigns/:id/assets/:filename`). |
| `postedTweetId` | `string \| undefined` | X status ID of the published tweet. |
| `postedAt` | `string \| undefined` (ISO 8601) | Actual publication timestamp. |
| `errorReason` | `string \| undefined` | Failure error message if posting failed. |

#### `ConversationLogEntry` (Used in `users.working_memory` and `users.episodicBuffer`)
| Field Name | Type | Description |
| :--- | :--- | :--- |
| `role` | `'user' \| 'model'` | Turn speaker identity. |
| `content` | `string` | Dialogue turn message text (with timestamp prefix for model turns). |
| `thought` | `string \| undefined` | Persona internal thought monologue. |
| `timestamp` | `string \| undefined` (ISO 8601) | Datetime when the turn occurred. |

#### `UserCoreProfile` (Used in `users.coreProfile`)
Synthesized by `@rebecca/memory` (`DreamingConsolidationEngine`) and orchestrated by the Dreaming batch use case (`apps/bot-backend/src/features/dreaming/usecase.ts`). Stored as a schema-flexible JSON object:
- `summary`: High-level narrative summary of who the user is and their relationship with Rebecca.
- `facts`: Array of factual attributes learned about the user (e.g. occupation, hobbies, birthday).
- `preferences`: User preferences, likes, and dislikes.
- `relationship`: Intimacy level, shared memories, recurring conversation themes.

---

### 4.18 Isolated Private Lounge Collections (`lounge_*`)

The **Rebecca Private Lounge** enforces a strict **1 X account = 1 Private Lounge account = 1 continuous conversation session** architecture inside 15 dedicated collections completely isolated from the Public X Bot (`users`, `conversation_logs`, `rag_memories`, `processed_events`, `system/persona`, `timeline_history`) and Admin Dashboard (`admin_users`), guarded in application repositories via `createUserScopedLoungeDb(collections, uid)` and `assertLoungeRecordOwnedByUid`:

- **Two-Layer Cognitive Memory Architecture**:
  - *Independent Private Lounge Memory (`lounge_*`)*: Stores per-user Dreaming structured profiles (`lounge_users.coreProfile`), sliding episodic turns (`lounge_users.episodicBuffer`), vectorized episodic semantic memories (`lounge_rag_memories.embedding`), and raw turns (`lounge_messages`) completely separate from Public X.
  - *Read-Only Public X Bot Injection*: On reply generation, the Lounge BFF reads (never mutates) the user's Public X structured `coreProfile`, vectorized `rag_memories`, recent `conversation_logs`, and the AI persona's Layer 1 Global Evolution (`extended_prompt`), Layer 2 Self-Reflection (`timeline_summary`), and Layer 3 recent X posts (`timeline_history`) via `IPublicXMemoryReadPort`.
- **Zero Card / Zero Billing-Ledger Delegation (`PCI DSS SAQ-A`)**: Credit card metadata and 7-year accounting invoices/charges are delegated 100% to Stripe. Firestore intentionally omits any `lounge_billing_orders` collection.
- **Irreversible Account Withdrawal**: Deleting a user account cascades across `lounge_users`, `lounge_subscriptions`, `lounge_sessions`, `lounge_messages`, `lounge_rag_memories`, `lounge_gallery`, `lounge_announcement_reads`, `lounge_credit_lots`, and `lounge_quota_ledger` without affecting Public X records. Non-PII HMAC abuse-prevention records (`lounge_trial_grants`) remain completely anonymized. Self-deletion is temporarily held (`403 ACCOUNT_DELETION_HELD`) only for `DISPUTE_HOLD`, `COMPLIANCE_INVESTIGATION`, or `STRIPE_DISPUTE` suspensions; `TOS_VIOLATION` suspensions may withdraw while recording `riskStatus: 'SUSPENDED_BLOCKED'`.

#### `lounge_users` (`COLLECTIONS.LOUNGE_USERS`)
Document ID = Firebase Auth `uid`. Unique index invariant: `xUserId` is 1:1 (duplicate X account sign-up is rejected with HTTP 409).

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `uid` | `string` (Doc ID) | Firebase Authentication UID linked to verified X OAuth identity. |
| `xUserId` | `string` | Immutable X user identifier (1:1 uniqueness + read-only Public X memory lookup). |
| `xHandle` | `string` | Sanitized X handle (`@username`). |
| `displayName` | `string` | Display nickname shown in the Lounge UI. |
| `avatarUrl` | `string` | Profile avatar path or HTTPS URL. |
| `status` | `'ACTIVE' \| 'SUSPENDED' \| 'DELETING'` | Lounge account status (`DELETING` permits idempotent fail-closed withdrawal retries). |
| `suspendedAt` | `Timestamp \| undefined` | Server-only ISO 8601 timestamp when transitioned to `SUSPENDED`. |
| `suspendedBy` | `string \| undefined` | Server-only admin Firebase UID or `'SYSTEM'` that triggered the suspension. |
| `suspensionCategory` | `'TOS_VIOLATION' \| 'DISPUTE_HOLD' \| 'COMPLIANCE_INVESTIGATION' \| undefined` | Suspension classification (stripped internal fields never expose notes or `suspendedBy`). |
| `suspensionSource` | `'ADMIN' \| 'STRIPE_DISPUTE' \| undefined` | Server-only originator of the suspension. |
| `suspensionReason` | `string \| undefined` | Server-only internal operational note (`<= 300 chars`, zero PII/chat excerpts). |
| `deletionHoldUntil` | `Timestamp \| undefined` | Server-only optional bounded hold deadline (`+90 days` for dispute/compliance holds). |
| `language` | `LoungeLanguage` | Selected UI & AI reply language (`ja \| en \| de \| pt \| es \| zh-HK \| vi \| th \| ko`). |
| `timezone` | `string` | User's IANA timezone identifier (e.g. `Asia/Tokyo`) for day/night time-of-day awareness and local midnight quota resets. |
| `onboardingCompleted` | `boolean` | `false` on X sign-up until the user confirms Language & Timezone on `ONBOARDING` (`true`). Resumes onboarding automatically on re-entry if incomplete. |
| `countryCode` | `string \| undefined` | Server-derived ISO 3166-1 alpha-2 country code from Geo-IP / Stripe Checkout. |
| `isEeaResident` | `boolean \| undefined` | Server-side EEA/UK/Switzerland flag for Phase 2 regulatory gating. |
| `preferredCurrency` | `'JPY' \| 'USD' \| undefined` | Server-locked billing currency (`JPY` for `JP`, `USD` otherwise; independent of UI `language`). |
| `disclaimerConsent` | `LoungeUserDisclaimerConsent` | Scroll-verified sign-up/re-consent record (`disclaimerVersion` positive integer `>= 1`, `agreedToGeminiTrainingUsage`, `agreedToZeroPiiProhibition`, `agreedToOneWayMemoryIsolation`, `scrolledToBottomAt`, `consentedAt`). |
| `coreProfile` | `UserCoreProfile \| undefined` | Structured user profile consolidated independently via Private Lounge Dreaming (server-only). |
| `episodicBuffer` | `ConversationLogEntry[] \| undefined` | Recent private raw turn sliding buffer for Dreaming consolidation (server-only; entries may include optional `sourceMessageId` linking user turns to `lounge_messages` for deterministic deletion scrubbing). |
| `lastDreamedAt` | `Timestamp \| undefined` | Last completed Private Lounge Dreaming consolidation timestamp (server-only). |
| `createdAt` | `Timestamp` (ISO 8601) | Account registration timestamp. |
| `updatedAt` | `Timestamp` (ISO 8601) | Last profile update timestamp. |
| `lastLoginAt` | `Timestamp` (ISO 8601) | Most recent authenticated login timestamp. |

#### `lounge_subscriptions` (`COLLECTIONS.LOUNGE_SUBSCRIPTIONS`)
Document ID = Firebase Auth `uid`. Single-field default index on `stripeCustomerId` supports Stripe webhook resolution. Internal Stripe identifiers (`stripeCustomerId`, `stripeSubscriptionId`, `stripeScheduleId`, `lastProcessedInvoiceId`) and server counters (`todaysConsumedDailyTurns`, `todaysSearchCount`) are stripped by `toPublicLoungeSubscription` before leaving the BFF.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `uid` | `string` (Doc ID) | Owning Lounge user UID. |
| `tier` | `'FREE' \| 'STANDARD'` | Private Lounge membership plan tier (`SUPPORTER`/`VIP` migrate cleanly on read to `STANDARD`). |
| `status` | `'NONE' \| 'ACTIVE' \| 'CANCELING' \| 'PAST_DUE' \| 'CANCELED'` | Stripe subscription entitlement state (decoupled from `lounge_users.status`). |
| `billingCurrency` | `'JPY' \| 'USD' \| undefined` | Billing currency locked at Geo-IP resolution / first Checkout. |
| `dailyTurnQuota` | `number` | Non-rollover daily allowance (`3` for `FREE`/`PAST_DUE`/`CANCELED`; `50` for `STANDARD` `ACTIVE`/`CANCELING`). |
| `dailyRemainingTurns` | `number` | Remaining turns from today's non-rollover daily bucket (`0..dailyTurnQuota`). |
| `purchasedRemainingTurns` | `number` | Materialized sum of `remainingTurns` across non-expired `ACTIVE` lots (`>= 0`). |
| `remainingChatTurns` | `number` | Unified remaining turns presented to client UI (`dailyRemainingTurns + purchasedRemainingTurns`). |
| `earliestLotExpiresAt` | `Timestamp \| null` | Nearest expiration timestamp among `ACTIVE` lots (`null` when empty) triggering lazy intraday expiry checks. |
| `lastDailyResetAt` | `Timestamp` (ISO 8601) | Timestamp of last daily quota reset. |
| `lastQuotaResetTimezone` | `string` | IANA timezone active during `lastDailyResetAt` (used to clamp timezone switches to >= 24h without drift). |
| `nextDailyResetAt` | `Timestamp` (ISO 8601) | Monotonic next local-midnight reset anchor. |
| `currentPeriodEnd` | `Timestamp \| null` (ISO 8601) | Stripe period end sourced from `subscription.items.data[0].current_period_end`, or `null` for never-subscribed (`NONE`) accounts. |
| `trialTicketUsed` | `boolean` | Cached eligibility flag for the one-time trial ticket. |
| `cancelAtPeriodEnd` | `boolean` | True when subscription cancels at `currentPeriodEnd` (`CANCELING`). |
| `stripeCustomerId` | `string \| undefined` | Server-only pre-created Stripe Customer ID (`cus_...`). |
| `stripeSubscriptionId` | `string \| undefined` | Server-only Stripe Subscription ID (`sub_...`). |
| `stripeScheduleId` | `string \| undefined` | Server-only Stripe Subscription Schedule ID (`sub_sched_...`). |
| `lastProcessedInvoiceId` | `string \| undefined` | Server-only latest applied Stripe Invoice ID (`in_...`) protecting month-boundary refunds. |
| `todaysConsumedDailyTurns` | `number` | Server-only turns consumed from today's daily quota (`0..dailyTurnQuota`). |
| `todaysSearchCount` | `number \| undefined` | Server-only quota-aligned `search_web` counter. |
| `updatedAt` | `Timestamp` (ISO 8601) | Last quota or subscription state update timestamp. |

#### `lounge_sessions` (`COLLECTIONS.LOUNGE_SESSIONS`)
Document ID = Firebase Auth `uid` (each user owns one continuous conversation session). Composite index: `uid ASC, updatedAt DESC`.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `id` | `string` (Doc ID) | Unique Private Lounge session identifier. |
| `uid` | `string` | Owning Lounge user UID. |
| `title` | `string` | Conversation thread title. |
| `messageCount` | `number` | Number of persisted messages in `lounge_messages`. |
| `currentEmotion` | `LoungeEmotionState` | Latest persona emotion state (`NEUTRAL \| HAPPY \| TEASING \| SHY \| EXCITED \| THOUGHTFUL \| SURPRISED`). |
| `publicXMemorySyncedAt` | `Timestamp` (ISO 8601) | Last read-only sync snapshot timestamp from `IPublicXMemoryReadPort`. |
| `lastMessagePreview` | `string` | Short preview snippet of the latest turn. |
| `createdAt` | `Timestamp` (ISO 8601) | Session creation timestamp. |
| `updatedAt` | `Timestamp` (ISO 8601) | Last turn timestamp. |
| `archivedAt` | `Timestamp \| undefined` | Optional soft-archive timestamp. |
| `safetyState` | `LoungeSafetyState \| undefined` | Server-only psychological safety state machine snapshot (`safetyState`: `'NONE' \| 'SOFT' \| 'CRISIS'`, `calmTurnStreak`: non-negative integer, `lastCrisisAt` / `lastSupportCardShownAt` / `updatedAt`: nullable `Timestamp` ↔ ISO 8601). Stripped from public HTTP `LoungeSession` DTOs and wiped on account withdrawal (`deleteAllUserSessionData`). |

#### `lounge_messages` (`COLLECTIONS.LOUNGE_MESSAGES`)
Document ID = Message UUID. Composite index: `uid ASC, createdAt DESC`.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `id` | `string` (Doc ID) | Unique turn message identifier. |
| `sessionId` | `string` | Parent `lounge_sessions` document ID. |
| `uid` | `string` | Owning Lounge user UID (enforces strict owner-only queries). |
| `role` | `'USER' \| 'ASSISTANT' \| 'SYSTEM'` | Turn speaker role. |
| `content` | `string` | Message text content. |
| `emotion` | `LoungeEmotionState` | Emotion tag active for this turn. |
| `imageAssetId` | `string \| undefined` | Optional Bot illustration asset ID matched to the assistant reply. |
| `imageUrl` | `string \| undefined` | Optional Bot illustration URL or asset path displayed in the chat turn. |
| `imageCaption` | `string \| undefined` | Optional internal caption snapshot of the displayed assistant illustration for multi-turn working-memory continuity (stripped from public DTOs). |
| `tokenUsage` | `LoungeTokenUsage \| undefined` | Optional Gemini token usage breakdown (`promptTokens`, `candidatesTokens`, `totalTokens`). |
| `deletedAt` | `Timestamp \| undefined` (ISO 8601) | Optional tombstone timestamp written when a `USER` message is deleted (`content` cleared to `""`, `emotion` reset to `'NEUTRAL'`, and attachment fields omitted while keeping chronological ordering/cursor pagination intact). |
| `createdAt` | `Timestamp` (ISO 8601) | Turn creation timestamp. |

#### `lounge_rag_memories` (`COLLECTIONS.LOUNGE_RAG_MEMORIES`)
Document ID = Memory UUID. Composite indexes: `uid ASC, updatedAt DESC` and `uid ASC, sourceMessageId ASC`; Vector index: `uid ASC, embedding` (768 dimensions, Cosine). Isolated from Public Bot `rag_memories`.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `id` | `string` (Doc ID) | Unique Private Lounge memory record ID. |
| `uid` | `string` | Owning Lounge user UID. |
| `sessionId` | `string` | Source Private Lounge session ID. |
| `sourceMessageId` | `string \| undefined` | Optional originating `USER` `lounge_messages` ID enabling deterministic deletion scrubbing. |
| `category` | `'EPISODE' \| 'PREFERENCE' \| 'PROMISE' \| 'NICKNAME'` | Private memory taxonomy category. |
| `summary` | `string` | Consolidated private memory summary (never exported to Public X). |
| `embedding` | `VectorValue` (`number[]`, Vector 768) | Dense vector embedding (`FieldValue.vector`) for semantic cosine similarity search. |
| `createdAt` | `Timestamp` (ISO 8601) | Creation timestamp. |
| `updatedAt` | `Timestamp` (ISO 8601) | Last summary update timestamp. |

#### `lounge_gallery` (`COLLECTIONS.LOUNGE_GALLERY`)
Document ID = `<uid>_<assetId>`. Composite indexes: `uid ASC, unlocked ASC, unlockedAt ASC` and `uid ASC, unlocked ASC`.
- **Deleted Asset Cascade (`onImageAssetDeleted`)**: Whenever `images/{assetId}` is deleted from Firestore (with Dashboard deleting Firestore before GCS), Cloud Functions Eventarc trigger `onImageAssetDeleted` idempotently batch-deletes all `lounge_gallery` documents matching `assetId` and removes `imageAssetId`/`imageUrl` via `FieldValue.delete()` on matching `lounge_messages` documents (preserving assistant text replies, `messageCount`, and quota history). Both `LoungeSessionRepository.appendMessagePair` and `LoungeGalleryRepository.unlockGalleryItem` also verify `images/{assetId}` (`status === 'SUCCESS'`) inside their write transactions to prevent TOCTOU leaks.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `id` | `string` (Doc ID) | Unique gallery document identifier. |
| `uid` | `string` | Owning Lounge user UID. |
| `assetId` | `string` | Matched Bot illustration asset ID (`images` catalog reference). |
| `imageUrl` | `string` | Static or signed Bot illustration image path/URL. |
| `unlocked` | `boolean` | Whether unlocked by appearing at least once in a chat reply for this user. |
| `unlockedAt` | `Timestamp \| undefined` | Unlock timestamp when `unlocked === true`. |
| `sourceSessionId` | `string \| undefined` | Session ID in which this illustration was first displayed. |

#### `lounge_processed_events` (`COLLECTIONS.LOUNGE_PROCESSED_EVENTS`)
Document ID = External Event ID / Stripe Webhook Event ID. Isolated idempotency registry preventing duplicate webhook/billing processing without sharing Public Bot `processed_events`.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `eventId` | `string` (Doc ID) | Unique idempotency key from Stripe or internal background event source. |
| `eventType` | `string` | Event type discriminator (e.g., `checkout.session.completed`). |
| `uid` | `string \| undefined` | Optional target Private Lounge user UID. |
| `targetId` | `string \| undefined` | Deterministic Stripe target ID (`cs_...`, `in_...`, or `cus_...`). |
| `processedAt` | `Timestamp` (ISO 8601) | Timestamp when event processing completed. |
| `expireAt` | `Timestamp \| undefined` | Optional 90-day Firestore TTL automatic cleanup timestamp. |

#### `lounge_credit_lots` (`COLLECTIONS.LOUNGE_CREDIT_LOTS`)
Document ID = Stripe Checkout Session ID (`cs_...`) or `welcome_{uid}`. FIFO credit buckets consumed only after `dailyRemainingTurns` reaches zero. Composite indexes: `(uid ASC, status ASC, expiresAt ASC)` and `(uid ASC, stripePaymentIntentId ASC)`, plus single-field index on `stripePaymentIntentId`.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `id` | `string` (Doc ID) | Checkout session ID or deterministic `welcome_{uid}` identifier. |
| `uid` | `string` | Owning Lounge user UID. |
| `productId` | `'WELCOME_BONUS_20' \| 'TRIAL_TICKET_50' \| 'CHARGE_TICKET_100'` | Promotional or ticket lot classification. |
| `isPaid` | `boolean` | `false` for `WELCOME_BONUS_20`, `true` for paid ticket lots. |
| `initialTurns` | `number` | Initial turn allocation (`20` or `100`). |
| `remainingTurns` | `number` | Unused remaining turns (`0..initialTurns`). |
| `currency` | `'NONE' \| 'JPY' \| 'USD'` | Currency recorded on the credit lot. |
| `unitAmount` | `number` | Paid price in minor currency units (`0` for free grant). |
| `status` | `'ACTIVE' \| 'EXHAUSTED' \| 'EXPIRED' \| 'REVOKED'` | Lot consumption or revocation lifecycle state. |
| `stripePaymentIntentId` | `string \| undefined` | Server-only Stripe PaymentIntent ID (`pi_...`) used for refund/dispute attribution. |
| `purchasedAt` | `Timestamp` (ISO 8601) | Anchored strictly to Stripe `PaymentIntent.created` (or welcome grant timestamp). |
| `expiresAt` | `Timestamp` (ISO 8601) | 60-day operational validity deadline for newly issued lots (`purchasedAt + 60 days`; legacy lots retain persisted timestamps). |

#### `lounge_quota_ledger` (`COLLECTIONS.LOUNGE_QUOTA_LEDGER`)
Document ID = UUID. Operational 180-day TTL audit trail capturing every quota reservation, compensation refund, daily reset, and ticket grant. Composite index: `uid ASC, createdAt DESC`.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `id` | `string` (Doc ID) | Unique ledger entry identifier. |
| `uid` | `string` | Owning Lounge user UID. |
| `deltaType` | `LoungeQuotaDeltaType` | Mutation kind (`RESERVE_DAILY \| RESERVE_LOT \| COMPENSATION_REFUND \| GRANT_WELCOME \| GRANT_LOT \| DAILY_RESET \| REFUND_CLAWBACK \| UPGRADE_TOPUP`). |
| `deltaDaily` | `number` | Signed change applied to `dailyRemainingTurns`. |
| `deltaPurchased` | `number` | Signed change applied to `purchasedRemainingTurns`. |
| `balanceTotalAfter` | `number` | Resulting `remainingChatTurns` immediately after mutation. |
| `lotId` | `string \| undefined` | Optional target `lounge_credit_lots` document ID. |
| `referenceId` | `string` | Correlated `messageId`, `cs_...`, `in_...`, or `evt_...`. |
| `createdAt` | `Timestamp` (ISO 8601) | Mutation timestamp. |
| `expireAt` | `Timestamp` | 180-day Firestore TTL automatic expiration timestamp (also purged immediately on account deletion). |

#### `lounge_trial_grants` (`COLLECTIONS.LOUNGE_TRIAL_GRANTS`)
Document ID = `HMAC-SHA256(secret[keyVersion], xUserId)`. Non-PII anti-fraud registry preventing repeated welcome-bonus or ¥200 trial farming across withdrawal/re-registration. Never stores `uid`, X handles, emails, or Stripe IDs.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `xUserIdHash` | `string` (Doc ID) | Versioned HMAC-SHA256 digest of `xUserId`. |
| `keyVersion` | `number` | HMAC keyring secret version (`>= 1`). |
| `riskStatus` | `'OK' \| 'DISPUTE_BLOCKED' \| 'SUSPENDED_BLOCKED'` | Anti-abuse flag blocking re-registration or trial farming after chargebacks or ToS-violation withdrawal. |
| `welcomeBonusGrantedAt` | `Timestamp \| undefined` | Set once upon initial `+20` welcome bonus grant. |
| `trialTicketGrantedAt` | `Timestamp \| undefined` | Set once upon initial one-time `TRIAL_TICKET_50` grant. |
| `retainUntil` | `Timestamp` (ISO 8601) | Anti-fraud retention deadline (`createdAt + 3 years`). |

#### `lounge_announcements` (`COLLECTIONS.LOUNGE_ANNOUNCEMENTS`)
Document ID = `ann_<uuid>`. Composite index: `(isPublished ASC, publishedAt DESC)`.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `id` | `string` (Doc ID) | Unique announcement identifier. |
| `sourceLocale` | `'ja' \| 'en'` | Canonical authoring language required to be present in `translations`. |
| `translations` | `Partial<Record<LoungeLanguage, { title: string; content: string }>>` | Per-locale localized title (`1..120 chars`, control chars stripped) and Markdown body (`1..10,000 chars`, rendered strictly via DOMPurify allowlist). Lounge BFF resolves `user.language` -> `'en'` -> `sourceLocale` and returns the resolved BCP-47 tag as `contentLocale` (WCAG 3.1.2). |
| `severity` | `'INFO' \| 'IMPORTANT'` | Visual and semantic severity level (`IMPORTANT` sorts first in unread stepper). |
| `targetAudience` | `'ALL' \| 'EXISTING_ONLY'` | Unread delivery audience selector (`'ALL'` reaches newly signed-up users within the 90-day lookback regardless of `user.createdAt`; `'EXISTING_ONLY'` requires `publishedAt >= user.createdAt` and is the default for legacy documents missing the field). Stripped from Lounge public DTOs. Note: unread query scans the latest `50` published announcements inside the 90-day window before filtering by `targetAudience` (existing composite index). |
| `isPublished` | `boolean` | Publication visibility flag. |
| `publishedAt` | `Timestamp` (ISO 8601) | Publication timestamp used for history ordering and 90-day unread lookback. |
| `createdAt` | `Timestamp` (ISO 8601) | Creation timestamp. |
| `updatedAt` | `Timestamp` (ISO 8601) | Last edit timestamp (`PATCH` preserves read receipts). |
| `createdBy` | `string \| undefined` | Server-only admin Firebase UID (stripped from Lounge public DTOs). |

#### `lounge_announcement_reads` (`COLLECTIONS.LOUNGE_ANNOUNCEMENT_READS`)
Document ID = `${uid}_${announcementId}` (deterministic for O(1) `firestore.getAll()` batch joins). Single-field indexes on `uid` (withdrawal cleanup) and `announcementId` (parent deletion cleanup).

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `id` | `string` (Doc ID) | Deterministic `${uid}_${announcementId}`. |
| `uid` | `string` | Owning Private Lounge user UID. |
| `announcementId` | `string` | Target `lounge_announcements` document ID. |
| `readAt` | `Timestamp` (ISO 8601) | Timestamp when the user acknowledged the announcement. |

#### `lounge_system_counters` (`COLLECTIONS.LOUNGE_SYSTEM_COUNTERS`)
Document ID = Scoped UTC counter key (e.g., `daily_signups_YYYY-MM-DD`). Transactional cross-instance counter enforcing global daily registration capacity caps across Cloud Run instances without relying on in-memory process state.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `dateUtc` | `string` | UTC calendar date in `YYYY-MM-DD` format. |
| `count` | `number` | Non-negative integer count recorded for `dateUtc`. |
| `updatedAt` | `Timestamp` (ISO 8601) | Timestamp of the most recent transactional increment. |
| `expireAt` | `Timestamp` (ISO 8601) | 30-day Firestore TTL automatic expiration timestamp. |

#### `lounge_runtime_settings` (`COLLECTIONS.LOUNGE_RUNTIME_SETTINGS`)
Document ID = `global` (singleton). **Persistent non-TTL collection** storing admin-controlled runtime overrides for Private Lounge so operational toggles propagate across Cloud Run instances without redeployment.

| Field Name | Type | Description |
| :--- | :--- | :--- |
| `globalDailySignupCap` | `number \| null` | Daily new sign-up cap override: `null` falls back to `LOUNGE_GLOBAL_DAILY_SIGNUP_CAP` env var, `0` pauses new sign-ups (existing users can still log in), `1..100000` sets an explicit daily cap. |
| `updatedAt` | `Timestamp` (ISO 8601) | Timestamp of the most recent administrator update. |
| `updatedBy` | `string` | Firebase Auth UID of the administrator who last updated this singleton. |

---

## 5. Indexing Policies (`firestore.indexes.json`)

1. **Vector Indexes**:
   - `rag_memories`: Vector index on `embedding` (768 dimensions, Cosine) composite with `userId` (ASC).
   - `images`: Vector index on `embedding` (768 dimensions, Cosine).
   - `lounge_rag_memories`: Vector index on `embedding` (768 dimensions, Cosine) composite with `uid` (ASC).
2. **Composite Indexes**:
   - `rag_memories`: `userId` ASC + `timestamp` ASC (enables FIFO memory pruning).
   - `processed_followers`: `listStatus` ASC + `timestamp` ASC (enables self-healing retries).
   - `campaigns`: `status` ASC + `isPaused` ASC (enables efficient active campaign resolution).
   - `support_transactions`: `status` ASC + `createdAt` DESC (enables filtering transactions by status).
   - `support_transactions`: `tier` ASC + `createdAt` DESC (enables filtering transactions by reward tier).
   - `lounge_sessions`: `uid` ASC + `updatedAt` DESC (enables paginated owner session listings).
   - `lounge_messages`: `uid` ASC + `createdAt` DESC (enables owner-scoped paginated chat & working-memory retrieval).
   - `lounge_rag_memories`: `uid` ASC + `updatedAt` DESC (enables ordered private RAG memory lookup).
   - `lounge_rag_memories`: `uid` ASC + `sourceMessageId` ASC (enables deterministic RAG scrubbing on user message deletion).
   - `lounge_gallery`: `uid` ASC + `unlocked` ASC + `unlockedAt` ASC and `uid` ASC + `unlocked` ASC (enables chronological acquisition-order unlocked-first paginated illustration gallery).
   - `lounge_credit_lots`: `uid` ASC + `status` ASC + `expiresAt` ASC (enables FIFO active credit lot deduction and lazy expiry scans).
   - `lounge_credit_lots`: `uid` ASC + `stripePaymentIntentId` ASC (enables scoped order-to-lot joins without unscoped queries) and single-field `stripePaymentIntentId` (enables charge/dispute lookup by PaymentIntent).
   - `lounge_quota_ledger`: `uid` ASC + `createdAt` DESC (enables ordered audit history per user).
3. **TTL Policies**:
   - `conversation_logs.expireAt`: Enabled (5-year automatic expiration).
   - `timeline_history.expireAt`: Enabled (5-year automatic expiration).
   - `lounge_quota_ledger.expireAt`: Enabled (180-day automatic expiration).
   - `lounge_processed_events.expireAt`: Enabled (90-day automatic expiration).
   - `lounge_trial_grants.retainUntil`: Enabled (3-year automatic expiration for non-PII HMAC anti-abuse grants).
   - `lounge_attachments.expireAt`: Enabled (180-day automatic expiration for user-uploaded chat attachment metadata).
   - `lounge_system_counters.expireAt`: Enabled (30-day automatic expiration for distributed UTC daily counters).

---

## 6. Security Rules & Access Topology (`firestore.rules`)

```javascript
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /{document=**} {
      allow read, write: if false;
    }
  }
}
```

- **Zero Direct Client Access**: Client SDKs (Web, Mobile) have zero direct access to Firestore (`allow read, write: if false;`).
- **IAM-Gated Access**: All reads and writes are strictly mediated by backend microservices:
  - `rebecca-ai-gal` (Cloud Run Bot Backend): Reads/writes via Firebase Admin SDK with Least-Privilege Service Account.
  - `rebecca-dashboard-bff` (Cloud Run Dashboard BFF): Authenticates users via Firebase Auth ID tokens, verifies `admin_users` collection for RBAC permissions, and issues Firestore operations through Admin SDK.
  - `rebecca-lounge-bff` (Cloud Run Private Lounge BFF): Authenticates end users via X-linked Firebase Auth ID tokens, reads/writes strictly against isolated `lounge_*` collections, and accesses Public X context solely through read-only `IPublicXMemoryReadPort`.
  - Cloud Functions (Eventarc / Auth triggers): Process background events (`onConversationLogCreated`, `onImageAssetDeleted`, `beforeUserCreated`, `beforeUserSignedIn`).
- **Flat Architecture**: The database employs a 100% flat root-level collection architecture with zero nested subcollections, simplifying security rule evaluation and global index querying.
