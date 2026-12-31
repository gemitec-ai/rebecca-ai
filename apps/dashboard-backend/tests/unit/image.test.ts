import {
  IMAGE_THUMBNAIL_MAX_SOURCE_EDGE,
  extractJpegExifOrientation,
  generateWebpThumbnail,
  stripImageMetadata,
} from '../../src/utils/image';
import { PhotonImage } from '@silvia-odwyer/photon-node';

function makeSolidImage(
  width: number,
  height: number,
  format: 'png' | 'jpeg' | 'webp' = 'png',
): Buffer {
  const rawData = new Uint8Array(width * height * 4);
  for (let i = 0; i < rawData.length; i += 4) {
    rawData[i] = 100;
    rawData[i + 1] = 150;
    rawData[i + 2] = 200;
    rawData[i + 3] = 255;
  }
  const img = new PhotonImage(rawData, width, height);
  try {
    if (format === 'jpeg') {
      return Buffer.from(img.get_bytes_jpeg(85));
    }
    if (format === 'webp') {
      return Buffer.from(img.get_bytes_webp());
    }
    return Buffer.from(img.get_bytes());
  } finally {
    img.free();
  }
}

function injectJpegExifOrientation(
  jpeg: Buffer,
  orientation: number,
  bigEndian = false,
): Buffer {
  const tiffHeader = Buffer.alloc(26);
  tiffHeader.write(bigEndian ? 'MM' : 'II', 0, 'ascii');
  if (bigEndian) {
    tiffHeader.writeUInt16BE(42, 2);
    tiffHeader.writeUInt32BE(8, 4);
    tiffHeader.writeUInt16BE(1, 8);
    tiffHeader.writeUInt16BE(0x0112, 10);
    tiffHeader.writeUInt16BE(3, 12);
    tiffHeader.writeUInt32BE(1, 14);
    tiffHeader.writeUInt16BE(orientation, 18);
  } else {
    tiffHeader.writeUInt16LE(42, 2);
    tiffHeader.writeUInt32LE(8, 4);
    tiffHeader.writeUInt16LE(1, 8);
    tiffHeader.writeUInt16LE(0x0112, 10);
    tiffHeader.writeUInt16LE(3, 12);
    tiffHeader.writeUInt32LE(1, 14);
    tiffHeader.writeUInt16LE(orientation, 18);
  }
  const exifPayload = Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), tiffHeader]);
  const app1 = Buffer.alloc(4 + exifPayload.length);
  app1[0] = 0xff;
  app1[1] = 0xe1;
  app1.writeUInt16BE(2 + exifPayload.length, 2);
  exifPayload.copy(app1, 4);
  return Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]);
}

