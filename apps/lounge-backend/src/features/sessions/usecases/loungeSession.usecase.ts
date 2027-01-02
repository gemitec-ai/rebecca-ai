import { randomUUID } from 'node:crypto';
import { createTurnPair } from '@rebecca/memory';
import { formatZonedDateTime } from '@rebecca/prompt';
import type { LoungeHelpUserSnapshot } from '@rebecca/tools';
import {
  LOUNGE_ERROR_CODE_MESSAGE_DELETE_FORBIDDEN,
  LOUNGE_ERROR_CODE_MESSAGE_NOT_FOUND,
  LOUNGE_ERROR_CODE_TURN_IN_PROGRESS,
  projectEffectiveLoungeQuota,
  toPublicLoungeMessage,
  toPublicLoungeSession,
  type LoungeMessage,
  type LoungeMessageListResponseDto,
  type LoungePaginationQueryDto,
  type LoungePrivateMemorySnapshot,
  type LoungeSendMessageRequestDto,
  type LoungeSendMessageResponseDto,
  type LoungeSession,
  type LoungeSupportResourceDirective,
  type LoungeTokenUsage,
} from '@rebecca/types';
import {
  requireActiveGeoEligibleUser,
  requireActiveLoungeUser,
  requireRegisteredNonDeletingGeoEligibleUser,
} from '../../../domain/loungeAccessPolicy';
import {
  type LoungeGeoCompliancePolicy,
  type ResolvedClientGeo,
} from '../../../utils/clientGeo';
import {
  LoungeAuthError,
  LoungeConflictError,
  LoungeDisclaimerReconsentRequiredError,
  LoungeForbiddenError,
  LoungeNotFoundError,
  LoungeQuotaExhaustedError,
  LoungeUpstreamUnavailableError,
  normalizePaginationQuery,
} from '../../../utils/errors';
import { loungeLogger, toSingleLineLog } from '../../../utils/logger';
import {
  validateAndConvertUserAttachmentToWebp,
  type ProcessedLoungeAttachment,
} from '../../../utils/loungeImage.utils';
import { normalizeIanaTimezoneOrDefault } from '../../../utils/locale';
import type { ILoungeAttachmentUseCase } from '../../attachments/usecases/loungeAttachment.usecase';
import {
  DEFAULT_LOUNGE_TIMEZONE,
  LOUNGE_DAILY_SEARCH_LIMITS,
} from '../../billing/domain/loungeCatalog.constants';
import type { ILoungeAccountRepository } from '../../account/repositories/loungeAccount.repository';
import type { ILoungeAuthRepository } from '../../auth/repositories/loungeAuth.repository';
import { resolveLoungeGalleryResponseUrl } from '../../gallery/domain/loungeGalleryUrl.utils';
import type { ILoungeGalleryRepository } from '../../gallery/repositories/loungeGallery.repository';
import type {
  IBotImageAssetSearchPort,
  ILoungeChatPipelinePort,
  ILoungeEmbeddingPort,
  IPublicXMemoryReadPort,
  MatchedBotImageAsset,
} from '../ports/loungeAi.port';
import type { ILoungeSessionRepository } from '../repositories/loungeSession.repository';
import { DELETED_USER_MESSAGE_PLACEHOLDER } from '../domain/loungePrompt.composer';
import { resolveLoungeSupportRegionHint } from '../domain/loungeSafetyState.engine';
import { parseAndValidateSendMessageRequest } from '../validators/loungeSession.validator';

/** Maximum total character budget of raw conversation history (including attachment summaries and displayed illustration captions) injected into Gemini Flash-Lite. */
export const MAX_LOUNGE_HISTORY_WINDOW_CHARS = 3800;

/** Strict allowlist pattern matching generated `lounge_messages` IDs before Firestore lookup. */
export const LOUNGE_MESSAGE_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

/** Raw uploaded image file passed from multipart controller requests into session handling. */
export interface LoungeUploadedAttachmentInput {
  readonly buffer: Buffer;
}

