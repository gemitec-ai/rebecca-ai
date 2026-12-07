/**
 * Hexagonal port for streaming authenticated user-uploaded attachment thumbnails via the BFF proxy.
 */
export abstract class LoungeAttachmentPort {
  /** Fetches the owner-authorized WebP thumbnail binary blob for `attachmentId`. */
  abstract fetchAttachmentBlob(attachmentId: string): Promise<Blob>;
}
