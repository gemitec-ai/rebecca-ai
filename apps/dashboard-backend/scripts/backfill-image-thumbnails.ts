/**
 * CLI Script: Backfill Pre-Rendered WebP Image Thumbnails
 *
 * Scans the Firestore `images` collection and verifies or generates `thumbnails/<cleanId>.webp`
 * objects (long edge <= 400px WebP) in Google Cloud Storage sequentially (`concurrency = 1`).
 *
 * Defaults to `--dry-run` (zero GCS writes). Pass `--execute` explicitly to generate and upload
 * missing thumbnails.
 *
 * Usage:
 *   # Preview missing thumbnails without writing
 *   npx ts-node apps/dashboard-backend/scripts/backfill-image-thumbnails.ts
 *   npx ts-node apps/dashboard-backend/scripts/backfill-image-thumbnails.ts --dry-run
 *
 *   # Generate and upload missing thumbnails sequentially
 *   npx ts-node apps/dashboard-backend/scripts/backfill-image-thumbnails.ts --execute
 *
 * Required environment variables:
 *   - GCP_PROJECT_ID: Target Google Cloud project ID.
 *   - IMAGE_BUCKET_NAME: Optional default GCS bucket when documents omit a `gs://` bucket.
 */
import 'dotenv/config';
import { Firestore } from '@google-cloud/firestore';
import { Storage } from '@google-cloud/storage';
import { COLLECTIONS } from '@rebecca/db';
import { parseGcsUrl } from '../src/utils/gcs';
import { generateWebpThumbnail } from '../src/utils/image';

const THUMBNAIL_MAX_EDGE = 400;
const THUMBNAIL_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const SAFE_ASSET_ID_PATTERN = /^[a-zA-Z0-9_.-]+$/;

interface CliOptions {
  readonly execute: boolean;
  readonly help: boolean;
}

interface BackfillSummary {
  total: number;
  existing: number;
  missing: number;
  generated: number;
  skipped: number;
  errors: number;
}

/**
 * Derives the canonical thumbnail object stem matching `AssetsUseCase` and
 * `LoungeGalleryUseCase` (`img_` stripped when followed by non-empty characters).
 */
function resolveCleanId(assetId: string): string {
  const stripped = assetId.replace(/^img_/, '');
  return stripped.length > 0 ? stripped : assetId;
}

function isSafeAssetId(assetId: string): boolean {
  return assetId.length > 0 && SAFE_ASSET_ID_PATTERN.test(assetId) && !assetId.includes('..');
}

function parseArgs(argv: readonly string[]): CliOptions {
  let hasDryRun = false;
  let hasExecute = false;
  let help = false;

  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--dry-run') {
      hasDryRun = true;
    } else if (arg === '--execute') {
      hasExecute = true;
    } else {
      throw new Error(`Unknown flag "${arg}". Supported flags: --dry-run, --execute, --help.`);
    }
  }

  if (hasDryRun && hasExecute) {
    throw new Error('Cannot combine --dry-run and --execute.');
  }

  return { execute: hasExecute, help };
}

function printUsage(): void {
  console.log(`
Backfill Image Thumbnails CLI

Usage:
  npx ts-node apps/dashboard-backend/scripts/backfill-image-thumbnails.ts [--dry-run | --execute]

Options:
  --dry-run   Scan Firestore and check GCS thumbnail existence without writing (default)
  --execute   Sequentially download missing originals, generate 400px WebP thumbnails, and upload
  --help      Show this help message
`);
}

function sanitizeCliLogValue(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\r\n\u0000-\u001f\u007f]/g, ' ');
}

function formatSummary(summary: BackfillSummary, execute: boolean): string {
  const modeLabel = execute ? 'EXECUTE' : 'DRY-RUN';
  const base =
    `Summary (${modeLabel}): total=${summary.total} existing=${summary.existing} ` +
    `missing=${summary.missing} skipped=${summary.skipped} errors=${summary.errors}`;
  return execute ? `${base} generated=${summary.generated}` : base;
}

