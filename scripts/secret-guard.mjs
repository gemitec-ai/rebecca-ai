/**
 * @fileoverview Client-side Git hook guard that blocks sensitive files and secretlint findings
 * during `pre-commit` (staged blobs) and `pre-push` (all outgoing commit blobs, including merge
 * commits) before secrets can enter local commit history or be pushed to a remote repository.
 *
 * Security invariants:
 * - Always executes `git` and `secretlint` via `execFileSync` with argument arrays (no shell interpolation).
 * - Materializes blobs under opaque non-ignored filenames (`b_<n>.txt`, `b_<n>.json`, or
 *   `b_<n>/package.json`) so secretlint's `DEFAULT_IGNORE_PATTERNS` and `istextorbinary`
 *   extension/control-byte heuristics (`dds`/`swf`/`tga`, `0x01`-`0x08`, invalid UTF-8) can never bypass scanning.
 * - Uses magic-verified compressed media/font detection only to extract printable ASCII runs (>= 12
 *   chars, including line breaks) from raw, NUL-collapsed-to-space, and NUL-stripped buffers instead
 *   of skipping blindly, preventing UTF-16/UTF-32/NUL-split/NUL-as-space/multi-line polyglot and
 *   metadata leaks (`.pdf`, `.tar`, `.bmp`, `.gz`, `.exe`, etc. are always scanned in full). Decodes UTF-32/UTF-16 and emits both
 *   NUL-to-space and NUL-stripped views for every NUL-containing blob so BOM spoofing, misaligned
 *   BOM payloads, and odd-offset/padded UTF-16/UTF-32 encodings cannot bypass scanning.
 * - Skips gitlink/submodule entries (mode `160000`) cleanly.
 * - Uses `--format=json`, verifies every submitted blob was evaluated (fail-closed), strips control
 *   characters and ANSI escapes from displayed paths, redacts temp paths, and never prints raw secrets.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_BUFFER_BYTES = 20 * 1024 * 1024;
const BINARY_PROBE_BYTES = 8192;
const SECRETLINT_CHUNK_SIZE = 50;
const SHA_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const ZERO_SHA_PATTERN = /^(?:0{40}|0{64})$/;
const SIMPLE_REMOTE_NAME_PATTERN = /^[A-Za-z0-9._][A-Za-z0-9._-]*$/;

const SKIPPABLE_BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.avif',
  '.tiff',
  '.tif',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.mp4',
  '.m4a',
  '.mov',
  '.wav',
  '.avi',
  '.ogg',
  '.webm',
]);

function startsWithBytes(buffer, bytes, offset = 0) {
  if (buffer.length < offset + bytes.length) {
    return false;
  }
  for (let i = 0; i < bytes.length; i += 1) {
    if (buffer[offset + i] !== bytes[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Verifies exact magic signatures for every extension in `SKIPPABLE_BINARY_EXTENSIONS`.
 * Defaults to `false` (fail-closed) so unverified extensions are never skipped.
 */
