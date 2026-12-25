/**
 * @fileoverview Domain service implementing {@link IGeminiEmbeddingService} for text/multimodal
 * vector embeddings and vision captioning via {@link GeminiCoreClient}.
 */

import {
  IMAGE_EMBEDDING_DIMENSION,
  isValidImageEmbeddingVector,
  parseUpstreamApiError,
} from '@rebecca/types';
import type { IGeminiEmbeddingService } from '../../types';
import { logger } from '../../utils/logger';
import type { GeminiCoreClient } from './geminiCore.client';

/**
 * Computes 768-dimensional semantic/multimodal embeddings and objective image captions.
 */
export class GeminiEmbeddingService implements IGeminiEmbeddingService {
  constructor(private readonly core: GeminiCoreClient) {}

  /**
   * Computes a 768-dimensional vector embedding for the provided text.
   *
   * @remarks Fault-Isolation Contract: Returns `[]` on missing client, blank text, or upstream API
   *   errors after logging `WARNING` (4xx/429) or `ERROR` (5xx).
   */
  public async generateEmbedding(text: string): Promise<number[]> {
    if (!this.core.ai || !text) return [];
    try {
      const response = await this.core.ai.models.embedContent({
        model: this.core.config.embeddingModel,
        contents: text,
        config: {
          outputDimensionality: 768,
        },
      });
      const values = response.embeddings?.[0]?.values;
      return values ?? [];
    } catch (e) {
      const upstream = parseUpstreamApiError(e);
      if (upstream && upstream.statusCode < 500) {
        logger.warn(`Embedding API warning (${upstream.statusCode}): ${upstream.message}`);
      } else {
        logger.error('Error generating embedding', e);
      }
      return [];
    }
  }

  /**
   * Computes a 768-dimensional multimodal embedding combining an image binary and caption text.
   *
   * @remarks Fault-Isolation Contract: Returns `[]` on missing client/inputs or API errors after
   *   logging `WARNING` (4xx/429) or `ERROR` (5xx).
   */
  public async generateMultimodalEmbedding(
    text: string,
    imageBuffer: Buffer,
    mimeType: string,
  ): Promise<number[]> {
    const trimmedText = text.trim();
    const trimmedMime = mimeType.trim();
    if (!this.core.ai || !trimmedText || imageBuffer.length === 0 || !trimmedMime) {
      return [];
    }
    try {
      const response = await this.core.ai.models.embedContent({
        model: this.core.config.embeddingModel,
        contents: [
          {
            inlineData: {
              data: imageBuffer.toString('base64'),
              mimeType: trimmedMime,
            },
          },
          { text: trimmedText },
        ],
        config: {
          outputDimensionality: IMAGE_EMBEDDING_DIMENSION,
        },
      });
      const values = response.embeddings?.[0]?.values;
      const receivedLength = Array.isArray(values) ? values.length : 0;
      if (!isValidImageEmbeddingVector(values)) {
        logger.warn('Multimodal embedding returned invalid or empty vector', {
          expectedDimension: IMAGE_EMBEDDING_DIMENSION,
          receivedLength,
        });
        return [];
      }
      return values;
    } catch (e) {
      const upstream = parseUpstreamApiError(e);
      if (upstream && upstream.statusCode < 500) {
        const safeMessage = upstream.message.replace(/[\r\n]+/g, ' ');
        logger.warn(`Multimodal embedding API warning (${upstream.statusCode}): ${safeMessage}`);
      } else {
        logger.error('Error generating multimodal embedding', e);
      }
      return [];
    }
  }

  /**
   * Analyzes an image buffer and generates a detailed descriptive caption in Japanese
   * (used for asset ingestion and Tier 3 parent timeline post lazy caption backfill).
   *
   * @remarks Fault-Isolation Contract: Returns `''` on missing client or API errors after logging
   *   appropriate severity (`WARN` for 4xx/429, `ERROR` for 5xx) so ingestion/backfill degrades gracefully.
   */
  public async analyzeImageCaption(
    imageBuffer: Buffer,
    mimeType: string,
    prompt = 'この画像に写っている対象物・人物・背景・状況を客観的かつ詳細に日本語で説明してください。',
  ): Promise<string> {
    if (!this.core.ai) return '';
    try {
      const response = await this.core.ai.models.generateContent({
        model: this.core.config.visionModel,
        contents: [
          {
            inlineData: {
              data: imageBuffer.toString('base64'),
              mimeType,
            },
          },
          prompt,
        ],
        config: {
          maxOutputTokens: 500,
        },
      });
      const text = response.text?.trim();
      return text ?? '';
    } catch (e) {
      const upstream = parseUpstreamApiError(e);
      if (upstream && upstream.statusCode < 500) {
        logger.warn(`Image caption analysis upstream warning (${upstream.statusCode}): ${upstream.message}`);
      } else {
        logger.error('Error analyzing image caption', e);
      }
      return '';
    }
  }
}
