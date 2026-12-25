/**
 * Pure runtime environment helpers shared across backend and frontend workspaces.
 * Avoids referencing Node.js globals (`process`, `NodeJS`) so browser builds remain clean.
 */

/**
 * Returns `true` when the provided environment map represents a deployed cloud or non-local
 * runtime (`production`, `staging`, Cloud Run via `K_SERVICE`, or non-emulated Cloud Functions
 * via `FUNCTION_TARGET` without `FUNCTIONS_EMULATOR=true`).
 *
 * Used to fail-closed and disable local-only authentication fallbacks (`BATCH_SECRET_KEY`,
 * `NO_AUTH`) regardless of whether `NODE_ENV` was explicitly set to `production`.
 */
export function isDeployedCloudRuntime(
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  const nodeEnv = env['NODE_ENV']?.trim().toLowerCase();
  if (nodeEnv === 'production' || nodeEnv === 'staging') {
    return true;
  }
  if (env['K_SERVICE']?.trim()) {
    return true;
  }
  const isCloudFunction = Boolean(env['FUNCTION_TARGET']?.trim());
  const isFunctionsEmulator = env['FUNCTIONS_EMULATOR']?.trim().toLowerCase() === 'true';
  return isCloudFunction && !isFunctionsEmulator;
}
