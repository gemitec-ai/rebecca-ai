import { PhotonImage, SamplingFilter, resize } from '@silvia-odwyer/photon-node';
import {
  LOUNGE_ATTACHMENT_MAX_BYTES,
  LOUNGE_ATTACHMENT_MAX_PIXELS,
  LOUNGE_ATTACHMENT_MAX_PIXEL_EDGE,
  LOUNGE_ATTACHMENT_THUMB_MAX_EDGE,
  LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT,
  LOUNGE_ERROR_CODE_ATTACHMENT_DIMENSIONS_EXCEEDED,
  LOUNGE_ERROR_CODE_ATTACHMENT_TOO_LARGE,
  LOUNGE_ERROR_CODE_ATTACHMENT_UNSUPPORTED_TYPE,
  detectRasterImageMimeType,
  type LoungeAttachmentAllowedMimeType,
} from '@rebecca/types';
import { LoungeHttpError, LoungeValidationError } from './errors';

/** Maximum accepted dimension edge (px) for trusted Bot catalog thumbnail generation. */
export const BOT_CATALOG_MAX_PIXEL_EDGE = 10_000;

/** Maximum accepted total pixel count for trusted Bot catalog thumbnail generation. */
export const BOT_CATALOG_MAX_PIXELS = 64_000_000;

interface ImageDimensionLimits {
  readonly maxPixelEdge: number;
  readonly maxPixels: number;
}

const USER_ATTACHMENT_DIMENSION_LIMITS: ImageDimensionLimits = {
  maxPixelEdge: LOUNGE_ATTACHMENT_MAX_PIXEL_EDGE,
  maxPixels: LOUNGE_ATTACHMENT_MAX_PIXELS,
};

const BOT_CATALOG_DIMENSION_LIMITS: ImageDimensionLimits = {
  maxPixelEdge: BOT_CATALOG_MAX_PIXEL_EDGE,
  maxPixels: BOT_CATALOG_MAX_PIXELS,
};

/** Raw decoded raster image dimensions parsed directly from container headers. */
export interface ImageDimensions {
  readonly width: number;
  readonly height: number;
}

/** Normalized user attachment payload ready for private GCS storage and current-turn Gemini Vision inference. */
export interface ProcessedLoungeAttachment {
  readonly webpBuffer: Buffer;
  readonly mimeType: 'image/webp';
  readonly width: number;
  readonly height: number;
  readonly byteSize: number;
  readonly originalMimeType: LoungeAttachmentAllowedMimeType;
}

/**
 * Inspects leading magic bytes to classify the image without trusting client headers or filenames.
 * Rejects SVG, GIF, HTML, PDF, and arbitrary binary payloads before parsing.
 *
 * @throws LoungeValidationError With `ATTACHMENT_UNSUPPORTED_TYPE` if bytes do not match JPEG, PNG, or WebP.
 */
export function detectRasterMimeByMagicBytes(buffer: Buffer): LoungeAttachmentAllowedMimeType {
  const detected = detectRasterImageMimeType(buffer);
  if (detected === 'image/jpeg' || detected === 'image/png' || detected === 'image/webp') {
    return detected;
  }
  throw new LoungeValidationError(
    'Only JPEG, PNG, and WebP images are supported',
    { code: LOUNGE_ERROR_CODE_ATTACHMENT_UNSUPPORTED_TYPE },
  );
}

/**
 * Parses raster pixel width/height strictly from binary headers without allocating pixel memory.
 * Defends against Decompression Bombs (e.g., 50KB 20,000x20,000 PNG) before WASM decoding.
 *
 * @throws LoungeValidationError With `ATTACHMENT_CORRUPT` on truncated or invalid headers.
 */
export function parseImageDimensionsBeforeDecode(
  buffer: Buffer,
  mimeType: LoungeAttachmentAllowedMimeType,
): ImageDimensions {
  if (mimeType === 'image/png') {
    return parsePngDimensions(buffer);
  }
  if (mimeType === 'image/webp') {
    return parseWebpDimensions(buffer);
  }
  return parseJpegDimensions(buffer);
}

