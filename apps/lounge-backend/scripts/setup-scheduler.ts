import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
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

interface GcloudInvocation {
  readonly command: string;
  readonly prefixArgs: readonly string[];
}

function readOptionalEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value && value.length > 0 ? value : undefined;
}

function requireEnv(name: string): string {
  const value = readOptionalEnv(name);
  if (value === undefined) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function parseFirstServiceAccountEmail(rawAllowlist: string): string {
  const emails = rawAllowlist
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (emails.length === 0 || emails.some((entry) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(entry))) {
    throw new Error(
      'LOUNGE_BATCH_OIDC_SERVICE_ACCOUNT_EMAIL must contain comma-separated valid service account emails',
    );
  }
  return emails[0];
}

function parseHttpsUrl(rawUrl: string, envName: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch (err) {
    throw new Error(`${envName} must be a valid URL`, { cause: err });
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`${envName} must use https://`);
  }
  return parsed;
}

function resolveGcloudInvocation(): GcloudInvocation {
  if (process.platform !== 'win32') {
    return { command: 'gcloud', prefixArgs: [] };
  }

  // Node.js 24+ rejects spawning `.cmd`/`.bat` with `shell: false` (CVE-2024-27980).
  // Resolve Cloud SDK's Python entrypoint directly to keep `shell: false` safe on Windows.
  let whereOutput: string;
  try {
    whereOutput = execFileSync('where.exe', ['gcloud.cmd'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });
  } catch (err) {
    throw new Error('Failed to locate gcloud.cmd in PATH on Windows', { cause: err });
  }

  const gcloudCmdPath = whereOutput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!gcloudCmdPath) {
    throw new Error('Could not resolve gcloud.cmd path from where.exe output');
  }

  const sdkRoot = path.resolve(path.dirname(gcloudCmdPath), '..');
  const gcloudPyPath = path.join(sdkRoot, 'lib', 'gcloud.py');
  if (!existsSync(gcloudPyPath)) {
    throw new Error(`Expected gcloud entrypoint not found at ${gcloudPyPath}`);
  }

  const pythonCandidates = [
    readOptionalEnv('CLOUDSDK_PYTHON'),
    path.join(sdkRoot, 'platform', 'bundledpython', 'python.exe'),
  ].filter((candidate): candidate is string => candidate !== undefined && existsSync(candidate));

  const pythonBin = pythonCandidates[0];
  if (!pythonBin) {
    throw new Error(
      'Could not locate Cloud SDK bundled Python or CLOUDSDK_PYTHON to invoke gcloud.py safely on Windows',
    );
  }

  return { command: pythonBin, prefixArgs: [gcloudPyPath] };
}

function extractStderrText(err: unknown): string {
  if (typeof err !== 'object' || err === null || !('stderr' in err)) {
    return '';
  }
  const stderr = (err as { readonly stderr?: unknown }).stderr;
  if (typeof stderr === 'string') {
    return stderr;
  }
  if (Buffer.isBuffer(stderr)) {
    return stderr.toString('utf8');
  }
  return '';
}

function isNotFoundError(err: unknown): boolean {
  const combined = `${err instanceof Error ? err.message : ''}\n${extractStderrText(err)}`;
  return /NOT_FOUND|was not found|HTTP 404/i.test(combined);
}

const projectId = requireEnv('GCP_PROJECT_ID');
const region = readOptionalEnv('GCP_LOCATION') ?? 'asia-northeast1';
const timeZone = readOptionalEnv('APP_TIMEZONE') ?? 'Asia/Tokyo';

const rawAudienceEnv = readOptionalEnv('LOUNGE_BATCH_OIDC_AUDIENCE');
const rawServiceUrlEnv = readOptionalEnv('LOUNGE_SERVICE_URL');
const rawAudience = rawAudienceEnv ?? rawServiceUrlEnv;
if (rawAudience === undefined) {
  throw new Error(
    'Missing required environment variable: LOUNGE_BATCH_OIDC_AUDIENCE (or LOUNGE_SERVICE_URL)',
  );
}

const audienceSourceEnv =
  rawAudienceEnv !== undefined ? 'LOUNGE_BATCH_OIDC_AUDIENCE' : 'LOUNGE_SERVICE_URL';
const parsedAudience = parseHttpsUrl(rawAudience, audienceSourceEnv);
// Preserve path-scoped audience strings verbatim to match loungeConfig.ts verification semantics.
const oidcAudience = rawAudience;

const serviceUrl =
  rawServiceUrlEnv !== undefined
    ? parseHttpsUrl(rawServiceUrlEnv, 'LOUNGE_SERVICE_URL').origin
    : parsedAudience.origin;

const serviceAccount = parseFirstServiceAccountEmail(
  requireEnv('LOUNGE_BATCH_OIDC_SERVICE_ACCOUNT_EMAIL'),
);
const dreamingSchedule = readOptionalEnv('LOUNGE_DREAMING_SCHEDULE') ?? '45 4 * * *';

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

const gcloud = resolveGcloudInvocation();

function jobExists(jobName: string): boolean {
  try {
    execFileSync(
      gcloud.command,
      [
        ...gcloud.prefixArgs,
        'scheduler',
        'jobs',
        'describe',
        jobName,
        '--location',
        region,
        '--project',
        projectId,
        '--format=value(name)',
        '--quiet',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], shell: false },
    );
    return true;
  } catch (err) {
    if (isNotFoundError(err)) {
      return false;
    }
    throw new Error(`Failed to describe Cloud Scheduler job "${jobName}": ${extractStderrText(err).trim()}`, {
      cause: err,
    });
  }
}

/**
 * Idempotently creates or updates an OIDC-authenticated HTTP Cloud Scheduler job for Lounge.
 * Invokes `gcloud` directly (`gcloud.py` via Python on Windows) with `shell: false`.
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
    '--quiet',
  ];

  if (job.attemptDeadline) {
    baseArgs.push('--attempt-deadline', job.attemptDeadline);
  }

  const action = jobExists(job.name) ? 'update' : 'create';
  console.log(`${action === 'update' ? 'Updating' : 'Creating'} Cloud Scheduler job: ${job.name}`);
  execFileSync(
    gcloud.command,
    [...gcloud.prefixArgs, 'scheduler', 'jobs', action, 'http', job.name, ...baseArgs],
    {
      stdio: 'inherit',
      shell: false,
    },
  );
  console.log(`Successfully ${action === 'update' ? 'updated' : 'created'} ${job.name}`);
}

console.log(`Setting up Private Lounge Cloud Scheduler jobs for ${projectId} in ${region}...`);
for (const job of jobs) {
  upsertJob(job);
}
console.log('Finished setting up Private Lounge Cloud Scheduler jobs.');