function makeFakePngHeader(width: number, height: number): Buffer {
  const buf = Buffer.alloc(28);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function makeFakeWebpVp8xHeader(width: number, height: number): Buffer {
  const buf = Buffer.alloc(32);
  buf.write('RIFF', 0, 'ascii');
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  const w = width - 1;
  const h = height - 1;
  buf[24] = w & 0xff;
  buf[25] = (w >> 8) & 0xff;
  buf[26] = (w >> 16) & 0xff;
  buf[27] = h & 0xff;
  buf[28] = (h >> 8) & 0xff;
  buf[29] = (h >> 16) & 0xff;
  return buf;
}

function makeFakeJpegSofHeader(width: number, height: number): Buffer {
  return Buffer.from([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x11, 0x00,
  ]);
}

function makeFakeGifHeader(width: number, height: number): Buffer {
  const buf = Buffer.alloc(14);
  buf.write('GIF89a', 0, 'ascii');
  buf.writeUInt16LE(width, 6);
  buf.writeUInt16LE(height, 8);
  return buf;
}

describe('Image Utility (Photon WebAssembly)', () => {
  // 1x1 valid PNG base64
  const validPngBuffer = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  );

  it('converts an image with longest edge <= maxEdge to WebP without enlarging', async () => {
    const webpBuffer = await generateWebpThumbnail(validPngBuffer);

    expect(webpBuffer).toBeInstanceOf(Buffer);
    expect(webpBuffer.length).toBeGreaterThan(0);

    const decoded = PhotonImage.new_from_byteslice(new Uint8Array(webpBuffer));
    expect(decoded.get_width()).toBe(1);
    expect(decoded.get_height()).toBe(1);
    decoded.free();
  });

  it.each([
    { label: 'landscape', inW: 500, inH: 250, expectedW: 400, expectedH: 200 },
    { label: 'portrait', inW: 250, inH: 500, expectedW: 200, expectedH: 400 },
    { label: 'tall portrait', inW: 225, inH: 800, expectedW: 113, expectedH: 400 },
    { label: 'square', inW: 600, inH: 600, expectedW: 400, expectedH: 400 },
  ])(
    'constrains longest edge for $label image ($inWx$inH -> $expectedWx$expectedH) and converts to WebP',
    async ({ inW, inH, expectedW, expectedH }) => {
      const pngBytes = makeSolidImage(inW, inH, 'png');
      const resizedBuffer = await generateWebpThumbnail(pngBytes, 400);

      expect(resizedBuffer).toBeInstanceOf(Buffer);
      expect(resizedBuffer.length).toBeGreaterThan(0);

      const decoded = PhotonImage.new_from_byteslice(new Uint8Array(resizedBuffer));
      expect(decoded.get_width()).toBe(expectedW);
      expect(decoded.get_height()).toBe(expectedH);
      expect(Math.max(decoded.get_width(), decoded.get_height())).toBeLessThanOrEqual(400);
      decoded.free();
    },
  );

  it('decodes WebP input and constrains portrait dimensions', async () => {
    const webpInput = makeSolidImage(300, 600, 'webp');
    const thumb = await generateWebpThumbnail(webpInput, 400);
    const decoded = PhotonImage.new_from_byteslice(new Uint8Array(thumb));
    expect(decoded.get_width()).toBe(200);
    expect(decoded.get_height()).toBe(400);
    decoded.free();
  });

  it('applies JPEG EXIF orientation and strips Exif metadata from generated thumbnails', async () => {
    const landscape = makeSolidImage(600, 300, 'jpeg');
    expect(extractJpegExifOrientation(landscape)).toBe(1);

    const rotated6 = injectJpegExifOrientation(landscape, 6, false);
    expect(extractJpegExifOrientation(rotated6)).toBe(6);
    const thumb6 = await generateWebpThumbnail(rotated6, 400);
    expect(thumb6.includes(Buffer.from('Exif\0\0', 'ascii'))).toBe(false);
    const decoded6 = PhotonImage.new_from_byteslice(new Uint8Array(thumb6));
    expect(decoded6.get_width()).toBe(200);
    expect(decoded6.get_height()).toBe(400);
    decoded6.free();

    const rotated8 = injectJpegExifOrientation(landscape, 8, true);
    expect(extractJpegExifOrientation(rotated8)).toBe(8);
    const thumb8 = await generateWebpThumbnail(rotated8, 400);
    const decoded8 = PhotonImage.new_from_byteslice(new Uint8Array(thumb8));
    expect(decoded8.get_width()).toBe(200);
    expect(decoded8.get_height()).toBe(400);
    decoded8.free();
  });

  it.each([
    { label: 'PNG > max edge', payload: makeFakePngHeader(IMAGE_THUMBNAIL_MAX_SOURCE_EDGE + 1, 100) },
    { label: 'PNG > 64MP', payload: makeFakePngHeader(8500, 8500) },
    { label: 'WebP VP8X > max edge', payload: makeFakeWebpVp8xHeader(IMAGE_THUMBNAIL_MAX_SOURCE_EDGE + 1, 200) },
    { label: 'JPEG SOF0 > max edge', payload: makeFakeJpegSofHeader(200, IMAGE_THUMBNAIL_MAX_SOURCE_EDGE + 1) },
    { label: 'GIF > max edge', payload: makeFakeGifHeader(IMAGE_THUMBNAIL_MAX_SOURCE_EDGE + 1, 100) },
  ])('rejects decompression-bomb $label before WASM decode', async ({ payload }) => {
    await expect(generateWebpThumbnail(payload, 400)).rejects.toThrow(/exceed maximum allowed bounds/);
  });

  it('rejects empty buffer, invalid maxEdge, malformed headers, and corrupt buffers', async () => {
    await expect(generateWebpThumbnail(Buffer.alloc(0), 400)).rejects.toThrow(/empty/);
    await expect(generateWebpThumbnail(validPngBuffer, 0)).rejects.toThrow(/positive finite/);
    await expect(generateWebpThumbnail(validPngBuffer, Number.NaN)).rejects.toThrow(/positive finite/);
    await expect(generateWebpThumbnail(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]), 400)).rejects.toThrow(/malformed|truncated/);
    await expect(generateWebpThumbnail(Buffer.from('corrupt-non-image-binary-data'), 400)).rejects.toThrow(/Unsupported or corrupt/);
  });

  describe('stripImageMetadata', () => {
    it('strips metadata and returns valid clean PNG buffer by default', async () => {
      const cleanPng = await stripImageMetadata(validPngBuffer);
      expect(cleanPng).toBeInstanceOf(Buffer);
      expect(cleanPng.length).toBeGreaterThan(0);

      const decoded = PhotonImage.new_from_byteslice(new Uint8Array(cleanPng));
      expect(decoded.get_width()).toBe(1);
      expect(decoded.get_height()).toBe(1);
      decoded.free();
    });

    it('strips metadata and re-encodes to clean JPEG when requested', async () => {
      const cleanJpeg = await stripImageMetadata(validPngBuffer, 'image/jpeg');
      expect(cleanJpeg).toBeInstanceOf(Buffer);
      expect(cleanJpeg.length).toBeGreaterThan(0);

      const decoded = PhotonImage.new_from_byteslice(new Uint8Array(cleanJpeg));
      expect(decoded.get_width()).toBe(1);
      expect(decoded.get_height()).toBe(1);
      decoded.free();
    });

    it('strips metadata and re-encodes to clean WebP when requested', async () => {
      const cleanWebp = await stripImageMetadata(validPngBuffer, 'image/webp');
      expect(cleanWebp).toBeInstanceOf(Buffer);
      expect(cleanWebp.length).toBeGreaterThan(0);

      const decoded = PhotonImage.new_from_byteslice(new Uint8Array(cleanWebp));
      expect(decoded.get_width()).toBe(1);
      expect(decoded.get_height()).toBe(1);
      decoded.free();
    });

    it('throws error when stripping metadata on invalid image buffer', async () => {
      const corrupt = Buffer.from('not-an-image');
      await expect(stripImageMetadata(corrupt)).rejects.toThrow();
    });
  });
});
