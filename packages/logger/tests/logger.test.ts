import {
  Logger,
  createLogger,
  resolveServiceVersion,
  resolveProjectId,
} from '../src/index';

describe('packages/logger', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe('resolveServiceVersion', () => {
    it('returns K_REVISION when present', () => {
      process.env.K_REVISION = 'rev-001';
      process.env.npm_package_version = '1.0.0';
      expect(resolveServiceVersion()).toBe('rev-001');
    });

    it('returns npm_package_version when K_REVISION is absent', () => {
      delete process.env.K_REVISION;
      process.env.npm_package_version = '2.3.4';
      expect(resolveServiceVersion()).toBe('2.3.4');
    });

    it('returns unknown when both are absent', () => {
      delete process.env.K_REVISION;
      delete process.env.npm_package_version;
      expect(resolveServiceVersion()).toBe('unknown');
    });
  });

  describe('resolveProjectId', () => {
    it('returns GCP_PROJECT_ID when present', () => {
      process.env.GCP_PROJECT_ID = 'my-custom-project';
      process.env.GOOGLE_CLOUD_PROJECT = 'fallback-project';
      expect(resolveProjectId()).toBe('my-custom-project');
    });

    it('returns GOOGLE_CLOUD_PROJECT when GCP_PROJECT_ID is absent', () => {
      delete process.env.GCP_PROJECT_ID;
      process.env.GOOGLE_CLOUD_PROJECT = 'fallback-project';
      expect(resolveProjectId()).toBe('fallback-project');
    });

    it('returns empty string when neither is present', () => {
      delete process.env.GCP_PROJECT_ID;
      delete process.env.GOOGLE_CLOUD_PROJECT;
      expect(resolveProjectId()).toBe('');
    });
  });

  describe('Logger constructor and default params', () => {
    it('initializes with default parameter values when no arguments are passed', () => {
      delete process.env.K_REVISION;
      delete process.env.npm_package_version;
      delete process.env.GCP_PROJECT_ID;
      delete process.env.GOOGLE_CLOUD_PROJECT;

      const defaultLogger = new Logger();
      expect(defaultLogger).toBeDefined();

      const createdDefaultLogger = createLogger();
      expect(createdDefaultLogger).toBeDefined();
    });
  });

  describe('parseTraceContext', () => {
    it('returns empty object for empty or invalid headers', () => {
      const logger = new Logger('test-service', '1.0.0', 'test-proj');
      expect(logger.parseTraceContext()).toEqual({});
      expect(logger.parseTraceContext('')).toEqual({});
      expect(logger.parseTraceContext(undefined)).toEqual({});
    });

    it('parses trace, spanId, and sampled correctly when projectId is configured', () => {
      const logger = new Logger('test-service', '1.0.0', 'test-proj');
      const traceHeader = '105445aa7843bc8bf888d053716e0ad8/000000000000004a;o=1';
      const parsed = logger.parseTraceContext(traceHeader);

      expect(parsed).toEqual({
        trace: 'projects/test-proj/traces/105445aa7843bc8bf888d053716e0ad8',
        spanId: '000000000000004a',
        sampled: true,
      });
    });

    it('parses trace and spanId without options correctly', () => {
      const logger = new Logger('test-service', '1.0.0', 'test-proj');
      const traceHeader = 'trace-no-opts/span-no-opts';
      const parsed = logger.parseTraceContext(traceHeader);

      expect(parsed).toEqual({
        trace: 'projects/test-proj/traces/trace-no-opts',
        spanId: 'span-no-opts',
        sampled: false,
      });
    });

    it('handles trace header without spanId', () => {
      const logger = new Logger('test-service', '1.0.0', 'test-proj');
      const traceHeader = 'trace-only';
      const parsed = logger.parseTraceContext(traceHeader);

      expect(parsed).toEqual({
        trace: 'projects/test-proj/traces/trace-only',
        spanId: undefined,
        sampled: false,
      });
    });

    it('omits trace prefix when projectId is empty', () => {
      const logger = new Logger('test-service', '1.0.0', '');
      const traceHeader = '105445aa7843bc8bf888d053716e0ad8/000000000000004a;o=0';
      const parsed = logger.parseTraceContext(traceHeader);

      expect(parsed.trace).toBeUndefined();
      expect(parsed.spanId).toBe('000000000000004a');
      expect(parsed.sampled).toBe(false);
    });
  });

  describe('logging emission', () => {
    let stdoutWriteSpy: jest.SpyInstance;
    let stderrWriteSpy: jest.SpyInstance;

    beforeEach(() => {
      stdoutWriteSpy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
      stderrWriteSpy = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    });

    afterEach(() => {
      stdoutWriteSpy.mockRestore();
      stderrWriteSpy.mockRestore();
    });

    it('emits info log to stdout with structured format', () => {
      const logger = createLogger('unit-service', { serviceVersion: '0.1.0', projectId: 'test-project' });
      logger.info('System initiated', { port: 8080 }, 'trace-abc/span-123;o=1');

      expect(stdoutWriteSpy).toHaveBeenCalledTimes(1);
      const output = JSON.parse(stdoutWriteSpy.mock.calls[0][0]);

      expect(output.severity).toBe('INFO');
      expect(output.message).toBe('System initiated');
      expect(output.serviceContext).toEqual({ service: 'unit-service', version: '0.1.0' });
      expect(output['logging.googleapis.com/trace']).toBe('projects/test-project/traces/trace-abc');
      expect(output['logging.googleapis.com/spanId']).toBe('span-123');
      expect(output['logging.googleapis.com/trace_sampled']).toBe(true);
      expect(output.context).toEqual({ port: 8080 });
      expect(output.timestamp).toBeDefined();
    });

    it('emits warn log to stdout with WARNING severity and trace context', () => {
      const logger = createLogger('unit-service', { serviceVersion: '0.1.0', projectId: 'test-project' });
      logger.warn('Resource rate limited', { retryAfter: 30 }, 'trace-warn/span-warn;o=0');

      expect(stdoutWriteSpy).toHaveBeenCalledTimes(1);
      const output = JSON.parse(stdoutWriteSpy.mock.calls[0][0]);

      expect(output.severity).toBe('WARNING');
      expect(output.message).toBe('Resource rate limited');
      expect(output.context).toEqual({ retryAfter: 30 });
      expect(output['logging.googleapis.com/trace']).toBe('projects/test-project/traces/trace-warn');
      expect(output['logging.googleapis.com/spanId']).toBe('span-warn');
      expect(output['logging.googleapis.com/trace_sampled']).toBe(false);
    });

    it('emits debug log to stdout with DEBUG severity and trace context', () => {
      const logger = createLogger('unit-service', { projectId: 'test-project' });
      logger.debug('Cache hit', { key: 'session-1' }, 'trace-debug/span-debug;o=1');

      expect(stdoutWriteSpy).toHaveBeenCalledTimes(1);
      const output = JSON.parse(stdoutWriteSpy.mock.calls[0][0]);

      expect(output.severity).toBe('DEBUG');
      expect(output.message).toBe('Cache hit');
      expect(output.context).toEqual({ key: 'session-1' });
      expect(output['logging.googleapis.com/trace']).toBe('projects/test-project/traces/trace-debug');
      expect(output['logging.googleapis.com/spanId']).toBe('span-debug');
      expect(output['logging.googleapis.com/trace_sampled']).toBe(true);
    });

    it('emits error log to stderr with Error instance and Cloud Error Reporting type', () => {
      const logger = createLogger('unit-service', { serviceVersion: '1.0.0', projectId: 'test-project' });
      const testError = new Error('Database disconnected');
      logger.error('Failed to execute query', testError, { query: 'SELECT 1' }, 'trace-err/span-err;o=1');

      expect(stderrWriteSpy).toHaveBeenCalledTimes(1);
      const output = JSON.parse(stderrWriteSpy.mock.calls[0][0]);

      expect(output.severity).toBe('ERROR');
      expect(output.message).toBe('Failed to execute query: Database disconnected');
      expect(output.error).toEqual({
        name: 'Error',
        message: 'Database disconnected',
        stack: testError.stack,
      });
      expect(output['@type']).toBe(
        'type.googleapis.com/google.devtools.clouderrorreporting.v1beta1.ReportedErrorEvent'
      );
      expect(output.context).toEqual({ query: 'SELECT 1' });
      expect(output['logging.googleapis.com/trace']).toBe('projects/test-project/traces/trace-err');
    });

    it('formats non-Error objects and primitives passed as error', () => {
      const logger = createLogger('unit-service');
      logger.error('Object error occurred', { code: 500, detail: 'bad state' });

      expect(stderrWriteSpy).toHaveBeenCalledTimes(1);
      const output = JSON.parse(stderrWriteSpy.mock.calls[0][0]);
      expect(output.error?.name).toBe('NonErrorObject');
      expect(output.error?.message).toBe(JSON.stringify({ code: 500, detail: 'bad state' }));

      stderrWriteSpy.mockClear();
      logger.error('Primitive error occurred', 'something failed', { extra: true });
      const primitiveOutput = JSON.parse(stderrWriteSpy.mock.calls[0][0]);
      expect(primitiveOutput.error?.name).toBe('PrimitiveError');
      expect(primitiveOutput.error?.message).toBe('something failed');
      expect(primitiveOutput.context).toEqual({ extra: true });

      stderrWriteSpy.mockClear();
      logger.error('No error instance provided', undefined, { attempt: 3 });
      const noErrorOutput = JSON.parse(stderrWriteSpy.mock.calls[0][0]);
      expect(noErrorOutput.error).toBeUndefined();
      expect(noErrorOutput.context).toEqual({ attempt: 3 });

      // Redacts sensitive keys, handles circular references, and truncates huge non-Error payloads
      stderrWriteSpy.mockClear();
      const circular: Record<string, unknown> = {
        headers: { authorization: 'Bearer top-secret-jwt' },
        apiKey: 'secret-api-key',
        nested: ['ok', 'x'.repeat(700)],
      };
      circular.self = circular;
      logger.error('Sanitized object error', circular, { circularRef: circular });
      const sanitizedOutput = JSON.parse(stderrWriteSpy.mock.calls[0][0]);
      expect(sanitizedOutput.error?.name).toBe('NonErrorObject');
      expect(sanitizedOutput.error?.message).toContain('[REDACTED]');
      expect(sanitizedOutput.error?.message).toContain('[Circular]');
      expect(sanitizedOutput.error?.message).toContain('...[truncated]');
      expect(sanitizedOutput.error?.message).not.toContain('top-secret-jwt');
      expect(sanitizedOutput.error?.message).not.toContain('secret-api-key');
      expect(sanitizedOutput.context).toBeDefined();
    });

    it('always sanitizes sensitive keys, PII, CRLF, nested errors, and BigInt in normal-path context', () => {
      const logger = createLogger('unit-service', { serviceVersion: '1.0.0', projectId: 'test-project' });
      const nestedErr = Object.assign(new Error('upstream\r\nfailed'), {
        headers: { authorization: 'Bearer leak-me' },
        config: { apiKey: 'should-not-appear' },
        cause: new Error('root\ncause'),
      });

      logger.info('Processed request', {
        authorization: 'Bearer raw-jwt',
        cookie: '__session=cs_live_secret',
        apiKey: 'AIza-secret',
        secret: 's3cr3t',
        token: 'tok-value',
        idToken: 'id-jwt',
        email: 'user@example.com',
        customerEmail: 'buyer@example.com',
        phone: '+1-555-0100',
        emailVerified: true,
        email_verified: false,
        maxOutputTokens: 2048,
        totalTokenCount: 512,
        inputTokens: 300,
        outputTokens: 212,
        promptTokenCount: 300,
        candidatesTokenCount: 212,
        rawText: 'line1\r\nline2',
        count: BigInt(42),
        nested: [{ password: 'pw', safe: 'ok' }],
        nestedErr,
      });

      expect(stdoutWriteSpy).toHaveBeenCalledTimes(1);
      const rawLine: string = stdoutWriteSpy.mock.calls[0][0];
      expect(rawLine.trimEnd()).not.toContain('\n');
      expect(rawLine.trimEnd()).not.toContain('\r');

      const output = JSON.parse(rawLine);
      expect(output.context.authorization).toBe('[REDACTED]');
      expect(output.context.cookie).toBe('[REDACTED]');
      expect(output.context.apiKey).toBe('[REDACTED]');
      expect(output.context.secret).toBe('[REDACTED]');
      expect(output.context.token).toBe('[REDACTED]');
      expect(output.context.idToken).toBe('[REDACTED]');
      expect(output.context.email).toBe('[REDACTED]');
      expect(output.context.customerEmail).toBe('[REDACTED]');
      expect(output.context.phone).toBe('[REDACTED]');
      expect(output.context.emailVerified).toBe(true);
      expect(output.context.email_verified).toBe(false);
      expect(output.context.maxOutputTokens).toBe(2048);
      expect(output.context.totalTokenCount).toBe(512);
      expect(output.context.inputTokens).toBe(300);
      expect(output.context.outputTokens).toBe(212);
      expect(output.context.promptTokenCount).toBe(300);
      expect(output.context.candidatesTokenCount).toBe(212);
      expect(output.context.rawText).toBe('line1 line2');
      expect(output.context.count).toBe('42');
      expect(output.context.nested).toEqual([{ password: '[REDACTED]', safe: 'ok' }]);
      expect(output.context.nestedErr).toEqual({
        name: 'Error',
        message: 'upstream failed',
        cause: { name: 'Error', message: 'root cause' },
      });
      expect(rawLine).not.toContain('raw-jwt');
      expect(rawLine).not.toContain('cs_live_secret');
      expect(rawLine).not.toContain('buyer@example.com');
      expect(rawLine).not.toContain('leak-me');
      expect(rawLine).not.toContain('should-not-appear');
    });

    it('sanitizes CRLF inside Error messages while preserving normal structured output', () => {
      const logger = createLogger('unit-service');
      logger.error('Request failed', new Error('bad\r\ninput'), { token: 'secret-tok' });

      expect(stderrWriteSpy).toHaveBeenCalledTimes(1);
      const rawLine: string = stderrWriteSpy.mock.calls[0][0];
      const output = JSON.parse(rawLine);
      expect(output.message).toBe('Request failed: bad input');
      expect(output.error.message).toBe('bad input');
      expect(output.context).toEqual({ token: '[REDACTED]' });
      expect(rawLine).not.toContain('secret-tok');
    });

    it('emits sanitized single- and multi-level cause chains and safe string/numeric codes for top-level Error', () => {
      const logger = createLogger('unit-service', { serviceVersion: '1.0.0', projectId: 'test-project' });

      // Single-level cause with string code and CR/LF stripping
      const singleCause = Object.assign(new Error('permission\r\ndenied'), { code: 7 });
      const singleErr = Object.assign(new Error('Failed to\nrevoke tokens', { cause: singleCause }), {
        code: 'auth/insufficient-permission',
        headers: { authorization: 'Bearer leak-top' },
        apiKey: 'secret-top-key',
      });
      singleErr.name = 'FirebaseAuth\r\nError';

      logger.error('Auth mutation failed', singleErr);
      expect(stderrWriteSpy).toHaveBeenCalledTimes(1);
      const singleRawLine: string = stderrWriteSpy.mock.calls[0][0];
      expect(singleRawLine.trimEnd()).not.toContain('\n');
      expect(singleRawLine.trimEnd()).not.toContain('\r');
      const singleOutput = JSON.parse(singleRawLine);
      expect(singleOutput.error).toEqual({
        name: 'FirebaseAuth Error',
        message: 'Failed to revoke tokens',
        stack: singleErr.stack,
        code: 'auth/insufficient-permission',
        cause: {
          name: 'Error',
          message: 'permission denied',
          code: 7,
        },
      });
      expect(singleRawLine).not.toContain('leak-top');
      expect(singleRawLine).not.toContain('secret-top-key');

      // Multi-level cause with numeric top-level code and nested plain object redaction
      stderrWriteSpy.mockClear();
      const level3 = {
        authorization: 'Bearer deep-secret',
        apiKey: 'deep-api-key',
        email: 'user@example.com',
        reason: 'missing\r\npermission',
      };
      const level2 = Object.assign(new Error('grpc\ncall failed', { cause: level3 }), {
        code: 'grpc/permission-denied',
      });
      const level1 = Object.assign(new Error('outer error', { cause: level2 }), { code: 7 });

      logger.error('Multi-level failure', level1);
      const multiRawLine: string = stderrWriteSpy.mock.calls[0][0];
      const multiOutput = JSON.parse(multiRawLine);
      expect(multiOutput.error).toEqual({
        name: 'Error',
        message: 'outer error',
        stack: level1.stack,
        code: 7,
        cause: {
          name: 'Error',
          message: 'grpc call failed',
          code: 'grpc/permission-denied',
          cause: {
            authorization: '[REDACTED]',
            apiKey: '[REDACTED]',
            email: '[REDACTED]',
            reason: 'missing permission',
          },
        },
      });
      expect(multiRawLine).not.toContain('deep-secret');
      expect(multiRawLine).not.toContain('deep-api-key');
      expect(multiRawLine).not.toContain('user@example.com');
    });

    it('truncates oversized top-level Error fields without double truncation and drops non-safe codes', () => {
      const logger = createLogger('unit-service');
      const longMessage = 'm'.repeat(600);
      const longCode = `err\r\n${'c'.repeat(600)}`;
      const errWithLongFields = Object.assign(new Error(longMessage), { code: longCode });

      logger.error('Oversized error', errWithLongFields);
      const longOutput = JSON.parse(stderrWriteSpy.mock.calls[0][0]);
      expect(longOutput.error.message).toBe(`${'m'.repeat(512)}...[truncated]`);
      expect(longOutput.error.code).toBe(`err ${'c'.repeat(508)}...[truncated]`);
      expect(longOutput.error.code).not.toContain('...[truncated]...[truncated]');
      expect(longOutput.error.message).not.toContain('...[truncated]...[truncated]');

      const unsafeCodes: unknown[] = [true, { secret: 'nope' }, Number.NaN, Number.POSITIVE_INFINITY];
      for (const unsafeCode of unsafeCodes) {
        stderrWriteSpy.mockClear();
        const err = Object.assign(new Error('bad code'), { code: unsafeCode });
        logger.error('Unsafe code test', err);
        const output = JSON.parse(stderrWriteSpy.mock.calls[0][0]);
        expect(output.error.code).toBeUndefined();
        expect('code' in output.error).toBe(false);
      }
    });

    it('handles circular and deeply nested cause chains without crashing', () => {
      const logger = createLogger('unit-service');

      // Direct self-referential cause
      const selfRef = new Error('self cycle');
      (selfRef as { cause?: unknown }).cause = selfRef;
      logger.error('Self cycle error', selfRef);
      const selfOutput = JSON.parse(stderrWriteSpy.mock.calls[0][0]);
      expect(selfOutput.error).toEqual({
        name: 'Error',
        message: 'self cycle',
        stack: selfRef.stack,
        cause: '[Circular]',
      });

      // Indirect two-node cycle
      stderrWriteSpy.mockClear();
      const first = new Error('first');
      const second = new Error('second', { cause: first });
      (first as { cause?: unknown }).cause = second;
      logger.error('Indirect cycle error', first);
      const indirectOutput = JSON.parse(stderrWriteSpy.mock.calls[0][0]);
      expect(indirectOutput.error.cause).toEqual({
        name: 'Error',
        message: 'second',
        cause: '[Circular]',
      });

      // Chain deeper than max depth (6)
      stderrWriteSpy.mockClear();
      let deepErr = new Error('level-7');
      for (let i = 6; i >= 0; i -= 1) {
        deepErr = new Error(`level-${i}`, { cause: deepErr });
      }
      logger.error('Deep chain error', deepErr);
      const deepOutput = JSON.parse(stderrWriteSpy.mock.calls[0][0]);
      let cursor: { message?: unknown; cause?: unknown } = deepOutput.error as {
        message?: unknown;
        cause?: unknown;
      };
      for (let i = 0; i < 5; i += 1) {
        expect(cursor.message).toBe(`level-${i}`);
        cursor = cursor.cause as { message?: unknown; cause?: unknown };
      }
      expect(cursor.message).toBe('level-5');
      expect(cursor.cause).toBe('[MaxDepth]');
    });

    it('preserves Date ISO strings, strips CR/LF in nested Error.name, redacts non-boolean emailVerified, and guards function/toJSON properties', () => {
      const logger = createLogger('unit-service');
      const createdAt = new Date('2026-12-26T12:00:00.000Z');
      const invalidDate = new Date('not-a-date');
      const customErr = new Error('boom');
      customErr.name = 'Custom\r\nError';

      logger.info('Audit edge cases', {
        createdAt,
        invalidDate,
        emailVerified: 'leak@example.com',
        email_verified: true,
        customErr,
        callback: () => 'noop',
        toJSON: () => {
          throw new Error('should never execute');
        },
      });

      expect(stdoutWriteSpy).toHaveBeenCalledTimes(1);
      const rawLine: string = stdoutWriteSpy.mock.calls[0][0];
      const output = JSON.parse(rawLine);
      expect(output.context).toEqual({
        createdAt: '2026-12-26T12:00:00.000Z',
        invalidDate: 'Invalid Date',
        emailVerified: '[REDACTED]',
        email_verified: true,
        customErr: { name: 'Custom Error', message: 'boom' },
        callback: '[Function]',
        toJSON: '[Function]',
      });
      expect(rawLine).not.toContain('leak@example.com');
    });

    it('redacts edge shared secret header keys (x-lounge-edge-secret and custom edge secret headers)', () => {
      const logger = createLogger('lounge-backend');
      logger.warn('Blocked request missing edge secret', {
        'x-lounge-edge-secret': 'super-sensitive-edge-secret-value-12345',
        'x-custom-edge-secret': 'another-sensitive-secret-value-67890',
        path: '/api/v1/lounge/config',
      });

      expect(stdoutWriteSpy).toHaveBeenCalledTimes(1);
      const rawLine: string = stdoutWriteSpy.mock.calls[0][0];
      const output = JSON.parse(rawLine);
      expect(output.context).toEqual({
        'x-lounge-edge-secret': '[REDACTED]',
        'x-custom-edge-secret': '[REDACTED]',
        path: '/api/v1/lounge/config',
      });
      expect(rawLine).not.toContain('super-sensitive-edge-secret-value-12345');
      expect(rawLine).not.toContain('another-sensitive-secret-value-67890');
    });
  });
});