function parsePngDimensions(buffer: Buffer): ImageDimensions {
  if (
    buffer.length < 24 ||
    buffer.subarray(12, 16).toString('ascii') !== 'IHDR'
  ) {
    throw new LoungeValidationError('Uploaded PNG image is malformed', {
      code: LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT,
    });
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width <= 0 || height <= 0) {
    throw new LoungeValidationError('Uploaded PNG image has invalid dimensions', {
      code: LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT,
    });
  }
  return { width, height };
}

function parseWebpDimensions(buffer: Buffer): ImageDimensions {
  if (buffer.length < 30) {
    throw new LoungeValidationError('Uploaded WebP image is truncated', {
      code: LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT,
    });
  }
  const chunkHeader = buffer.subarray(12, 16).toString('ascii');
  if (chunkHeader === 'VP8 ') {
    if (
      buffer[23] !== 0x9d ||
      buffer[24] !== 0x01 ||
      buffer[25] !== 0x2a
    ) {
      throw new LoungeValidationError('Uploaded WebP VP8 frame header is corrupt', {
        code: LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT,
      });
    }
    const width = buffer.readUInt16LE(26) & 0x3fff;
    const height = buffer.readUInt16LE(28) & 0x3fff;
    return validatePositiveDimensions(width, height);
  }
  if (chunkHeader === 'VP8L') {
    if (buffer[20] !== 0x2f) {
      throw new LoungeValidationError('Uploaded WebP VP8L header is corrupt', {
        code: LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT,
      });
    }
    const bits = buffer.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return validatePositiveDimensions(width, height);
  }
  if (chunkHeader === 'VP8X') {
    const width = (buffer[24] | (buffer[25] << 8) | (buffer[26] << 16)) + 1;
    const height = (buffer[27] | (buffer[28] << 8) | (buffer[29] << 16)) + 1;
    return validatePositiveDimensions(width, height);
  }
  throw new LoungeValidationError('Uploaded WebP chunk format is unsupported or corrupt', {
    code: LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT,
  });
}

function parseJpegDimensions(buffer: Buffer): ImageDimensions {
  let offset = 2;
  while (offset + 1 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < buffer.length && buffer[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= buffer.length) {
      break;
    }
    const marker = buffer[offset]!;
    offset += 1;
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd9)) {
      if (marker === 0xd9) {
        break;
      }
      continue;
    }
    if (marker === 0xda) {
      break;
    }
    if (offset + 1 >= buffer.length) {
      break;
    }
    const segmentLength = buffer.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > buffer.length) {
      throw new LoungeValidationError('Uploaded JPEG segment table is malformed', {
        code: LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT,
      });
    }
    const isStartOfFrame =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isStartOfFrame) {
      if (segmentLength < 7) {
        throw new LoungeValidationError('Uploaded JPEG SOF frame is truncated', {
          code: LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT,
        });
      }
      const height = buffer.readUInt16BE(offset + 3);
      const width = buffer.readUInt16BE(offset + 5);
      return validatePositiveDimensions(width, height);
    }
    offset += segmentLength;
  }
  throw new LoungeValidationError('Uploaded JPEG image is missing frame dimensions', {
    code: LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT,
  });
}

function validatePositiveDimensions(width: number, height: number): ImageDimensions {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new LoungeValidationError('Uploaded image contains invalid dimensions', {
      code: LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT,
    });
  }
  return { width, height };
}

function assertDimensionsWithinLimit(
  dimensions: ImageDimensions,
  limits: ImageDimensionLimits,
): void {
  if (
    dimensions.width > limits.maxPixelEdge ||
    dimensions.height > limits.maxPixelEdge ||
    dimensions.width * dimensions.height > limits.maxPixels
  ) {
    throw new LoungeValidationError(
      `Image dimensions exceed maximum ${limits.maxPixelEdge}px edge or ${limits.maxPixels} total pixels`,
      { code: LOUNGE_ERROR_CODE_ATTACHMENT_DIMENSIONS_EXCEEDED },
    );
  }
}

