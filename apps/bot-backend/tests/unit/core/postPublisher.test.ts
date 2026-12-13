import { publishPost } from '../../../src/core/postPublisher';
import { createMockDeps } from './testUtils';

describe('PostPublisher Unit Tests', () => {
  let deps: ReturnType<typeof createMockDeps>;

  beforeEach(() => {
    deps = createMockDeps();
  });

  it('should publish top-level tweet with attached image when inline imageQuery finds and batch-judge selects candidate', async () => {
    (deps.gemini.generateEmbedding as jest.Mock).mockResolvedValue([0.1, 0.2]);
    (deps.firestore.findImagesByVector as jest.Mock).mockResolvedValue([
      {
        id: 'img_1',
        url: 'https://storage.googleapis.com/test.png',
        caption: 'smiling character in café',
      },
    ]);
    (deps.gemini.selectRelevantImageCandidate as jest.Mock).mockResolvedValue(0);
    (deps.storage.downloadImage as jest.Mock).mockResolvedValue(Buffer.from('fake'));
    (deps.xApi.uploadMedia as jest.Mock).mockResolvedValue('media_123');
    (deps.xApi.tweet as jest.Mock).mockResolvedValue({ data: { id: 'tweet_123' } });

    const result = await publishPost(deps, {
      text: '今日も一日お疲れ様♡ #全肯定AIレベッカ',
      imageQuery: 'カフェで優しく微笑むキャラクター',
    });

    expect(result.text).toBe('今日も一日お疲れ様♡ #全肯定AIレベッカ');
    expect(result.attachedMedia).toBe(true);
    expect(result.tweetId).toBe('tweet_123');
    expect(result.mediaUrls).toEqual(['https://storage.googleapis.com/test.png']);
    expect(result.assetId).toBe('img_1');
    expect(result.mediaCaption).toBe('smiling character in café');

    expect(deps.gemini.generateEmbedding).toHaveBeenCalledWith('カフェで優しく微笑むキャラクター');
    expect(deps.firestore.findImagesByVector).toHaveBeenCalledWith([0.1, 0.2], undefined, 3);
    expect(deps.gemini.selectRelevantImageCandidate).toHaveBeenCalledWith(
      '今日も一日お疲れ様♡ #全肯定AIレベッカ',
      [{ caption: 'smiling character in café' }],
    );
    expect(deps.xApi.uploadMedia).toHaveBeenCalledWith(expect.any(Buffer), 'image/png');
    expect(deps.firestore.updateImageLastUsed).toHaveBeenCalledWith('img_1');
    expect(deps.xApi.tweet).toHaveBeenCalledWith(
      '今日も一日お疲れ様♡ #全肯定AIレベッカ',
      { mediaIds: ['media_123'] },
    );
    expect(deps.firestore.getTimelineSummary).not.toHaveBeenCalled();
    expect(deps.firestore.saveTimelinePost).not.toHaveBeenCalled();
  });

  it('should select non-first candidate returned by single-call batch judge', async () => {
    (deps.gemini.generateEmbedding as jest.Mock).mockResolvedValue([0.1, 0.2]);
    (deps.firestore.findImagesByVector as jest.Mock).mockResolvedValue([
      {
        id: 'img_rejected_1',
        url: 'https://storage.googleapis.com/rejected.png',
        caption: 'unrelated beach',
      },
      {
        id: 'img_approved_2',
        url: 'https://storage.googleapis.com/approved.png',
        caption: 'guitar playing scene',
      },
      {
        id: 'img_rejected_3',
        url: 'https://storage.googleapis.com/rejected3.png',
        caption: 'winter snow',
      },
    ]);
    (deps.gemini.selectRelevantImageCandidate as jest.Mock).mockResolvedValue(1);
    (deps.storage.downloadImage as jest.Mock).mockResolvedValue(Buffer.from('fake'));
    (deps.xApi.uploadMedia as jest.Mock).mockResolvedValue('media_cascade');
    (deps.xApi.tweet as jest.Mock).mockResolvedValue({ data: { id: 'tweet_cascade' } });

    const result = await publishPost(deps, {
      text: 'ライブ最高だったわ！ #全肯定AIレベッカ',
      imageQuery: 'ギターを演奏するライブシーン',
    });

    expect(result.attachedMedia).toBe(true);
    expect(result.assetId).toBe('img_approved_2');
    expect(result.mediaUrls).toEqual(['https://storage.googleapis.com/approved.png']);
    expect(deps.gemini.selectRelevantImageCandidate).toHaveBeenCalledTimes(1);
    expect(deps.gemini.selectRelevantImageCandidate).toHaveBeenCalledWith(
      'ライブ最高だったわ！ #全肯定AIレベッカ',
      [
        { caption: 'unrelated beach' },
        { caption: 'guitar playing scene' },
        { caption: 'winter snow' },
      ],
    );
    expect(deps.firestore.updateImageLastUsed).toHaveBeenCalledWith('img_approved_2');
    expect(deps.xApi.uploadMedia).toHaveBeenCalledWith(expect.any(Buffer), 'image/png');
  });

  it('should publish replyToMention with attachImage: false (bypassing image lookup completely)', async () => {
    (deps.xApi.replyToMention as jest.Mock).mockResolvedValue({ data: { id: 'reply_tweet_999' } });

    const result = await publishPost(deps, {
      text: '@user その調子よ♡',
      inReplyToTweetId: 'in_reply_123',
      attachImage: false,
      imageQuery: 'ignored when attachImage false',
    });

    expect(result.tweetId).toBe('reply_tweet_999');
    expect(result.attachedMedia).toBe(false);
    expect(result.mediaUrls).toEqual([]);
    expect(result.assetId).toBeUndefined();

    expect(deps.gemini.generateEmbedding).not.toHaveBeenCalled();
    expect(deps.firestore.findImagesByVector).not.toHaveBeenCalled();
    expect(deps.gemini.selectRelevantImageCandidate).not.toHaveBeenCalled();
    expect(deps.xApi.uploadMedia).not.toHaveBeenCalled();

    expect(deps.xApi.replyToMention).toHaveBeenCalledWith(
      'in_reply_123',
      '@user その調子よ♡',
    );
    expect(deps.xApi.tweet).not.toHaveBeenCalled();
  });

  it('should publish text-only post when batch judge returns null', async () => {
    (deps.gemini.generateEmbedding as jest.Mock).mockResolvedValue([0.1]);
    (deps.firestore.findImagesByVector as jest.Mock).mockResolvedValue([
      {
        id: 'img_cand_1',
        url: 'https://storage.googleapis.com/cand1.jpg',
        caption: 'beach scene',
      },
      {
        id: 'img_cand_2',
        url: 'https://storage.googleapis.com/cand2.jpg',
        caption: 'halloween outfit',
      },
    ]);
    (deps.gemini.selectRelevantImageCandidate as jest.Mock).mockResolvedValue(null);
    (deps.xApi.tweet as jest.Mock).mockResolvedValue({ data: { id: 'tweet_text_only' } });

    const result = await publishPost(deps, {
      text: 'ニュース投稿 #全肯定AIレベッカ',
      imageQuery: 'ニュースを語る室内シーン',
    });

    expect(result.attachedMedia).toBe(false);
    expect(result.mediaUrls).toEqual([]);
    expect(deps.gemini.selectRelevantImageCandidate).toHaveBeenCalledTimes(1);
    expect(deps.xApi.uploadMedia).not.toHaveBeenCalled();
    expect(deps.xApi.tweet).toHaveBeenCalledWith('ニュース投稿 #全肯定AIレベッカ', { mediaIds: [] });
  });

  it('should publish text-only post when imageQuery is omitted or blank', async () => {
    (deps.xApi.tweet as jest.Mock).mockResolvedValue({ data: { id: 'tweet_no_query' } });

    const result = await publishPost(deps, {
      text: '独り言 #全肯定AIレベッカ',
      imageQuery: '   ',
    });

    expect(result.attachedMedia).toBe(false);
    expect(deps.gemini.generateEmbedding).not.toHaveBeenCalled();
    expect(deps.firestore.findImagesByVector).not.toHaveBeenCalled();
    expect(deps.xApi.tweet).toHaveBeenCalledWith('独り言 #全肯定AIレベッカ', { mediaIds: [] });
  });

  it('should publish in-reply-to tweet with media when attachImage is true and image is selected', async () => {
    (deps.gemini.generateEmbedding as jest.Mock).mockResolvedValue([0.1, 0.2]);
    (deps.firestore.findImagesByVector as jest.Mock).mockResolvedValue([
      {
        id: 'img_reply_1',
        url: 'https://storage.googleapis.com/reply.gif',
      },
    ]);
    (deps.gemini.selectRelevantImageCandidate as jest.Mock).mockResolvedValue(0);
    (deps.storage.downloadImage as jest.Mock).mockResolvedValue(Buffer.from('gif-bytes'));
    (deps.xApi.uploadMedia as jest.Mock).mockResolvedValue('media_reply_gif');
    (deps.xApi.replyToMention as jest.Mock).mockResolvedValue({ data: { id: 'reply_with_image_id' } });

    const result = await publishPost(deps, {
      text: '@user 画像付きで返信するわね！',
      inReplyToTweetId: 'mention_target_456',
      attachImage: true,
      imageQuery: '笑顔で手を振る姿',
    });

    expect(result.attachedMedia).toBe(true);
    expect(result.tweetId).toBe('reply_with_image_id');
    expect(result.mediaUrls).toEqual(['https://storage.googleapis.com/reply.gif']);
    expect(deps.xApi.uploadMedia).toHaveBeenCalledWith(expect.any(Buffer), 'image/gif');
    expect(deps.xApi.replyToMention).toHaveBeenCalledWith(
      'mention_target_456',
      '@user 画像付きで返信するわね！',
      { mediaIds: ['media_reply_gif'] },
    );
  });

  it('should fall back gracefully to text-only post when optional illustration matching or upload fails', async () => {
    (deps.gemini.generateEmbedding as jest.Mock).mockResolvedValue([0.1, 0.2]);
    (deps.firestore.findImagesByVector as jest.Mock).mockResolvedValue([
      {
        id: 'img_music',
        url: 'https://storage.googleapis.com/music.png',
        caption: 'music dj scene',
      },
    ]);
    (deps.gemini.selectRelevantImageCandidate as jest.Mock).mockRejectedValue(
      new Error('Google API 500 Internal Error'),
    );
    (deps.xApi.tweet as jest.Mock).mockResolvedValueOnce({ data: { id: 'tweet_fallback_judge' } });

    const judgeFallback = await publishPost(deps, {
      text: '国際音楽の日ね♡ #全肯定AIレベッカ',
      attachImage: true,
      imageQuery: '音楽を楽しむ姿',
    });

    expect(judgeFallback.attachedMedia).toBe(false);
    expect(judgeFallback.tweetId).toBe('tweet_fallback_judge');
    expect(deps.xApi.uploadMedia).not.toHaveBeenCalled();
    expect(deps.xApi.tweet).toHaveBeenCalledWith('国際音楽の日ね♡ #全肯定AIレベッカ', { mediaIds: [] });

    jest.clearAllMocks();
    (deps.gemini.generateEmbedding as jest.Mock).mockResolvedValue([]);
    (deps.xApi.tweet as jest.Mock).mockResolvedValueOnce({ data: { id: 'tweet_fallback_embed' } });

    const embedFallback = await publishPost(deps, {
      text: '空の埋め込みフォールバック #全肯定AIレベッカ',
      attachImage: true,
      imageQuery: 'music query',
    });

    expect(embedFallback.attachedMedia).toBe(false);
    expect(deps.firestore.findImagesByVector).not.toHaveBeenCalled();
    expect(deps.xApi.tweet).toHaveBeenCalledWith('空の埋め込みフォールバック #全肯定AIレベッカ', { mediaIds: [] });

    jest.clearAllMocks();
    (deps.gemini.generateEmbedding as jest.Mock).mockResolvedValue([0.1, 0.2]);
    (deps.firestore.findImagesByVector as jest.Mock).mockResolvedValue([
      {
        id: 'img_music',
        url: 'https://storage.googleapis.com/music.png',
        caption: 'music dj scene',
      },
    ]);
    (deps.gemini.selectRelevantImageCandidate as jest.Mock).mockResolvedValue(0);
    (deps.storage.downloadImage as jest.Mock).mockResolvedValue(Buffer.from('fake'));
    (deps.xApi.uploadMedia as jest.Mock).mockRejectedValue(new Error('X API Media Upload Failed'));
    (deps.xApi.tweet as jest.Mock).mockResolvedValueOnce({ data: { id: 'tweet_fallback_upload' } });

    const uploadFallback = await publishPost(deps, {
      text: '画像アップロード失敗時 #全肯定AIレベッカ',
      attachImage: true,
      imageQuery: 'music query',
    });

    expect(uploadFallback.attachedMedia).toBe(false);
    expect(deps.xApi.tweet).toHaveBeenCalledWith('画像アップロード失敗時 #全肯定AIレベッカ', { mediaIds: [] });

    // Null mediaId also falls back cleanly to text-only without keeping assetId
    jest.clearAllMocks();
    (deps.gemini.generateEmbedding as jest.Mock).mockResolvedValue([0.1, 0.2]);
    (deps.firestore.findImagesByVector as jest.Mock).mockResolvedValue([
      { id: 'img_null', url: 'https://storage.googleapis.com/null.png', caption: 'smiling' },
    ]);
    (deps.gemini.selectRelevantImageCandidate as jest.Mock).mockResolvedValue(0);
    (deps.storage.downloadImage as jest.Mock).mockResolvedValue(Buffer.from('fake'));
    (deps.xApi.uploadMedia as jest.Mock).mockResolvedValue(null);
    (deps.xApi.tweet as jest.Mock).mockResolvedValueOnce({ data: { id: 'tweet_null_media' } });

    const nullMediaFallback = await publishPost(deps, {
      text: 'Null media fallback',
      imageQuery: '笑顔',
    });
    expect(nullMediaFallback.attachedMedia).toBe(false);
    expect(nullMediaFallback.assetId).toBeUndefined();
    expect(deps.firestore.updateImageLastUsed).not.toHaveBeenCalled();
  });

  it('should still succeed without throwing if updateImageLastUsed fails after xApi.tweet publishes', async () => {
    (deps.gemini.generateEmbedding as jest.Mock).mockResolvedValue([0.1, 0.2]);
    (deps.firestore.findImagesByVector as jest.Mock).mockResolvedValue([
      { id: 'img_cooldown_err', url: 'https://storage.googleapis.com/cool.png', caption: 'coffee' },
    ]);
    (deps.gemini.selectRelevantImageCandidate as jest.Mock).mockResolvedValue(0);
    (deps.storage.downloadImage as jest.Mock).mockResolvedValue(Buffer.from('fake'));
    (deps.xApi.uploadMedia as jest.Mock).mockResolvedValue('media_cool');
    (deps.xApi.tweet as jest.Mock).mockResolvedValueOnce({ data: { id: 'tweet_posted_ok' } });
    (deps.firestore.updateImageLastUsed as jest.Mock).mockRejectedValueOnce(new Error('Firestore transient error'));

    const res = await publishPost(deps, {
      text: 'Posted before cooldown fail',
      imageQuery: 'コーヒー',
    });
    expect(res.tweetId).toBe('tweet_posted_ok');
    expect(res.attachedMedia).toBe(true);
    expect(res.assetId).toBe('img_cooldown_err');
  });

  it('should not mark image as used if xApi.tweet throws, should parse MIME with query strings, and should omit mediaIds when poll is present', async () => {
    (deps.gemini.generateEmbedding as jest.Mock).mockResolvedValue([0.1, 0.2]);
    (deps.firestore.findImagesByVector as jest.Mock).mockResolvedValue([
      {
        id: 'img_webp',
        url: 'https://storage.googleapis.com/asset.webp?alt=media&token=xyz',
        caption: 'evening café',
      },
    ]);
    (deps.gemini.selectRelevantImageCandidate as jest.Mock).mockResolvedValue(0);
    (deps.storage.downloadImage as jest.Mock).mockResolvedValue(Buffer.from('webp-bytes'));
    (deps.xApi.uploadMedia as jest.Mock).mockResolvedValue('media_webp');
    (deps.xApi.tweet as jest.Mock).mockRejectedValueOnce(new Error('X API 503'));

    await expect(
      publishPost(deps, {
        text: 'Night café vibes',
        imageQuery: '夜のカフェ',
      }),
    ).rejects.toThrow('X API 503');

    expect(deps.xApi.uploadMedia).toHaveBeenCalledWith(expect.any(Buffer), 'image/webp');
    expect(deps.firestore.updateImageLastUsed).not.toHaveBeenCalled();

    // Empty vector matches should skip batch judge cleanly
    jest.clearAllMocks();
    (deps.gemini.generateEmbedding as jest.Mock).mockResolvedValue([0.1]);
    (deps.firestore.findImagesByVector as jest.Mock).mockResolvedValue([]);
    (deps.xApi.tweet as jest.Mock).mockResolvedValueOnce({ data: { id: 'tweet_empty_vec' } });
    await publishPost(deps, { text: 'No match', imageQuery: '夜の散歩' });
    expect(deps.gemini.selectRelevantImageCandidate).not.toHaveBeenCalled();

    // Poll posts disable attachImage and omit mediaIds
    jest.clearAllMocks();
    (deps.xApi.tweet as jest.Mock).mockResolvedValueOnce({ data: { id: 'tweet_poll' } });
    await publishPost(deps, {
      text: 'Choose one!',
      imageQuery: 'should be ignored for polls',
      poll: { options: ['A', 'B', 'C'], durationMinutes: 60 },
    });
    expect(deps.gemini.generateEmbedding).not.toHaveBeenCalled();
    expect(deps.xApi.tweet).toHaveBeenCalledWith('Choose one!', {
      poll: { options: ['A', 'B', 'C'], durationMinutes: 60 },
    });
  });
});
