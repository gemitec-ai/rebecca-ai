/**
 * @fileoverview Client-side Git hook guard that blocks sensitive files and secretlint findings
 * during `pre-commit` (staged blobs) and `pre-push` (all outgoing commit blobs, including merge
 * commits) before secrets can enter local commit history or be pushed to a remote repository.
 *
 * Security invariants:
 * - Always executes `git` and `secretlint` via `execFileSync` with argument arrays (no shell interpolation).
 * - Materializes blobs under opaque non-ignored filenames (`b_<n><safeExt>`) so secretlint's
 *   built-in `DEFAULT_IGNORE_PATTERNS` (`node_modules`, `.secretlintrc*`, etc.) can never be abused.
 * - Uses `--format=json` and verifies every submitted blob was scanned; fails closed on any error
 *   and prints only `<repoPath>:<line>:<col> [<ruleId>]` (zero raw secrets or temp paths).
 * - Scans known text/code/config extensions even if padded with NUL bytes (replaces NUL with space).
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ZERO_SHA = '0'.repeat(40);
const MAX_BUFFER_BYTES = 20 * 1024 * 1024;
const BINARY_PROBE_BYTES = 8192;
const SECRETLINT_CHUNK_SIZE = 50;

const ALWAYS_SCAN_TEXT_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.jsonl',
  '.yaml',
  '.yml',
  '.md',
  '.txt',
  '.sh',
  '.bash',
  '.zsh',
  '.ps1',
  '.psm1',
  '.toml',
  '.ini',
  '.cfg',
  '.conf',
  '.xml',
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.sql',
  '.tf',
  '.tfvars',
  '.properties',
  '.gradle',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.rb',
  '.php',
]);

/**
 * Checks whether a repository-relative path matches a forbidden secret, key, credential,
 * or local runtime-dump filename.
 *
 * Allows `.env.example` templates at any depth while rejecting `.env`, `.env.*`, and `*.env`.
 */
export function isForbiddenSecretPath(rawPath) {
  const normalized = rawPath.replace(/\\/g, '/');
  const baseName = path.posix.basename(normalized).toLowerCase();

  if (baseName === '.env' || baseName.endsWith('.env')) {
    return true;
  }
  if (baseName.startsWith('.env.') && baseName !== '.env.example') {
    return true;
  }
  if (/\.(?:pem|key|p12|pfx|jks)$/.test(baseName)) {
    return true;
  }
  if (
    /^.*service[-_]account.*\.json$/.test(baseName) ||
    /^.*credentials.*\.json$/.test(baseName) ||
    /^gcp[-_]key.*\.json$/.test(baseName) ||
    /-key\.json$/.test(baseName) ||
    baseName === 'id_rsa' ||
    baseName === 'id_ed25519' ||
    baseName === 'id_ecdsa' ||
    baseName === 'id_dsa' ||
    baseName === '.npmrc' ||
    baseName === '.pypirc' ||
    baseName === 'local_db.json' ||
    baseName === 'local_raw_logs.jsonl'
  ) {
    return true;
  }
  return false;
}

/**
 * Heuristically detects binary content by probing the leading bytes for a NUL byte.
 */
export function isBinaryBuffer(buffer) {
  const probeLength = Math.min(buffer.length, BINARY_PROBE_BYTES);
  for (let i = 0; i < probeLength; i += 1) {
    if (buffer[i] === 0) {
      return true;
    }
  }
  return false;
}

/**
 * Returns whether a file path must always be scanned as text even if it contains NUL bytes.
 */
export function shouldAlwaysScanAsText(rawPath) {
  const baseName = path.posix.basename(rawPath.replace(/\\/g, '/')).toLowerCase();
  if (baseName === '.env' || baseName.startsWith('.env.')) {
    return true;
  }
  const ext = path.posix.extname(baseName);
  return ALWAYS_SCAN_TEXT_EXTENSIONS.has(ext);
}

/**
 * Normalizes a text buffer containing NUL bytes by replacing `0x00` with ASCII space (`0x20`)
 * so secretlint does not skip or mis-truncate padded/polyglot source files.
 */
function sanitizeNulBytes(buffer) {
  if (!buffer.includes(0)) {
    return buffer;
  }
  const copy = Buffer.from(buffer);
  for (let i = 0; i < copy.length; i += 1) {
    if (copy[i] === 0) {
      copy[i] = 0x20;
    }
  }
  return copy;
}

/**
 * Parses Git `pre-push` hook stdin lines (`<local_ref> <local_sha> <remote_ref> <remote_sha>`).
 * Deletes (`local_sha === ZERO_SHA`) are skipped cleanly.
 *
 * @throws Error When a non-empty stdin line does not contain 4 whitespace-separated tokens.
 */
