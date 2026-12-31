import crypto from 'node:crypto';
import {
  DEFAULT_LOUNGE_ANNOUNCEMENT_TARGET_AUDIENCE,
  LOUNGE_ANNOUNCEMENT_CONTENT_MAX_LENGTH,
  LOUNGE_ANNOUNCEMENT_SEVERITIES,
  LOUNGE_ANNOUNCEMENT_SOURCE_LOCALES,
  LOUNGE_ANNOUNCEMENT_TARGET_AUDIENCES,
  LOUNGE_ANNOUNCEMENT_TITLE_MAX_LENGTH,
  LOUNGE_DAILY_SIGNUP_CAP_MAX,
  LOUNGE_SUPPORTED_LANGUAGES,
  LOUNGE_SUSPENSION_REASON_MAX_LENGTH,
  projectEffectiveLoungeQuota,
  toPublicLoungeCreditLot,
  type LoungeAdminAnnouncementItemDto,
  type LoungeAdminAnnouncementListResponseDto,
  type LoungeAdminSignupCapSettingsDto,
  type LoungeAdminSuspendRequestDto,
  type LoungeAdminUnsuspendRequestDto,
  type LoungeAdminUserDetailDto,
  type LoungeAdminUserListResponseDto,
  type LoungeAdminUserStatusFilter,
  type LoungeAdminUserSummaryDto,
  type LoungeAdminUserTierFilter,
  type LoungeAnnouncementDoc,
  type LoungeAnnouncementSeverity,
  type LoungeAnnouncementSourceLocale,
  type LoungeAnnouncementTargetAudience,
  type LoungeAnnouncementTranslations,
  type LoungeCreditLotDoc,
  type LoungeLanguage,
  type LoungeSubscriptionDoc,
  type LoungeSuspensionCategory,
  type LoungeSuspensionSubscriptionAction,
  type LoungeTranslateAnnouncementResponseDto,
  type LoungeUserDoc,
} from '@rebecca/types';
import {
  suspendLoungeUserViaService,
  unsuspendLoungeUserViaService,
} from '../../core/loungeServiceClient';
import { logger } from '../../utils/logger';
import {
  AnnouncementTranslationError,
  GeminiLoungeAnnouncementTranslator,
  type LoungeAnnouncementTranslator,
} from './announcementTranslator';
import { AnnouncementInvariantError, type LoungeAdminRepository } from './repository';

/** Typed HTTP status error emitted by `LoungeAdminUseCase` and handled by `handleControllerError`. */
export class LoungeAdminHttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'LoungeAdminHttpError';
  }
}

const SUPPORTED_LANGUAGE_SET: ReadonlySet<string> = new Set(LOUNGE_SUPPORTED_LANGUAGES);
const SUSPENSION_CATEGORIES: readonly LoungeSuspensionCategory[] = [
  'TOS_VIOLATION',
  'DISPUTE_HOLD',
  'COMPLIANCE_INVESTIGATION',
];
const SUBSCRIPTION_ACTIONS: readonly LoungeSuspensionSubscriptionAction[] = [
  'cancel_at_period_end',
  'cancel_immediately',
];

function stripControlChars(input: string): string {
  // eslint-disable-next-line no-control-regex
  return input.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}

function stripMarkdownControlChars(input: string): string {
  // Preserve newlines/tabs inside Markdown while removing other ASCII control characters.
  // eslint-disable-next-line no-control-regex
  return input.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
}

function mapAdminAnnouncement(doc: LoungeAnnouncementDoc): LoungeAdminAnnouncementItemDto {
  return {
    id: doc.id,
    sourceLocale: doc.sourceLocale,
    translations: doc.translations,
    severity: doc.severity,
    targetAudience: doc.targetAudience,
    isPublished: doc.isPublished,
    publishedAt: doc.publishedAt,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    ...(doc.createdBy !== undefined ? { createdBy: doc.createdBy } : {}),
  };
}

