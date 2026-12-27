/**
 * @fileoverview Shared Private Lounge announcement domain models, read-receipt records, and API DTOs.
 */

import type { LoungeLanguage } from './loungeCore.types';
import type { LoungePaginatedResponseDto } from './loungeSession.types';

/** Visual and semantic severity level for an in-app Private Lounge announcement. */
export type LoungeAnnouncementSeverity = 'INFO' | 'IMPORTANT';

/** Language tag for an announcement Markdown body (drives HTML `lang` per WCAG 3.1.2). */
export type LoungeAnnouncementContentLocale = LoungeLanguage | 'bilingual';

/** Maximum character count allowed for an announcement title. */
export const LOUNGE_ANNOUNCEMENT_TITLE_MAX_LENGTH = 120;

/** Maximum character count allowed for an announcement Markdown body. */
export const LOUNGE_ANNOUNCEMENT_CONTENT_MAX_LENGTH = 10_000;

/** Active lookback window (days) used for bounded unread announcement checks. */
export const LOUNGE_ANNOUNCEMENT_UNREAD_WINDOW_DAYS = 90;

/** Maximum number of published announcements evaluated in a single unread check RPC. */
export const LOUNGE_ANNOUNCEMENT_UNREAD_MAX_ITEMS = 50;

/** Maximum number of announcement IDs accepted by the batch mark-read endpoint. */
export const LOUNGE_ANNOUNCEMENT_BATCH_READ_MAX_IDS = 50;

/** Canonical list of permitted announcement severity levels. */
export const LOUNGE_ANNOUNCEMENT_SEVERITIES: readonly LoungeAnnouncementSeverity[] = [
  'INFO',
  'IMPORTANT',
] as const;

/** Persisted Firestore schema shape for `lounge_announcements` documents. */
export interface LoungeAnnouncementDoc {
  id: string;
  title: string;
  content: string;
  severity: LoungeAnnouncementSeverity;
  contentLocale: LoungeAnnouncementContentLocale;
  isPublished: boolean;
  publishedAt: string;
  createdAt: string;
  updatedAt: string;
  /** Admin Firebase UID that created the announcement. Server-only — stripped from Lounge public DTOs. */
  createdBy?: string;
}

/**
 * Persisted Firestore schema shape for `lounge_announcement_reads` documents.
 * Uses deterministic document ID `${uid}_${announcementId}` for O(1) `getAll()` batch joins.
 */
export interface LoungeAnnouncementReadDoc {
  id: string;
  uid: string;
  announcementId: string;
  readAt: string;
}

/** Public announcement item serialized to Private Lounge clients with per-user read status. */
export interface LoungeAnnouncementItemDto {
  id: string;
  title: string;
  content: string;
  severity: LoungeAnnouncementSeverity;
  contentLocale: LoungeAnnouncementContentLocale;
  publishedAt: string;
  isRead: boolean;
  readAt: string | null;
}

/** Paginated Private Lounge announcement history envelope plus bounded-window unread badge count. */
export interface LoungeAnnouncementListResponseDto
  extends LoungePaginatedResponseDto<LoungeAnnouncementItemDto> {
  unreadCount: number;
}

/** Bounded active-window unread announcements payload sorted `IMPORTANT` first, then `publishedAt DESC`. */
export interface LoungeUnreadAnnouncementsResponseDto {
  items: LoungeAnnouncementItemDto[];
  unreadCount: number;
}

/** Request payload for bounded batch announcement acknowledgement (`POST /announcements/read`). */
export interface LoungeMarkAnnouncementsReadRequestDto {
  announcementIds: string[];
}

/** Response payload confirming idempotent read receipt recording. */
export interface LoungeMarkAnnouncementsReadResponseDto {
  readAt: string;
  markedIds: string[];
}

/** Admin Dashboard announcement DTO exposing publishing flags and audit metadata. */
export interface LoungeAdminAnnouncementItemDto {
  id: string;
  title: string;
  content: string;
  severity: LoungeAnnouncementSeverity;
  contentLocale: LoungeAnnouncementContentLocale;
  isPublished: boolean;
  publishedAt: string;
  createdAt: string;
  updatedAt: string;
  createdBy?: string;
}

/** Paginated Admin Dashboard announcement list response. */
export type LoungeAdminAnnouncementListResponseDto =
  LoungePaginatedResponseDto<LoungeAdminAnnouncementItemDto>;

/** Request payload creating a new Private Lounge announcement from the Admin Dashboard. */
export interface LoungeCreateAnnouncementRequestDto {
  title: string;
  content: string;
  severity: LoungeAnnouncementSeverity;
  contentLocale: LoungeAnnouncementContentLocale;
  isPublished?: boolean;
}

/** Request payload updating an existing Private Lounge announcement (preserves existing read receipts). */
export interface LoungeUpdateAnnouncementRequestDto {
  title?: string;
  content?: string;
  severity?: LoungeAnnouncementSeverity;
  contentLocale?: LoungeAnnouncementContentLocale;
  isPublished?: boolean;
}

/** Projects a persisted `LoungeAnnouncementDoc` to a safe public Lounge DTO (strips `createdBy`). */
export function toPublicLoungeAnnouncement(
  doc: LoungeAnnouncementDoc,
  readAt: string | null,
): LoungeAnnouncementItemDto {
  return {
    id: doc.id,
    title: doc.title,
    content: doc.content,
    severity: doc.severity,
    contentLocale: doc.contentLocale,
    publishedAt: doc.publishedAt,
    isRead: readAt !== null,
    readAt,
  };
}
