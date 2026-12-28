/**
 * @fileoverview Shared Private Lounge announcement domain models, read-receipt records, and API DTOs.
 */

import type { LoungeLanguage } from './loungeCore.types';
import type { LoungePaginatedResponseDto } from './loungeSession.types';

/** Visual and semantic severity level for an in-app Private Lounge announcement. */
export type LoungeAnnouncementSeverity = 'INFO' | 'IMPORTANT';

/** Delivery target audience for an in-app Private Lounge announcement. */
export type LoungeAnnouncementTargetAudience = 'ALL' | 'EXISTING_ONLY';

/** Canonical list of permitted announcement target audiences. */
export const LOUNGE_ANNOUNCEMENT_TARGET_AUDIENCES: readonly LoungeAnnouncementTargetAudience[] = [
  'ALL',
  'EXISTING_ONLY',
] as const;

/** Default target audience for announcements (preserves existing behavior for legacy docs). */
export const DEFAULT_LOUNGE_ANNOUNCEMENT_TARGET_AUDIENCE: LoungeAnnouncementTargetAudience =
  'EXISTING_ONLY';

/** Language tag for a resolved announcement Markdown body (drives HTML `lang` per WCAG 3.1.2). */
export type LoungeAnnouncementContentLocale = LoungeLanguage;

/** Supported canonical source language codes for authoring and AI batch translation. */
export type LoungeAnnouncementSourceLocale = 'ja' | 'en';

/** Canonical list of permitted source locales for announcements. */
export const LOUNGE_ANNOUNCEMENT_SOURCE_LOCALES: readonly LoungeAnnouncementSourceLocale[] = [
  'ja',
  'en',
] as const;

/** Localized title and Markdown body pair for a single announcement locale. */
export interface LoungeAnnouncementTranslation {
  title: string;
  content: string;
}

/** Per-locale translation map keyed by supported `LoungeLanguage` codes. */
export type LoungeAnnouncementTranslations = Partial<
  Record<LoungeLanguage, LoungeAnnouncementTranslation>
>;

/** Resolved single-locale announcement content returned to a specific user. */
export interface ResolvedLoungeAnnouncementContent {
  readonly title: string;
  readonly content: string;
  readonly contentLocale: LoungeLanguage;
}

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
  sourceLocale: LoungeAnnouncementSourceLocale;
  translations: LoungeAnnouncementTranslations;
  severity: LoungeAnnouncementSeverity;
  targetAudience: LoungeAnnouncementTargetAudience;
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

/** Admin Dashboard announcement DTO exposing all localized entries, publishing flags, and audit metadata. */
export interface LoungeAdminAnnouncementItemDto {
  id: string;
  sourceLocale: LoungeAnnouncementSourceLocale;
  translations: LoungeAnnouncementTranslations;
  severity: LoungeAnnouncementSeverity;
  targetAudience: LoungeAnnouncementTargetAudience;
  isPublished: boolean;
  publishedAt: string;
  createdAt: string;
  updatedAt: string;
  createdBy?: string;
}

/** Paginated Admin Dashboard announcement list response. */
export type LoungeAdminAnnouncementListResponseDto =
  LoungePaginatedResponseDto<LoungeAdminAnnouncementItemDto>;

/** Request payload creating a new multi-language Private Lounge announcement from the Admin Dashboard. */
export interface LoungeCreateAnnouncementRequestDto {
  sourceLocale: LoungeAnnouncementSourceLocale;
  translations: LoungeAnnouncementTranslations;
  severity: LoungeAnnouncementSeverity;
  targetAudience?: LoungeAnnouncementTargetAudience;
  isPublished?: boolean;
}

/** Request payload updating an existing Private Lounge announcement (preserves existing read receipts). */
export interface LoungeUpdateAnnouncementRequestDto {
  sourceLocale?: LoungeAnnouncementSourceLocale;
  translations?: LoungeAnnouncementTranslations;
  severity?: LoungeAnnouncementSeverity;
  targetAudience?: LoungeAnnouncementTargetAudience;
  isPublished?: boolean;
}

/** Request payload triggering Gemini Structured Output batch translation into target Lounge locales. */
export interface LoungeTranslateAnnouncementRequestDto {
  sourceLocale: LoungeAnnouncementSourceLocale;
  title: string;
  content: string;
  targetLocales: LoungeLanguage[];
}

/** Response payload containing AI-drafted translations keyed by requested target `LoungeLanguage`. */
export interface LoungeTranslateAnnouncementResponseDto {
  sourceLocale: LoungeAnnouncementSourceLocale;
  translations: LoungeAnnouncementTranslations;
}

/**
 * Resolves localized announcement content using deterministic fallback order:
 * `preferredLocale` -> `'en'` -> `doc.sourceLocale`.
 *
 * @throws Error When the mandatory `doc.translations[doc.sourceLocale]` entry is missing.
 */
export function resolveLoungeAnnouncementContent(
  doc: Pick<LoungeAnnouncementDoc, 'id' | 'sourceLocale' | 'translations'>,
  preferredLocale: LoungeLanguage,
): ResolvedLoungeAnnouncementContent {
  const candidates: readonly LoungeLanguage[] =
    preferredLocale === 'en'
      ? ['en', doc.sourceLocale]
      : [preferredLocale, 'en', doc.sourceLocale];

  for (const locale of candidates) {
    const entry = doc.translations[locale];
    if (entry !== undefined) {
      return {
        title: entry.title,
        content: entry.content,
        contentLocale: locale,
      };
    }
  }

  throw new Error(
    `Corrupted lounge_announcements doc "${doc.id}": missing sourceLocale "${doc.sourceLocale}" translation`,
  );
}

/** Projects a persisted `LoungeAnnouncementDoc` to a safe localized public Lounge DTO (strips `createdBy`). */
export function toPublicLoungeAnnouncement(
  doc: LoungeAnnouncementDoc,
  readAt: string | null,
  preferredLocale: LoungeLanguage,
): LoungeAnnouncementItemDto {
  const resolved = resolveLoungeAnnouncementContent(doc, preferredLocale);
  return {
    id: doc.id,
    title: resolved.title,
    content: resolved.content,
    severity: doc.severity,
    contentLocale: resolved.contentLocale,
    publishedAt: doc.publishedAt,
    isRead: readAt !== null,
    readAt,
  };
}