function mapUserSummary(
  user: LoungeUserDoc,
  sub: LoungeSubscriptionDoc,
  activeLots: readonly LoungeCreditLotDoc[],
  unlockedGalleryCount: number,
  now: Date,
): LoungeAdminUserSummaryDto {
  const projected = projectEffectiveLoungeQuota(sub, activeLots, now);

  return {
    uid: user.uid,
    xHandle: user.xHandle,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
    status: user.status,
    ...(user.suspensionCategory !== undefined
      ? { suspensionCategory: user.suspensionCategory }
      : {}),
    ...(user.suspensionSource !== undefined ? { suspensionSource: user.suspensionSource } : {}),
    tier: projected.tier,
    subscriptionStatus: projected.status,
    cancelAtPeriodEnd: projected.cancelAtPeriodEnd,
    currentPeriodEnd: projected.status === 'NONE' ? null : sub.currentPeriodEnd,
    dailyRemainingTurns: projected.dailyRemainingTurns,
    dailyTurnQuota: projected.dailyTurnQuota,
    purchasedRemainingTurns: projected.purchasedRemainingTurns,
    remainingChatTurns: projected.remainingChatTurns,
    earliestLotExpiresAt: projected.earliestLotExpiresAt,
    trialTicketUsed: sub.trialTicketUsed,
    unlockedGalleryCount,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
  };
}

/**
 * Use case coordinating privacy-minimized Private Lounge account inspection,
 * OIDC-delegated fail-closed suspension actions, and announcement management.
 */
export class LoungeAdminUseCase {
  constructor(
    private readonly repository: LoungeAdminRepository,
    private readonly translator: LoungeAnnouncementTranslator = new GeminiLoungeAnnouncementTranslator(),
  ) {}

  /**
   * Reads the persistent global daily sign-up cap override and today's UTC sign-up counter.
   */
  public async getSignupCapSettings(): Promise<LoungeAdminSignupCapSettingsDto> {
    const dateUtc = new Date().toISOString().slice(0, 10);
    const { settings, todaySignupCount } = await this.repository.getSignupCapSettings(dateUtc);
    return {
      overrideCap: settings ? settings.globalDailySignupCap : null,
      todaySignupCount,
      dateUtc,
      updatedAt: settings ? settings.updatedAt : null,
      updatedBy: settings ? settings.updatedBy : null,
    };
  }

