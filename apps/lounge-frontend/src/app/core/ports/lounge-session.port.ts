import type {
  LoungeMessage,
  LoungeMessageListResponseDto,
  LoungePaginationQueryDto,
  LoungeSendMessageRequestDto,
  LoungeSendMessageResponseDto,
  LoungeSession,
} from '@rebecca/types';

/**
 * Hexagonal port abstracting the user's single persistent Private Lounge chat session and turn transmission.
 */
export abstract class LoungeSessionPort {
  /** Retrieves (or initializes) the signed-in user's single continuous Private Lounge conversation session. */
  public abstract getSession(): Promise<LoungeSession>;

  /** Retrieves paginated chat turns for the user's single session in chronological display order. */
  public abstract listMessages(
    query?: LoungePaginationQueryDto,
  ): Promise<LoungeMessageListResponseDto>;

  /** Sends a user message (and optional single attached image) and returns the assistant reply with updated quota. */
  public abstract sendMessage(
    request: LoungeSendMessageRequestDto,
    attachmentFile?: File,
  ): Promise<LoungeSendMessageResponseDto>;

  /** Deletes an owned `USER` message and returns its persisted content-free tombstone DTO. */
  public abstract deleteMessage(messageId: string): Promise<LoungeMessage>;
}
