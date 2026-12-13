import type { BotAttachedImage } from '../types';
import { downloadImage } from './image';
import { logger } from './logger';

/**
 * Downloads remote image URLs in parallel and converts them to base64 attachments.
 *
 * @remarks Fault-Isolation Contract: Individual broken, slow, or disallowed media URLs emit a
 *   `WARN` log and are omitted so the surrounding reply or mention proceeds without failing on
 *   transient CDN/SSRF rejections.
 */
export const downloadAttachedImages = async (
  urls: readonly string[],
  logLabel: string,
  logContext: Record<string, unknown> = {},
): Promise<BotAttachedImage[]> => {
  if (urls.length === 0) {
    return [];
  }

  const settled = await Promise.all(
    urls.map(async (url): Promise<BotAttachedImage | null> => {
      try {
        const { buffer, mimeType } = await downloadImage(url);
        return {
          base64: buffer.toString('base64'),
          mimeType,
        };
      } catch (err) {
        logger.warn(logLabel, {
          ...logContext,
          url,
          error: err instanceof Error ? err.message : String(err),
        });
        return null;
      }
    }),
  );

  return settled.filter((item): item is BotAttachedImage => item !== null);
};