function computeThumbnailDimensions(
  width: number,
  height: number,
  maxEdge: number = LOUNGE_ATTACHMENT_THUMB_MAX_EDGE,
): ImageDimensions {
  const longestEdge = Math.max(width, height);
  if (longestEdge <= maxEdge) {
    return { width, height };
  }
  const scale = maxEdge / longestEdge;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * Parses JPEG `APP1` (`Exif\0\0`) TIFF IFD0 Orientation tag (`0x0112`, values `1..8`).
 * Returns `1` (normal orientation) if EXIF is absent, unsupported, or malformed.
 */
export function extractJpegExifOrientation(buffer: Buffer): number {
  if (buffer.length < 12 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    return 1;
  }
  let offset = 2;
  while (offset + 4 <= buffer.length) {
    if (buffer[offset] !== 0xff) {
      break;
    }
    const marker = buffer[offset + 1]!;
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) {
      break;
    }
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8)) {
      offset += 2;
      continue;
    }
    const segmentLength = buffer.readUInt16BE(offset + 2);
    if (segmentLength < 2 || offset + 2 + segmentLength > buffer.length) {
      break;
    }
    if (
      marker === 0xe1 &&
      segmentLength >= 16 &&
      buffer.subarray(offset + 4, offset + 10).toString('ascii') === 'Exif\0\0'
    ) {
      const tiffStart = offset + 10;
      const endian = buffer.subarray(tiffStart, tiffStart + 2).toString('ascii');
      if (endian !== 'II' && endian !== 'MM') {
        return 1;
      }
      const littleEndian = endian === 'II';
      const readU16 = (pos: number): number =>
        littleEndian ? buffer.readUInt16LE(pos) : buffer.readUInt16BE(pos);
      const readU32 = (pos: number): number =>
        littleEndian ? buffer.readUInt32LE(pos) : buffer.readUInt32BE(pos);

      if (readU16(tiffStart + 2) !== 42) {
        return 1;
      }
      const ifdOffset = readU32(tiffStart + 4);
      const ifdStart = tiffStart + ifdOffset;
      if (ifdStart + 2 > buffer.length) {
        return 1;
      }
      const entryCount = Math.min(readU16(ifdStart), 128);
      for (let i = 0; i < entryCount; i += 1) {
        const entryStart = ifdStart + 2 + i * 12;
        if (entryStart + 12 > buffer.length) {
          break;
        }
        if (readU16(entryStart) === 0x0112) {
          const orientation = readU16(entryStart + 8);
          return orientation >= 1 && orientation <= 8 ? orientation : 1;
        }
      }
      return 1;
    }
    offset += 2 + segmentLength;
  }
  return 1;
}

function applyExifOrientationToRgba(
  src: Uint8Array,
  width: number,
  height: number,
  orientation: number,
): { readonly pixels: Uint8Array; readonly width: number; readonly height: number } {
  if (orientation <= 1 || orientation > 8) {
    return { pixels: src, width, height };
  }
  const swapsAxes = orientation >= 5;
  const outWidth = swapsAxes ? height : width;
  const outHeight = swapsAxes ? width : height;
  const out = new Uint8Array(outWidth * outHeight * 4);

  for (let dy = 0; dy < outHeight; dy += 1) {
    for (let dx = 0; dx < outWidth; dx += 1) {
      let sx: number;
      let sy: number;
      switch (orientation) {
        case 2:
          sx = width - 1 - dx;
          sy = dy;
          break;
        case 3:
          sx = width - 1 - dx;
          sy = height - 1 - dy;
          break;
        case 4:
          sx = dx;
          sy = height - 1 - dy;
          break;
        case 5:
          sx = dy;
          sy = dx;
          break;
        case 6:
          sx = dy;
          sy = height - 1 - dx;
          break;
        case 7:
          sx = width - 1 - dy;
          sy = height - 1 - dx;
          break;
        case 8:
          sx = width - 1 - dy;
          sy = dx;
          break;
        default:
          sx = dx;
          sy = dy;
      }
      const srcIdx = (sy * width + sx) * 4;
      const dstIdx = (dy * outWidth + dx) * 4;
      out[dstIdx] = src[srcIdx]!;
      out[dstIdx + 1] = src[srcIdx + 1]!;
      out[dstIdx + 2] = src[srcIdx + 2]!;
      out[dstIdx + 3] = src[srcIdx + 3]!;
    }
  }

  return { pixels: out, width: outWidth, height: outHeight };
}

