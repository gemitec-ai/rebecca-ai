import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  isBinaryBuffer,
  isForbiddenSecretPath,
  isSkippableBinaryPath,
  parseDiffTreeRawZ,
  parsePrePushStdin,
  resolveOutgoingCommitArgs,
  runSecretGuard,
} from './secret-guard.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRETLINT_RC = path.join(REPO_ROOT, '.secretlintrc.json');

// Construct a synthetic secret-format string dynamically so this test file itself never trips secret scanners.
const SYNTHETIC_SECRET_KEY = ['sk', 'live', '51AbCdEf1234567890GhIjKlMnOpQrStUvWxYz1234567890'].join('_');
const ZERO_SHA = '0'.repeat(40);

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

describe('secret-guard unit tests', () => {
  it('blocks sensitive env, key, credential, SSH, rc, and dump paths while allowing .env.example', () => {
    const blocked = [
      '.env',
      'apps/lounge-backend/.env',
      'apps\\bot-backend\\.env.local',
      'prod.env',
      'prod.env.local',
      'app.env.production',
      'service.env.bak',
      '.env.ts',
      '.env.config.js',
      '.envrc',
      'certs/server.pem',
      'key.ppk',
      'infra.tfstate',
      'infra.tfstate.backup',
      'private.key',
      'keystore.p12',
      'gcp-key-prod.json',
      'gcp_key.json',
      'firebase-key.json',
      'my-service-account.json',
      'service_account.json',
      'serviceAccount.json',
      'oauth-credentials.json',
      'firebase-adminsdk-abc123.json',
      'client_secret_123.json',
      'google-services.json',
      'GoogleService-Info.plist',
      'id_rsa',
      'id_ed25519',
      '.npmrc',
      '.pypirc',
      '.netrc',
      '.git-credentials',
      '.htpasswd',
      'main.tfvars',
      'local_db.json',
      'local_raw_logs.jsonl',
      '.env.example ',
    ];
    for (const p of blocked) {
      assert.equal(isForbiddenSecretPath(p), true, `Expected blocked: ${p}`);
    }

    const allowed = [
      '.env.example',
      'apps/bot-backend/.env.example',
      'apps/lounge-backend/app.env.example',
      'src/vite.env.d.ts',
      'src/foo.env.config.ts',
      'src/app.env.ts',
      'src/foo.env.test.mjs',
      'src/config/index.ts',
      'package.json',
    ];
    for (const p of allowed) {
      assert.equal(isForbiddenSecretPath(p), false, `Expected allowed: ${p}`);
    }
  });

  it('detects binary buffers and restricts skipping to known binary asset extensions', () => {
    assert.equal(isBinaryBuffer(Buffer.from('export const ok = true;\n', 'utf8')), false);
    assert.equal(isBinaryBuffer(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0d])), true);
    assert.equal(isBinaryBuffer(Buffer.alloc(0)), false);

    assert.equal(isSkippableBinaryPath('assets/banner.png'), true);
    assert.equal(isSkippableBinaryPath('wasm/engine.wasm'), false);
    assert.equal(isSkippableBinaryPath('assets/doc.pdf'), false);
    assert.equal(isSkippableBinaryPath('assets/archive.tar'), false);
    assert.equal(isSkippableBinaryPath('assets/bitmap.bmp'), false);
    assert.equal(isSkippableBinaryPath('src/polyglot.ts'), false);
    assert.equal(isSkippableBinaryPath('config/.env.example'), false);
    assert.equal(isSkippableBinaryPath('src/payload.unknown'), false);
    assert.equal(isSkippableBinaryPath('src/extensionless'), false);
  });

  it('parses pre-push stdin updates, skips deletions, and fails fast on malformed lines', () => {
    const existingSha = 'a'.repeat(40);
    const remoteSha = 'b'.repeat(40);
    const parsed = parsePrePushStdin(
      [
        `refs/heads/main ${existingSha} refs/heads/main ${remoteSha}`,
        `refs/heads/feat ${existingSha} refs/heads/feat ${ZERO_SHA}`,
        `(delete) ${ZERO_SHA} refs/heads/old ${remoteSha}`,
        '',
      ].join('\n'),
    );
    assert.deepEqual(parsed, [
      { localRef: 'refs/heads/main', localSha: existingSha, remoteRef: 'refs/heads/main', remoteSha },
      { localRef: 'refs/heads/feat', localSha: existingSha, remoteRef: 'refs/heads/feat', remoteSha: ZERO_SHA },
    ]);
    const sha256Zero = '0'.repeat(64);
    const sha256Head = 'f'.repeat(64);
    assert.deepEqual(
      parsePrePushStdin(`refs/heads/main ${sha256Head} refs/heads/main ${sha256Zero}\n`),
      [{ localRef: 'refs/heads/main', localSha: sha256Head, remoteRef: 'refs/heads/main', remoteSha: sha256Zero }],
    );
    assert.deepEqual(
      parsePrePushStdin(`(delete) ${sha256Zero} refs/heads/old ${sha256Head}\n`),
      [],
    );
    assert.deepEqual(parsePrePushStdin('   \n\n'), []);
    assert.throws(() => parsePrePushStdin('invalid line'), /Malformed pre-push stdin line/);
    assert.throws(
      () => parsePrePushStdin(`refs/heads/main not-a-sha refs/heads/main ${ZERO_SHA}`),
      /Malformed SHA/,
    );
  });

  it('resolves git rev-list arguments for existing and new remote branches', () => {
    const localSha = '1'.repeat(40);
    const remoteSha = '2'.repeat(40);
    assert.deepEqual(resolveOutgoingCommitArgs({ localSha, remoteSha }, 'origin'), [
      'rev-list',
      `${remoteSha}..${localSha}`,
    ]);
    assert.deepEqual(resolveOutgoingCommitArgs({ localSha, remoteSha: ZERO_SHA }, 'origin'), [
      'rev-list',
      localSha,
      '--not',
      '--remotes=origin',
    ]);
    assert.deepEqual(resolveOutgoingCommitArgs({ localSha, remoteSha: ZERO_SHA }, ''), [
      'rev-list',
      localSha,
    ]);
    assert.deepEqual(
      resolveOutgoingCommitArgs({ localSha, remoteSha: ZERO_SHA }, 'https://example.com/repo.git'),
      ['rev-list', localSha],
    );
  });

  it('parses NUL-delimited git diff-tree --raw output including renames and merge parent headers', () => {
    const blobA = 'a'.repeat(40);
    const blobB = 'b'.repeat(40);
    const raw = Buffer.from(
      `${'c'.repeat(40)}\0` +
        `:000000 100644 ${ZERO_SHA} ${blobA} A\0src/added file.ts\0` +
        `:100644 100644 ${blobA} ${blobB} R100\0old name.ts\0new name.ts\0` +
        `:000000 160000 ${ZERO_SHA} ${blobA} A\0deps/submodule\0`,
      'utf8',
    );
    assert.deepEqual(parseDiffTreeRawZ(raw), [
      { blobSha: blobA, filePath: 'src/added file.ts' },
      { blobSha: blobB, filePath: 'new name.ts' },
    ]);
  });
});

