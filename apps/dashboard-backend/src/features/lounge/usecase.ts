import crypto from 'node:crypto';
import {
  LOUNGE_ANNOUNCEMENT_CONTENT_MAX_LENGTH,
  LOUNGE_ANNOUNCEMENT_SEVERITIES,
  LOUNGE_ANNOUNCEMENT_TITLE_MAX_LENGTH,
  LOUNGE_SUPPORTED_LANGUAGES,
  LOUNGE_SUSPENSION_REASON_MAX_LENGTH,
  projectEffectiveLoungeQuota,
  toPublicLoungeCreditLot,
  type LoungeAdminAnnouncementItemDto,
  type LoungeAdminAnnouncementListResponseDto,
  type LoungeAdminSuspendRequestDto,
  type LoungeAdminUnsuspendRequestDto,
  type LoungeAdminUserDetailDto,
  type LoungeAdminUserListResponseDto,
  type LoungeAdminUserStatusFilter,
  type LoungeAdminUserSummaryDto,
  type LoungeAdminUserTierFilter,
  type LoungeAnnouncementContentLocale,
  type LoungeAnnouncementDoc,
  type LoungeAnnouncementSeverity,
  type LoungeCreditLotDoc,
  type LoungeSubscriptionDoc,
  type LoungeSuspensionCategory,
  type LoungeSuspensionSubscriptionAction,
  type LoungeUserDoc,
} from '@rebecca/types';
import {
  suspendLoungeUserViaService,
  unsuspendLoungeUserViaService,
} from '../../core/loungeServiceClient';
import type { LoungeAdminRepository } from './repository';

/** Typed HTTP status error emitted by `LoungeAdminUseCase` and handled by `handleControllerError`. */
export class LoungeAdminHttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'LoungeAdminHttpError';
  }
}

const ANNOUNCEMENT_CONTENT_LOCALES: readonly LoungeAnnouncementContentLocale[] = [
  ...LOUNGE_SUPPORTED_LANGUAGES,
  'bilingual',
];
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
    title: doc.title,
    content: doc.content,
    severity: doc.severity,
    contentLocale: doc.contentLocale,
    isPublished: doc.isPublished,
    publishedAt: doc.publishedAt,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    ...(doc.createdBy !== undefined ? { createdBy: doc.createdBy } : {}),
  };
}

