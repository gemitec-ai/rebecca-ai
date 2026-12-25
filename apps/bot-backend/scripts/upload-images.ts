import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import {
  detectRasterImageMimeType,
  isMultimodalEmbeddingImageMimeType,
  isValidImageEmbeddingVector,
} from '@rebecca/types';
import { createFirestoreRepositories } from '../src/services/firestore';
import { createGeminiServices } from '../src/services/gemini';
import { GcsStorageService } from '../src/services/storage';
import config from '../src/config';

const { assetRepo } = createFirestoreRepositories({
    projectId: config.gcp.projectId,
    logRetentionDays: config.retention.logRetentionDays,
    maxRagMemories: config.rag.maxMemories,
    imageSimilarityThreshold: config.images.similarityThreshold,
    imageCooldownDays: config.images.cooldownDays,
    appTimezone: config.appTimezone,
});
const { geminiEmbedding } = createGeminiServices(config.gemini);
const storage = new GcsStorageService({
    bucketName: config.images.bucketName,
    emulatorHost: config.images.emulatorHost,
    allowLocalStorageEmulator: config.allowLocalStorageEmulator,
});

const IMAGES_DIR = path.join(process.cwd(), './images');

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const sanitizeLogText = (value: string): string => value.replace(/[\r\n]+/g, ' ');

const run = async () => {
    console.log("Starting bulk image upload process...");

    if (!fs.existsSync(IMAGES_DIR)) {
        console.log(`Creating directory: ${IMAGES_DIR}`);
        fs.mkdirSync(IMAGES_DIR);
        console.log("Directory created. Please place images in the 'images/' folder and run again.");
        return;
    }

    const files = fs.readdirSync(IMAGES_DIR).filter(file => {
        const ext = path.extname(file).toLowerCase();
        return ['.jpg', '.jpeg', '.png', '.webp'].includes(ext);
    });

    if (files.length === 0) {
        console.log("No images found in the 'images/' directory.");
        return;
    }

    console.log(`Found ${files.length} images to process.`);

    for (const file of files) {
        const filePath = path.join(IMAGES_DIR, file);
        const buffer = fs.readFileSync(filePath);

        // Compute SHA-256 hash
        const hashSum = crypto.createHash('sha256');
        hashSum.update(buffer);
        const hash = hashSum.digest('hex');

        console.log(`\nProcessing ${file} (Hash: ${hash.substring(0, 8)}...)`);

        // Check if exists
        const existing = await assetRepo.getImageByHash(hash);
        if (existing) {
            console.log(` -> Skipping: Already exists in Firestore (URL: ${existing.url})`);
            continue;
        }

        // Detect canonical MIME type via magic bytes and enforce embedding-API support before uploading
        const mimeType = detectRasterImageMimeType(buffer);
        if (!isMultimodalEmbeddingImageMimeType(mimeType)) {
            console.warn(
                ` -> Skipping ${sanitizeLogText(file)}: Format "${String(mimeType)}" is not supported by multimodal embeddings (JPEG/PNG/WebP required).`,
            );
            continue;
        }
        console.log(` -> Uploading to GCS (${mimeType})...`);
        let gsUri;
        try {
            gsUri = await storage.uploadImage(hash, buffer, mimeType);
            console.log(` -> Uploaded to ${gsUri}`);
        } catch (e) {
            console.error(" -> Error uploading to GCS:", e);
            continue;
        }

        // Analyze caption
        console.log(` -> Analyzing caption with Gemini Vision...`);
        let caption = "";
        let retries = 3;
        while (retries > 0) {
            try {
                const captionPrompt = `この画像に写っている状況、被写体の表情、および感情を説明するテキスト（キャプション）を生成してください。ベクトル検索のクエリとして使用するため、具体的なキーワード（場所、服装、髪型、表情、時間帯、天候、シチュエーション）を豊富に含めた自然な日本語にしてください。途中で途切れないように、必ず完全な文章（句点で終わる）で出力してください。`;
                caption = await geminiEmbedding.analyzeImageCaption(buffer, mimeType, captionPrompt);
                if (caption) break;
            } catch (e) {
                console.error(` -> Error analyzing caption (Retries left: ${retries - 1}):`, e.message || e);
            }
            retries--;
            if (retries > 0) {
                console.log(" -> Waiting 5 seconds before retrying...");
                await sleep(5000);
            }
        }

        if (!caption) {
            console.error(` -> Error: Caption could not be generated after retries. Skipping Firestore save (orphaned GCS object: ${sanitizeLogText(gsUri)}).`);
            continue;
        }
        console.log(` -> Caption: ${caption}`);

        // Generate multimodal embedding (image + caption)
        console.log(` -> Generating multimodal image+caption embedding...`);
        const embedding = await geminiEmbedding.generateMultimodalEmbedding(caption, buffer, mimeType);
        const receivedLength = embedding.length;

        if (!isValidImageEmbeddingVector(embedding)) {
            console.warn(` -> Failed to generate valid 768-dim embedding for ${sanitizeLogText(file)} (received length=${receivedLength}). Skipping Firestore save (orphaned GCS object: ${sanitizeLogText(gsUri)}).`);
            continue;
        }

        // Save to Firestore
        console.log(` -> Saving metadata to Firestore...`);
        await assetRepo.saveImageMetadata(hash, gsUri, caption, embedding);
        console.log(` -> Success!`);

        // Delay to avoid hitting RPM limits (15 RPM -> 4s, 5 RPM -> 12s)
        console.log(` -> Waiting 10 seconds before processing the next image to respect rate limits...`);
        await sleep(10000);
    }

    console.log("\nBulk upload process completed.");
};

run().catch((err: unknown) => {
    const message = err instanceof Error ? sanitizeLogText(err.message) : sanitizeLogText(String(err));
    console.error(`Fatal error during bulk image upload: ${message}`);
    process.exitCode = 1;
});
