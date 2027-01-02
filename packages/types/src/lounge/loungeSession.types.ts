/**
 * @fileoverview Private Lounge session, message, attachment, memory, gallery, auth, runtime config, and pagination DTOs.
 */

import type { PaginatedResponse, PaginationMeta } from '../admin.types';
import type { ConversationLogEntry, UserCoreProfile } from '../bot.types';
import type {
  LoungeEmotionState,
  LoungeLanguage,
  LoungeMemoryCategory,
  LoungeSenderRole,
  LoungeSubscription,
  LoungeUser,
  LoungeUserDisclaimerConsent,
} from './loungeCore.types';

/**
 * Psychological safety signal classified in a single pass alongside reply synthesis.
 * - `NONE`: Normal dialogue, everyday stress/complaints/fatigue, metaphors, or third-party topics.
 * - `SOFT`: Strong personal loneliness, persistent despair, or acute distress without explicit self-harm intent.
 * - `CRISIS`: Explicit personal suicidal ideation, self-harm intent, or imminent farewell signals.
 */
export type LoungeSafetySignal = 'NONE' | 'SOFT' | 'CRISIS';

/**
 * Server-only deterministic psychological safety state persisted on `lounge_sessions/{uid}`.
 * Stripped from public HTTP projections via `toPublicLoungeSession`.
 */
export interface LoungeSafetyState {
  safetyState: LoungeSafetySignal;
  calmTurnStreak: number;
  /** ISO 8601 timestamp of the most recent `CRISIS` signal, or `null` if never recorded. */
  lastCrisisAt: string | null;
  /** ISO 8601 timestamp of the most recent crisis support card display, or `null` if never shown. */
  lastSupportCardShownAt: string | null;
  /** ISO 8601 timestamp of the last state transition or escalation (drives `SOFT` 6h decay). */
  updatedAt: string | null;
}

/**
 * Coarse region bucket used by the frontend static helpline lookup table.
 */
export type LoungeSupportRegionHint = 'JP' | 'US' | 'GLOBAL';

/**
 * Ephemeral directive returned on `POST /api/v1/lounge/session/messages` strictly when
 * the client should render the dismissible inline crisis support card below the reply.
 */
export interface LoungeSupportResourceDirective {
  show: boolean;
  tier: 'crisis';
  regionHint?: LoungeSupportRegionHint;
}

/**
 * Domain model for an isolated Private Lounge conversation thread (`lounge_sessions`).
 */
export interface LoungeSession {
  id: string;
  uid: string;
  title: string;
  messageCount: number;
  currentEmotion: LoungeEmotionState;
  publicXMemorySyncedAt: string;
  lastMessagePreview: string;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
}

/**
 * Persisted Firestore schema shape for `lounge_sessions` documents.
 */
export interface LoungeSessionDoc extends LoungeSession {
  /** Server-only psychological safety state machine snapshot (stripped from public DTOs). */
  safetyState?: LoungeSafetyState;
}

/**
 * Projects an internal `LoungeSessionDoc` into a public `LoungeSession` DTO without exposing
 * server-only psychological safety timestamps or state machine counters.
 */
export function toPublicLoungeSession(doc: LoungeSessionDoc): LoungeSession {
  return {
    id: doc.id,
    uid: doc.uid,
    title: doc.title,
    messageCount: doc.messageCount,
    currentEmotion: doc.currentEmotion,
    publicXMemorySyncedAt: doc.publicXMemorySyncedAt,
    lastMessagePreview: doc.lastMessagePreview,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    ...(doc.archivedAt !== undefined ? { archivedAt: doc.archivedAt } : {}),
  };
}

/**
 * Token metering snapshot stored on assistant replies in Private Lounge sessions.
 */
export interface LoungeTokenUsage {
  promptTokens: number;
  candidatesTokens: number;
  totalTokens: number;
}

/**
 * Domain model for an individual chat message in `lounge_messages`.
 */