function mapUserSummary(
  user: LoungeUserDoc,
  sub: LoungeSubscriptionDoc | undefined,
  activeLots: readonly LoungeCreditLotDoc[],
  unlockedGalleryCount: number,
  now: Date,
): LoungeAdminUserSummaryDto {
  const projected = sub
    ? projectEffectiveLoungeQuota(sub, activeLots, now)
    : {
        tier: 'FREE' as const,
        status: 'NONE' as const,
        cancelAtPeriodEnd: false,
        dailyTurnQuota: 3,
        dailyRemainingTurns: 0,
        purchasedRemainingTurns: 0,
        remainingChatTurns: 0,
        earliestLotExpiresAt: null,
      };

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
    currentPeriodEnd: sub?.currentPeriodEnd ?? user.createdAt,
    dailyRemainingTurns: projected.dailyRemainingTurns,
    dailyTurnQuota: projected.dailyTurnQuota,
    purchasedRemainingTurns: projected.purchasedRemainingTurns,
    remainingChatTurns: projected.remainingChatTurns,
    earliestLotExpiresAt: projected.earliestLotExpiresAt,
    trialTicketUsed: sub?.trialTicketUsed ?? false,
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
  constructor(private readonly repository: LoungeAdminRepository) {}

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
    const [subsByUid, lotsByUid] = await Promise.all([
      this.repository.getSubscriptionsByUids(uids),
      this.repository.getActiveCreditLotsByUids(uids),
    ]);

    const summaries = raw.users.map((user) =>
      mapUserSummary(
        user,
        subsByUid.get(user.uid),
        lotsByUid.get(user.uid) ?? [],
        user.unlockedGalleryCount ?? 0,
        now,
      ),
    );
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
      user.unlockedGalleryCount !== undefined
        ? Promise.resolve(user.unlockedGalleryCount)
        : this.repository.countUnlockedGalleryByUid(uid),
    ]);
    const sub = subsByUid.get(uid);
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

  /** Validates and creates a new Private Lounge announcement. */
  public async createAnnouncement(
    adminUid: string,
    raw: Record<string, unknown>,
  ): Promise<LoungeAdminAnnouncementItemDto> {
    const title = this.parseTitle(raw['title']);
    const content = this.parseContent(raw['content']);
    const severity = this.parseSeverity(raw['severity']);
    const contentLocale = this.parseContentLocale(raw['contentLocale']);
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
      title,
      content,
      severity,
      contentLocale,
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
      title?: string;
      content?: string;
      severity?: LoungeAnnouncementSeverity;
      contentLocale?: LoungeAnnouncementContentLocale;
      isPublished?: boolean;
      updatedAt: string;
    } = { updatedAt: new Date().toISOString() };

    if (raw['title'] !== undefined) {
      patch.title = this.parseTitle(raw['title']);
    }
    if (raw['content'] !== undefined) {
      patch.content = this.parseContent(raw['content']);
    }
    if (raw['severity'] !== undefined) {
      patch.severity = this.parseSeverity(raw['severity']);
    }
    if (raw['contentLocale'] !== undefined) {
      patch.contentLocale = this.parseContentLocale(raw['contentLocale']);
    }
    if (raw['isPublished'] !== undefined) {
      if (typeof raw['isPublished'] !== 'boolean') {
        throw new LoungeAdminHttpError(400, 'Field "isPublished" must be a boolean');
      }
      patch.isPublished = raw['isPublished'];
    }

    const updated = await this.repository.updateAnnouncement(id, patch);
    if (!updated) {
      throw new LoungeAdminHttpError(404, `Announcement "${id}" not found`);
    }
    return mapAdminAnnouncement(updated);
  }

  /** Deletes an announcement and its orphaned read receipts. */
  public async deleteAnnouncement(id: string): Promise<void> {
    const deleted = await this.repository.deleteAnnouncement(id);
    if (!deleted) {
      throw new LoungeAdminHttpError(404, `Announcement "${id}" not found`);
    }
  }

  private parseTitle(raw: unknown): string {
    if (typeof raw !== 'string') {
      throw new LoungeAdminHttpError(400, 'Field "title" must be a string');
    }
    const cleaned = stripControlChars(raw);
    if (cleaned.length < 1 || cleaned.length > LOUNGE_ANNOUNCEMENT_TITLE_MAX_LENGTH) {
      throw new LoungeAdminHttpError(
        400,
        `Field "title" must be between 1 and ${LOUNGE_ANNOUNCEMENT_TITLE_MAX_LENGTH} characters`,
      );
    }
    return cleaned;
  }

  private parseContent(raw: unknown): string {
    if (typeof raw !== 'string') {
      throw new LoungeAdminHttpError(400, 'Field "content" must be a string');
    }
    const cleaned = stripMarkdownControlChars(raw);
    if (cleaned.length < 1 || cleaned.length > LOUNGE_ANNOUNCEMENT_CONTENT_MAX_LENGTH) {
      throw new LoungeAdminHttpError(
        400,
        `Field "content" must be between 1 and ${LOUNGE_ANNOUNCEMENT_CONTENT_MAX_LENGTH} characters`,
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

  private parseContentLocale(raw: unknown): LoungeAnnouncementContentLocale {
    const matched = ANNOUNCEMENT_CONTENT_LOCALES.find((loc) => loc === raw);
    if (!matched) {
      throw new LoungeAdminHttpError(
        400,
        `Field "contentLocale" must be one of: ${ANNOUNCEMENT_CONTENT_LOCALES.join(', ')}`,
      );
    }
    return matched;
  }
}