async function runBackfill(options: CliOptions): Promise<BackfillSummary> {
  const projectId = process.env.GCP_PROJECT_ID?.trim();
  if (!projectId) {
    throw new Error('GCP_PROJECT_ID environment variable is required.');
  }

  const defaultBucketName = process.env.IMAGE_BUCKET_NAME?.trim() || undefined;
  const firestore = new Firestore({ projectId });
  const storage = new Storage({ projectId });

  console.log(
    `Starting thumbnail backfill (${options.execute ? 'EXECUTE' : 'DRY-RUN'}, concurrency=1)...`,
  );
  if (!defaultBucketName) {
    console.log(
      'IMAGE_BUCKET_NAME is unset; resolving bucket names exclusively from gs:// document URLs.',
    );
  }

  const snapshot = await firestore.collection(COLLECTIONS.IMAGES).get();
  const summary: BackfillSummary = {
    total: snapshot.size,
    existing: 0,
    missing: 0,
    generated: 0,
    skipped: 0,
    errors: 0,
  };

  for (const doc of snapshot.docs) {
    const assetId = doc.id;
    if (!isSafeAssetId(assetId)) {
      summary.skipped += 1;
      console.warn(`[SKIP] Unsafe asset ID "${sanitizeCliLogValue(assetId)}".`);
      continue;
    }

    const data = doc.data() as Record<string, unknown>;
    const rawUrl = typeof data.url === 'string' ? data.url.trim() : '';
    const parsedGcs = parseGcsUrl(rawUrl);
    if (!parsedGcs) {
      summary.skipped += 1;
      console.warn(`[SKIP] Asset "${sanitizeCliLogValue(assetId)}" has no supported GCS URL.`);
      continue;
    }

    if (defaultBucketName && parsedGcs.bucket && parsedGcs.bucket !== defaultBucketName) {
      summary.skipped += 1;
      console.warn(
        `[SKIP] Asset "${sanitizeCliLogValue(assetId)}" references unexpected GCS bucket "${sanitizeCliLogValue(parsedGcs.bucket)}".`,
      );
      continue;
    }

    const sourceBucketName = parsedGcs.bucket ?? defaultBucketName;
    const targetBucketName = defaultBucketName ?? parsedGcs.bucket;
    if (!sourceBucketName || !targetBucketName) {
      summary.skipped += 1;
      console.warn(
        `[SKIP] Asset "${sanitizeCliLogValue(assetId)}" cannot resolve source/target GCS bucket (set IMAGE_BUCKET_NAME).`,
      );
      continue;
    }

    const cleanId = resolveCleanId(assetId);
    const thumbPath = `thumbnails/${cleanId}.webp`;
    const targetBucket = storage.bucket(targetBucketName);
    const thumbFile = targetBucket.file(thumbPath);

    try {
      const [exists] = await thumbFile.exists();
      if (exists) {
        summary.existing += 1;
        continue;
      }

      summary.missing += 1;
      if (!options.execute) {
        console.log(`[DRY-RUN] Missing ${thumbPath} (assetId=${assetId})`);
        continue;
      }

      const sourceBucket = storage.bucket(sourceBucketName);
      const [originalBuffer] = await sourceBucket.file(parsedGcs.objectPath).download();
      const thumbnailBuffer = await generateWebpThumbnail(originalBuffer, THUMBNAIL_MAX_EDGE);
      await thumbFile.save(thumbnailBuffer, {
        resumable: false,
        metadata: {
          contentType: 'image/webp',
          cacheControl: THUMBNAIL_CACHE_CONTROL,
        },
      });
      summary.generated += 1;
      console.log(
        `[GENERATED] ${thumbPath} (assetId=${assetId}, bytes=${thumbnailBuffer.length})`,
      );
    } catch (err) {
      summary.errors += 1;
      const reason = err instanceof Error ? err.message : String(err);
      console.error(
        `[ERROR] Asset "${sanitizeCliLogValue(assetId)}" (${thumbPath}): ${sanitizeCliLogValue(reason)}`,
      );
    }
  }

  console.log(formatSummary(summary, options.execute));
  return summary;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printUsage();
    return;
  }

  const summary = await runBackfill(options);
  if (summary.errors > 0) {
    process.exitCode = 1;
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`Backfill failed: ${message}`);
  process.exit(1);
});