export function parsePrePushStdin(stdinText) {
  const updates = [];
  const lines = stdinText.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }
    const parts = line.split(/\s+/);
    if (parts.length !== 4) {
      throw new Error(`Malformed pre-push stdin line (expected 4 fields, got ${parts.length}).`);
    }
    const [localRef, localSha, remoteRef, remoteSha] = parts;
    if (localSha === ZERO_SHA) {
      continue;
    }
    updates.push({ localRef, localSha, remoteRef, remoteSha });
  }
  return updates;
}

/**
 * Builds the `git rev-list` argument array for a single outgoing ref update.
 */
export function resolveOutgoingCommitArgs(update, remoteName) {
  if (update.remoteSha === ZERO_SHA) {
    if (remoteName && remoteName.trim().length > 0) {
      return ['rev-list', update.localSha, '--not', `--remotes=${remoteName.trim()}`];
    }
    return ['rev-list', update.localSha, '--not', '--remotes'];
  }
  return ['rev-list', `${update.remoteSha}..${update.localSha}`];
}

/**
 * Parses `git diff-tree -m --no-commit-id --raw -r -z --root --diff-filter=ACMR <sha>` output
 * into `{ blobSha, filePath }` pairs.
 *
 * Handles merge commit headers (a bare commit SHA line emitted by `-m` before each parent diff).
 */
export function parseDiffTreeRawZ(buffer) {
  const text = buffer.toString('utf8');
  const tokens = text.split('\0');
  const entries = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const rawMeta = tokens[i];
    if (!rawMeta) {
      continue;
    }
    // With `-m` and `--no-commit-id`, merge commits still emit each parent's metadata record
    // starting with `:`. Strip any stray leading newline just in case.
    const meta = rawMeta.replace(/^\r?\n/, '');
    if (!meta || /^[0-9a-f]{40,64}$/i.test(meta)) {
      continue;
    }
    // Format: :<oldmode> <newmode> <oldsha> <newsha> <status>
    const match = /^:\S+\s+\S+\s+\S+\s+([0-9a-f]{40,64})\s+([ACMR]\d*)$/i.exec(meta);
    if (!match) {
      throw new Error(`Unexpected git diff-tree metadata token: ${meta}`);
    }
    const blobSha = match[1];
    const status = match[2];
    let filePath = tokens[i + 1];
    if (status.startsWith('R') || status.startsWith('C')) {
      filePath = tokens[i + 2];
      i += 2;
    } else {
      i += 1;
    }
    if (!filePath) {
      throw new Error('Missing file path in git diff-tree output.');
    }
    if (blobSha !== ZERO_SHA) {
      entries.push({ blobSha, filePath });
    }
  }
  return entries;
}

/**
 * Resolves the secretlint JS entrypoint inside the repository's `node_modules`.
 *
 * @throws Error When the local secretlint CLI entrypoint cannot be located.
 */
function resolveSecretlintBin(secretlintRepoRoot) {
  const binPath = path.join(secretlintRepoRoot, 'node_modules', 'secretlint', 'bin', 'secretlint.js');
  if (!fs.existsSync(binPath)) {
    throw new Error('secretlint CLI not found in node_modules. Run "npm ci" to install dependencies.');
  }
  return binPath;
}

/**
 * Returns a safe opaque extension hint (e.g. `.ts`, `.env`) for temp file materialization.
 */
function extractSafeExtension(rawPath) {
  const baseName = path.posix.basename(rawPath.replace(/\\/g, '/')).toLowerCase();
  if (baseName.startsWith('.env.')) {
    return '.env';
  }
  const ext = path.posix.extname(baseName);
  return /^\.[a-z0-9]{1,12}$/.test(ext) ? ext : '.txt';
}

/**
 * Materializes a blob into an opaque non-ignored filename (`b_<index><ext>`) under `tmpDir`.
 * Eliminates both path-traversal risks and secretlint `DEFAULT_IGNORE_PATTERNS` bypasses.
 */
function materializeOpaqueBlob(tmpDir, index, originalPath, content) {
  const safeName = `b_${index}${extractSafeExtension(originalPath)}`;
  const resolvedRoot = path.resolve(tmpDir);
  const targetPath = path.resolve(resolvedRoot, safeName);
  if (!targetPath.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`Refusing to materialize opaque blob outside temp root: ${safeName}`);
  }
  fs.writeFileSync(targetPath, content);
  return { opaqueName: safeName, targetPath, originalPath };
}

/**
 * Runs `secretlint --format=json` against opaque materialized files in bounded chunks.
 * Verifies every submitted file was actually evaluated (fail-closed) and maps findings back
 * to original repository-relative paths without leaking temp paths or raw secret values.
 */
