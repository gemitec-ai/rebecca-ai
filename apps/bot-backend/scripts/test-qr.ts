import { sanitizeUntrustedPromptText } from '@rebecca/memory';
import { getActivePersona } from '@rebecca/persona';
import { buildMultilingualAutoDetectGuidelines, routePromptScript } from '@rebecca/prompt';
import { XApiService } from '../src/services/xApi';
import { createGeminiServices } from '../src/services/gemini';
import { buildSystemPrompt } from '../src/core/contextInjector';
import { downloadAttachedImages } from '../src/utils/mediaAttachments';
import { truncateTwitterText, TWITTER_MAX_WEIGHTED_LENGTH } from '../src/utils/text';
import * as xdk from '@xdevplatform/xdk';
import config from '../src/config';
import dotenv from 'dotenv';
dotenv.config();

const run = async () => {
    console.log('Testing Quote Repost on first followed account...');
    const { appKey, appSecret, accessToken, accessSecret } = config.xApi;
    if (!appKey || !appSecret || !accessToken || !accessSecret) {
        throw new Error('Missing required X API OAuth1 credentials in environment configuration.');
    }
    const xApi = new XApiService(config.xApi);
    const { geminiDialogue, geminiEmbedding } = createGeminiServices({
        ...config.gemini,
        appTimezone: config.appTimezone,
    });
    try {
        const oauth1Client = new xdk.OAuth1({
            apiKey: appKey,
            apiSecret: appSecret,
            callback: 'oob',
            accessToken,
            accessTokenSecret: accessSecret,
        });
        const client = new xdk.Client({
            oauth1: oauth1Client
        });
        
        // 1. Get first user that the bot follows
        const botMe = await client.users.getMe();
        const followingRes = await client.users.getFollowing(botMe.data.id, { max_results: 5 });
        if (!followingRes.data || followingRes.data.length === 0) {
            console.log("Bot is not following anyone.");
            return;
        }
        const targetUser = followingRes.data[0];
        const userId = targetUser.id;
        const targetHandle = targetUser.username;
        console.log(`Resolved target user from following: @${targetHandle} (${userId})`);
        
        // 2. Fetch latest tweet
        const recentTweets = await xApi.getUserTweets(userId, 5);
        if (!recentTweets.data || recentTweets.data.length === 0) {
            console.log(`No recent tweets found for @${targetHandle}.`);
            return;
        }
        
        const latestTweet = recentTweets.data[0];
        const targetTweetId = latestTweet.id;
        const safeTweetText = sanitizeUntrustedPromptText(latestTweet.text, 1000, {
            collapseHorizontalRules: true,
        });
        const tweetContext = `\n【直近の投稿内容】\n${safeTweetText}`;

        const mediaKeys = latestTweet.attachments?.mediaKeys ?? [];
        const mediaByKey = new Map<string, string>();
        for (const media of recentTweets.includes?.media ?? []) {
            if (media.mediaKey && media.type === 'photo' && media.url) {
                mediaByKey.set(media.mediaKey, media.url);
            }
        }
        const photoUrls = mediaKeys
            .map((key) => mediaByKey.get(key))
            .filter((url): url is string => Boolean(url));
        const attachedImages = await downloadAttachedImages(
            photoUrls,
            '[test-qr] Failed to download tweet image attachment',
            { targetTweetId },
        );
        
        console.log("Tweet Context:", tweetContext);
        
        const promptLang = routePromptScript(latestTweet.text);
        const { systemInstruction: systemPrompt } = await buildSystemPrompt({
            persona: getActivePersona(),
            promptContext: 'random_engagement',
            lang: promptLang,
            gemini: geminiEmbedding,
            anchoringContext: [tweetContext],
            platformGuidelines: buildMultilingualAutoDetectGuidelines(promptLang, {
                cjkMaxChars: 110,
                latinMaxChars: 150,
            }),
        });
        const userInput = `【ターゲットユーザー情報】\nユーザー名: @${targetHandle}\n${tweetContext}\n\n上記を踏まえて、ターゲットユーザーの最新の投稿に対して不意打ちで引用リポスト（話しかけ）を行ってください。`;
        
        const structured = await geminiDialogue.generateStructuredReply({
            systemInstruction: systemPrompt,
            history: [],
            userInput,
            promptLang,
            ...(attachedImages.length > 0 ? { attachedImages } : {}),
        });
        const generatedText = structured.reply;
        if (structured.thought) {
            console.log(`Generated Quote Repost Thought:\n${structured.thought}`);
        }
        
        let finalText = generatedText.trim();
        if (!finalText.toLowerCase().includes(`@${targetHandle.toLowerCase()}`)) {
            finalText = `@${targetHandle}\n${finalText}`;
        }
        finalText = truncateTwitterText(finalText, TWITTER_MAX_WEIGHTED_LENGTH);
        
        console.log(`Generated Quote Repost Text:\n${finalText}`);
        
        const tweetRes = await xApi.tweet(finalText, { quote_tweet_id: targetTweetId });
        console.log("Success! Tweet ID:", tweetRes?.data?.id);
        
    } catch (e: unknown) {
        console.error("Test failed:", e);
        if (typeof e === 'object' && e !== null && 'data' in e) {
            console.error("API Error Data:", JSON.stringify((e as { data: unknown }).data, null, 2));
        }
    }
};

run();
