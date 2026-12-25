import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { LoungeAuthService } from '../services/lounge-auth.service';
import {
  isTrustedLoungeApiDestination,
  loungeAuthInterceptor,
} from './lounge-auth.interceptor';

describe('isTrustedLoungeApiDestination', () => {
  const originalOriginApi = (globalThis as { Origin?: unknown }).Origin;

  afterEach(() => {
    if (originalOriginApi === undefined) {
      delete (globalThis as { Origin?: unknown }).Origin;
    } else {
      Object.defineProperty(globalThis, 'Origin', {
        value: originalOriginApi,
        configurable: true,
        writable: true,
      });
    }
  });

  it.each([
    ['/api/v1/lounge/account', 'https://lounge.example.com', '/api/v1/lounge', true],
    ['/api/v1/lounge', 'https://lounge.example.com', '/api/v1/lounge', true],
    ['https://lounge.example.com/api/v1/lounge/session', 'https://lounge.example.com', '/api/v1/lounge', true],
    ['https://bff.example.com/api/v1/lounge/account', 'https://lounge.example.com', 'https://bff.example.com/api/v1/lounge', true],
    ['https://bff.example.com/api/v1/lounge/account', 'https://lounge.example.com', 'https://bff.example.com/', true],
    ['/api/v1/lounge/account', 'https://lounge.example.com', '   ', true],
    ['/assets/persona_cutout.webp', 'https://lounge.example.com', '/api/v1/lounge', false],
    ['/api/v1/dashboard/stats', 'https://lounge.example.com', '/api/v1/lounge', false],
    ['//evil.example/api/v1/lounge/account', 'https://lounge.example.com', '/api/v1/lounge', false],
    ['https://evil.example/api/v1/lounge/account', 'https://lounge.example.com', '/api/v1/lounge', false],
    ['javascript:alert(1)', 'https://lounge.example.com', '/api/v1/lounge', false],
    ['/api/v1/lounge/account', '', '/api/v1/lounge', false],
    ['/api/v1/lounge/account', 'null', '/api/v1/lounge', false],
    ['/api/v1/lounge/account', 'https://lounge.example.com', 'https://bff.example.com/api/v1/lounge', false],
    ['https://lounge.example.com/api/v1/lounge/account', 'https://lounge.example.com', 'https://[invalid-host/api/v1/lounge', false],
    ['https://lounge.example.com/api/v1/lounge/account', 'https://lounge.example.com', 'http://opaque.invalid/api/v1/lounge', false],
  ])('evaluates (%s, origin=%s, base=%s) -> %s', (dest, windowOrigin, apiBaseUrl, expected) => {
    expect(isTrustedLoungeApiDestination(dest, { windowOrigin, apiBaseUrl })).toBe(expected);
  });

  it('rejects opaque or throwing origins when native Origin.from() is present', () => {
    const mockOrigin = function MockOrigin(): void {
      // Intentional constructor-shaped mock matching globalThis.Origin
    } as unknown as {
      from: (value: string) => {
        opaque: boolean;
        isSameOrigin: (other: { origin: string }) => boolean;
        origin: string;
      };
    };
    mockOrigin.from = (value: string) => {
      if (value.includes('broken')) {
        throw new Error('Malformed origin');
      }
      const parsed = new URL(value);
      return {
        opaque: value.includes('opaque'),
        isSameOrigin: (other: { origin: string }) => parsed.origin === other.origin,
        origin: parsed.origin,
      };
    };
    Object.defineProperty(globalThis, 'Origin', {
      value: mockOrigin,
      configurable: true,
      writable: true,
    });

    expect(
      isTrustedLoungeApiDestination('https://lounge.example.com/api/v1/lounge/account', {
        windowOrigin: 'https://lounge.example.com',
        apiBaseUrl: '/api/v1/lounge',
      }),
    ).toBe(true);
    expect(
      isTrustedLoungeApiDestination('https://lounge.example.com/api/v1/lounge/account?opaque=1', {
        windowOrigin: 'https://lounge.example.com',
        apiBaseUrl: '/api/v1/lounge',
      }),
    ).toBe(false);
    expect(
      isTrustedLoungeApiDestination('https://lounge.example.com/api/v1/lounge/account?broken=1', {
        windowOrigin: 'https://lounge.example.com',
        apiBaseUrl: '/api/v1/lounge',
      }),
    ).toBe(false);
    expect(
      isTrustedLoungeApiDestination('https://lounge.example.com/api/v1/lounge/account', {
        windowOrigin: 'https://lounge.example.com',
        apiBaseUrl: 'https://opaque.example/api/v1/lounge',
      }),
    ).toBe(false);
  });
});

describe('loungeAuthInterceptor', () => {
  let http: HttpClient;
  let httpTesting: HttpTestingController;
  let authStub: {
    currentUserSignal: jest.Mock;
    getToken: jest.Mock<Promise<string | null>, []>;
  };

  beforeEach(() => {
    authStub = {
      currentUserSignal: jest.fn(() => ({ uid: 'uid_async' }) as unknown),
      getToken: jest.fn(async () => 'async-token-456'),
    };
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(withInterceptors([loungeAuthInterceptor])),
        provideHttpClientTesting(),
        { provide: LoungeAuthService, useValue: authStub },
      ],
    });
    http = TestBed.inject(HttpClient);
    httpTesting = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpTesting.verify();
    TestBed.resetTestingModule();
  });

  it('attaches Bearer token for trusted Lounge BFF paths when signed in', async () => {
    const promise = firstValueFrom(http.get('/api/v1/lounge/account'));
    await Promise.resolve();
    const match = httpTesting.expectOne('/api/v1/lounge/account');
    expect(match.request.headers.get('Authorization')).toBe('Bearer async-token-456');
    match.flush({});
    await promise;
  });

  it('never attaches Authorization header to external destinations', async () => {
    const promise = firstValueFrom(http.get('https://external.example.com/api/v1/lounge/account'));
    const match = httpTesting.expectOne('https://external.example.com/api/v1/lounge/account');
    expect(match.request.headers.has('Authorization')).toBe(false);
    match.flush({});
    await promise;
  });

  it('omits Authorization header when getToken() returns null or user is signed out', async () => {
    authStub.getToken.mockResolvedValueOnce(null);
    const p1 = firstValueFrom(http.get('/api/v1/lounge/gallery'));
    await Promise.resolve();
    const m1 = httpTesting.expectOne('/api/v1/lounge/gallery');
    expect(m1.request.headers.has('Authorization')).toBe(false);
    m1.flush({});
    await p1;

    authStub.currentUserSignal.mockReturnValue(null);
    const p2 = firstValueFrom(http.get('/api/v1/lounge/config'));
    const m2 = httpTesting.expectOne('/api/v1/lounge/config');
    expect(m2.request.headers.has('Authorization')).toBe(false);
    m2.flush({});
    await p2;
  });
});