describe('secret-guard git integration tests', () => {
  let tmpRepo;

  before(() => {
    tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'rebecca-secret-guard-test-'));
    git(tmpRepo, ['init']);
    git(tmpRepo, ['config', 'user.email', 'test@example.com']);
    git(tmpRepo, ['config', 'user.name', 'Test User']);
  });

  after(() => {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  });

  it('allows clean staged files, blocks denylist, blocks node_modules & NUL-byte bypasses, and hides temp paths', () => {
    fs.mkdirSync(path.join(tmpRepo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(tmpRepo, 'src', 'clean file.ts'), 'export const value = 42;\n', 'utf8');
    git(tmpRepo, ['add', 'src/clean file.ts']);

    const cleanResult = runSecretGuard({
      mode: 'pre-commit',
      repoRoot: tmpRepo,
      configPath: SECRETLINT_RC,
      secretlintRepoRoot: REPO_ROOT,
    });
    assert.equal(cleanResult.ok, true);
    git(tmpRepo, ['commit', '-m', 'chore: initial clean commit']);

    // Partial staging: staged is clean, working tree has a secret -> must allow commit.
    fs.writeFileSync(
      path.join(tmpRepo, 'src', 'clean file.ts'),
      `export const value = '${SYNTHETIC_SECRET_KEY}';\n`,
      'utf8',
    );
    const partialResult = runSecretGuard({
      mode: 'pre-commit',
      repoRoot: tmpRepo,
      configPath: SECRETLINT_RC,
      secretlintRepoRoot: REPO_ROOT,
    });
    assert.equal(partialResult.ok, true);
    git(tmpRepo, ['checkout', '--', 'src/clean file.ts']);

    // Sensitive file denylist block
    fs.writeFileSync(path.join(tmpRepo, '.env'), 'FOO=bar\n', 'utf8');
    git(tmpRepo, ['add', '.env']);
    const envResult = runSecretGuard({
      mode: 'pre-commit',
      repoRoot: tmpRepo,
      configPath: SECRETLINT_RC,
      secretlintRepoRoot: REPO_ROOT,
    });
    assert.equal(envResult.ok, false);
    assert.match(envResult.message, /\.env/);
    git(tmpRepo, ['reset', 'HEAD', '--', '.env']);
    fs.rmSync(path.join(tmpRepo, '.env'));

    // Secret inside force-added node_modules/** alongside clean file (DEFAULT_IGNORE_PATTERNS bypass test)
    fs.mkdirSync(path.join(tmpRepo, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(tmpRepo, 'src', 'ok2.ts'), 'export const ok = true;\n', 'utf8');
    fs.writeFileSync(path.join(tmpRepo, 'node_modules', 'evil.js'), `export const k = '${SYNTHETIC_SECRET_KEY}';\n`, 'utf8');
    git(tmpRepo, ['add', '-f', 'src/ok2.ts', 'node_modules/evil.js']);
    const nmResult = runSecretGuard({
      mode: 'pre-commit',
      repoRoot: tmpRepo,
      configPath: SECRETLINT_RC,
      secretlintRepoRoot: REPO_ROOT,
    });
    assert.equal(nmResult.ok, false);
    assert.match(nmResult.message, /node_modules\/evil\.js/);
    assert.doesNotMatch(nmResult.message, /rebecca-secret-guard-/);
    assert.doesNotMatch(nmResult.message, new RegExp(SYNTHETIC_SECRET_KEY));
    git(tmpRepo, ['reset', 'HEAD', '--', 'src/ok2.ts', 'node_modules/evil.js']);
    fs.rmSync(path.join(tmpRepo, 'src', 'ok2.ts'));
    fs.rmSync(path.join(tmpRepo, 'node_modules'), { recursive: true, force: true });

    // NUL-byte padded source file bypass test
    fs.writeFileSync(
      path.join(tmpRepo, 'src', 'nullbyte.ts'),
      Buffer.from(`//\0padding\nexport const k = '${SYNTHETIC_SECRET_KEY}';\n`, 'utf8'),
    );
    git(tmpRepo, ['add', 'src/nullbyte.ts']);
    const nulResult = runSecretGuard({
      mode: 'pre-commit',
      repoRoot: tmpRepo,
      configPath: SECRETLINT_RC,
      secretlintRepoRoot: REPO_ROOT,
    });
    assert.equal(nulResult.ok, false);
    assert.match(nulResult.message, /src\/nullbyte\.ts/);
    git(tmpRepo, ['reset', 'HEAD', '--', 'src/nullbyte.ts']);
    fs.rmSync(path.join(tmpRepo, 'src', 'nullbyte.ts'));

    // Unknown extension and extensionless files with NUL bytes must still be normalized and scanned.
    fs.writeFileSync(
      path.join(tmpRepo, 'src', 'payload.unknown'),
      Buffer.from(`\0\0token='${SYNTHETIC_SECRET_KEY}'\n`, 'utf8'),
    );
    fs.writeFileSync(
      path.join(tmpRepo, 'src', 'secretfile'),
      Buffer.from(`hdr\0key='${SYNTHETIC_SECRET_KEY}'\n`, 'utf8'),
    );
    git(tmpRepo, ['add', 'src/payload.unknown', 'src/secretfile']);
    const unknownResult = runSecretGuard({
      mode: 'pre-commit',
      repoRoot: tmpRepo,
      configPath: SECRETLINT_RC,
      secretlintRepoRoot: REPO_ROOT,
    });
    assert.equal(unknownResult.ok, false);
    assert.match(unknownResult.message, /src\/payload\.unknown/);
    assert.match(unknownResult.message, /src\/secretfile/);
    git(tmpRepo, ['reset', 'HEAD', '--', 'src/payload.unknown', 'src/secretfile']);
    fs.rmSync(path.join(tmpRepo, 'src', 'payload.unknown'));
    fs.rmSync(path.join(tmpRepo, 'src', 'secretfile'));

    // Genuine binary .png with NUL bytes is skipped cleanly, while text disguised as .png is scanned.
    fs.writeFileSync(
      path.join(tmpRepo, 'src', 'real.png'),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]),
    );
    git(tmpRepo, ['add', 'src/real.png']);
    const realPngResult = runSecretGuard({
      mode: 'pre-commit',
      repoRoot: tmpRepo,
      configPath: SECRETLINT_RC,
      secretlintRepoRoot: REPO_ROOT,
    });
    assert.equal(realPngResult.ok, true);
    git(tmpRepo, ['reset', 'HEAD', '--', 'src/real.png']);
    fs.rmSync(path.join(tmpRepo, 'src', 'real.png'));

    fs.writeFileSync(
      path.join(tmpRepo, 'src', 'fake.png'),
      `export const k = '${SYNTHETIC_SECRET_KEY}';\n`,
      'utf8',
    );
    git(tmpRepo, ['add', 'src/fake.png']);
    const fakePngResult = runSecretGuard({
      mode: 'pre-commit',
      repoRoot: tmpRepo,
      configPath: SECRETLINT_RC,
      secretlintRepoRoot: REPO_ROOT,
    });
    assert.equal(fakePngResult.ok, false);
    assert.match(fakePngResult.message, /src\/fake\.png/);
    git(tmpRepo, ['reset', 'HEAD', '--', 'src/fake.png']);
    fs.rmSync(path.join(tmpRepo, 'src', 'fake.png'));

    // Polyglot fake PNG with stray NUL byte (fails PNG magic header check -> must be scanned).
    fs.writeFileSync(
      path.join(tmpRepo, 'src', 'polyglot.png'),
      Buffer.from(`\x89PNG\x00k='${SYNTHETIC_SECRET_KEY}'\n`, 'latin1'),
    );
    git(tmpRepo, ['add', 'src/polyglot.png']);
    const polyPngResult = runSecretGuard({
      mode: 'pre-commit',
      repoRoot: tmpRepo,
      configPath: SECRETLINT_RC,
      secretlintRepoRoot: REPO_ROOT,
    });
    assert.equal(polyPngResult.ok, false);
    assert.match(polyPngResult.message, /src\/polyglot\.png/);
    git(tmpRepo, ['reset', 'HEAD', '--', 'src/polyglot.png']);
    fs.rmSync(path.join(tmpRepo, 'src', 'polyglot.png'));

    // Encode UTF-32LE/BE helpers for encoding-confusion regression tests.
    const toUtf32 = (str, littleEndian) => {
      const chars = Array.from(str);
      const buf = Buffer.alloc(4 + chars.length * 4);
      if (littleEndian) {
        buf[0] = 0xff;
        buf[1] = 0xfe;
      } else {
        buf[2] = 0xfe;
        buf[3] = 0xff;
      }
      for (let i = 0; i < chars.length; i += 1) {
        const cp = chars[i].codePointAt(0);
        if (littleEndian) buf.writeUInt32LE(cp, 4 + i * 4);
        else buf.writeUInt32BE(cp, 4 + i * 4);
      }
      return buf;
    };

    // istextorbinary, magic-header, polyglot, and encoding-confusion bypasses
    const trickyFiles = [
      ['src/ctrl01.tf', Buffer.from(`\x01\x02token = "${SYNTHETIC_SECRET_KEY}"\n`, 'latin1')],
      ['src/badutf8.unknown', Buffer.from([0x80, 0x81, 0xfe, ...Buffer.from(` k='${SYNTHETIC_SECRET_KEY}'\n`, 'utf8')])],
      ['src/pureascii.dds', Buffer.from(`k='${SYNTHETIC_SECRET_KEY}'\n`, 'utf8')],
      ['src/pureascii.swf', Buffer.from(`k='${SYNTHETIC_SECRET_KEY}'\n`, 'utf8')],
      ['src/pureascii.tga', Buffer.from(`k='${SYNTHETIC_SECRET_KEY}'\n`, 'utf8')],
      ['src/fake.mp4', Buffer.from(`x\x00k='${SYNTHETIC_SECRET_KEY}'\n`, 'latin1')],
      ['src/fake.tar', Buffer.from(`x\x00k='${SYNTHETIC_SECRET_KEY}'\n`, 'latin1')],
      ['src/magic-spoof.bmp', Buffer.from(`BM\x00k=${SYNTHETIC_SECRET_KEY}\n`, 'latin1')],
      ['src/magic-spoof.gz', Buffer.from(`\x1f\x8b\x00k=${SYNTHETIC_SECRET_KEY}\n`, 'latin1')],
      ['src/magic-spoof.exe', Buffer.from(`MZ\x00k=${SYNTHETIC_SECRET_KEY}\n`, 'latin1')],
      ['src/magic-spoof.pdf', Buffer.from(`%PDF-1.4\n\x00k=${SYNTHETIC_SECRET_KEY}\n`, 'latin1')],
      ['src/magic-spoof.png', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]), Buffer.from(`k=${SYNTHETIC_SECRET_KEY}\n`, 'utf8')])],
      ['src/magic-jpg-utf16le.jpg', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from(`token = ${SYNTHETIC_SECRET_KEY}\n`, 'utf16le')])],
      ['src/magic-png-utf16be.png', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`token = ${SYNTHETIC_SECRET_KEY}\n`, 'utf16le').swap16()])],
      ['src/magic-png-utf32le.png', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), toUtf32(`token = ${SYNTHETIC_SECRET_KEY}\n`, true).subarray(4)])],
      ['src/magic-png-nul-split.png', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]), Buffer.from(`${SYNTHETIC_SECRET_KEY.slice(0, 8)}\x00${SYNTHETIC_SECRET_KEY.slice(8)}\n`, 'latin1')])],
      ['src/magic-png-nul-pem.png', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]), Buffer.from(['-----BEGIN', 'RSA', 'PRIVATE', 'KEY-----'].join('\x00\x00\x00') + '\n' + 'MIIEowIBAAKCAQEA' + 'A'.repeat(128) + '\n' + ['-----END', 'RSA', 'PRIVATE', 'KEY-----'].join('\x00\x00') + '\n', 'latin1')])],
      ['src/foo.env.config.ts', Buffer.from(`export const apiKey = '${SYNTHETIC_SECRET_KEY}';\n`, 'utf8')],
      ['src/magic-png-vt-pem.png', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]), Buffer.from(['-----BEGIN', 'RSA', 'PRIVATE', 'KEY-----'].join(' ') + '\x0bMIIEowIBAAK\x0c' + 'A'.repeat(128) + '\n' + ['-----END', 'RSA', 'PRIVATE', 'KEY-----'].join(' ') + '\n', 'latin1')])],
      ['src/utf16le.ts', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`export const k = '${SYNTHETIC_SECRET_KEY}';\n`, 'utf16le')])],
      ['src/utf16le-nobom.ts', Buffer.from(`export const k = '${SYNTHETIC_SECRET_KEY}';\n`, 'utf16le')],
      ['src/utf16le-padded.ts', Buffer.concat([Buffer.from('// ' + 'a'.repeat(1500) + '\n', 'utf8'), Buffer.from(`export const k = '${SYNTHETIC_SECRET_KEY}';\n`, 'utf16le')])],
      ['src/bom-odd-shift-utf16le.ts', Buffer.concat([Buffer.from([0xff, 0xfe, 0x20]), Buffer.from(`export const k = "${SYNTHETIC_SECRET_KEY}";\n`, 'utf16le')])],
      ['src/bom-prefix-odd-utf16le.ts', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("k='", 'utf8'), Buffer.from(`${SYNTHETIC_SECRET_KEY}'\n`, 'utf16le')])],
      ['src/bom-be-odd-shift.ts', Buffer.concat([Buffer.from([0xfe, 0xff, 0x20]), Buffer.from(`export const k = "${SYNTHETIC_SECRET_KEY}";\n`, 'utf16le').swap16()])],
      ['src/bom32le-then-utf16le.ts', Buffer.concat([Buffer.from([0xff, 0xfe, 0x00, 0x00]), Buffer.from(`export const k = "${SYNTHETIC_SECRET_KEY}";\n`, 'utf16le')])],
      ['src/bom32be-then-utf16le.ts', Buffer.concat([Buffer.from([0x00, 0x00, 0xfe, 0xff]), Buffer.from(`export const k = "${SYNTHETIC_SECRET_KEY}";\n`, 'utf16le')])],
      ['src/bom-spoof.ts', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`export const k = '${SYNTHETIC_SECRET_KEY}';\n`, 'utf8')])],
      ['src/utf32le.ts', toUtf32(`export const k = '${SYNTHETIC_SECRET_KEY}';\n`, true)],
      ['src/utf32be.ts', toUtf32(`export const k = '${SYNTHETIC_SECRET_KEY}';\n`, false)],
    ];
    for (const [rel, buf] of trickyFiles) {
      fs.writeFileSync(path.join(tmpRepo, rel), buf);
      git(tmpRepo, ['add', rel]);
    }
    const trickyResult = runSecretGuard({
      mode: 'pre-commit',
      repoRoot: tmpRepo,
      configPath: SECRETLINT_RC,
      secretlintRepoRoot: REPO_ROOT,
    });
    assert.equal(trickyResult.ok, false);
    for (const [rel] of trickyFiles) {
      assert.match(trickyResult.message, new RegExp(rel.replaceAll('.', '\\.')), `Expected hit for ${rel}`);
      git(tmpRepo, ['reset', 'HEAD', '--', rel]);
      fs.rmSync(path.join(tmpRepo, rel));
    }
  });

  it('blocks a secret buried in outgoing history and in an evil merge commit (pre-push)', () => {
    const baseSha = git(tmpRepo, ['rev-parse', 'HEAD']);

    // Commit a synthetic secret without hooks, then remove it in the next commit.
    const secretPath = path.join(tmpRepo, 'src', 'temp-secret.ts');
    fs.writeFileSync(secretPath, `export const token = '${SYNTHETIC_SECRET_KEY}';\n`, 'utf8');
    git(tmpRepo, ['add', 'src/temp-secret.ts']);
    git(tmpRepo, ['commit', '--no-verify', '-m', 'chore: add secret']);

    fs.rmSync(secretPath);
    git(tmpRepo, ['add', '-u']);
    git(tmpRepo, ['commit', '--no-verify', '-m', 'chore: delete secret']);
    const headSha = git(tmpRepo, ['rev-parse', 'HEAD']);

    const pushResult = runSecretGuard({
      mode: 'pre-push',
      repoRoot: tmpRepo,
      configPath: SECRETLINT_RC,
      secretlintRepoRoot: REPO_ROOT,
      remoteName: 'origin',
      stdinText: `refs/heads/main ${headSha} refs/heads/main ${baseSha}\n`,
    });
    assert.equal(pushResult.ok, false);
    assert.match(pushResult.message, /src\/temp-secret\.ts/);

    // Evil merge commit: create a clean side branch, merge --no-commit, inject secret into merge commit only.
    git(tmpRepo, ['checkout', '-b', 'side-clean', baseSha]);
    fs.writeFileSync(path.join(tmpRepo, 'src', 'side.ts'), 'export const side = 1;\n', 'utf8');
    git(tmpRepo, ['add', 'src/side.ts']);
    git(tmpRepo, ['commit', '--no-verify', '-m', 'chore: clean side commit']);

    git(tmpRepo, ['checkout', '-b', 'merge-base', baseSha]);
    fs.writeFileSync(path.join(tmpRepo, 'src', 'main-clean.ts'), 'export const main = 1;\n', 'utf8');
    git(tmpRepo, ['add', 'src/main-clean.ts']);
    git(tmpRepo, ['commit', '--no-verify', '-m', 'chore: clean main commit']);

    git(tmpRepo, ['merge', '--no-ff', '--no-commit', 'side-clean']);
    fs.writeFileSync(path.join(tmpRepo, 'src', 'evil-merge.ts'), `export const m = '${SYNTHETIC_SECRET_KEY}';\n`, 'utf8');
    git(tmpRepo, ['add', 'src/evil-merge.ts']);
    git(tmpRepo, ['commit', '--no-verify', '-m', 'merge: evil merge']);
    const mergeSha = git(tmpRepo, ['rev-parse', 'HEAD']);

    const mergePushResult = runSecretGuard({
      mode: 'pre-push',
      repoRoot: tmpRepo,
      configPath: SECRETLINT_RC,
      secretlintRepoRoot: REPO_ROOT,
      remoteName: 'origin',
      stdinText: `refs/heads/merge-base ${mergeSha} refs/heads/merge-base ${baseSha}\n`,
    });
    assert.equal(mergePushResult.ok, false);
    assert.match(mergePushResult.message, /src\/evil-merge\.ts/);
  });

  it('fails closed when the local secretlint binary is missing', () => {
    const fakeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rebecca-no-sl-'));
    try {
      git(fakeRoot, ['init']);
      git(fakeRoot, ['config', 'user.email', 'test@example.com']);
      git(fakeRoot, ['config', 'user.name', 'Test User']);
      fs.writeFileSync(path.join(fakeRoot, 'index.ts'), 'export const x = 1;\n', 'utf8');
      git(fakeRoot, ['add', 'index.ts']);
      assert.throws(
        () =>
          runSecretGuard({
            mode: 'pre-commit',
            repoRoot: fakeRoot,
            configPath: SECRETLINT_RC,
            secretlintRepoRoot: fakeRoot,
          }),
        /secretlint CLI not found/,
      );
    } finally {
      fs.rmSync(fakeRoot, { recursive: true, force: true });
    }
  });
});
