import { PhotonImage, resize, SamplingFilter } from '@silvia-odwyer/photon-node';
import { detectRasterImageMimeType, type RasterImageMimeType } from '@rebecca/types';

/** Maximum accepted source image edge (px) before WebAssembly decoding. */
export const IMAGE_THUMBNAIL_MAX_SOURCE_EDGE = 10_000;

/** Maximum accepted source image total pixel count before WebAssembly decoding. */
export const IMAGE_THUMBNAIL_MAX_SOURCE_PIXELS = 64_000_000;

interface ImageDimensions {
  readonly width: number;
  readonly height: number;
}

/**
 * Allowed raster image MIME types mapped to their canonical file extensions.
 *
 * Security Invariant:
 * Vector formats such as `image/svg+xml` are intentionally excluded because
 * SVG documents can contain executable `<script>` elements and inline event handlers
 * that cause Stored XSS if served with an `image/svg+xml` Content-Type.
 * Additionally, file extensions are derived exclusively from this verified MIME
 * allowlist rather than untrusted `file.originalname` headers.
 */
export const RASTER_MIME_TO_EXTENSION: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

/**
 * Resolves the canonical file extension for a supported raster image MIME type.
 *
 * @param mimeType - Raw MIME type string reported by the multipart upload parser.
 * @returns The canonical lowercase file extension without a leading dot (`png`, `jpg`, `webp`, or `gif`).
 * @throws Error when the MIME type is missing or not in the raster image allowlist.
 */
export function resolveRasterImageExtension(mimeType: string): string {
  const normalized = mimeType.trim().toLowerCase();
  const ext = RASTER_MIME_TO_EXTENSION[normalized];
  if (!ext) {
    throw new Error(
      `Only raster image uploads (PNG, JPEG, WebP, GIF) are permitted (received "${mimeType}").`,
    );
  }
  return ext;
}

function validatePositiveDimensions(width: number, height: number): ImageDimensions {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('Image contains invalid dimensions.');
  }
  return { width, height };
}

function parsePngDimensions(buffer: Buffer): ImageDimensions {
  if (buffer.length < 24 || buffer.subarray(12, 16).toString('ascii') !== 'IHDR') {
    throw new Error('PNG image header is malformed or truncated.');
  }
  return validatePositiveDimensions(buffer.readUInt32BE(16), buffer.readUInt32BE(20));
}

function parseGifDimensions(buffer: Buffer): ImageDimensions {
  if (buffer.length < 10) {
    throw new Error('GIF image header is truncated.');
  }
  return validatePositiveDimensions(buffer.readUInt16LE(6), buffer.readUInt16LE(8));
}

function parseWebpDimensions(buffer: Buffer): ImageDimensions {
  if (buffer.length < 30) {
    throw new Error('WebP image header is truncated.');
  }
  const chunkHeader = buffer.subarray(12, 16).toString('ascii');
  if (chunkHeader === 'VP8 ') {
    if (buffer[23] !== 0x9d || buffer[24] !== 0x01 || buffer[25] !== 0x2a) {
      throw new Error('WebP VP8 frame header is corrupt.');
    }
    const width = buffer.readUInt16LE(26) & 0x3fff;
    const height = buffer.readUInt16LE(28) & 0x3fff;
    return validatePositiveDimensions(width, height);
  }
  if (chunkHeader === 'VP8L') {
    if (buffer[20] !== 0x2f) {
      throw new Error('WebP VP8L header is corrupt.');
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
  throw new Error('WebP chunk format is unsupported or corrupt.');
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
      throw new Error('JPEG segment table is malformed.');
    }
    const isStartOfFrame =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isStartOfFrame) {
      if (segmentLength < 7) {
        throw new Error('JPEG SOF frame is truncated.');
      }
      const height = buffer.readUInt16BE(offset + 3);
      const width = buffer.readUInt16BE(offset + 5);
      return validatePositiveDimensions(width, height);
    }
    offset += segmentLength;
  }
  throw new Error('JPEG image is missing frame dimensions.');
}

function parseImageDimensionsBeforeDecode(
  buffer: Buffer,
  mimeType: RasterImageMimeType,
): ImageDimensions {
  switch (mimeType) {
    case 'image/png':
      return parsePngDimensions(buffer);
    case 'image/webp':
      return parseWebpDimensions(buffer);
    case 'image/gif':
      return parseGifDimensions(buffer);
    case 'image/jpeg':
      return parseJpegDimensions(buffer);
  }
}

function assertDimensionsWithinLimit(dimensions: ImageDimensions): void {
  if (
    dimensions.width > IMAGE_THUMBNAIL_MAX_SOURCE_EDGE ||
    dimensions.height > IMAGE_THUMBNAIL_MAX_SOURCE_EDGE ||
    dimensions.width * dimensions.height > IMAGE_THUMBNAIL_MAX_SOURCE_PIXELS
  ) {
    throw new Error(
      `Image dimensions ${dimensions.width}x${dimensions.height} exceed maximum allowed bounds (${IMAGE_THUMBNAIL_MAX_SOURCE_EDGE}px edge, ${IMAGE_THUMBNAIL_MAX_SOURCE_PIXELS} pixels).`,
    );
  }
}

