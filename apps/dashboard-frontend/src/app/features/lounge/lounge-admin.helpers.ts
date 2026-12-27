/** Default page size for Admin Dashboard Private Lounge tables. */
export const LOUNGE_ADMIN_PAGE_SIZE = 20;

/**
 * Formats an ISO timestamp string into concise UTC `YYYY-MM-DD HH:mm` format
 * for Admin Dashboard tables and drawers.
 */
export function formatLoungeAdminDate(iso: string | undefined | null): string {
  if (!iso) {
    return '—';
  }
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return iso;
  }
  return parsed.toISOString().slice(0, 16).replace('T', ' ');
}