function hasExpectedBinaryMagic(rawPath, buffer) {
  const ext = path.posix.extname(path.posix.basename(rawPath.replace(/\\/g, '/')).toLowerCase());
  switch (ext) {
    case '.png':
      return startsWithBytes(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case '.jpg':
    case '.jpeg':
      return startsWithBytes(buffer, [0xff, 0xd8, 0xff]);
    case '.gif':
      return (
        startsWithBytes(buffer, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
        startsWithBytes(buffer, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
      );
    case '.webp':
      return (
        startsWithBytes(buffer, [0x52, 0x49, 0x46, 0x46]) &&
        startsWithBytes(buffer, [0x57, 0x45, 0x42, 0x50], 8)
      );
    case '.wav':
      return (
        startsWithBytes(buffer, [0x52, 0x49, 0x46, 0x46]) &&
        startsWithBytes(buffer, [0x57, 0x41, 0x56, 0x45], 8)
      );
    case '.avi':
      return (
        startsWithBytes(buffer, [0x52, 0x49, 0x46, 0x46]) &&
        startsWithBytes(buffer, [0x41, 0x56, 0x49, 0x20], 8)
      );
    case '.ico':
      return startsWithBytes(buffer, [0x00, 0x00, 0x01, 0x00]);
    case '.tif':
    case '.tiff':
      return (
        startsWithBytes(buffer, [0x49, 0x49, 0x2a, 0x00]) ||
        startsWithBytes(buffer, [0x4d, 0x4d, 0x00, 0x2a])
      );
    case '.mp4':
    case '.m4a':
    case '.mov':
    case '.avif':
      return startsWithBytes(buffer, [0x66, 0x74, 0x79, 0x70], 4);
    case '.ogg':
      return startsWithBytes(buffer, [0x4f, 0x67, 0x67, 0x53]);
    case '.webm':
      return startsWithBytes(buffer, [0x1a, 0x45, 0xdf, 0xa3]);
    case '.woff':
      return startsWithBytes(buffer, [0x77, 0x4f, 0x46, 0x46]);
    case '.woff2':
      return startsWithBytes(buffer, [0x77, 0x4f, 0x46, 0x32]);
    case '.ttf':
      return (
        startsWithBytes(buffer, [0x00, 0x01, 0x00, 0x00]) ||
        startsWithBytes(buffer, [0x74, 0x72, 0x75, 0x65])
      );
    case '.otf':
      return startsWithBytes(buffer, [0x4f, 0x54, 0x54, 0x4f]);
    default:
      return false;
  }
}

function isZeroSha(sha) {
  return ZERO_SHA_PATTERN.test(sha);
}

function sanitizeDisplayText(value) {
  return String(value)
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x9b[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ');
}

function replaceAllCaseInsensitive(text, target, replacement) {
  if (!target) {
    return text;
  }
  const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(escaped, 'gi'), replacement);
}

/**
 * Checks whether a repository-relative path matches a forbidden secret, key, credential,
 * or local runtime-dump filename.
 *
 * Allows `.env.example` / `*.env.example` templates and source/config code modules such as
 * `*.env.d.ts`, `*.env.ts`, `*.env.config.ts`, or `*.env.test.ts` (all still scanned in full by
 * `secretlint`), while rejecting `.env`, `.env.*`, `*.env`, stage dotenv files (`*.env.local`,
 * `*.env.production`, etc.), and `.envrc`.
 */
export function isForbiddenSecretPath(rawPath) {
  const normalized = rawPath.replace(/\\/g, '/');
  const baseName = path.posix.basename(normalized).toLowerCase();

  if (
    baseName === '.env.example' ||
    /.+\.env\.example$/.test(baseName) ||
    /.+\.env\.(?:d\.ts|(?:(?:config|spec|test)\.)?[cm]?[jt]s)$/.test(baseName)
  ) {
    return false;
  }
  if (
    baseName === '.env' ||
    baseName === '.envrc' ||
    baseName.startsWith('.env.') ||
    baseName.endsWith('.env') ||
    /\.env\./.test(baseName)
  ) {
    return true;
  }
  if (/\.(?:pem|key|p8|p12|pfx|jks|keystore|jwk|jwks|ppk|ovpn|tfvars|tfstate|tfstate\.backup)$/.test(baseName)) {
    return true;
  }
  if (
    /service[-_]?account.*\.json$/.test(baseName) ||
    /firebase-adminsdk.*\.json$/.test(baseName) ||
    /client_secret.*\.json$/.test(baseName) ||
    /credentials.*\.json$/.test(baseName) ||
    /gcp[-_]?key.*\.json$/.test(baseName) ||
    /-key\.json$/.test(baseName) ||
    baseName === 'google-services.json' ||
    baseName === 'googleservice-info.plist' ||
    baseName === 'id_rsa' ||
    baseName === 'id_ed25519' ||
    baseName === 'id_ecdsa' ||
    baseName === 'id_dsa' ||
    baseName === '.npmrc' ||
    baseName === '.pypirc' ||
    baseName === '.netrc' ||
    baseName === '.git-credentials' ||
    baseName === '.htpasswd' ||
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
 * Returns whether a file path has a known binary asset extension whose content is magic-verified
 * before skipping.
 */
export function isSkippableBinaryPath(rawPath) {
  const baseName = path.posix.basename(rawPath.replace(/\\/g, '/')).toLowerCase();
  const ext = path.posix.extname(baseName);
  return SKIPPABLE_BINARY_EXTENSIONS.has(ext);
}

function replaceNulWithSpace(buffer) {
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

function decodeUtf32(buffer, littleEndian, startOffset = 0) {
  const usableEnd = buffer.length - ((buffer.length - startOffset) % 4);
  const parts = [];
  for (let i = startOffset; i < usableEnd; i += 4) {
    const codePoint = littleEndian ? buffer.readUInt32LE(i) : buffer.readUInt32BE(i);
    if (codePoint === 0) {
      parts.push(' ');
    } else if (codePoint <= 0x10ffff && (codePoint < 0xd800 || codePoint > 0xdfff)) {
      parts.push(String.fromCodePoint(codePoint));
    }
  }
  return Buffer.from(parts.join(''), 'utf8');
}

function stripNulBytes(buffer) {
  let nulCount = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    if (buffer[i] === 0) {
      nulCount += 1;
    }
  }
  if (nulCount === 0) {
    return buffer;
  }
  const out = Buffer.allocUnsafe(buffer.length - nulCount);
  let offset = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    const byte = buffer[i];
    if (byte !== 0) {
      out[offset] = byte;
      offset += 1;
    }
  }
  return out;
}

/**
 * Returns one or more normalized UTF-8 candidate views for a blob so UTF-32LE/BE, UTF-16LE/BE
 * (with or without BOM, padded, or odd-offset), BOM-spoofed UTF-8, and stray NUL-byte padding
 * are all scanned cleanly.
 */
function buildScanViews(buffer) {
  const hasNul = buffer.includes(0);
  const views = [hasNul ? replaceNulWithSpace(buffer) : buffer];

  // Check 4-byte UTF-32 BOMs strictly before 2-byte UTF-16 BOMs.
  // Never early-return before `stripNulBytes` so misaligned or mismatched BOMs are still scanned.
  if (
    buffer.length >= 4 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xfe &&
    buffer[2] === 0x00 &&
    buffer[3] === 0x00
  ) {
    views.push(decodeUtf32(buffer, true, 4));
  } else if (
    buffer.length >= 4 &&
    buffer[0] === 0x00 &&
    buffer[1] === 0x00 &&
    buffer[2] === 0xfe &&
    buffer[3] === 0xff
  ) {
    views.push(decodeUtf32(buffer, false, 4));
  } else if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    views.push(replaceNulWithSpace(Buffer.from(new TextDecoder('utf-16le').decode(buffer), 'utf8')));
  } else if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    views.push(replaceNulWithSpace(Buffer.from(new TextDecoder('utf-16be').decode(buffer), 'utf8')));
  }

  if (hasNul) {
    views.push(stripNulBytes(buffer));
  }
  return views;
}

/**
 * Parses Git `pre-push` hook stdin lines (`<local_ref> <local_sha> <remote_ref> <remote_sha>`).
 * Deletes (all-zero `local_sha`) are skipped cleanly.
 *
 * @throws Error When a non-empty stdin line is malformed or contains an invalid SHA.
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
    if (!SHA_PATTERN.test(localSha) || !SHA_PATTERN.test(remoteSha)) {
      throw new Error('Malformed SHA in pre-push stdin line.');
    }
    if (isZeroSha(localSha)) {
      continue;
    }
    updates.push({ localRef, localSha, remoteRef, remoteSha });
  }
  return updates;
}

/**
 * Builds the `git rev-list` argument array for a single outgoing ref update.
 * On URL remotes (non-simple `remoteName`), scans all reachable commits conservatively so
 * commits present only on another remote are never skipped.
 */
export function resolveOutgoingCommitArgs(update, remoteName) {
  if (isZeroSha(update.remoteSha)) {
    const trimmedRemote = typeof remoteName === 'string' ? remoteName.trim() : '';
    if (trimmedRemote.length > 0 && SIMPLE_REMOTE_NAME_PATTERN.test(trimmedRemote)) {
      return ['rev-list', update.localSha, '--not', `--remotes=${trimmedRemote}`];
    }
    return ['rev-list', update.localSha];
  }
  return ['rev-list', `${update.remoteSha}..${update.localSha}`];
}

/**
 * Parses `git diff-tree -m --no-commit-id --raw -r -z --root --diff-filter=ACMRT <sha>` (or
 * `git diff --cached --raw -z --diff-filter=ACMRT`) output into `{ blobSha, filePath }` pairs.
 * Skips bare merge commit/parent SHA headers and submodule gitlink entries (mode `160000`).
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
    const meta = rawMeta.replace(/^\r?\n/, '');
    if (!meta || SHA_PATTERN.test(meta)) {
      continue;
    }
    const match = /^:(\S+)\s+(\S+)\s+\S+\s+((?:[0-9a-f]{40}|[0-9a-f]{64}))\s+([ACMRT]\d*)$/i.exec(meta);
    if (!match) {
      throw new Error(`Unexpected git diff-tree metadata token: ${sanitizeDisplayText(meta)}`);
    }
    const newMode = match[2];
    const blobSha = match[3];
    const status = match[4];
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
    if (newMode === '160000' || isZeroSha(blobSha)) {
      continue;
    }
    entries.push({ blobSha, filePath });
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
 * Materializes a blob view into an opaque non-ignored relative path under `tmpDir`.
 *
 * Uses `.txt` for all general files so `istextorbinary` always classifies content as text
 * (preventing `0x01`-`0x08`, invalid UTF-8, or `.dds`/`.swf`/`.tga` bypasses), while preserving
 * `.json` and `package.json` / `package-lock.json` filenames for filename-scoped secretlint rules.
 */
function materializeOpaqueBlob(tmpDir, index, originalPath, content) {
  const baseName = path.posix.basename(originalPath.replace(/\\/g, '/')).toLowerCase();
  const ext = path.posix.extname(baseName);
  let opaqueRelPath;
  if (baseName === 'package.json' || baseName === 'package-lock.json') {
    opaqueRelPath = path.posix.join(`b_${index}`, baseName);
  } else if (ext === '.json') {
    opaqueRelPath = `b_${index}.json`;
  } else {
    opaqueRelPath = `b_${index}.txt`;
  }

  const resolvedRoot = path.resolve(tmpDir);
  const targetPath = path.resolve(resolvedRoot, opaqueRelPath);
  if (!targetPath.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`Refusing to materialize opaque blob outside temp root: ${opaqueRelPath}`);
  }
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, content);
  return { opaqueRelPath, originalPath };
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
  const relToOriginal = new Map(blobs.map((b) => [b.opaqueRelPath, b.originalPath]));
  const findingSet = new Set();

  const canonicalScanCwd = fs.realpathSync(scanCwd);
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
      ...chunk.map((b) => b.opaqueRelPath),
    ];

    let stdout = '';
    let exitStatus = 0;
    try {
      stdout = execFileSync(process.execPath, args, {
        cwd: canonicalScanCwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: MAX_BUFFER_BYTES,
      });
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        error.status === 1 &&
        typeof error.stdout === 'string' &&
        error.stdout.trim().length > 0
      ) {
        stdout = error.stdout;
        exitStatus = 1;
      } else {
        const stderr = error && typeof error.stderr === 'string' ? error.stderr.trim() : '';
        const rawFirstLine =
          stderr.length > 0 ? stderr.split(/\r?\n/)[0] : 'secretlint execution failed';
        let detail = rawFirstLine;
        for (const [candidate, label] of [
          [path.resolve(scanCwd), '<scan-tmp>'],
          [canonicalScanCwd, '<scan-tmp>'],
          [path.resolve(configPath), '<secretlintrc>'],
          [path.resolve(secretlintRepoRoot), '<repo>'],
        ]) {
          detail = replaceAllCaseInsensitive(detail, candidate, label);
          detail = replaceAllCaseInsensitive(detail, candidate.replace(/\\/g, '/'), label);
        }
        throw new Error(
          `secretlint failed to evaluate staged/outgoing files: ${sanitizeDisplayText(detail)}`,
        );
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

    const evaluatedKeys = new Set();
    let chunkFindings = 0;
    for (const fileResult of parsed) {
      const resultFilePath = fs.realpathSync(String(fileResult.filePath));
      const normalizedRel = path
        .relative(canonicalScanCwd, resultFilePath)
        .replace(/\\/g, '/');
      evaluatedKeys.add(normalizedRel);
      const originalPath = relToOriginal.get(normalizedRel);
      if (!originalPath) {
        continue;
      }
      if (!Array.isArray(fileResult.messages)) {
        throw new Error('secretlint JSON output contained malformed messages array.');
      }
      const messages = fileResult.messages;
      for (const msg of messages) {
        const line = typeof msg.line === 'number' ? msg.line : 1;
        const col = typeof msg.column === 'number' ? msg.column : 1;
        const ruleId =
          typeof msg.ruleId === 'string' ? sanitizeDisplayText(msg.ruleId) : 'unknown-rule';
        findingSet.add(`  - ${sanitizeDisplayText(originalPath)}:${line}:${col} [${ruleId}]`);
        chunkFindings += 1;
      }
    }

    for (const item of chunk) {
      if (!evaluatedKeys.has(item.opaqueRelPath)) {
        throw new Error(
          `secretlint skipped expected file during scan: ${sanitizeDisplayText(item.originalPath)}`,
        );
      }
    }

    if (exitStatus !== 0 && chunkFindings === 0) {
      throw new Error(
        'secretlint exited with status 1 without reporting findings for scanned files.',
      );
    }
  }

  if (findingSet.size > 0) {
    return { ok: false, output: [...findingSet].join('\n') };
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

function extractPrintableAsciiRuns(buffer, minLength = 12) {
  const runs = [];
  let start = -1;
  for (let i = 0; i < buffer.length; i += 1) {
    const byte = buffer[i];
    const isPrintable =
      (byte >= 0x20 && byte <= 0x7e) ||
      byte === 0x09 ||
      byte === 0x0a ||
      byte === 0x0b ||
      byte === 0x0c ||
      byte === 0x0d;
    if (isPrintable) {
      if (start === -1) {
        start = i;
      }
    } else if (start !== -1) {
      if (i - start >= minLength) {
        runs.push(buffer.subarray(start, i).toString('ascii'));
      }
      start = -1;
    }
  }
  if (start !== -1 && buffer.length - start >= minLength) {
    runs.push(buffer.subarray(start).toString('ascii'));
  }
  return runs;
}

function collapseNulToSpace(buffer) {
  if (!buffer.includes(0)) {
    return buffer;
  }
  const out = Buffer.allocUnsafe(buffer.length);
  let offset = 0;
  let prevNul = false;
  for (let i = 0; i < buffer.length; i += 1) {
    const byte = buffer[i];
    if (byte === 0) {
      if (!prevNul) {
        out[offset] = 0x20;
        offset += 1;
      }
      prevNul = true;
    } else {
      out[offset] = byte;
      offset += 1;
      prevNul = false;
    }
  }
  return out.subarray(0, offset);
}

function prepareBlobViews(filePath, rawBuffer) {
  if (
    isSkippableBinaryPath(filePath) &&
    isBinaryBuffer(rawBuffer) &&
    hasExpectedBinaryMagic(filePath, rawBuffer)
  ) {
    // Extract printable ASCII runs from raw, NUL-collapsed-to-space, and NUL-stripped buffers
    // so UTF-16/UTF-32, NUL-split prefixes, NUL-as-space PEM keys, and multi-line polyglots cannot bypass.
    const uniqueTexts = new Set();
    const views = [];
    for (const candidate of [rawBuffer, collapseNulToSpace(rawBuffer), stripNulBytes(rawBuffer)]) {
      const runs = extractPrintableAsciiRuns(candidate);
      if (runs.length === 0) {
        continue;
      }
      const text = `${runs.join('\n')}\n`;
      if (!uniqueTexts.has(text)) {
        uniqueTexts.add(text);
        views.push(Buffer.from(text, 'utf8'));
      }
    }
    return views;
  }
  return buildScanViews(rawBuffer);
}

function runPreCommit({ repoRoot, configPath, secretlintRepoRoot }) {
  const rawDiff = runGit(repoRoot, [
    'diff',
    '--cached',
    '--no-color',
    '--no-ext-diff',
    '--raw',
    '--no-abbrev',
    '-z',
    '--diff-filter=ACMRT',
  ]);
  const stagedEntries = parseDiffTreeRawZ(rawDiff);

  if (stagedEntries.length === 0) {
    return { ok: true, message: 'No staged files to scan.' };
  }

  const forbidden = stagedEntries
    .map((entry) => entry.filePath)
    .filter((filePath) => isForbiddenSecretPath(filePath));
  if (forbidden.length > 0) {
    const uniqueForbidden = [...new Set(forbidden)];
    return {
      ok: false,
      message: `Blocked sensitive file(s) from commit:\n${uniqueForbidden.map((p) => `  - ${sanitizeDisplayText(p)}`).join('\n')}`,
    };
  }

  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rebecca-secret-guard-')));
  try {
    const materialized = [];
    for (const { blobSha, filePath } of stagedEntries) {
      const rawContent = runGit(repoRoot, ['cat-file', 'blob', blobSha]);
      const views = prepareBlobViews(filePath, rawContent);
      for (const view of views) {
        materialized.push(materializeOpaqueBlob(tmpDir, materialized.length, filePath, view));
      }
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
    return {
      ok: true,
      message: `Scanned ${stagedEntries.length} staged file(s) (${materialized.length} view(s)); no secrets found.`,
    };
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
        if (!SHA_PATTERN.test(sha)) {
          throw new Error('Unexpected commit SHA from git rev-list.');
        }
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
      '--no-color',
      '--no-ext-diff',
      '--raw',
      '--no-abbrev',
      '-r',
      '-z',
      '--root',
      '--diff-filter=ACMRT',
      commitSha,
    ]);
    const entries = parseDiffTreeRawZ(diffRaw);
    for (const { blobSha, filePath } of entries) {
      if (isForbiddenSecretPath(filePath)) {
        forbiddenHits.push(`${commitSha.slice(0, 10)}: ${sanitizeDisplayText(filePath)}`);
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

  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rebecca-secret-guard-')));
  try {
    const materialized = [];
    for (const { blobSha, filePath } of uniqueBlobs.values()) {
      const rawContent = runGit(repoRoot, ['cat-file', 'blob', blobSha]);
      const views = prepareBlobViews(filePath, rawContent);
      for (const view of views) {
        materialized.push(materializeOpaqueBlob(tmpDir, materialized.length, filePath, view));
      }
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
      message: `Scanned ${uniqueBlobs.size} unique blob(s) (${materialized.length} view(s)) across ${outgoingCommits.size} outgoing commit(s); no secrets found.`,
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
    const detail = sanitizeDisplayText(error instanceof Error ? error.message : String(error));
    process.stderr.write(`\n[secret-guard] Fail-closed error: ${detail}\n\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
