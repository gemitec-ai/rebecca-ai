import { publishPost } from '../../../src/core/postPublisher';
import type { ImageDocWithId } from '../../../src/types';
import { createMockDeps } from './testUtils';

const makeImageDoc = (overrides: Pick<ImageDocWithId, 'id' | 'url' | 'caption'>): ImageDocWithId => ({
  ...overrides,
  embedding: [0.1, 0.2],
  lastUsedAt: null,
  useCount: 0,
});

describe('PostPublisher Unit Tests', () => {
  let deps: ReturnType<typeof createMockDeps>;

  beforeEach(() => {
    deps = createMockDeps();
  });

  it('should publish top-level tweet with attached matchedIllustration', async () => {
    (deps.storage.downloadImage as jest.Mock).mockResolvedValue(Buffer.from('fake'));
    (deps.xApi.uploadMedia as jest.Mock).mockResolvedValue('media_123');
    (deps.xApi.tweet as jest.Mock).mockResolvedValue({ data: { id: 'tweet_123' } });

    const result = await publishPost(deps, {
      text: '今日も一日お疲れ様♡ #全肯定AIレベッカ',
      matchedIllustration: makeImageDoc({
        id: 'img_1',
        url: 'https://storage.googleapis.com/test.png',
        caption: 'smiling character in café',
      }),
    });

    expect(result.text).toBe('今日も一日お疲れ様♡ #全肯定AIレベッカ');
    expect(result.attachedMedia).toBe(true);
    expect(result.tweetId).toBe('tweet_123');
    expect(result.mediaUrls).toEqual(['https://storage.googleapis.com/test.png']);
    expect(result.assetId).toBe('img_1');
    expect(result.mediaCaption).toBe('smiling character in café');

    expect(deps.geminiEmbedding.generateEmbedding).not.toHaveBeenCalled();
    expect(deps.assetRepo.findImagesByVector).not.toHaveBeenCalled();
    expect(deps.storage.downloadImage).toHaveBeenCalledWith('https://storage.googleapis.com/test.png');
    expect(deps.xApi.uploadMedia).toHaveBeenCalledWith(expect.any(Buffer), 'image/png');
    expect(deps.assetRepo.updateImageLastUsed).toHaveBeenCalledWith('img_1');
    expect(deps.xApi.tweet).toHaveBeenCalledWith(
      '今日も一日お疲れ様♡ #全肯定AIレベッカ',
      { mediaIds: ['media_123'] },
    );
    expect(deps.timelineRepo.getTimelineSummary).not.toHaveBeenCalled();
    expect(deps.timelineRepo.saveTimelinePost).not.toHaveBeenCalled();
  });

  it('should publish replyToMention with attachImage: false (ignoring matchedIllustration)', async () => {
    (deps.xApi.replyToMention as jest.Mock).mockResolvedValue({ data: { id: 'reply_tweet_999' } });

    const result = await publishPost(deps, {
      text: '@user その調子よ♡',
      inReplyToTweetId: 'in_reply_123',
      attachImage: false,
      matchedIllustration: makeImageDoc({
        id: 'img_ignored',
        url: 'https://storage.googleapis.com/ignored.png',
        caption: 'ignored illustration',
      }),
    });

    expect(result.tweetId).toBe('reply_tweet_999');
    expect(result.attachedMedia).toBe(false);
    expect(result.mediaUrls).toEqual([]);
    expect(result.assetId).toBeUndefined();

    expect(deps.storage.downloadImage).not.toHaveBeenCalled();
    expect(deps.xApi.uploadMedia).not.toHaveBeenCalled();
    expect(deps.assetRepo.updateImageLastUsed).not.toHaveBeenCalled();

    expect(deps.xApi.replyToMention).toHaveBeenCalledWith(
      'in_reply_123',
      '@user その調子よ♡',
    );
    expect(deps.xApi.tweet).not.toHaveBeenCalled();
  });

  it('should publish text-only post when matchedIllustration is omitted', async () => {
    (deps.xApi.tweet as jest.Mock).mockResolvedValue({ data: { id: 'tweet_text_only' } });

    const result = await publishPost(deps, {
      text: 'ニュース投稿 #全肯定AIレベッカ',
    });

    expect(result.attachedMedia).toBe(false);
    expect(result.mediaUrls).toEqual([]);
    expect(result.assetId).toBeUndefined();
    expect(deps.storage.downloadImage).not.toHaveBeenCalled();
    expect(deps.xApi.uploadMedia).not.toHaveBeenCalled();
    expect(deps.xApi.tweet).toHaveBeenCalledWith('ニュース投稿 #全肯定AIレベッカ', { mediaIds: [] });
  });

  it('should publish in-reply-to tweet with media when attachImage is true and matchedIllustration is supplied', async () => {
    (deps.storage.downloadImage as jest.Mock).mockResolvedValue(Buffer.from('gif-bytes'));
    (deps.xApi.uploadMedia as jest.Mock).mockResolvedValue('media_reply_gif');
    (deps.xApi.replyToMention as jest.Mock).mockResolvedValue({ data: { id: 'reply_with_image_id' } });

    const result = await publishPost(deps, {
      text: '@user 画像付きで返信するわね！',
      inReplyToTweetId: 'mention_target_456',
      attachImage: true,
      matchedIllustration: makeImageDoc({
        id: 'img_reply_1',
        url: 'https://storage.googleapis.com/reply.gif',
        caption: 'smiling wave',
      }),
    });

    expect(result.attachedMedia).toBe(true);
    expect(result.tweetId).toBe('reply_with_image_id');
    expect(result.mediaUrls).toEqual(['https://storage.googleapis.com/reply.gif']);
    expect(result.assetId).toBe('img_reply_1');
    expect(deps.xApi.uploadMedia).toHaveBeenCalledWith(expect.any(Buffer), 'image/gif');
    expect(deps.xApi.replyToMention).toHaveBeenCalledWith(
      'mention_target_456',
      '@user 画像付きで返信するわね！',
      { mediaIds: ['media_reply_gif'] },
    );
  });

  it('should fall back gracefully to text-only post when optional media download or upload fails or returns empty mediaId', async () => {
    (deps.storage.downloadImage as jest.Mock).mockRejectedValueOnce(new Error('GCS 503 Unavailable'));
    (deps.xApi.tweet as jest.Mock).mockResolvedValueOnce({ data: { id: 'tweet_fallback_download' } });

    const downloadFallback = await publishPost(deps, {
      text: '画像取得失敗時 #全肯定AIレベッカ',
      attachImage: true,
      matchedIllustration: makeImageDoc({
        id: 'img_dl_err',
        url: 'https://storage.googleapis.com/music.png',
        caption: 'music dj scene',
      }),
    });

    expect(downloadFallback.attachedMedia).toBe(false);
    expect(downloadFallback.assetId).toBeUndefined();
    expect(downloadFallback.tweetId).toBe('tweet_fallback_download');
    expect(deps.xApi.uploadMedia).not.toHaveBeenCalled();
    expect(deps.xApi.tweet).toHaveBeenCalledWith('画像取得失敗時 #全肯定AIレベッカ', { mediaIds: [] });

    jest.clearAllMocks();
    (deps.storage.downloadImage as jest.Mock).mockResolvedValue(Buffer.from('fake'));
    (deps.xApi.uploadMedia as jest.Mock).mockRejectedValue(new Error('X API Media Upload Failed'));
    (deps.xApi.tweet as jest.Mock).mockResolvedValueOnce({ data: { id: 'tweet_fallback_upload' } });

    const uploadFallback = await publishPost(deps, {
      text: '画像アップロード失敗時 #全肯定AIレベッカ',
      attachImage: true,
      matchedIllustration: makeImageDoc({
        id: 'img_music',
        url: 'https://storage.googleapis.com/music.png',
        caption: 'music dj scene',
      }),
    });

    expect(uploadFallback.attachedMedia).toBe(false);
    expect(uploadFallback.assetId).toBeUndefined();
    expect(deps.xApi.tweet).toHaveBeenCalledWith('画像アップロード失敗時 #全肯定AIレベッカ', { mediaIds: [] });

    jest.clearAllMocks();
    (deps.storage.downloadImage as jest.Mock).mockResolvedValue(Buffer.from('fake'));
    (deps.xApi.uploadMedia as jest.Mock).mockResolvedValue(null);
    (deps.xApi.tweet as jest.Mock).mockResolvedValueOnce({ data: { id: 'tweet_null_media' } });

    const nullMediaFallback = await publishPost(deps, {
      text: 'Null media fallback',
      matchedIllustration: makeImageDoc({
        id: 'img_null',
        url: 'https://storage.googleapis.com/null.png',
        caption: 'smiling',
      }),
    });
    expect(nullMediaFallback.attachedMedia).toBe(false);
    expect(nullMediaFallback.assetId).toBeUndefined();
    expect(deps.assetRepo.updateImageLastUsed).not.toHaveBeenCalled();
  });

  it('should still succeed without throwing if updateImageLastUsed fails after xApi.tweet publishes', async () => {
    (deps.storage.downloadImage as jest.Mock).mockResolvedValue(Buffer.from('fake'));
    (deps.xApi.uploadMedia as jest.Mock).mockResolvedValue('media_cool');
    (deps.xApi.tweet as jest.Mock).mockResolvedValueOnce({ data: { id: 'tweet_posted_ok' } });
    (deps.assetRepo.updateImageLastUsed as jest.Mock).mockRejectedValueOnce(new Error('Firestore transient error'));

    const res = await publishPost(deps, {
      text: 'Posted before cooldown fail',
      matchedIllustration: makeImageDoc({
        id: 'img_cooldown_err',
        url: 'https://storage.googleapis.com/cool.png',
        caption: 'coffee',
      }),
    });
    expect(res.tweetId).toBe('tweet_posted_ok');
    expect(res.attachedMedia).toBe(true);
    expect(res.assetId).toBe('img_cooldown_err');
  });

  it('should not mark image as used if xApi.tweet throws, should parse MIME with query strings, and should omit mediaIds when poll is present', async () => {
    (deps.storage.downloadImage as jest.Mock).mockResolvedValue(Buffer.from('webp-bytes'));
    (deps.xApi.uploadMedia as jest.Mock).mockResolvedValue('media_webp');
    (deps.xApi.tweet as jest.Mock).mockRejectedValueOnce(new Error('X API 503'));

    await expect(
      publishPost(deps, {
        text: 'Night café vibes',
        matchedIllustration: makeImageDoc({
          id: 'img_webp',
          url: 'https://storage.googleapis.com/asset.webp?alt=media&token=xyz',
          caption: 'evening café',
        }),
      }),
    ).rejects.toThrow('X API 503');

    expect(deps.xApi.uploadMedia).toHaveBeenCalledWith(expect.any(Buffer), 'image/webp');
    expect(deps.assetRepo.updateImageLastUsed).not.toHaveBeenCalled();

    jest.clearAllMocks();
    (deps.xApi.tweet as jest.Mock).mockResolvedValueOnce({ data: { id: 'tweet_poll' } });
    await publishPost(deps, {
      text: 'Choose one!',
      matchedIllustration: makeImageDoc({
        id: 'img_poll_ignored',
        url: 'https://storage.googleapis.com/ignored.png',
        caption: 'should be ignored for polls',
      }),
      poll: { options: ['A', 'B', 'C'], durationMinutes: 60 },
    });
    expect(deps.storage.downloadImage).not.toHaveBeenCalled();
    expect(deps.xApi.tweet).toHaveBeenCalledWith('Choose one!', {
      poll: { options: ['A', 'B', 'C'], durationMinutes: 60 },
    });
  });
});
