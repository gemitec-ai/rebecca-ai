import { execFileSync } from 'node:child_process';
import 'dotenv/config';

interface LoungeSchedulerJobConfig {
  readonly name: string;
  readonly schedule: string;
  readonly url: string;
  readonly description: string;
  readonly attemptDeadline?: string;
  readonly maxRetryAttempts?: number;
  readonly minBackoffDuration?: string;
  readonly maxRetryDuration?: string;
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function parseFirstServiceAccountEmail(rawAllowlist: string): string {
  const first = rawAllowlist
    .split(',')
    .map((entry) => entry.trim())
    .find((entry) => entry.length > 0);
  if (!first) {
    throw new Error(
      'LOUNGE_BATCH_OIDC_SERVICE_ACCOUNT_EMAIL must contain at least one valid service account email',
    );
  }
  return first;
}

function normalizeOrigin(rawUrl: string, envName: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`${envName} must be a valid URL`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`${envName} must use https:// or http://`);
  }
  return parsed.origin;
}

const projectId = requireEnv('GCP_PROJECT_ID');
const region = process.env.GCP_LOCATION?.trim() || 'asia-northeast1';
const timeZone = process.env.APP_TIMEZONE?.trim() || 'Asia/Tokyo';
const rawAudience =
  process.env.LOUNGE_BATCH_OIDC_AUDIENCE?.trim() || process.env.LOUNGE_SERVICE_URL?.trim();
if (!rawAudience) {
  throw new Error(
    'Missing required environment variable: LOUNGE_BATCH_OIDC_AUDIENCE (or LOUNGE_SERVICE_URL)',
  );
}
const oidcAudience = normalizeOrigin(rawAudience, 'LOUNGE_BATCH_OIDC_AUDIENCE');
const serviceUrl = process.env.LOUNGE_SERVICE_URL?.trim()
  ? normalizeOrigin(process.env.LOUNGE_SERVICE_URL.trim(), 'LOUNGE_SERVICE_URL')
  : oidcAudience;
const serviceAccount = parseFirstServiceAccountEmail(
  requireEnv('LOUNGE_BATCH_OIDC_SERVICE_ACCOUNT_EMAIL'),
);
const dreamingSchedule = process.env.LOUNGE_DREAMING_SCHEDULE?.trim() || '45 4 * * *';

const jobs: readonly LoungeSchedulerJobConfig[] = [
  {
    name: 'rebecca-lounge-dreaming-batch',
    schedule: dreamingSchedule,
    url: `${serviceUrl}/api/v1/lounge/batch/dreaming`,
    description: 'Daily Private Lounge per-user long-term memory consolidation (Dreaming)',
    attemptDeadline: '900s',
    maxRetryAttempts: 3,
    minBackoffDuration: '10s',
    maxRetryDuration: '600s',
  },
];

/**
 * Idempotently creates or updates an OIDC-authenticated HTTP Cloud Scheduler job for Lounge.
 * Uses `execFileSync` with `shell: false` to avoid command injection.
 */
function upsertJob(job: LoungeSchedulerJobConfig): void {
  const baseArgs: string[] = [
    '--schedule',
    job.schedule,
    '--time-zone',
    timeZone,
    '--uri',
    job.url,
    '--http-method',
    'POST',
    '--location',
    region,
    '--project',
    projectId,
    '--description',
    job.description,
    '--oidc-service-account-email',
    serviceAccount,
    '--oidc-token-audience',
    oidcAudience,
    '--max-retry-attempts',
    String(job.maxRetryAttempts ?? 3),
    '--min-backoff',
    job.minBackoffDuration ?? '10s',
    '--max-retry-duration',
    job.maxRetryDuration ?? '600s',
  ];

  if (job.attemptDeadline) {
    baseArgs.push('--attempt-deadline', job.attemptDeadline);
  }

  const gcloudBin = process.platform === 'win32' ? 'gcloud.cmd' : 'gcloud';

  try {
    console.log(`Updating Cloud Scheduler job: ${job.name}`);
    execFileSync(gcloudBin, ['scheduler', 'jobs', 'update', 'http', job.name, ...baseArgs], {
      stdio: 'inherit',
      shell: false,
    });
    console.log(`Successfully updated ${job.name}`);
    return;
  } catch {
    // Job may not exist yet — fall through to create.
  }

  console.log(`Creating Cloud Scheduler job: ${job.name}`);
  execFileSync(gcloudBin, ['scheduler', 'jobs', 'create', 'http', job.name, ...baseArgs], {
    stdio: 'inherit',
    shell: false,
  });
  console.log(`Successfully created ${job.name}`);
}

console.log(`Setting up Private Lounge Cloud Scheduler jobs for ${projectId} in ${region}...`);
for (const job of jobs) {
  upsertJob(job);
}
console.log('Finished setting up Private Lounge Cloud Scheduler jobs.');
