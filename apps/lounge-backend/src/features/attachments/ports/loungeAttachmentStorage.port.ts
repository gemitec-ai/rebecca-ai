/**
 * Storage port isolating Private Lounge user-uploaded WebP thumbnails from concrete object stores.
 */
export interface ILoungeAttachmentStoragePort {
  /** Persists normalized `image/webp` bytes under private path `lounge-attachments/{uid}/{id}.webp`. */
  saveWebpObject(gcsPath: string, buffer: Buffer): Promise<void>;
  /** Retrieves WebP bytes from `gcsPath`, or `null` if the object does not exist. */
  readWebpObject(gcsPath: string): Promise<Buffer | null>;
  /** Deletes `gcsPath` idempotently (no error when already absent). */
  deleteObject(gcsPath: string): Promise<void>;
  /** Optionally removes all stored objects sharing a user-scoped prefix (`lounge-attachments/{uid}/`). */
  deletePrefix?(prefix: string): Promise<void>;
}
