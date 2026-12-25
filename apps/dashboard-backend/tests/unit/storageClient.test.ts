import { Storage } from '@google-cloud/storage';
import { PassThroughClient } from 'google-auth-library';
import { config, parseStorageEmulatorEndpoint } from '../../src/config';
import {
  getGcsStorageClient,
  resetGcsStorageClientForTesting,
} from '../../src/lib/storage';

jest.mock('@google-cloud/storage', () => ({
  Storage: jest.fn().mockImplementation(() => ({ bucket: jest.fn() })),
}));

describe('getGcsStorageClient', () => {
  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    jest.clearAllMocks();
    resetGcsStorageClientForTesting();
    process.env.NODE_ENV = 'test';
  });

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
    resetGcsStorageClientForTesting();
  });

  it('constructs default authenticated Storage without authClient when emulator endpoint is unset', () => {
    const spy = jest.replaceProperty(config.gcp, 'storageEmulatorEndpoint', undefined);
    try {
      getGcsStorageClient();
      expect(Storage).toHaveBeenCalledWith({
        projectId: config.gcp.projectId,
      });
      const callArg = (Storage as unknown as jest.Mock).mock.calls[0][0] as Record<string, unknown>;
      expect(callArg['authClient']).toBeUndefined();
      expect(callArg['apiEndpoint']).toBeUndefined();
    } finally {
      spy.restore();
    }
  });

  it('attaches apiEndpoint and PassThroughClient when emulator endpoint is set in explicit test or development mode', () => {
    const spy = jest.replaceProperty(
      config.gcp,
      'storageEmulatorEndpoint',
      'http://127.0.0.1:9199',
    );
    try {
      for (const env of ['test', 'development']) {
        jest.clearAllMocks();
        resetGcsStorageClientForTesting();
        process.env.NODE_ENV = env;
        getGcsStorageClient();
        expect(Storage).toHaveBeenCalledTimes(1);
        const callArg = (Storage as unknown as jest.Mock).mock.calls[0][0] as Record<string, unknown>;
        expect(callArg['projectId']).toBe(config.gcp.projectId);
        expect(callArg['apiEndpoint']).toBe('http://127.0.0.1:9199');
        expect(callArg['authClient']).toBeInstanceOf(PassThroughClient);
      }
    } finally {
      spy.restore();
    }
  });

  it('never attaches PassThroughClient or emulator apiEndpoint when NODE_ENV is production, staging, or unset', () => {
    const spy = jest.replaceProperty(
      config.gcp,
      'storageEmulatorEndpoint',
      'http://127.0.0.1:9199',
    );
    try {
      for (const env of ['production', 'staging', undefined]) {
        jest.clearAllMocks();
        resetGcsStorageClientForTesting();
        if (env === undefined) {
          delete process.env.NODE_ENV;
        } else {
          process.env.NODE_ENV = env;
        }
        getGcsStorageClient();
        expect(Storage).toHaveBeenCalledTimes(1);
        const callArg = (Storage as unknown as jest.Mock).mock.calls[0][0] as Record<string, unknown>;
        expect(callArg['authClient']).toBeUndefined();
        expect(callArg['apiEndpoint']).toBeUndefined();
      }
    } finally {
      spy.restore();
    }
  });
});

describe('parseStorageEmulatorEndpoint', () => {
  it('accepts valid loopback http:// endpoints and returns normalized origin', () => {
    expect(parseStorageEmulatorEndpoint('127.0.0.1:9199')).toBe('http://127.0.0.1:9199');
    expect(parseStorageEmulatorEndpoint('http://localhost:9199/some/path')).toBe(
      'http://localhost:9199',
    );
    expect(parseStorageEmulatorEndpoint('[::1]:9199')).toBe('http://[::1]:9199');
    expect(parseStorageEmulatorEndpoint('   ')).toBeUndefined();
  });

  it('rejects malformed, credentialed, non-http, portless, port-0, and non-loopback endpoints', () => {
    for (const bad of [
      'http://[::1',
      'http://' + ['user', 'pass'].join(':') + '@127.0.0.1:9199',
      'https://127.0.0.1:9199',
      'http://127.0.0.1',
      'http://127.0.0.1:0',
      'http://169.254.169.254:80',
      'evil.example:9199',
    ]) {
      expect(() => parseStorageEmulatorEndpoint(bad)).toThrow();
    }
  });
});