export interface LoungeMessage {
  id: string;
  sessionId: string;
  uid: string;
  role: LoungeSenderRole;
  content: string;
  emotion: LoungeEmotionState;
  /** Associated user-uploaded attachment ID fetched via authenticated BFF proxy. */
  attachmentId?: string;
  /** Stored thumbnail MIME type (e.g. `image/webp`) when `attachmentId` is present. */
  attachmentMimeType?: string;
  imageAssetId?: string;
  imageUrl?: string;
  tokenUsage?: LoungeTokenUsage;
  /** ISO 8601 timestamp recorded when a `USER` message was deleted and replaced with a content-free tombstone. */
  deletedAt?: string;
  createdAt: string;
}

/**
 * Persisted Firestore schema shape for `lounge_messages` documents.
 */
export interface LoungeMessageDoc extends LoungeMessage {
  /** Optional internal persona inner monologue stored for working-memory continuity (stripped from public DTOs). */
  thought?: string;
  /** Internal structured visual summary of the user's attached image stored for multi-turn text continuity (stripped from public DTOs). */
  attachmentSummary?: string;
  /** Internal caption of the displayed assistant illustration stored for multi-turn continuity (stripped from public DTOs). */
  imageCaption?: string;
}

/**
 * Persisted Firestore metadata for user-uploaded chat thumbnails in `lounge_attachments` (`180d` TTL).
 */
export interface LoungeAttachmentDoc {
  id: string;
  uid: string;
  sessionId: string;
  messageId: string;
  gcsPath: string;
  mimeType: 'image/webp';
  width: number;
  height: number;
  byteSize: number;
  createdAt: string;
  expireAt: string;
}

/**
 * Projects an internal `LoungeMessageDoc` into a public `LoungeMessage` DTO without exposing internal thoughts or summaries.
 */
export function toPublicLoungeMessage(doc: LoungeMessageDoc): LoungeMessage {
  return {
    id: doc.id,
    sessionId: doc.sessionId,
    uid: doc.uid,
    role: doc.role,
    content: doc.content,
    emotion: doc.emotion,
    ...(doc.attachmentId !== undefined ? { attachmentId: doc.attachmentId } : {}),
    ...(doc.attachmentMimeType !== undefined
      ? { attachmentMimeType: doc.attachmentMimeType }
      : {}),
    ...(doc.imageAssetId !== undefined ? { imageAssetId: doc.imageAssetId } : {}),
    ...(doc.imageUrl !== undefined ? { imageUrl: doc.imageUrl } : {}),
    ...(doc.tokenUsage !== undefined ? { tokenUsage: doc.tokenUsage } : {}),
    ...(doc.deletedAt !== undefined ? { deletedAt: doc.deletedAt } : {}),
    createdAt: doc.createdAt,
  };
}

/**
 * Domain model for private RAG memories in `lounge_rag_memories` (never written to Public X).
 */
export interface LoungeRagMemory {
  id: string;
  uid: string;
  sessionId: string;
  /** Optional originating `USER` `lounge_messages` ID enabling deterministic scrubbing on message deletion. */
  sourceMessageId?: string;
  category: LoungeMemoryCategory;
  summary: string;
  embedding: number[];
  createdAt: string;
  updatedAt: string;
}

/**
 * Persisted Firestore schema shape for `lounge_rag_memories` documents.
 */
export type LoungeRagMemoryDoc = LoungeRagMemory;

/**
 * Independent Private Lounge memory snapshot for a single user (`lounge_*` collections only).
 */
export interface LoungePrivateMemorySnapshot {
  readonly coreProfile: UserCoreProfile;
  readonly recentRawMessages: readonly LoungeMessageDoc[];
  readonly vectorMemories: readonly LoungeRagMemory[];
  readonly lastDreamedAt?: string;
  /** Timestamp of the user's most recent completed assistant reply in Private Lounge (for absence detection). */
  readonly lastReplyAt?: string;
}

/**
 * Read-only Public X Bot memory snapshot injected into Private Lounge prompts without reverse write-back.
 * Combines the user's Public X history/profile with Rebecca's Layer 1/2/3 self-post memories.
 */