/** Use case contract for the single-session-per-user Private Lounge conversation experience. */
export interface ILoungeSessionUseCase {
  /**
   * Returns or initializes the caller's single continuous Private Lounge conversation session.
   *
   * @throws LoungeAuthError When user profile is missing (`401`) or suspended (`403`).
   * @throws LoungeForbiddenError When Phase 1 Geo-IP policy blocks the region or geo is unavailable (`403`).
   */
  getSession(
    uid: string,
    xUserId: string,
    clientGeo?: ResolvedClientGeo,
    traceHeader?: string,
  ): Promise<LoungeSession>;
  /**
   * Lists paginated messages for the caller's session with unified bounds/cursor validation.
   *
   * @throws LoungeAuthError When user profile is missing (`401`) or suspended (`403`).
   * @throws LoungeForbiddenError When Phase 1 Geo-IP policy blocks the region or geo is unavailable (`403`).
   * @throws LoungeValidationError When cursor validation fails (`400`).
   */
  listMessages(
    uid: string,
    query?: LoungePaginationQueryDto,
    clientGeo?: ResolvedClientGeo,
  ): Promise<LoungeMessageListResponseDto>;
  /**
   * Executes one interactive conversation turn inside the user's single persistent session.
   *
   * @throws LoungeForbiddenError When Phase 1 Geo-IP blocks access (`403`).
   * @throws LoungeValidationError When prompt is invalid (`400`).
   * @throws LoungeAuthError When user profile is missing (`401`) or suspended (`403`).
   * @throws LoungeDisclaimerReconsentRequiredError When disclaimer re-consent is required (`403`).
   * @throws LoungeNotFoundError When subscription record is missing (`404`).
   * @throws LoungeQuotaExhaustedError When daily/purchased turn quota is exhausted or concurrent turn is active (`429`).
   */
  sendMessage(
    uid: string,
    xUserId: string,
    request: LoungeSendMessageRequestDto,
    clientGeo?: ResolvedClientGeo,
    traceHeader?: string,
    attachment?: LoungeUploadedAttachmentInput,
  ): Promise<LoungeSendMessageResponseDto>;
  /**
   * Deletes an owned `USER` message by replacing it with a content-free tombstone, erasing any
   * attached GCS WebP object and `lounge_attachments` metadata, and scrubbing linked RAG/episodic records.
   * No Geo-IP block or disclaimer re-consent block applies so active users can always erase mistaken inputs.
   *
   * @throws LoungeAuthError When user profile is missing (`401`), `SUSPENDED` (`403 ACCOUNT_SUSPENDED`), or `DELETING` (`403 ACCOUNT_DELETING`).
   * @throws LoungeNotFoundError When message ID is malformed, missing, or owned by another user (`404 MESSAGE_NOT_FOUND`).
   * @throws LoungeForbiddenError When target message role is not `USER` (`403 MESSAGE_DELETE_FORBIDDEN`).
   * @throws LoungeConflictError When a chat turn is currently in flight for `uid` (`409 TURN_IN_PROGRESS`).
   */
  deleteMessage(
    uid: string,
    messageId: string,
    traceHeader?: string,
  ): Promise<LoungeMessage>;
}

/** Returns a shallow message copy with `imageUrl` converted to its BFF proxy path or stripped when invalid. */
function applyResolvedMessageImageUrl(
  message: LoungeMessage,
  resolvedUrl: string | undefined,
): LoungeMessage {
  if (resolvedUrl) {
    return { ...message, imageUrl: resolvedUrl };
  }
  const copy: LoungeMessage = { ...message };
  delete copy.imageUrl;
  return copy;
}

/** Slices trailing history turns to fit strictly within `maxChars` and aligns window start to a `USER` turn. */
export function sliceRecentMessagesByCharBudget<
  T extends {
    readonly role?: string;
    readonly content: string;
    readonly attachmentSummary?: string;
    readonly imageCaption?: string;
    readonly deletedAt?: string;
  },
>(
  messages: ReadonlyArray<T>,
  maxChars: number = MAX_LOUNGE_HISTORY_WINDOW_CHARS,
): T[] {
  const selected: T[] = [];
  let accumulated = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    const msgCost =
      msg.deletedAt !== undefined
        ? DELETED_USER_MESSAGE_PLACEHOLDER.length
        : msg.content.length +
          (msg.attachmentSummary?.length ?? 0) +
          (msg.imageCaption?.length ?? 0);
    if (selected.length > 0 && accumulated + msgCost > maxChars) {
      break;
    }
    selected.unshift(msg);
    accumulated += msgCost;
  }
  if (selected.some((msg) => msg.role !== undefined)) {
    const firstUserIdx = selected.findIndex((msg) => msg.role === 'USER');
    if (firstUserIdx === -1) {
      return [];
    }
    if (firstUserIdx > 0) {
      return selected.slice(firstUserIdx);
    }
  }
  return selected;
}