  /**
   * Validates and persists the global daily new sign-up cap override in Firestore.
   * Accepts `null` (reset to env default) or a safe integer in `[0, LOUNGE_DAILY_SIGNUP_CAP_MAX]`.
   *
   * @throws LoungeAdminHttpError with HTTP `400` if `globalDailySignupCap` is missing or invalid.
   */
  public async updateSignupCapSettings(
    adminUid: string,
    rawBody: Record<string, unknown>,
  ): Promise<LoungeAdminSignupCapSettingsDto> {
    if (!Object.prototype.hasOwnProperty.call(rawBody, 'globalDailySignupCap')) {
      throw new LoungeAdminHttpError(400, 'Field "globalDailySignupCap" is required');
    }
    const rawCap = rawBody['globalDailySignupCap'];
    if (
      rawCap !== null &&
      (typeof rawCap !== 'number' ||
        !Number.isSafeInteger(rawCap) ||
        rawCap < 0 ||
        rawCap > LOUNGE_DAILY_SIGNUP_CAP_MAX)
    ) {
      throw new LoungeAdminHttpError(
        400,
        `Field "globalDailySignupCap" must be null or an integer between 0 and ${LOUNGE_DAILY_SIGNUP_CAP_MAX}`,
      );
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const dateUtc = nowIso.slice(0, 10);
    const saved = await this.repository.updateSignupCapSettings(rawCap, adminUid, nowIso);
    logger.info('[LoungeAdminUseCase] Updated global daily sign-up cap override', {
      adminUid,
      globalDailySignupCap: rawCap,
    });
    const { todaySignupCount } = await this.repository.getSignupCapSettings(dateUtc);
    return {
      overrideCap: saved.globalDailySignupCap,
      todaySignupCount,
      dateUtc,
      updatedAt: saved.updatedAt,
      updatedBy: saved.updatedBy,
    };
  }

  /** Lists paginated Private Lounge account summaries with 1-RPC subscription join. */
  public async listUsers(params: {
    readonly page: number;
    readonly limit: number;
    readonly status: LoungeAdminUserStatusFilter;
    readonly tier: LoungeAdminUserTierFilter;
    readonly search?: string;
  }): Promise<LoungeAdminUserListResponseDto> {
    const now = new Date();
    const raw = await this.repository.listUsers(params);
    const uids = raw.users.map((u) => u.uid);
    const [subsByUid, lotsByUid, galleryCountsByUid] = await Promise.all([
      this.repository.getSubscriptionsByUids(uids),
      this.repository.getActiveCreditLotsByUids(uids),
      this.repository.getUnlockedGalleryCountsByUids(uids),
    ]);

    const summaries = raw.users.map((user) => {
      const sub = subsByUid.get(user.uid);
      if (!sub) {
        throw new Error(`Missing lounge_subscriptions invariant for user "${user.uid}"`);
      }
      const galleryCount = galleryCountsByUid.get(user.uid);
      if (galleryCount === undefined) {
        throw new Error(`Missing live gallery count invariant for user "${user.uid}"`);
      }
      return mapUserSummary(
        user,
        sub,
        lotsByUid.get(user.uid) ?? [],
        galleryCount,
        now,
      );
    });
    const totalPages = Math.max(1, Math.ceil(raw.totalItems / params.limit));
    const currentPage = Math.min(params.page, totalPages);
    const hasMore = currentPage < totalPages;

    return {
      data: summaries,
      meta: {
        totalItems: raw.totalItems,
        totalPages,
        currentPage,
        limit: params.limit,
        nextCursor: null,
        hasMore,
      },
      ...(raw.searchTruncated ? { searchTruncated: true } : {}),
    };
  }

  /** Returns detailed privacy-minimized account view for the Admin Right Drawer. */
  public async getUserDetail(uid: string): Promise<LoungeAdminUserDetailDto> {
    const user = await this.repository.findUserByUid(uid);
    if (!user) {
      throw new LoungeAdminHttpError(404, `Private Lounge user "${uid}" not found`);
    }
    const now = new Date();
    const [subsByUid, allLots, unlockedGalleryCount] = await Promise.all([
      this.repository.getSubscriptionsByUids([uid]),
      this.repository.listCreditLotsByUid(uid),
      this.repository.countUnlockedGalleryByUid(uid),
    ]);
    const sub = subsByUid.get(uid);
    if (!sub) {
      throw new Error(`Missing lounge_subscriptions invariant for user "${uid}"`);
    }
    const activeLotDocs = allLots.filter(
      (lot) =>
        lot.status === 'ACTIVE' &&
        lot.remainingTurns > 0 &&
        Date.parse(lot.expiresAt) > now.getTime(),
    );
    const activeIds = new Set(activeLotDocs.map((l) => l.id));
    const historicalLotDocs = allLots
      .filter((lot) => !activeIds.has(lot.id))
      .sort((a, b) => Date.parse(b.purchasedAt) - Date.parse(a.purchasedAt));

    const summary = mapUserSummary(user, sub, activeLotDocs, unlockedGalleryCount, now);
    return {
      ...summary,
      activeLots: activeLotDocs
        .sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt))
        .map(toPublicLoungeCreditLot),
      historicalLots: historicalLotDocs.map(toPublicLoungeCreditLot),
      ...(user.suspendedAt !== undefined ? { suspendedAt: user.suspendedAt } : {}),
      ...(user.suspendedBy !== undefined ? { suspendedBy: user.suspendedBy } : {}),
      ...(user.suspensionReason !== undefined ? { suspensionReason: user.suspensionReason } : {}),
      ...(user.deletionHoldUntil !== undefined
        ? { deletionHoldUntil: user.deletionHoldUntil }
        : {}),
    };
  }

  /** Validates and delegates fail-closed account suspension to `lounge-backend` via OIDC. */
  public async suspendUser(
    uid: string,
    adminUid: string,
    body: LoungeAdminSuspendRequestDto,
  ): Promise<LoungeAdminUserDetailDto> {
    const suspensionCategory = SUSPENSION_CATEGORIES.find((c) => c === body.suspensionCategory);
    if (!suspensionCategory) {
      throw new LoungeAdminHttpError(400, 'Invalid suspensionCategory');
    }
    const subscriptionAction = SUBSCRIPTION_ACTIONS.find((a) => a === body.subscriptionAction);
    if (!subscriptionAction) {
      throw new LoungeAdminHttpError(400, 'Invalid subscriptionAction');
    }

    let reason: string | undefined;
    if (body.reason !== undefined) {
      if (typeof body.reason !== 'string') {
        throw new LoungeAdminHttpError(400, 'Field "reason" must be a string');
      }
      const cleaned = stripControlChars(body.reason);
      if (cleaned.length > LOUNGE_SUSPENSION_REASON_MAX_LENGTH) {
        throw new LoungeAdminHttpError(
          400,
          `Field "reason" must not exceed ${LOUNGE_SUSPENSION_REASON_MAX_LENGTH} characters`,
        );
      }
      if (cleaned.length > 0) {
        reason = cleaned;
      }
    }

    const result = await suspendLoungeUserViaService(uid, {
      adminUid,
      suspensionCategory,
      subscriptionAction,
      ...(reason !== undefined ? { reason } : {}),
    });
    if (!result.ok) {
      throw new LoungeAdminHttpError(result.statusCode, result.error ?? 'Failed to suspend Lounge account');
    }
    return this.getUserDetail(uid);
  }

  /** Validates and delegates account unsuspension to `lounge-backend` via OIDC. */
  public async unsuspendUser(
    uid: string,
    adminUid: string,
    body: LoungeAdminUnsuspendRequestDto,
  ): Promise<LoungeAdminUserDetailDto> {
    if (body.confirmDisputeOverride !== undefined && typeof body.confirmDisputeOverride !== 'boolean') {
      throw new LoungeAdminHttpError(400, 'Field "confirmDisputeOverride" must be a boolean');
    }
    const result = await unsuspendLoungeUserViaService(uid, {
      adminUid,
      ...(body.confirmDisputeOverride !== undefined
        ? { confirmDisputeOverride: body.confirmDisputeOverride }
        : {}),
    });
    if (!result.ok) {
      throw new LoungeAdminHttpError(result.statusCode, result.error ?? 'Failed to unsuspend Lounge account');
    }
    return this.getUserDetail(uid);
  }

  /** Lists paginated Private Lounge announcements for administrators. */
  public async listAnnouncements(params: {
    readonly page: number;
    readonly limit: number;
  }): Promise<LoungeAdminAnnouncementListResponseDto> {
    const raw = await this.repository.listAnnouncements(params);
    const totalPages = Math.max(1, Math.ceil(raw.totalItems / params.limit));
    const currentPage = Math.min(params.page, totalPages);
    return {
      data: raw.items.map(mapAdminAnnouncement),
      meta: {
        totalItems: raw.totalItems,
        totalPages,
        currentPage,
        limit: params.limit,
        nextCursor: null,
        hasMore: currentPage < totalPages,
      },
    };
  }

  /** Validates and creates a new multi-language Private Lounge announcement. */
  public async createAnnouncement(
    adminUid: string,
    raw: Record<string, unknown>,
  ): Promise<LoungeAdminAnnouncementItemDto> {
    const sourceLocale = this.parseSourceLocale(raw['sourceLocale']);
    const translations = this.parseTranslations(raw['translations'], sourceLocale);
    const severity = this.parseSeverity(raw['severity']);
    const targetAudience =
      raw['targetAudience'] === undefined
        ? DEFAULT_LOUNGE_ANNOUNCEMENT_TARGET_AUDIENCE
        : this.parseTargetAudience(raw['targetAudience']);
    let isPublished = true;
    if (raw['isPublished'] !== undefined) {
      if (typeof raw['isPublished'] !== 'boolean') {
        throw new LoungeAdminHttpError(400, 'Field "isPublished" must be a boolean');
      }
      isPublished = raw['isPublished'];
    }

    const nowIso = new Date().toISOString();
    const doc: LoungeAnnouncementDoc = {
      id: `ann_${crypto.randomUUID()}`,
      sourceLocale,
      translations,
      severity,
      targetAudience,
      isPublished,
      publishedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
      createdBy: adminUid,
    };
    const saved = await this.repository.createAnnouncement(doc);
    return mapAdminAnnouncement(saved);
  }

  /** Validates and updates an existing announcement (preserves existing read receipts). */
  public async updateAnnouncement(
    id: string,
    raw: Record<string, unknown>,
  ): Promise<LoungeAdminAnnouncementItemDto> {
    const patch: {
      sourceLocale?: LoungeAnnouncementSourceLocale;
      translations?: LoungeAnnouncementTranslations;
      severity?: LoungeAnnouncementSeverity;
      targetAudience?: LoungeAnnouncementTargetAudience;
      isPublished?: boolean;
      updatedAt: string;
    } = { updatedAt: new Date().toISOString() };

    if (raw['sourceLocale'] !== undefined) {
      patch.sourceLocale = this.parseSourceLocale(raw['sourceLocale']);
    }
    if (raw['translations'] !== undefined) {
      patch.translations = this.parseTranslations(raw['translations'], patch.sourceLocale);
    }
    if (raw['severity'] !== undefined) {
      patch.severity = this.parseSeverity(raw['severity']);
    }
    if (raw['targetAudience'] !== undefined) {
      patch.targetAudience = this.parseTargetAudience(raw['targetAudience']);
    }
    if (raw['isPublished'] !== undefined) {
      if (typeof raw['isPublished'] !== 'boolean') {
        throw new LoungeAdminHttpError(400, 'Field "isPublished" must be a boolean');
      }
      patch.isPublished = raw['isPublished'];
    }

    try {
      const updated = await this.repository.updateAnnouncement(id, patch);
      if (!updated) {
        throw new LoungeAdminHttpError(404, `Announcement "${id}" not found`);
      }
      return mapAdminAnnouncement(updated);
    } catch (err) {
      if (err instanceof AnnouncementInvariantError) {
        throw new LoungeAdminHttpError(400, err.message, { cause: err });
      }
      throw err;
    }
  }

  /**
   * Translates a source announcement (`ja` or `en`) into requested target Lounge locales
   * using Gemini Structured Output without persisting or publishing automatically (HITL).
   */
  public async translateAnnouncement(
    raw: Record<string, unknown>,
  ): Promise<LoungeTranslateAnnouncementResponseDto> {
    const sourceLocale = this.parseSourceLocale(raw['sourceLocale']);
    const title = this.parseTitle(raw['title'], 'title');
    const content = this.parseContent(raw['content'], 'content');
    const targetLocales = this.parseTargetLocales(raw['targetLocales'], sourceLocale);

    try {
      const translations = await this.translator.translate({
        sourceLocale,
        title,
        content,
        targetLocales,
      });
      return { sourceLocale, translations };
    } catch (err) {
      if (err instanceof AnnouncementTranslationError) {
        throw new LoungeAdminHttpError(err.statusCode, err.message, { cause: err });
      }
      throw err;
    }
  }

  /** Deletes an announcement and its orphaned read receipts. */
  public async deleteAnnouncement(id: string): Promise<void> {
    const deleted = await this.repository.deleteAnnouncement(id);
    if (!deleted) {
      throw new LoungeAdminHttpError(404, `Announcement "${id}" not found`);
    }
  }

  private parseSourceLocale(raw: unknown): LoungeAnnouncementSourceLocale {
    const matched = LOUNGE_ANNOUNCEMENT_SOURCE_LOCALES.find((loc) => loc === raw);
    if (!matched) {
      throw new LoungeAdminHttpError(
        400,
        `Field "sourceLocale" must be one of: ${LOUNGE_ANNOUNCEMENT_SOURCE_LOCALES.join(', ')}`,
      );
    }
    return matched;
  }

  private parseTargetAudience(raw: unknown): LoungeAnnouncementTargetAudience {
    const matched = LOUNGE_ANNOUNCEMENT_TARGET_AUDIENCES.find((aud) => aud === raw);
    if (!matched) {
      throw new LoungeAdminHttpError(
        400,
        `Field "targetAudience" must be one of: ${LOUNGE_ANNOUNCEMENT_TARGET_AUDIENCES.join(', ')}`,
      );
    }
    return matched;
  }

  private parseTranslations(
    raw: unknown,
    requiredSourceLocale?: LoungeAnnouncementSourceLocale,
  ): LoungeAnnouncementTranslations {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new LoungeAdminHttpError(400, 'Field "translations" must be a plain object');
    }
    const result: LoungeAnnouncementTranslations = {};
    for (const [localeKey, value] of Object.entries(raw as Record<string, unknown>)) {
      if (!SUPPORTED_LANGUAGE_SET.has(localeKey)) {
        throw new LoungeAdminHttpError(
          400,
          `Unsupported locale "${localeKey}" in "translations"`,
        );
      }
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new LoungeAdminHttpError(
          400,
          `Translation entry for "${localeKey}" must be an object with title and content`,
        );
      }
      const entry = value as Record<string, unknown>;
      const title = this.parseTitle(entry['title'], `translations.${localeKey}.title`);
      const content = this.parseContent(entry['content'], `translations.${localeKey}.content`);
      result[localeKey as LoungeLanguage] = { title, content };
    }

    if (Object.keys(result).length === 0) {
      throw new LoungeAdminHttpError(400, 'Field "translations" must contain at least one locale');
    }
    if (requiredSourceLocale !== undefined && result[requiredSourceLocale] === undefined) {
      throw new LoungeAdminHttpError(
        400,
        `Translations map must include sourceLocale "${requiredSourceLocale}"`,
      );
    }
    return result;
  }

  private parseTargetLocales(
    raw: unknown,
    sourceLocale: LoungeAnnouncementSourceLocale,
  ): LoungeLanguage[] {
    if (!Array.isArray(raw) || raw.length === 0) {
      throw new LoungeAdminHttpError(
        400,
        'Field "targetLocales" must be a non-empty array of Lounge language codes',
      );
    }
    const unique = new Set<LoungeLanguage>();
    for (const item of raw) {
      if (typeof item !== 'string' || !SUPPORTED_LANGUAGE_SET.has(item)) {
        throw new LoungeAdminHttpError(
          400,
          `Unsupported target locale "${String(item)}"`,
        );
      }
      if (item === sourceLocale) {
        throw new LoungeAdminHttpError(
          400,
          `Field "targetLocales" must not include sourceLocale "${sourceLocale}"`,
        );
      }
      unique.add(item as LoungeLanguage);
    }
    return Array.from(unique);
  }

  private parseTitle(raw: unknown, fieldLabel: string): string {
    if (typeof raw !== 'string') {
      throw new LoungeAdminHttpError(400, `Field "${fieldLabel}" must be a string`);
    }
    const cleaned = stripControlChars(raw);
    if (cleaned.length < 1 || cleaned.length > LOUNGE_ANNOUNCEMENT_TITLE_MAX_LENGTH) {
      throw new LoungeAdminHttpError(
        400,
        `Field "${fieldLabel}" must be between 1 and ${LOUNGE_ANNOUNCEMENT_TITLE_MAX_LENGTH} characters`,
      );
    }
    return cleaned;
  }

  private parseContent(raw: unknown, fieldLabel: string): string {
    if (typeof raw !== 'string') {
      throw new LoungeAdminHttpError(400, `Field "${fieldLabel}" must be a string`);
    }
    const cleaned = stripMarkdownControlChars(raw);
    if (cleaned.length < 1 || cleaned.length > LOUNGE_ANNOUNCEMENT_CONTENT_MAX_LENGTH) {
      throw new LoungeAdminHttpError(
        400,
        `Field "${fieldLabel}" must be between 1 and ${LOUNGE_ANNOUNCEMENT_CONTENT_MAX_LENGTH} characters`,
      );
    }
    return cleaned;
  }

  private parseSeverity(raw: unknown): LoungeAnnouncementSeverity {
    const matched = LOUNGE_ANNOUNCEMENT_SEVERITIES.find((sev) => sev === raw);
    if (!matched) {
      throw new LoungeAdminHttpError(400, 'Field "severity" must be "INFO" or "IMPORTANT"');
    }
    return matched;
  }
}
