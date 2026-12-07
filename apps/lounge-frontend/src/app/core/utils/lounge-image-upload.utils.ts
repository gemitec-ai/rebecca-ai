import type { LoungeAttachmentAllowedMimeType } from '@rebecca/types';

/** Mirror constants kept browser-ESM-safe without pulling CJS runtime bundle into Angular. */
const CLIENT_MAX_BYTES = 5 * 1024 * 1024;
const CLIENT_MAX_FILES_PER_TURN = 1;
const CLIENT_ALLOWED_MIMES: readonly LoungeAttachmentAllowedMimeType[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
];
const CLIENT_ERROR_TOO_LARGE = 'ATTACHMENT_TOO_LARGE';
const CLIENT_ERROR_UNSUPPORTED_TYPE = 'ATTACHMENT_UNSUPPORTED_TYPE';
const CLIENT_ERROR_TOO_MANY_FILES = 'ATTACHMENT_TOO_MANY_FILES';
const CLIENT_ERROR_CORRUPT = 'ATTACHMENT_CORRUPT';

/** Structured outcome returned when validating user-selected image files before upload. */
export type LoungeClientAttachmentValidationResult =
  | { readonly ok: true; readonly file: File }
  | { readonly ok: false; readonly errorCode: string | null };

const ALLOWED_MIME_SET = new Set<string>([...CLIENT_ALLOWED_MIMES, 'image/jpg']);

function matchesRasterMagicBytes(bytes: Uint8Array): boolean {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return true;
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return true;
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return true;
  }
  return false;
}

async function readHeadBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  if (typeof FileReader !== 'undefined') {
    return new Promise<Uint8Array>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (reader.result instanceof ArrayBuffer) {
          resolve(new Uint8Array(reader.result));
          return;
        }
        resolve(new Uint8Array(0));
      };
      reader.onerror = () => reject(reader.error ?? new Error('Failed to read blob bytes'));
      reader.readAsArrayBuffer(blob);
    });
  }
  return new Uint8Array(0);
}

/**
 * Performs pre-flight validation on selected image files prior to previewing or sending:
 * - Allows at most 1 image per turn
 * - Rejects empty (`0B`) or oversized (`> 5MB`) payloads
 * - Enforces JPEG, PNG, or WebP via both MIME and leading 12-byte magic signatures (blocking SVG/GIF)
 */
export async function validateClientAttachmentSelection(
  filesInput: FileList | readonly File[] | null | undefined,
): Promise<LoungeClientAttachmentValidationResult> {
  const files = filesInput ? Array.from(filesInput) : [];
  if (files.length === 0) {
    return { ok: false, errorCode: null };
  }
  if (files.length > CLIENT_MAX_FILES_PER_TURN) {
    return { ok: false, errorCode: CLIENT_ERROR_TOO_MANY_FILES };
  }

  const file = files[0];
  if (!file || file.size <= 0) {
    return { ok: false, errorCode: CLIENT_ERROR_CORRUPT };
  }
  if (file.size > CLIENT_MAX_BYTES) {
    return { ok: false, errorCode: CLIENT_ERROR_TOO_LARGE };
  }

  const normalizedType = file.type.trim().toLowerCase();
  if (normalizedType && !ALLOWED_MIME_SET.has(normalizedType)) {
    return { ok: false, errorCode: CLIENT_ERROR_UNSUPPORTED_TYPE };
  }

  const bytes = await readHeadBytes(file.slice(0, 12));
  if (bytes.length > 0 && !matchesRasterMagicBytes(bytes)) {
    return { ok: false, errorCode: CLIENT_ERROR_UNSUPPORTED_TYPE };
  }

  return { ok: true, file };
}