/** Maximum illustration candidates returned to the ReAct `find_illustration` tool per turn. */
const MAX_ILLUSTRATION_CANDIDATES = 3;

/**
 * Coordinates the single persistent Private Lounge thread per user, two-layer memory assembly,
 * autonomous `search_web` & `find_illustration` ReAct tool loops, structured emotion synthesis,
 * and atomic quota reservation/compensation.
 */
export class LoungeSessionUseCase implements ILoungeSessionUseCase {
  private readonly inFlightUids = new Set<string>();
  private readonly deletingCountsByUid = new Map<string, number>();
  private dailyTurnUtcDate = new Date().toISOString().slice(0, 10);
  private dailyTurnCount = 0;

  constructor(
    private readonly sessionRepository: ILoungeSessionRepository,
    private readonly authRepository: ILoungeAuthRepository,
    private readonly accountRepository: ILoungeAccountRepository,
    private readonly galleryRepository: ILoungeGalleryRepository,
    private readonly embeddingPort: ILoungeEmbeddingPort,
    private readonly publicXMemoryPort: IPublicXMemoryReadPort,
    private readonly chatPipeline: ILoungeChatPipelinePort,
    private readonly botImageSearchPort: IBotImageAssetSearchPort,
    private readonly requiredDisclaimerVersion: number,
    private readonly globalDailyTurnCap: number,
    private readonly geoPolicy: LoungeGeoCompliancePolicy,
    private readonly attachmentUseCase?: ILoungeAttachmentUseCase,
  ) {}

  private async findIllustrationCandidatesSafe(
    sceneQuery: string,
    excludeAssetIds: ReadonlySet<string>,
  ): Promise<ReadonlyArray<MatchedBotImageAsset>> {
    try {
      return await this.botImageSearchPort.findCandidateImages(
        sceneQuery,
        excludeAssetIds,
        MAX_ILLUSTRATION_CANDIDATES,
      );
    } catch (err) {
      if (err instanceof LoungeUpstreamUnavailableError) {
        loungeLogger.warn('Illustration lookup skipped after upstream AI unavailability', {
          upstreamStatus: err.upstreamStatus,
          reason: toSingleLineLog(err.message),
        });
        return [];
      }
      throw err;
    }
  }

  /**
   * Returns (or initializes) the caller's single continuous Private Lounge conversation session
   * after verifying regional Phase 1/2 compliance. Avoids reading Public X collections if the session already exists.
   *
   * @throws LoungeAuthError When user profile is missing (`401`) or suspended (`403`).
   * @throws LoungeForbiddenError When Phase 1 blocks EEA/UK/CH regions (`403 GEO_BLOCKED`) or Geo-IP is unavailable (`403 GEO_UNAVAILABLE`).
   */
  public async getSession(
    uid: string,
    xUserId: string,
    clientGeo?: ResolvedClientGeo,
    traceHeader?: string,
  ): Promise<LoungeSession> {
    const user = await requireRegisteredNonDeletingGeoEligibleUser(
      this.authRepository,
      uid,
      clientGeo,
      this.geoPolicy,
    );
    if (user.xUserId !== xUserId) {
      throw new LoungeAuthError(403, 'Authenticated X identity does not match registered account');
    }
    const existing = await this.sessionRepository.findSessionByUid(uid);
    if (existing) {
      return toPublicLoungeSession(existing);
    }
    if (user.status === 'SUSPENDED') {
      return {
        id: uid,
        uid,
        title: '',
        messageCount: 0,
        currentEmotion: 'NEUTRAL',
        publicXMemorySyncedAt: '',
        lastMessagePreview: '',
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
      };
    }
    const snapshot = await this.publicXMemoryPort.readPublicXMemorySnapshot(
      user.xUserId,
      [],
      user.timezone,
    );
    const syncedAt = snapshot?.syncedAt ?? new Date().toISOString();
    const session = await this.sessionRepository.getOrCreateSingletonSession(uid, syncedAt);
    loungeLogger.info('Initialized Private Lounge singleton session', { uid }, traceHeader);
    return toPublicLoungeSession(session);
  }

