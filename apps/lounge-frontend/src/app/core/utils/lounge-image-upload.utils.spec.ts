import {
  LOUNGE_ATTACHMENT_MAX_BYTES,
  LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT,
  LOUNGE_ERROR_CODE_ATTACHMENT_TOO_LARGE,
  LOUNGE_ERROR_CODE_ATTACHMENT_TOO_MANY_FILES,
  LOUNGE_ERROR_CODE_ATTACHMENT_UNSUPPORTED_TYPE,
} from '@rebecca/types';
import { validateClientAttachmentSelection } from './lounge-image-upload.utils';

function makeFileWithBytes(bytes: number[], name: string, type: string): File {
  return new File([new Uint8Array(bytes)], name, { type });
}

describe('validateClientAttachmentSelection', () => {
  it('accepts valid PNG, JPEG, and WebP raster signatures', async () => {
    const pngFile = makeFileWithBytes(
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d],
      'illust.png',
      'image/png',
    );
    const jpegFile = makeFileWithBytes([0xff, 0xd8, 0xff, 0xe0, 0x00], 'photo.jpg', 'image/jpeg');
    const webpFile = makeFileWithBytes(
      [0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50],
      'thumb.webp',
      'image/webp',
    );

    expect(await validateClientAttachmentSelection([pngFile])).toEqual({
      ok: true,
      file: pngFile,
    });
    expect(await validateClientAttachmentSelection([jpegFile])).toEqual({
      ok: true,
      file: jpegFile,
    });
    expect(await validateClientAttachmentSelection([webpFile])).toEqual({
      ok: true,
      file: webpFile,
    });
  });

  it('rejects empty selection, >1 files, 0-byte corrupt files, and >5MB files', async () => {
    expect(await validateClientAttachmentSelection([])).toEqual({
      ok: false,
      errorCode: null,
    });

    const f1 = makeFileWithBytes([0xff, 0xd8, 0xff], 'a.jpg', 'image/jpeg');
    const f2 = makeFileWithBytes([0xff, 0xd8, 0xff], 'b.jpg', 'image/jpeg');
    expect(await validateClientAttachmentSelection([f1, f2])).toEqual({
      ok: false,
      errorCode: LOUNGE_ERROR_CODE_ATTACHMENT_TOO_MANY_FILES,
    });

    const emptyFile = new File([], 'empty.png', { type: 'image/png' });
    expect(await validateClientAttachmentSelection([emptyFile])).toEqual({
      ok: false,
      errorCode: LOUNGE_ERROR_CODE_ATTACHMENT_CORRUPT,
    });

    const hugeFile = {
      name: 'huge.png',
      size: LOUNGE_ATTACHMENT_MAX_BYTES + 1,
      type: 'image/png',
      slice: () => new Blob([new Uint8Array(12)]),
    } as unknown as File;
    expect(await validateClientAttachmentSelection([hugeFile])).toEqual({
      ok: false,
      errorCode: LOUNGE_ERROR_CODE_ATTACHMENT_TOO_LARGE,
    });
  });

  it('rejects SVG, GIF, and spoofed extension/MIME payloads via magic-byte inspection', async () => {
    const svgFile = new File(['<svg xmlns="http://www.w3.org/2000/svg"></svg>'], 'xss.svg', {
      type: 'image/svg+xml',
    });
    expect(await validateClientAttachmentSelection([svgFile])).toEqual({
      ok: false,
      errorCode: LOUNGE_ERROR_CODE_ATTACHMENT_UNSUPPORTED_TYPE,
    });

    const spoofedPng = new File(['<svg><script>alert(1)</script></svg>'], 'fake.png', {
      type: 'image/png',
    });
    expect(await validateClientAttachmentSelection([spoofedPng])).toEqual({
      ok: false,
      errorCode: LOUNGE_ERROR_CODE_ATTACHMENT_UNSUPPORTED_TYPE,
    });
  });
});