export function scanMaterializedBlobs({
  blobs,
  configPath,
  secretlintRepoRoot,
  scanCwd,
}) {
  if (blobs.length === 0) {
    return { ok: true, output: '' };
  }
  const secretlintBin = resolveSecretlintBin(secretlintRepoRoot);
  const nameToOriginal = new Map(blobs.map((b) => [b.opaqueName, b.originalPath]));
  const findings = [];

  for (let i = 0; i < blobs.length; i += SECRETLINT_CHUNK_SIZE) {
    const chunk = blobs.slice(i, i + SECRETLINT_CHUNK_SIZE);
    const args = [
      secretlintBin,
      '--secretlintrc',
      configPath,
      '--no-gitignore',
      '--no-glob',
      '--format',
      'json',
      ...chunk.map((b) => b.opaqueName),
    ];

    let stdout = '';
    try {
      stdout = execFileSync(process.execPath, args, {
        cwd: scanCwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: MAX_BUFFER_BYTES,
      });
    } catch (error) {
      if (error && typeof error.stdout === 'string' && error.stdout.trim().length > 0) {
        stdout = error.stdout;
      } else {
        const stderr = error && typeof error.stderr === 'string' ? error.stderr.trim() : '';
        const detail = stderr.length > 0 ? stderr.split(/\r?\n/)[0] : 'secretlint execution failed';
        throw new Error(`secretlint failed to evaluate staged/outgoing files: ${detail}`);
      }
    }

    let parsed;
    try {
      parsed = JSON.parse(stdout);
    } catch (error) {
      throw new Error('secretlint returned non-JSON output.', { cause: error });
    }
    if (!Array.isArray(parsed)) {
      throw new Error('secretlint JSON output was not an array.');
    }

    const evaluatedNames = new Set();
    for (const fileResult of parsed) {
      const baseName = path.basename(String(fileResult.filePath));
      evaluatedNames.add(baseName);
      const originalPath = nameToOriginal.get(baseName);
      if (!originalPath) {
        continue;
      }
      const messages = Array.isArray(fileResult.messages) ? fileResult.messages : [];
      for (const msg of messages) {
        const line = typeof msg.line === 'number' ? msg.line : 1;
        const col = typeof msg.column === 'number' ? msg.column : 1;
        const ruleId = typeof msg.ruleId === 'string' ? msg.ruleId : 'unknown-rule';
        findings.push(`  - ${originalPath}:${line}:${col} [${ruleId}]`);
      }
    }

    for (const item of chunk) {
      if (!evaluatedNames.has(item.opaqueName)) {
        throw new Error(`secretlint skipped expected file during scan: ${item.originalPath}`);
      }
    }
  }

  if (findings.length > 0) {
    return { ok: false, output: findings.join('\n') };
  }
  return { ok: true, output: '' };
}

function runGit(repoRoot, args, encoding = 'buffer') {
  return execFileSync('git', args, {
    cwd: repoRoot,
    encoding,
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: MAX_BUFFER_BYTES,
  });
}

function prepareBlobContent(filePath, rawBuffer) {
  if (shouldAlwaysScanAsText(filePath)) {
    return sanitizeNulBytes(rawBuffer);
  }
  if (isBinaryBuffer(rawBuffer)) {
    return null;
  }
  return rawBuffer;
}