  /**
   * Lists paginated messages for the caller's single persistent Private Lounge session using
   * unified pagination bounds (`page`, `[1, 100]` `limit`, optional `cursor`) after Geo-IP checks.
   *
   * @throws LoungeAuthError When user profile is missing (`401`) or suspended (`403`).
   * @throws LoungeForbiddenError When Phase 1 blocks EEA/UK/CH regions (`403 GEO_BLOCKED`) or Geo-IP is unavailable (`403 GEO_UNAVAILABLE`).
   * @throws LoungeValidationError When pagination cursor is invalid (`400`).
   */
  public async listMessages(
    uid: string,
    query?: LoungePaginationQueryDto,
    clientGeo?: ResolvedClientGeo,
  ): Promise<LoungeMessageListResponseDto> {
    await requireRegisteredNonDeletingGeoEligibleUser(
      this.authRepository,
      uid,
      clientGeo,
      this.geoPolicy,
    );
    const safeQuery = normalizePaginationQuery(query);
    const page = await this.sessionRepository.listMessages(uid, safeQuery);
    const resolvedData = page.data.map((msg) =>
      msg.imageUrl
        ? applyResolvedMessageImageUrl(
            msg,
            resolveLoungeGalleryResponseUrl(msg.imageUrl, msg.imageAssetId),
          )
        : msg,
    );
    return {
      ...page,
      data: resolvedData,
    };
  }