export interface LoungePublicXMemorySnapshot {
  readonly xUserId: string;
  readonly xDisplayName?: string;
  readonly xUsername?: string;
  readonly lastPublicReplyAt?: string;
  readonly userStructuredProfile: UserCoreProfile | null;
  readonly userRecentTurns: readonly ConversationLogEntry[];
  readonly userVectorMemories: readonly string[];
  readonly personaLayer1ExtendedPrompt: string;
  readonly personaLayer2TimelineSummary: string;
  readonly personaLayer3RecentPosts: readonly string[];
  readonly syncedAt: string;
}

/**
 * Domain model for an unlocked Bot illustration displayed in a session and saved to Gallery (`lounge_gallery`).
 */
export interface LoungeGalleryItem {
  id: string;
  uid: string;
  assetId: string;
  imageUrl: string;
  unlocked: boolean;
  unlockedAt?: string;
  sourceSessionId?: string;
}

/**
 * Persisted Firestore schema shape for `lounge_gallery` documents.
 */
export type LoungeGalleryItemDoc = LoungeGalleryItem;

/**
 * Request DTO submitted when onboarding a new X-linked user with scroll-gated disclaimer consent.
 */
export interface LoungeSignUpRequestDto {
  idToken: string;
  xOAuthCode?: string;
  disclaimerConsent: LoungeUserDisclaimerConsent;
  language?: LoungeLanguage;
  timezone?: string;
}

/**
 * Request DTO submitted when signing in an existing Private Lounge user.
 */
export interface LoungeLoginRequestDto {
  idToken: string;
  xOAuthCode?: string;
}

/**
 * Request DTO submitted to start a BFF-managed X OAuth 2.0 PKCE authorization redirect.
 * PKCE `code_verifier` and CSRF `state` remain strictly server-side in an `HttpOnly` sealed cookie.
 */
export interface LoungeXOAuth2AuthorizeRequestDto {
  redirectUri: string;
  emuXUser?: string;
}

/**
 * Response DTO containing the X OAuth 2.0 authorization redirect URL built by the BFF.
 */
export interface LoungeXOAuth2AuthorizeResponseDto {
  authorizeUrl: string;
}

/**
 * Request DTO submitted to exchange an X OAuth 2.0 callback authorization code and CSRF state
 * paired with the server-sealed `HttpOnly` PKCE cookie for a Firebase Custom Token.
 */
export interface LoungeXOAuth2ExchangeRequestDto {
  code: string;
  state: string;
}

/**
 * Response DTO containing a short-lived Firebase Custom Token minted from verified X OAuth 2.0 identity.
 */
export interface LoungeXOAuth2ExchangeResponseDto {
  customToken: string;
}

/**
 * Authenticated Private Lounge session state returned by `/api/v1/lounge/auth/*`.
 */
export interface LoungeAuthSessionDto {
  user: LoungeUser;
  appVersion: string;
  issuedAt: string;
}

/**
 * Persona display branding and emotion-reactive chat avatar paths surfaced dynamically from `@rebecca/persona`.
 */
export interface LoungePersonaBranding {
  displayName: string;
  englishName: string;
  brandName: string;
  avatarPath: string;
  chatIconPath: string;
  emotionAvatarPaths: Record<LoungeEmotionState, string>;
}

/**
 * Authoritative portal URLs hosting static legal disclosures linked from Private Lounge UI.
 */
export interface LoungeLegalUrlsDto {
  tosUrl: string;
  privacyUrl: string;
  legalUrl: string;
}

/**
 * Public Firebase Web SDK bootstrap configuration returned by `/api/v1/lounge/config`.
 */
export interface LoungeFirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
  tenantId?: string;
}

/**
 * Runtime shell configuration payload returned by `GET /api/v1/lounge/config`.
 */
