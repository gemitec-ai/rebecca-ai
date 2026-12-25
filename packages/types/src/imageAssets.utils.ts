/** Default vector dimension for Firestore embedding vector indexes (text and multimodal). */
export const DEFAULT_EMBEDDING_DIMENSION = 768;

/** Expected vector dimension for the Firestore `images.embedding` vector index. */
export const IMAGE_EMBEDDING_DIMENSION = DEFAULT_EMBEDDING_DIMENSION;

/** Canonical MIME types accepted by multimodal image embedding and asset ingestion pipelines. */
export type RasterImageMimeType = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';

/**
 * Subset of raster MIME types accepted directly by `gemini-embedding-2` multimodal image inputs.
 * Excludes `image/gif`, which the embedding API rejects with HTTP 400.
 */
export type MultimodalEmbeddingImageMimeType = 'image/jpeg' | 'image/png' | 'image/webp';

/**
 * Narrows a detected raster MIME type to formats supported directly by `gemini-embedding-2`.
 */
export function isMultimodalEmbeddingImageMimeType(
  mimeType: RasterImageMimeType | null,
): mimeType is MultimodalEmbeddingImageMimeType {
  return mimeType === 'image/jpeg' || mimeType === 'image/png' || mimeType === 'image/webp';
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

function matchesAscii(bytes: Uint8Array, offset: number, expected: string): boolean {
  if (bytes.length < offset + expected.length) {
    return false;
  }
  for (let i = 0; i < expected.length; i++) {
    if (bytes[offset + i] !== expected.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

/**
 * Inspects leading magic bytes to classify common raster image binaries without trusting
 * filenames, extensions, or client/metadata `Content-Type` headers.
 * Returns `null` when the buffer is empty, truncated, or not JPEG, PNG, WebP, or GIF.
 */
export function detectRasterImageMimeType(bytes: Uint8Array): RasterImageMimeType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes.length >= PNG_SIGNATURE.length && PNG_SIGNATURE.every((b, i) => bytes[i] === b)) {
    return 'image/png';
  }
  if (bytes.length >= 12 && matchesAscii(bytes, 0, 'RIFF') && matchesAscii(bytes, 8, 'WEBP')) {
    return 'image/webp';
  }
  if (matchesAscii(bytes, 0, 'GIF87a') || matchesAscii(bytes, 0, 'GIF89a')) {
    return 'image/gif';
  }
  return null;
}

/**
 * Validates that an untrusted value is a non-zero numeric embedding vector of the expected
 * dimension (`DEFAULT_EMBEDDING_DIMENSION` by default) containing exclusively finite numbers.
 * Rejects empty, truncated, NaN/Infinity, and all-zero vectors before persistence or indexing.
 */
export function isValidEmbeddingVector(
  value: unknown,
  expectedDimension: number = DEFAULT_EMBEDDING_DIMENSION,
): value is number[] {
  if (!Array.isArray(value) || value.length !== expectedDimension) {
    return false;
  }
  let hasNonZero = false;
  for (const entry of value) {
    if (typeof entry !== 'number' || !Number.isFinite(entry)) {
      return false;
    }
    if (entry !== 0) {
      hasNonZero = true;
    }
  }
  return hasNonZero;
}

/**
 * Validates an untrusted image or multimodal embedding vector against `IMAGE_EMBEDDING_DIMENSION`.
 * Delegates to {@link isValidEmbeddingVector} so image ingestion pipelines preserve explicit intent.
 */
export function isValidImageEmbeddingVector(
  value: unknown,
  expectedDimension: number = IMAGE_EMBEDDING_DIMENSION,
): value is number[] {
  return isValidEmbeddingVector(value, expectedDimension);
}