  /**
   * Executes one interactive conversation turn inside the user's single persistent session.
   *
   * @throws LoungeForbiddenError When Phase 1 blocks EEA/UK/CH regions (`403 GEO_BLOCKED`) or Geo-IP is unavailable (`403 GEO_UNAVAILABLE`).
   * @throws LoungeValidationError When prompt is empty or exceeds `MAX_LOUNGE_MESSAGE_LENGTH`.
   * @throws LoungeAuthError When user account is missing/suspended.
   * @throws LoungeDisclaimerReconsentRequiredError When accepted disclaimer version is below required version (`403`).
   * @throws LoungeNotFoundError When subscription does not exist.
   * @throws LoungeQuotaExhaustedError When daily `remainingChatTurns` is 0 or less.
   */
  public async sendMessage(
    uid: string,
    xUserId: string,
    request: LoungeSendMessageRequestDto,
    clientGeo?: ResolvedClientGeo,
    traceHeader?: string,
    attachment?: LoungeUploadedAttachmentInput,
  ): Promise<LoungeSendMessageResponseDto> {
    const { content } = parseAndValidateSendMessageRequest(request, Boolean(attachment));
    let processedAttachment: ProcessedLoungeAttachment | null = null;
    if (attachment) {
      if (!this.attachmentUseCase) {
        throw new Error('Attachment upload requested without configured attachment use case');
      }
      // Validate magic bytes, dimensions, EXIF strip, and WebP conversion BEFORE reserving quota.
      processedAttachment = validateAndConvertUserAttachmentToWebp(attachment.buffer);
    }

    const todayUtc = new Date().toISOString().slice(0, 10);
    if (todayUtc !== this.dailyTurnUtcDate) {
      this.dailyTurnUtcDate = todayUtc;
      this.dailyTurnCount = 0;
    }
    if (this.dailyTurnCount >= this.globalDailyTurnCap) {
      throw new LoungeQuotaExhaustedError('Service daily turn capacity reached; please retry later');
    }
    if (this.inFlightUids.has(uid) || this.deletingCountsByUid.has(uid)) {
      throw new LoungeQuotaExhaustedError('A response is currently being generated; please wait a moment');
    }

    // Reserve global circuit-breaker slot & per-user turn lock synchronously before awaiting I/O.
    this.dailyTurnCount += 1;
    this.inFlightUids.add(uid);
    let reservationReceipt: Awaited<ReturnType<ILoungeAccountRepository['reserveTurnForSession']>> | null = null;
    let storedAttachmentMeta: { readonly id: string; readonly gcsPath: string } | null = null;
    let turnCommitted = false;

    try {
      const user = await requireActiveGeoEligibleUser(
        this.authRepository,
        uid,
        clientGeo,
        this.geoPolicy,
      );
      if (user.xUserId !== xUserId) {
        throw new LoungeAuthError(403, 'Authenticated X identity does not match registered account');
      }

      if (user.disclaimerConsent.disclaimerVersion < this.requiredDisclaimerVersion) {
        throw new LoungeDisclaimerReconsentRequiredError(
          this.requiredDisclaimerVersion,
          user.disclaimerConsent.disclaimerVersion,
        );
      }

      const turnReferenceId = `turn_${Date.now()}_${uid.slice(0, 8)}`;
      reservationReceipt = await this.accountRepository.reserveTurnForSession(uid, turnReferenceId);

      const activeSub = reservationReceipt.subscription;
      const isPaidSearchEligible =
        (activeSub.tier === 'STANDARD' &&
          (activeSub.status === 'ACTIVE' || activeSub.status === 'CANCELING')) ||
        reservationReceipt.source === 'LOT' ||
        activeSub.purchasedRemainingTurns > 0;
      const maxSearchPerDay = isPaidSearchEligible
        ? LOUNGE_DAILY_SEARCH_LIMITS.PAID_OR_STANDARD
        : LOUNGE_DAILY_SEARCH_LIMITS.FREE;
      const allowWebSearch = reservationReceipt.todaysSearchCount < maxSearchPerDay;

      const preallocatedUserMessageId = processedAttachment
        ? `msg_${Date.now()}_u_${randomUUID().slice(0, 8)}`
        : undefined;
      const preallocatedAttachmentId = processedAttachment ? randomUUID() : undefined;
      const nowIso = new Date().toISOString();

      const [
        queryEmbedding,
        recentMessagesRaw,
        existingSession,
        storedAttachment,
        subscriptionDoc,
        activeCreditLots,
      ] = await Promise.all([
        content.trim().length > 0
          ? this.embeddingPort.embedQuery(content)
          : Promise.resolve<number[]>([]),
        this.sessionRepository.listRecentMessages(uid, 20),
        this.sessionRepository.findSessionByUid(uid),
        processedAttachment &&
        preallocatedUserMessageId &&
        preallocatedAttachmentId &&
        this.attachmentUseCase
          ? this.attachmentUseCase.storeProcessedAttachment({
              uid,
              sessionId: uid,
              messageId: preallocatedUserMessageId,
              attachmentId: preallocatedAttachmentId,
              processed: processedAttachment,
              nowIso,
            })
          : Promise.resolve(null),
        this.accountRepository.getSubscriptionDocByUid(uid),
        this.accountRepository.listActiveCreditLotsByUid(uid),
      ]);
      if (storedAttachment) {
        storedAttachmentMeta = {
          id: storedAttachment.id,
          gcsPath: storedAttachment.gcsPath,
        };
      }
      const recentMessages = sliceRecentMessagesByCharBudget(
        recentMessagesRaw,
        MAX_LOUNGE_HISTORY_WINDOW_CHARS,
      );

      const [privateRagMemories, publicXMemory] = await Promise.all([
        queryEmbedding.length > 0
          ? this.sessionRepository.searchPrivateRagMemoriesByVector(uid, queryEmbedding, 4)
          : Promise.resolve([]),
        this.publicXMemoryPort.readPublicXMemorySnapshot(
          user.xUserId,
          queryEmbedding,
          user.timezone,
        ),
      ]);

      const session =
        existingSession ??
        (await this.sessionRepository.getOrCreateSingletonSession(
          uid,
          publicXMemory?.syncedAt ?? new Date().toISOString(),
        ));

      let lastReplyAt: string | undefined;
      for (let i = recentMessages.length - 1; i >= 0; i -= 1) {
        if (recentMessages[i].role === 'ASSISTANT') {
          lastReplyAt = recentMessages[i].createdAt;
          break;
        }
      }
      if (!lastReplyAt && session.messageCount > 0) {
        lastReplyAt = session.updatedAt;
      }

      const privateMemory: LoungePrivateMemorySnapshot = {
        coreProfile: user.coreProfile ?? {},
        recentRawMessages: recentMessages,
        vectorMemories: privateRagMemories,
        lastDreamedAt: user.lastDreamedAt,
        ...(lastReplyAt ? { lastReplyAt } : {}),
      };

      const recentAssetIds = new Set(
        recentMessages
          .map((m) => m.imageAssetId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0),
      );

      const safeTimezone = normalizeIanaTimezoneOrDefault(user.timezone, DEFAULT_LOUNGE_TIMEZONE);
      const projectedQuota = subscriptionDoc
        ? projectEffectiveLoungeQuota(subscriptionDoc, activeCreditLots)
        : activeSub;
      const helpUserSnapshot: LoungeHelpUserSnapshot = {
        userTimezone: safeTimezone,
        nextDailyResetAtLocal: formatZonedDateTime(
          activeSub.nextDailyResetAt,
          safeTimezone,
          user.language === 'ja' ? 'ja' : 'en',
        ),
        tier: projectedQuota.tier,
        status: projectedQuota.status,
        dailyTurnQuota: projectedQuota.dailyTurnQuota,
        dailyRemainingTurns: projectedQuota.dailyRemainingTurns,
        purchasedRemainingTurns: projectedQuota.purchasedRemainingTurns,
      };

      const pipelineResult = await this.chatPipeline.generateReply({
        uid,
        session: toPublicLoungeSession(session),
        userPrompt: content,
        ...(processedAttachment
          ? {
              attachedImage: {
                base64: processedAttachment.webpBuffer.toString('base64'),
                mimeType: 'image/webp' as const,
              },
            }
          : {}),
        userDisplayName: user.displayName,
        userXHandle: user.xHandle,
        queryEmbedding,
        privateMemory,
        publicXMemory,
        responseLanguage: user.language,
        userTimezone: safeTimezone,
        safetyState: session.safetyState?.safetyState ?? 'NONE',
        allowWebSearch,
        lookupLoungeHelpEnabled: true,
        helpUserSnapshot,
        findIllustrationCandidates: (sceneQuery) =>
          this.findIllustrationCandidatesSafe(sceneQuery, recentAssetIds),
      });

      const totalTokenUsage: LoungeTokenUsage = {
        promptTokens: pipelineResult.tokenUsage.promptTokens,
        candidatesTokens: pipelineResult.tokenUsage.candidatesTokens,
        totalTokens: pipelineResult.tokenUsage.totalTokens,
      };

      const assistantEmotion = pipelineResult.emotion;
      const matchedImage = pipelineResult.matchedIllustration;

      const persisted = await this.sessionRepository.appendMessagePair({
        uid,
        sessionId: session.id,
        ...(preallocatedUserMessageId ? { userMessageId: preallocatedUserMessageId } : {}),
        userContent: content,
        userEmotion: 'NEUTRAL',
        ...(storedAttachment
          ? {
              userAttachmentId: storedAttachment.id,
              userAttachmentMimeType: storedAttachment.mimeType,
            }
          : {}),
        ...(pipelineResult.imageSummary
          ? { userAttachmentSummary: pipelineResult.imageSummary }
          : {}),
        assistantContent: pipelineResult.replyText,
        assistantThought: pipelineResult.thought,
        assistantEmotion,
        assistantTokenUsage: totalTokenUsage,
        safetySignal: pipelineResult.safetySignal,
        imageAssetId: matchedImage?.assetId,
        imageUrl: matchedImage?.imageUrl,
        publicXMemorySyncedAt: publicXMemory?.syncedAt,
      });

      // Turn is permanently committed in Firestore; post-commit enrichments run in parallel and never fail the request.
      turnCommitted = true;
      reservationReceipt = null;

      // Emit strictly anonymous safety telemetry (zero UID, xUserId, sessionId, messageId, traceHeader, or text).
      if (pipelineResult.safetySignal === 'SOFT' || pipelineResult.safetySignal === 'CRISIS') {
        loungeLogger.info('Lounge safety signal detected', {
          event: 'safety_signal',
          signal: pipelineResult.safetySignal,
        });
      }
      if (persisted.safetyTransition.transitioned) {
        loungeLogger.info('Lounge safety state transitioned', {
          event: 'safety_state_transition',
          from: persisted.safetyTransition.previousState,
          to: persisted.safetyTransition.nextState.safetyState,
        });
      }
      let supportResource: LoungeSupportResourceDirective | undefined;
      if (persisted.safetyTransition.showSupportCard) {
        const regionHint = resolveLoungeSupportRegionHint(clientGeo, user.language);
        supportResource = {
          show: true,
          tier: 'crisis',
          regionHint,
        };
        loungeLogger.info('Lounge crisis support card shown', {
          event: 'support_card_shown',
          regionHint,
        });
      }

      const persistedImageAssetId = persisted.assistantMessage.imageAssetId;
      const persistedImageUrl = persisted.assistantMessage.imageUrl;
      const summaryAttachmentPart = pipelineResult.imageSummary
        ? `[Attachment: ${pipelineResult.imageSummary}]`
        : '';
      const ragUserText = [content, summaryAttachmentPart].filter(Boolean).join(' ');
      const turnSummary = `User: ${ragUserText.slice(0, 380)}\nAssistant: ${pipelineResult.replyText.slice(0, 300)}`;
      const turnTimestamp = persisted.assistantMessage.createdAt;

      const [galleryUnlockOutcome, refreshedSub] = await Promise.all([
        persistedImageAssetId && persistedImageUrl
          ? this.galleryRepository
              .unlockGalleryItem(uid, persistedImageAssetId, persistedImageUrl, session.id)
              .then(async (result) => {
                if (!result || !result.isNewlyUnlocked) {
                  return undefined;
                }
                const unlockedCount = await this.galleryRepository
                  .countUnlockedGalleryItems(uid)
                  .catch((countErr) => {
                    loungeLogger.warn(
                      'Gallery unlocked count read failed cleanly after first-time unlock',
                      {
                        uid,
                        assetId: persistedImageAssetId,
                        reason: toSingleLineLog(
                          countErr instanceof Error ? countErr.message : String(countErr),
                        ),
                      },
                      traceHeader,
                    );
                    return undefined;
                  });
                return { item: result.item, unlockedCount };
              })
              .catch((galleryErr) => {
                loungeLogger.warn(
                  'Gallery unlock failed cleanly after reply commit',
                  {
                    uid,
                    assetId: persistedImageAssetId,
                    reason: toSingleLineLog(
                      galleryErr instanceof Error ? galleryErr.message : String(galleryErr),
                    ),
                  },
                  traceHeader,
                );
                return undefined;
              })
          : Promise.resolve(undefined),
        pipelineResult.usedWebSearch
          ? this.accountRepository
              .incrementDailySearchCount(uid)
              .catch((searchErr) => {
                loungeLogger.warn(
                  'Daily search count increment failed cleanly after reply commit',
                  {
                    uid,
                    reason: toSingleLineLog(
                      searchErr instanceof Error ? searchErr.message : String(searchErr),
                    ),
                  },
                  traceHeader,
                );
                return null;
              })
          : Promise.resolve(null),
        (async () => {
          const computedTurnEmbedding = await this.embeddingPort
            .embedQuery(turnSummary)
            .catch(() => []);
          const turnEmbedding =
            computedTurnEmbedding.length > 0 ? computedTurnEmbedding : queryEmbedding;
          await this.sessionRepository
            .indexPrivateTurnMemory({
              uid,
              sessionId: session.id,
              sourceMessageId: persisted.userMessage.id,
              category: 'EPISODE',
              summary: turnSummary,
              embedding: turnEmbedding,
              episodicEntries: createTurnPair(
                ragUserText,
                pipelineResult.replyText,
                pipelineResult.thought,
                turnTimestamp,
              ),
            })
            .catch((indexErr) => {
              loungeLogger.warn(
                'Private RAG turn indexing failed after reply commit',
                {
                  uid,
                  reason: toSingleLineLog(
                    indexErr instanceof Error ? indexErr.message : String(indexErr),
                  ),
                },
                traceHeader,
              );
            });
        })(),
      ]);

      const latestSubscription = refreshedSub ?? activeSub;
      const resolvedReplyImageUrl = resolveLoungeGalleryResponseUrl(
        persistedImageUrl,
        persistedImageAssetId,
      );
      const responseAssistantMessage = persistedImageUrl
        ? applyResolvedMessageImageUrl(persisted.assistantMessage, resolvedReplyImageUrl)
        : persisted.assistantMessage;
      const responseUnlockedGalleryItem =
        galleryUnlockOutcome && resolvedReplyImageUrl
          ? { ...galleryUnlockOutcome.item, imageUrl: resolvedReplyImageUrl }
          : undefined;
      if (galleryUnlockOutcome && !resolvedReplyImageUrl) {
        loungeLogger.warn(
          'First-time gallery unlock committed without a resolvable response image URL',
          {
            uid,
            assetId: toSingleLineLog(galleryUnlockOutcome.item.assetId),
          },
          traceHeader,
        );
      }
      const responseGalleryUnlockedCount =
        responseUnlockedGalleryItem !== undefined ? galleryUnlockOutcome?.unlockedCount : undefined;

      return {
        session: persisted.session,
        userMessage: persisted.userMessage,
        assistantMessage: responseAssistantMessage,
        remainingChatTurns: latestSubscription.remainingChatTurns,
        subscription: latestSubscription,
        ...(responseUnlockedGalleryItem ? { unlockedGalleryItem: responseUnlockedGalleryItem } : {}),
        ...(responseGalleryUnlockedCount !== undefined
          ? { galleryUnlockedCount: responseGalleryUnlockedCount }
          : {}),
        ...(supportResource ? { supportResource } : {}),
      };
    } catch (err) {
      if (!turnCommitted) {
        this.dailyTurnCount = Math.max(0, this.dailyTurnCount - 1);
      }
      if (!turnCommitted && storedAttachmentMeta && this.attachmentUseCase) {
        await this.attachmentUseCase.rollbackAttachment(
          uid,
          storedAttachmentMeta.id,
          storedAttachmentMeta.gcsPath,
        );
      }
      if (reservationReceipt) {
        await this.accountRepository
          .compensateTurnForSession(reservationReceipt)
          .catch((compErr) => {
            loungeLogger.error(
              'Failed to compensate reserved chat turn after pipeline failure',
              compErr instanceof Error ? compErr : new Error(String(compErr)),
              { uid },
              traceHeader,
            );
          });
      }
      throw err;
    } finally {
      this.inFlightUids.delete(uid);
    }
  }

