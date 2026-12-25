/**
 * @fileoverview Configures Git `core.hooksPath` to `.githooks` for local secret-leak protection.
 * Safe no-op in CI (`CI=true`) or when executed outside a Git working tree.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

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

  execFileSync('git', ['config', 'core.hooksPath', '.githooks'], {
    cwd: repoRoot,
    stdio: ['ignore', 'ignore', 'pipe'],
  });

  if (process.platform !== 'win32') {
    for (const hookName of ['pre-commit', 'pre-push']) {
      const hookPath = path.join(hooksDir, hookName);
      if (fs.existsSync(hookPath)) {
        fs.chmodSync(hookPath, 0o755);
      }
    }
  }
}

setupGitHooks();