/**
 * Parses JPEG `APP1` (`Exif\0\0`) TIFF IFD0 Orientation tag (`0x0112`, values `1..8`).
 * Returns `1` (normal orientation) when EXIF is absent, unsupported, or malformed.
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
      const segmentEnd = offset + 2 + segmentLength;
      const tiffStart = offset + 10;
      if (tiffStart + 8 > segmentEnd || tiffStart + 8 > buffer.length) {
        return 1;
      }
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
      const ifdStart = tiffStart + readU32(tiffStart + 4);
      if (ifdStart + 2 > segmentEnd || ifdStart + 2 > buffer.length) {
        return 1;
      }
      const entryCount = Math.min(readU16(ifdStart), 128);
      for (let i = 0; i < entryCount; i += 1) {
        const entryStart = ifdStart + 2 + i * 12;
        if (entryStart + 12 > segmentEnd || entryStart + 12 > buffer.length) {
          break;
        }
        if (
          readU16(entryStart) === 0x0112 &&
          readU16(entryStart + 2) === 3 &&
          readU32(entryStart + 4) === 1
        ) {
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

/**
 * Downscales an image buffer so its longest edge is at most `maxEdge` pixels
 * (preserving aspect ratio without enlargement), applies JPEG EXIF orientation into upright
 * pixels while stripping all container metadata via an RGBA round-trip, and encodes WebP via
 * Photon WebAssembly.
 *
 * Pre-decode container headers are checked against `IMAGE_THUMBNAIL_MAX_SOURCE_EDGE` and
 * `IMAGE_THUMBNAIL_MAX_SOURCE_PIXELS` to defend against decompression bombs.
 * Automatically frees all intermediate WASM allocations inside `finally` blocks.
 *
 * @param buffer - Raw raster image binary buffer (PNG, JPEG, WebP, or GIF).
 * @param maxEdge - Maximum allowed length in pixels for `Math.max(width, height)` (default 400).
 * @returns Compressed WebP thumbnail buffer.
 * @throws Error when `maxEdge` is invalid, headers are malformed/unsupported, dimensions exceed
 *   decompression-bomb guardrails, or Photon fails to decode the image.
 */
export const generateWebpThumbnail = async (
  buffer: Buffer,
  maxEdge = 400,
): Promise<Buffer> => {
  if (!Number.isFinite(maxEdge) || maxEdge <= 0) {
    throw new Error(`Thumbnail maxEdge must be a positive finite number (received ${maxEdge}).`);
  }
  if (buffer.length === 0) {
    throw new Error('Image buffer is empty.');
  }

  const mimeType = detectRasterImageMimeType(buffer);
  if (!mimeType) {
    throw new Error('Unsupported or corrupt image binary format.');
  }

  const headerDimensions = parseImageDimensionsBeforeDecode(buffer, mimeType);
  assertDimensionsWithinLimit(headerDimensions);

  const exifOrientation = mimeType === 'image/jpeg' ? extractJpegExifOrientation(buffer) : 1;

  let img: PhotonImage | null = null;
  let resized: PhotonImage | null = null;
  let cleanImage: PhotonImage | null = null;

  try {
    img = PhotonImage.new_from_byteslice(new Uint8Array(buffer));
    const actualDimensions = validatePositiveDimensions(img.get_width(), img.get_height());
    assertDimensionsWithinLimit(actualDimensions);

    const longestEdge = Math.max(actualDimensions.width, actualDimensions.height);
    let targetWidth = actualDimensions.width;
    let targetHeight = actualDimensions.height;
    if (longestEdge > maxEdge) {
      const scale = maxEdge / longestEdge;
      targetWidth = Math.max(1, Math.round(actualDimensions.width * scale));
      targetHeight = Math.max(1, Math.round(actualDimensions.height * scale));
      resized = resize(img, targetWidth, targetHeight, SamplingFilter.Triangle);
    }

    const sourceImage = resized ?? img;
    const oriented = applyExifOrientationToRgba(
      sourceImage.get_raw_pixels(),
      targetWidth,
      targetHeight,
      exifOrientation,
    );
    cleanImage = new PhotonImage(oriented.pixels, oriented.width, oriented.height);
    return Buffer.from(cleanImage.get_bytes_webp());
  } finally {
    if (cleanImage) {
      cleanImage.free();
    }
    if (resized) {
      resized.free();
    }
    if (img) {
      img.free();
    }
  }
};

/**
 * Strips all metadata (EXIF, GPS, camera model, author, editing software history)
 * from an image buffer by decoding into raw RGBA pixels and re-encoding with Photon WebAssembly.
 *
 * Automatically manages WASM memory allocation by calling .free().
 *
 * @param buffer - Original raw image buffer (PNG, JPEG, WebP, etc.)
 * @param mimeType - Optional MIME type or format hint ('image/png', 'image/jpeg', 'image/webp')
 * @returns Clean image Buffer containing pure pixel data without metadata chunks
 */
export const stripImageMetadata = async (
  buffer: Buffer,
  mimeType = 'image/png'
): Promise<Buffer> => {
  let img: PhotonImage | null = null;
  try {
    img = PhotonImage.new_from_byteslice(new Uint8Array(buffer));
    const normalizedMime = mimeType.toLowerCase();

    if (normalizedMime === 'image/jpeg' || normalizedMime === 'image/jpg') {
      const bytes = img.get_bytes_jpeg(95);
      return Buffer.from(bytes);
    }
    if (normalizedMime === 'image/webp') {
      const bytes = img.get_bytes_webp();
      return Buffer.from(bytes);
    }
    // Default to lossless PNG
    const bytes = img.get_bytes();
    return Buffer.from(bytes);
  } finally {
    if (img) {
      img.free();
    }
  }
};