  /**
   * Executes fail-closed deletion of a single user-sent message:
   * validates active account status (without Geo-IP or disclaimer re-consent blocks),
   * deletes private GCS attachment objects prior to Firestore mutation, then atomically
   * overwrites the message with a content-free tombstone and scrubs RAG/episodic records.
   * Never refunds consumed turns or revokes unlocked gallery items.
   */
  public async deleteMessage(
    uid: string,
    messageId: string,
    traceHeader?: string,
  ): Promise<LoungeMessage> {
    await requireActiveLoungeUser(this.authRepository, uid);

    const trimmedId = messageId.trim();
    if (!LOUNGE_MESSAGE_ID_PATTERN.test(trimmedId)) {
      throw new LoungeNotFoundError('Message not found', {
        code: LOUNGE_ERROR_CODE_MESSAGE_NOT_FOUND,
      });
    }

    if (this.inFlightUids.has(uid)) {
      throw new LoungeConflictError(
        'A response is currently being generated; please wait a moment',
        { code: LOUNGE_ERROR_CODE_TURN_IN_PROGRESS },
      );
    }

    // Reserve per-user deletion guard synchronously across pre-read, GCS deletion, and commit
    // so concurrent sendMessage calls cannot read or race against a message mid-deletion.
    this.deletingCountsByUid.set(uid, (this.deletingCountsByUid.get(uid) ?? 0) + 1);
    try {
      const preRead = await this.sessionRepository.getMessageForDelete(uid, trimmedId);
      if (!preRead) {
        throw new LoungeNotFoundError('Message not found', {
          code: LOUNGE_ERROR_CODE_MESSAGE_NOT_FOUND,
        });
      }
      if (preRead.message.role !== 'USER') {
        throw new LoungeForbiddenError('Only user messages can be deleted', {
          code: LOUNGE_ERROR_CODE_MESSAGE_DELETE_FORBIDDEN,
        });
      }
      if (preRead.message.deletedAt !== undefined) {
        return toPublicLoungeMessage(preRead.message);
      }

      const hadAttachment = Boolean(preRead.message.attachmentId);
      if (preRead.message.attachmentId) {
        if (!this.attachmentUseCase) {
          throw new Error('Attachment deletion requested without configured attachment use case');
        }
        // Fail-closed ordering: delete GCS WebP object FIRST before any Firestore mutation.
        await this.attachmentUseCase.deleteAttachmentObject(uid, preRead.message.attachmentId);
      }

      const tombstone = await this.sessionRepository.commitMessageDeletion({
        uid,
        messageId: trimmedId,
        nowIso: new Date().toISOString(),
        attachmentId: preRead.message.attachmentId,
        ragMemoryIds: preRead.ragMemoryIds,
      });

      loungeLogger.info(
        'Deleted Private Lounge user message',
        { uid, messageId: trimmedId, hadAttachment },
        traceHeader,
      );
      return tombstone;
    } finally {
      const remaining = (this.deletingCountsByUid.get(uid) ?? 1) - 1;
      if (remaining <= 0) {
        this.deletingCountsByUid.delete(uid);
      } else {
        this.deletingCountsByUid.set(uid, remaining);
      }
    }
  }
}
