import { InjectionToken } from '@angular/core';
import type {
  LoungeAdminAnnouncementItemDto,
  LoungeAdminAnnouncementListResponseDto,
  LoungeAdminSignupCapSettingsDto,
  LoungeAdminSuspendRequestDto,
  LoungeAdminUnsuspendRequestDto,
  LoungeAdminUserDetailDto,
  LoungeAdminUserListResponseDto,
  LoungeAdminUserStatusFilter,
  LoungeAdminUserTierFilter,
  LoungeCreateAnnouncementRequestDto,
  LoungeTranslateAnnouncementRequestDto,
  LoungeTranslateAnnouncementResponseDto,
  LoungeUpdateAnnouncementRequestDto,
  UpdateLoungeAdminSignupCapRequestDto,
} from '@rebecca/types';

/** Transport-agnostic error categories returned by `LoungeAdminRepository` adapters. */
export type LoungeAdminErrorCode = 'RATE_LIMITED' | 'SERVICE_UNAVAILABLE' | 'TIMEOUT' | 'UNKNOWN';

/**
 * Typed port error thrown by `LoungeAdminRepository` adapters so UI components
 * never depend on `@angular/common/http` (`HttpErrorResponse`).
 */
export class LoungeAdminError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly code: LoungeAdminErrorCode,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options);
    this.name = 'LoungeAdminError';
  }
}

/** Query parameters accepted by `LoungeAdminRepository.listUsers`. */
export interface LoungeAdminUserQuery {
  readonly page: number;
  readonly limit: number;
  readonly status: LoungeAdminUserStatusFilter;
  readonly tier: LoungeAdminUserTierFilter;
  readonly search?: string;
}

/**
 * Hexagonal port defining Admin Dashboard data-access operations for
 * Private Lounge account management (#611) and announcements (#612).
 */
export interface LoungeAdminRepository {
  /** Reads persistent global daily sign-up cap override and today's UTC sign-up count. */
  getSignupCapSettings(): Promise<LoungeAdminSignupCapSettingsDto>;
  /** Updates the persistent global daily sign-up cap override (`null` resets to env default). */
  updateSignupCapSettings(
    payload: UpdateLoungeAdminSignupCapRequestDto,
  ): Promise<LoungeAdminSignupCapSettingsDto>;
  /** Lists paginated privacy-minimized Private Lounge user summaries. */
  listUsers(query: LoungeAdminUserQuery): Promise<LoungeAdminUserListResponseDto>;
  /** Loads detailed account state, sanitized credit lots, and suspension audit metadata. */
  getUserDetail(uid: string): Promise<LoungeAdminUserDetailDto>;
  /** Suspends a Private Lounge account via fail-closed OIDC delegation. */
  suspendUser(
    uid: string,
    payload: LoungeAdminSuspendRequestDto,
  ): Promise<LoungeAdminUserDetailDto>;
  /** Unsuspends a Private Lounge account without extending credit lot expiries. */
  unsuspendUser(
    uid: string,
    payload: LoungeAdminUnsuspendRequestDto,
  ): Promise<LoungeAdminUserDetailDto>;
  /** Lists paginated Private Lounge announcements for administrators. */
  listAnnouncements(
    page: number,
    limit: number,
  ): Promise<LoungeAdminAnnouncementListResponseDto>;
  /** Creates a new Private Lounge announcement. */
  createAnnouncement(
    payload: LoungeCreateAnnouncementRequestDto,
  ): Promise<LoungeAdminAnnouncementItemDto>;
  /** Translates a source announcement into requested target Lounge locales via Gemini. */
  translateAnnouncement(
    payload: LoungeTranslateAnnouncementRequestDto,
  ): Promise<LoungeTranslateAnnouncementResponseDto>;
  /** Updates an existing announcement while preserving existing read receipts. */
  updateAnnouncement(
    id: string,
    payload: LoungeUpdateAnnouncementRequestDto,
  ): Promise<LoungeAdminAnnouncementItemDto>;
  /** Deletes an announcement and triggers orphan read-receipt cleanup. */
  deleteAnnouncement(id: string): Promise<void>;
}

/** Angular DI token binding `LoungeAdminRepository` to its HTTP adapter. */
export const LOUNGE_ADMIN_REPOSITORY = new InjectionToken<LoungeAdminRepository>(
  'LOUNGE_ADMIN_REPOSITORY',
);
