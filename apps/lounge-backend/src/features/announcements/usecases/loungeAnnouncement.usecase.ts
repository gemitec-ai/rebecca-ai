import {
  LOUNGE_ANNOUNCEMENT_BATCH_READ_MAX_IDS,
  type LoungeAnnouncementListResponseDto,
  type LoungeMarkAnnouncementsReadResponseDto,
  type LoungePaginationQueryDto,
  type LoungeUnreadAnnouncementsResponseDto,
} from '@rebecca/types';
import { requireRegisteredNonDeletingGeoEligibleUser } from '../../../domain/loungeAccessPolicy';
import type {
  LoungeGeoCompliancePolicy,
  ResolvedClientGeo,
} from '../../../utils/clientGeo';
import { LoungeValidationError } from '../../../utils/errors';
import type { ILoungeAuthRepository } from '../../auth/repositories/loungeAuth.repository';
import type { ILoungeAnnouncementRepository } from '../repositories/loungeAnnouncement.repository';

const ANNOUNCEMENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Use case contract serving in-app Private Lounge announcements to `ACTIVE` and `SUSPENDED` users.
 */
export interface ILoungeAnnouncementUseCase {
  /** Lists paginated published announcements with per-user read status and bounded unread count. */
  listAnnouncements(
    uid: string,
    query?: LoungePaginationQueryDto,
    clientGeo?: ResolvedClientGeo,
  ): Promise<LoungeAnnouncementListResponseDto>;
  /** Lists unread published announcements within the bounded 90-day / 50-item active window. */
  listUnreadAnnouncements(
    uid: string,
    clientGeo?: ResolvedClientGeo,
  ): Promise<LoungeUnreadAnnouncementsResponseDto>;
  /** Idempotently marks a single published announcement as read for `uid`. */
  markAnnouncementRead(
    uid: string,
    announcementId: string,
    clientGeo?: ResolvedClientGeo,
  ): Promise<{ readonly readAt: string }>;
  /** Idempotently marks up to 50 published announcements as read for `uid`. */
  markAnnouncementsReadBatch(
    uid: string,
    rawAnnouncementIds: unknown,
    clientGeo?: ResolvedClientGeo,
  ): Promise<LoungeMarkAnnouncementsReadResponseDto>;
  /** Deletes all announcement read receipts owned by `uid` during irreversible account withdrawal. */
  deleteAllUserAnnouncementReads(uid: string): Promise<void>;
}

/**
 * Orchestrates announcement retrieval and read-receipt recording under the Tier 1
 * `requireRegisteredNonDeletingGeoEligibleUser` policy so suspended users continue
 * receiving maintenance and Terms notices.
 */
export class LoungeAnnouncementUseCase implements ILoungeAnnouncementUseCase {
  constructor(
    private readonly announcementRepository: ILoungeAnnouncementRepository,
    private readonly authRepository: ILoungeAuthRepository,
    private readonly geoPolicy: LoungeGeoCompliancePolicy,
  ) {}

  /** @inheritdoc */
  public async listAnnouncements(
    uid: string,
    query?: LoungePaginationQueryDto,
    clientGeo?: ResolvedClientGeo,
  ): Promise<LoungeAnnouncementListResponseDto> {
    const user = await requireRegisteredNonDeletingGeoEligibleUser(
      this.authRepository,
      uid,
      clientGeo,
      this.geoPolicy,
    );
    return this.announcementRepository.listPublishedForUser(
      uid,
      user.createdAt,
      user.language,
      query,
    );
  }

  /** @inheritdoc */
  public async listUnreadAnnouncements(
    uid: string,
    clientGeo?: ResolvedClientGeo,
  ): Promise<LoungeUnreadAnnouncementsResponseDto> {
    const user = await requireRegisteredNonDeletingGeoEligibleUser(
      this.authRepository,
      uid,
      clientGeo,
      this.geoPolicy,
    );
    return this.announcementRepository.listUnreadForUser(uid, user.createdAt, user.language);
  }

  /** @inheritdoc */
  public async markAnnouncementRead(
    uid: string,
    announcementId: string,
    clientGeo?: ResolvedClientGeo,
  ): Promise<{ readonly readAt: string }> {
    await requireRegisteredNonDeletingGeoEligibleUser(
      this.authRepository,
      uid,
      clientGeo,
      this.geoPolicy,
    );
    const trimmedId = announcementId.trim();
    if (!ANNOUNCEMENT_ID_PATTERN.test(trimmedId)) {
      throw new LoungeValidationError('Invalid announcement identifier');
    }
    return this.announcementRepository.markRead(uid, trimmedId);
  }

  /** @inheritdoc */
  public async markAnnouncementsReadBatch(
    uid: string,
    rawAnnouncementIds: unknown,
    clientGeo?: ResolvedClientGeo,
  ): Promise<LoungeMarkAnnouncementsReadResponseDto> {
    await requireRegisteredNonDeletingGeoEligibleUser(
      this.authRepository,
      uid,
      clientGeo,
      this.geoPolicy,
    );
    if (!Array.isArray(rawAnnouncementIds)) {
      throw new LoungeValidationError('Field "announcementIds" must be an array of strings');
    }
    if (
      rawAnnouncementIds.length === 0 ||
      rawAnnouncementIds.length > LOUNGE_ANNOUNCEMENT_BATCH_READ_MAX_IDS
    ) {
      throw new LoungeValidationError(
        `Field "announcementIds" must contain between 1 and ${LOUNGE_ANNOUNCEMENT_BATCH_READ_MAX_IDS} items`,
      );
    }
    const sanitizedIds = rawAnnouncementIds.map((entry) => {
      if (typeof entry !== 'string' || !ANNOUNCEMENT_ID_PATTERN.test(entry.trim())) {
        throw new LoungeValidationError('Each announcement ID must be a valid identifier string');
      }
      return entry.trim();
    });
    return this.announcementRepository.markManyRead(uid, sanitizedIds);
  }

  /** @inheritdoc */
  public async deleteAllUserAnnouncementReads(uid: string): Promise<void> {
    await this.announcementRepository.deleteAllUserAnnouncementReads(uid);
  }
}