function runPreCommit({ repoRoot, configPath, secretlintRepoRoot }) {
  const rawNames = runGit(repoRoot, ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']);
  const stagedPaths = rawNames
    .toString('utf8')
    .split('\0')
    .filter((entry) => entry.length > 0);

  if (stagedPaths.length === 0) {
    return { ok: true, message: 'No staged files to scan.' };
  }

  const forbidden = stagedPaths.filter((p) => isForbiddenSecretPath(p));
  if (forbidden.length > 0) {
    return {
      ok: false,
      message: `Blocked sensitive file(s) from commit:\n${forbidden.map((p) => `  - ${p}`).join('\n')}`,
    };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rebecca-secret-guard-'));
  try {
    const materialized = [];
    for (const filePath of stagedPaths) {
      const rawContent = runGit(repoRoot, ['show', `:${filePath}`]);
      const content = prepareBlobContent(filePath, rawContent);
      if (content === null) {
        continue;
      }
      materialized.push(materializeOpaqueBlob(tmpDir, materialized.length, filePath, content));
    }

    const scanResult = scanMaterializedBlobs({
      blobs: materialized,
      configPath,
      secretlintRepoRoot,
      scanCwd: tmpDir,
    });
    if (!scanResult.ok) {
      return {
        ok: false,
        message: `secretlint blocked commit due to potential secret(s):\n${scanResult.output}`,
      };
    }
    return { ok: true, message: `Scanned ${materialized.length} staged file(s); no secrets found.` };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function runPrePush({ repoRoot, configPath, secretlintRepoRoot, stdinText, remoteName }) {
  const updates = parsePrePushStdin(stdinText);
  if (updates.length === 0) {
    return { ok: true, message: 'No outgoing refs to scan.' };
  }

  const outgoingCommits = new Set();
  for (const update of updates) {
    const revListArgs = resolveOutgoingCommitArgs(update, remoteName);
    const revListOutput = runGit(repoRoot, revListArgs, 'utf8');
    for (const line of revListOutput.split(/\r?\n/)) {
      const sha = line.trim();
      if (sha.length > 0) {
        outgoingCommits.add(sha);
      }
    }
  }

  if (outgoingCommits.size === 0) {
    return { ok: true, message: 'No outgoing commits to scan.' };
  }

  const forbiddenHits = [];
  const uniqueBlobs = new Map();

  for (const commitSha of outgoingCommits) {
    const diffRaw = runGit(repoRoot, [
      'diff-tree',
      '-m',
      '--no-commit-id',
      '--raw',
      '-r',
      '-z',
      '--root',
      '--diff-filter=ACMR',
      commitSha,
    ]);
    const entries = parseDiffTreeRawZ(diffRaw);
    for (const { blobSha, filePath } of entries) {
      if (isForbiddenSecretPath(filePath)) {
        forbiddenHits.push(`${commitSha.slice(0, 10)}: ${filePath}`);
        continue;
      }
      const dedupeKey = `${blobSha}\0${filePath}`;
      if (!uniqueBlobs.has(dedupeKey)) {
        uniqueBlobs.set(dedupeKey, { blobSha, filePath });
      }
    }
  }

  if (forbiddenHits.length > 0) {
    const uniqueForbidden = [...new Set(forbiddenHits)];
    return {
      ok: false,
      message: `Blocked sensitive file(s) in outgoing commit(s):\n${uniqueForbidden.map((h) => `  - ${h}`).join('\n')}`,
    };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rebecca-secret-guard-'));
  try {
    const materialized = [];
    for (const { blobSha, filePath } of uniqueBlobs.values()) {
      const rawContent = runGit(repoRoot, ['cat-file', 'blob', blobSha]);
      const content = prepareBlobContent(filePath, rawContent);
      if (content === null) {
        continue;
      }
      materialized.push(materializeOpaqueBlob(tmpDir, materialized.length, filePath, content));
    }

    const scanResult = scanMaterializedBlobs({
      blobs: materialized,
      configPath,
      secretlintRepoRoot,
      scanCwd: tmpDir,
    });
    if (!scanResult.ok) {
      return {
        ok: false,
        message: `secretlint blocked push due to potential secret(s) in outgoing commit history:\n${scanResult.output}`,
      };
    }
    return {
      ok: true,
      message: `Scanned ${materialized.length} unique blob(s) across ${outgoingCommits.size} outgoing commit(s); no secrets found.`,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Executes the secret guard in `pre-commit` or `pre-push` mode.
 */
export function runSecretGuard({
  mode,
  repoRoot = process.cwd(),
  configPath = path.join(repoRoot, '.secretlintrc.json'),
  secretlintRepoRoot = repoRoot,
  stdinText = '',
  remoteName = '',
}) {
  if (mode === 'pre-commit') {
    return runPreCommit({ repoRoot, configPath, secretlintRepoRoot });
  }
  if (mode === 'pre-push') {
    return runPrePush({ repoRoot, configPath, secretlintRepoRoot, stdinText, remoteName });
  }
  throw new Error(`Unsupported secret-guard mode: "${mode}". Expected "pre-commit" or "pre-push".`);
}

function main() {
  const mode = process.argv[2];
  const remoteName = process.argv[3] ?? '';
  try {
    const repoRoot = runGit(process.cwd(), ['rev-parse', '--show-toplevel'], 'utf8').trim();
    const stdinText = mode === 'pre-push' ? fs.readFileSync(0, 'utf8') : '';
    const result = runSecretGuard({
      mode,
      repoRoot,
      configPath: path.join(repoRoot, '.secretlintrc.json'),
      secretlintRepoRoot: repoRoot,
      stdinText,
      remoteName,
    });
    if (!result.ok) {
      process.stderr.write(`\n[secret-guard] ${result.message}\n\n`);
      process.exitCode = 1;
      return;
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    process.stderr.write(`\n[secret-guard] Fail-closed error: ${detail}\n\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