function resizeAndEncodeWebp(
  buffer: Buffer,
  maxEdge: number,
  enforceUploadByteLimit: boolean,
  dimensionLimits: ImageDimensionLimits = USER_ATTACHMENT_DIMENSION_LIMITS,
): ProcessedLoungeAttachment {
  if (buffer.length === 0) {
    throw new LoungeValidationError('Uploaded image file is empty', {
      code: LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT,
    });
  }
  if (enforceUploadByteLimit && buffer.length > LOUNGE_ATTACHMENT_MAX_BYTES) {
    throw new LoungeHttpError(413, 'Uploaded image exceeds the 5 MB size limit', {
      code: LOUNGE_ERROR_CODE_ATTACHMENT_TOO_LARGE,
    });
  }

  const originalMimeType = detectRasterMimeByMagicBytes(buffer);
  const headerDimensions = parseImageDimensionsBeforeDecode(buffer, originalMimeType);
  assertDimensionsWithinLimit(headerDimensions, dimensionLimits);
  const exifOrientation =
    originalMimeType === 'image/jpeg' ? extractJpegExifOrientation(buffer) : 1;

  let decoded: PhotonImage;
  try {
    decoded = PhotonImage.new_from_byteslice(new Uint8Array(buffer));
  } catch (err) {
    throw new LoungeValidationError('Uploaded image could not be decoded cleanly', {
      code: LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT,
      cause: err,
    });
  }

  try {
    const actualWidth = decoded.get_width();
    const actualHeight = decoded.get_height();
    const actualDimensions = validatePositiveDimensions(actualWidth, actualHeight);
    assertDimensionsWithinLimit(actualDimensions, dimensionLimits);

    const target = computeThumbnailDimensions(
      actualDimensions.width,
      actualDimensions.height,
      maxEdge,
    );
    const shouldResize =
      target.width !== actualDimensions.width || target.height !== actualDimensions.height;
    const resized = shouldResize
      ? resize(decoded, target.width, target.height, SamplingFilter.Lanczos3)
      : null;

    try {
      const sourceImage = resized ?? decoded;
      const oriented = applyExifOrientationToRgba(
        sourceImage.get_raw_pixels(),
        target.width,
        target.height,
        exifOrientation,
      );
      // Reconstruct a clean RGBA Pixel buffer so zero container metadata (EXIF/GPS/XMP) survives.
      const cleanImage = new PhotonImage(oriented.pixels, oriented.width, oriented.height);
      try {
        const webpBytes = cleanImage.get_bytes_webp();
        const webpBuffer = Buffer.from(webpBytes);
        return {
          webpBuffer,
          mimeType: 'image/webp',
          width: oriented.width,
          height: oriented.height,
          byteSize: webpBuffer.length,
          originalMimeType,
        };
      } finally {
        cleanImage.free();
      }
    } finally {
      resized?.free();
    }
  } finally {
    decoded.free();
  }
}

/**
 * Detects container type strictly by leading magic bytes (ignoring client-supplied MIME headers),
 * verifies pre-decode dimensions against pixel limits (<= 6000x6000), applies JPEG EXIF
 * orientation into upright pixels while stripping all EXIF/GPS/XMP metadata via an RGBA round-trip,
 * downscales preserving aspect ratio to at most 800px along the longest edge, and encodes a compact WebP thumbnail.
 *
 * @throws LoungeHttpError Status 413 with `ATTACHMENT_TOO_LARGE` when buffer exceeds 5 MiB.
 * @throws LoungeValidationError With typed `LOUNGE_ERROR_CODE_ATTACHMENT_*` codes on invalid input.
 */
export function validateAndConvertUserAttachmentToWebp(
  buffer: Buffer,
): ProcessedLoungeAttachment {
  return resizeAndEncodeWebp(
    buffer,
    LOUNGE_ATTACHMENT_THUMB_MAX_EDGE,
    true,
    USER_ATTACHMENT_DIMENSION_LIMITS,
  );
}

/**
 * Downscales a verified Bot illustration binary buffer preserving aspect ratio up to `maxEdge`
 * pixels and encodes a clean `image/webp` thumbnail buffer via Photon WebAssembly using trusted
 * Bot catalog dimension limits (`BOT_CATALOG_MAX_PIXEL_EDGE`, `BOT_CATALOG_MAX_PIXELS`).
 *
 * @throws LoungeValidationError When image headers or pixels fail magic-byte or dimension validation.
 */
export function generateBotImageThumbnailWebp(buffer: Buffer, maxEdge = 400): Buffer {
  return resizeAndEncodeWebp(
    buffer,
    maxEdge,
    false,
    BOT_CATALOG_DIMENSION_LIMITS,
  ).webpBuffer;
}
