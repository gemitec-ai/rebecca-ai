import { Storage as GcsStorage } from '@google-cloud/storage';
import { PassThroughClient } from 'google-auth-library';
import { config } from '../config';

/**
 * Singleton instance cache for Google Cloud Storage client.
 * Configured strictly via config.gcp with validated emulator endpoint.
 */
let cachedGcsStorage: GcsStorage | null = null;

export const getGcsStorageClient = (): GcsStorage => {
  if (!cachedGcsStorage) {
    const apiEndpoint = config.gcp.storageEmulatorEndpoint;
    const nodeEnv = process.env.NODE_ENV;
    // Fail-closed: enable unauthenticated emulator client only in explicit local dev/test runs.
    const useEmulatorAuth =
      Boolean(apiEndpoint) && (nodeEnv === 'development' || nodeEnv === 'test');

    cachedGcsStorage = new GcsStorage({
      projectId: config.gcp.projectId,
      // `@google-cloud/storage` v9 requires an authClient even for custom endpoints;
      // restrict PassThroughClient strictly to non-production local emulator runs.
      ...(useEmulatorAuth ? { apiEndpoint, authClient: new PassThroughClient() } : {}),
    });
  }
  return cachedGcsStorage;
};

/**
 * Resets cached client for test isolation.
 */
export const resetGcsStorageClientForTesting = (): void => {
  cachedGcsStorage = null;
};