export interface LoungeRuntimeConfigDto {
  appVersion: string;
  disclaimerVersion: number;
  persona: LoungePersonaBranding;
  legalUrls?: LoungeLegalUrlsDto;
  firebase?: LoungeFirebaseWebConfig;
  useEmulators?: boolean;
  production?: boolean;
  phase2EeaEnabled?: boolean;
  /** True when at least one Stripe product Price ID and Stripe gateway are configured on the server. */
  billingEnabled?: boolean;
  /** True when new paid checkouts and subscription resumes are temporarily paused by the operator. */
  newPurchasesPaused?: boolean;
  /** True when today's global new sign-up limit has been reached or sign-ups are paused (`effectiveCap === 0`). */
  dailySignupCapReached?: boolean;
  /** True when new sign-ups are explicitly paused (`effectiveCap === 0`). */
  signupsPaused?: boolean;
  /** Obfuscated support contact email (`[at mark]`) mirroring Portal Web `/api/v1/support/plans`, or `null` when unset. */
  contactEmail?: string | null;
  /** Public X OAuth 2.0 client identifier enabling PKCE authorization code flow when configured. */
  xOAuth2ClientId?: string;
  /** Local Auth Emulator OAuth 2.0 authorize endpoint (honored strictly on local loopback origins outside production). */
  xOAuth2AuthorizeEndpoint?: string;
}

/**
 * Summary payload combining profile, subscription tier, remaining turns, and gallery progress.
 */
export interface LoungeAccountSummaryDto {
  user: LoungeUser;
  subscription: LoungeSubscription;
  persona?: LoungePersonaBranding;
  unlockedGalleryCount: number;
  totalGalleryCount: number;
  appVersion: string;
}

/**
 * Request DTO for sending a user message in the user's persistent Private Lounge session.
 */
export interface LoungeSendMessageRequestDto {
  content: string;
}

/**
 * Response DTO returning persisted user prompt, assistant reply (with optional illustration), and quota state.
 */
export interface LoungeSendMessageResponseDto {
  session: LoungeSession;
  userMessage: LoungeMessage;
  assistantMessage: LoungeMessage;
  remainingChatTurns: number;
  subscription?: LoungeSubscription;
  /** Present only when this turn performed a server-confirmed first-time unlock. */
  unlockedGalleryItem?: LoungeGalleryItem;
  /**
   * Authoritative Firestore count of unlocked gallery items for the user.
   * Present only alongside `unlockedGalleryItem` on a first-time unlock (omitted if the count read transiently fails).
   */
  galleryUnlockedCount?: number;
  /** Present only when the deterministic safety state machine requests inline crisis support display. */
  supportResource?: LoungeSupportResourceDirective;
}

/**
 * Shared bounded pagination query contract used across Private Lounge list endpoints
 * (`GET /api/v1/lounge/session/messages` and `GET /api/v1/lounge/gallery`).
 */
export interface LoungePaginationQueryDto {
  /** 1-based page number (`>= 1`, defaults to `1`). */
  page?: number;
  /** Maximum items per page clamped to `[1, 100]`. */
  limit?: number;
  /** Optional opaque document cursor (e.g., oldest loaded message ID for backward chat paging). */
  cursor?: string;
}

/**
 * Standardized Private Lounge pagination metadata extending the repository `PaginationMeta` contract.
 */
export interface LoungePaginationMeta extends PaginationMeta {
  /** Cursor for fetching the next page when available, or `null` at the boundary. */
  nextCursor: string | null;
  /** Indicates whether additional pages remain beyond `currentPage`. */
  hasMore: boolean;
}

/**
 * Unified Private Lounge paginated response envelope shared across Chat history and Gallery APIs.
 */
export interface LoungePaginatedResponseDto<T> extends PaginatedResponse<T> {
  data: T[];
  meta: LoungePaginationMeta;
}

/**
 * Paginated list response for `/api/v1/lounge/session/messages`.
 * Each page paginates backward from newest turns while returning `data` ordered chronologically (`[oldest..newest]`).
 */
export type LoungeMessageListResponseDto = LoungePaginatedResponseDto<LoungeMessage>;

/**
 * Collection-wide unlock counters included alongside paginated Gallery items.
 */
export interface LoungeGallerySummaryDto {
  unlockedCount: number;
  totalCount: number;
}

/**
 * Paginated list response for `/api/v1/lounge/gallery`, extending the shared `LoungePaginatedResponseDto`.
 */
export interface LoungeGalleryListResponseDto extends LoungePaginatedResponseDto<LoungeGalleryItem> {
  summary: LoungeGallerySummaryDto;
}
