import type {
  LoungeAnnouncementListResponseDto,
  LoungePaginationQueryDto,
  LoungeUnreadAnnouncementsResponseDto,
} from '@rebecca/types';

/**
 * Hexagonal port for reading published Private Lounge announcements and recording read receipts.
 */
export abstract class LoungeAnnouncementPort {
  /** Lists paginated published announcements with per-user read status and unread badge count. */
  public abstract listAnnouncements(
    query?: LoungePaginationQueryDto,
  ): Promise<LoungeAnnouncementListResponseDto>;
  /** Lists unread published announcements within the bounded 90-day / 50-item active window. */
  public abstract listUnreadAnnouncements(): Promise<LoungeUnreadAnnouncementsResponseDto>;
  /** Idempotently marks a single published announcement as read. */
  public abstract markRead(announcementId: string): Promise<{ readonly readAt: string }>;
}
