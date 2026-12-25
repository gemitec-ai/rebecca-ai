import {
  detectRasterImageMimeType,
  isMultimodalEmbeddingImageMimeType,
  isValidImageEmbeddingVector,
} from '@rebecca/types';
import { AppDependencies } from '../../types';
import { logger } from '../../utils/logger';

const BASE64_IMAGE_DATA_URI_PATTERN = /^data:image\/[a-zA-Z0-9.+_-]+;base64,([A-Za-z0-9+/=\s]+)$/;

function decodeImageDataUri(dataUri: string): Buffer {
  const match = dataUri.match(BASE64_IMAGE_DATA_URI_PATTERN);
  if (!match) {
    throw new Error('Malformed base64 image data URI');
  }
  const buffer = Buffer.from(match[1], 'base64');
  if (buffer.length === 0) {
    throw new Error('Decoded image data URI payload is empty');
  }
  return buffer;
}

export interface AssetEmbeddingsResult {
  status: 'success' | 'failed';
  processed: number;
  failed: number;
  totalPending: number;
}

/**
 * UseCase for self-healing backfill of image asset embeddings.
 * Scans for assets with non-empty captions and storage URIs but missing embeddings,
 * downloads image binaries, generates multimodal image+caption embeddings via Gemini,
 * and persists them as Firestore VectorValues.
 */
export class AssetEmbeddingsUseCase {
  constructor(private deps: AppDependencies) {}

  async execute(): Promise<AssetEmbeddingsResult> {
    logger.info('[AssetEmbeddingsUseCase] Starting asset embeddings backfill batch');
    try {
      const pendingAssets = await this.deps.assetRepo.getAssetsPendingEmbedding();
      logger.info('[AssetEmbeddingsUseCase] Found assets pending embeddings', { count: pendingAssets.length });

      if (pendingAssets.length === 0) {
        return { status: 'success', processed: 0, failed: 0, totalPending: 0 };
      }

      let processed = 0;
      let failed = 0;

      for (const asset of pendingAssets) {
        try {
          const imageBuffer = asset.url.startsWith('data:image/')
            ? decodeImageDataUri(asset.url)
            : await this.deps.storage.downloadImage(asset.url);
          const mimeType = detectRasterImageMimeType(imageBuffer);
          if (!isMultimodalEmbeddingImageMimeType(mimeType)) {
            throw new Error(
              `Unsupported image format for multimodal embedding: ${String(mimeType)}`,
            );
          }
          const embedding = await this.deps.geminiEmbedding.generateMultimodalEmbedding(
            asset.caption,
            imageBuffer,
            mimeType,
          );
          const receivedLength = Array.isArray(embedding) ? embedding.length : 0;
          if (isValidImageEmbeddingVector(embedding)) {
            await this.deps.assetRepo.updateAssetEmbedding(asset.id, embedding);
            processed++;
            logger.info('[AssetEmbeddingsUseCase] Successfully generated and saved multimodal embedding for asset', { assetId: asset.id });
          } else {
            failed++;
            logger.warn('[AssetEmbeddingsUseCase] Gemini returned invalid or empty multimodal embedding for asset', {
              assetId: asset.id,
              length: receivedLength,
            });
          }
        } catch (err) {
          failed++;
          logger.error('[AssetEmbeddingsUseCase] Failed to generate multimodal embedding for asset', err, { assetId: asset.id });
        }

        // Throttle slightly between items to respect Gemini RPM limits
        if (pendingAssets.length > 1) {
          await new Promise(resolve => setTimeout(resolve, 500));
        }
      }

      logger.info('[AssetEmbeddingsUseCase] Completed batch', {
        processed,
        failed,
        totalPending: pendingAssets.length,
      });
      return {
        status: 'success',
        processed,
        failed,
        totalPending: pendingAssets.length,
      };
    } catch (error) {
      logger.error('[AssetEmbeddingsUseCase] Error in asset embeddings backfill batch', error);
      throw error;
    }
  }
}
