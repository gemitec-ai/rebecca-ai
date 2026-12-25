/**
 * @fileoverview Configures Git `core.hooksPath` to `.githooks` for local secret-leak protection.
 * Safe no-op in CI (`CI=true`/`CI=1`), outside a Git working tree, or when an effective
 * global/system/local `core.hooksPath` is already configured (warns without shadowing).
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function sanitizeLogText(value) {
  return String(value)
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x9b[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ');
}

/**
 * Reads `core.hooksPath` for the specified git config scope.
 * Returns `undefined` only when the key is unset (exit status 1), and `null` on unexpected git errors.
 */
function readHooksPath(repoRoot, scopeArgs = []) {
  try {
    return execFileSync('git', ['config', ...scopeArgs, '--get', 'core.hooksPath'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    if (error && typeof error === 'object' && error.status === 1) {
      return undefined;
    }
    const rawStderr =
      error && typeof error === 'object' && typeof error.stderr === 'string'
        ? error.stderr.trim()
        : '';
    const detail = sanitizeLogText(
      rawStderr.length > 0
        ? rawStderr.split(/\r?\n/)[0]
        : error instanceof Error
          ? error.message
          : String(error),
    );
    process.stderr.write(
      `[setup-git-hooks] Warning: could not read core.hooksPath: ${detail}\n`,
    );
    return null;
  }
}

function setupGitHooks() {
  if (process.env.CI === 'true' || process.env.CI === '1') {
    return;
  }

  let repoRoot;
  try {
    repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return;
  }

  if (!repoRoot) {
    return;
  }

  const hooksDir = path.join(repoRoot, '.githooks');
  if (!fs.existsSync(hooksDir)) {
    return;
  }

  const effectiveHooksPath = readHooksPath(repoRoot);
  if (effectiveHooksPath === null) {
    return;
  }
  if (effectiveHooksPath !== undefined && effectiveHooksPath !== '.githooks') {
    process.stderr.write(
      `[setup-git-hooks] Keeping existing core.hooksPath="${sanitizeLogText(effectiveHooksPath)}". To enable repo secret guards, run: git config --local core.hooksPath .githooks\n`,
    );
    return;
  }

  const localHooksPath = readHooksPath(repoRoot, ['--local']);
  if (localHooksPath === null) {
    return;
  }
  if (localHooksPath === undefined) {
    try {
      execFileSync('git', ['config', '--local', 'core.hooksPath', '.githooks'], {
        cwd: repoRoot,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
    } catch (error) {
      const detail = sanitizeLogText(error instanceof Error ? error.message : String(error));
      process.stderr.write(
        `[setup-git-hooks] Warning: could not set core.hooksPath (.git/config may be read-only): ${detail}\n`,
      );
      return;
    }
  }

  if (process.platform !== 'win32') {
    for (const hookName of ['pre-commit', 'pre-push']) {
      const hookPath = path.join(hooksDir, hookName);
      if (!fs.existsSync(hookPath)) {
        continue;
      }
      try {
        const mode = fs.statSync(hookPath).mode;
        if ((mode & 0o111) !== 0o111) {
          fs.chmodSync(hookPath, 0o755);
        }
      } catch (error) {
        const detail = sanitizeLogText(error instanceof Error ? error.message : String(error));
        process.stderr.write(
          `[setup-git-hooks] Warning: could not chmod ${hookName}: ${detail}\n`,
        );
      }
    }
  }
}

setupGitHooks();
