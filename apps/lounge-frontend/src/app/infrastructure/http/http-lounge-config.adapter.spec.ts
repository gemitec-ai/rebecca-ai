import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { createSyntheticRuntimeConfig } from '../../testing/lounge-test-fixtures.helpers';
import { HttpLoungeConfigAdapter } from './http-lounge-config.adapter';

describe('HttpLoungeConfigAdapter', () => {
  let adapter: HttpLoungeConfigAdapter;
  let httpTesting: HttpTestingController;
  const validConfig = createSyntheticRuntimeConfig({
    appVersion: 'v1.46.0',
    disclaimerVersion: 2,
    billingEnabled: false,
    newPurchasesPaused: true,
    dailySignupCapReached: true,
    signupsPaused: false,
  });

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    adapter = TestBed.inject(HttpLoungeConfigAdapter);
    httpTesting = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpTesting.verify();
    TestBed.resetTestingModule();
  });

  it('loads and preserves validated runtime configuration fields from /config', async () => {
    const promise = adapter.getRuntimeConfig();
    const req = httpTesting.expectOne('/api/v1/lounge/config');
    expect(req.request.headers.get('Accept')).toBe('application/json');
    req.flush(validConfig);

    const loaded = await promise;
    expect(loaded.persona.brandName).toBe('Rebecca Private Lounge');
    expect(loaded.legalUrls?.tosUrl).toBe('https://portal.example.com/tos');
    expect(loaded.xOAuth2ClientId).toBe('x_oauth2_client_id_demo');
    expect(loaded.xOAuth2AuthorizeEndpoint).toBe(
      'http://localhost:4300/api/v1/lounge/auth/x/emulator-authorize',
    );
    expect(loaded.billingEnabled).toBe(false);
    expect(loaded.newPurchasesPaused).toBe(true);
    expect(loaded.dailySignupCapReached).toBe(true);
    expect(loaded.signupsPaused).toBe(false);
    expect(loaded.contactEmail).toBe('support [at mark] example.com');
  });

  it('strips invalid or unsafe optional URLs, blank OAuth IDs, and incomplete Firebase config', async () => {
    const promise = adapter.getRuntimeConfig();
    httpTesting.expectOne('/api/v1/lounge/config').flush({
      appVersion: 'v1.46.1',
      disclaimerVersion: 2,
      persona: validConfig.persona,
      xOAuth2ClientId: '   ',
      xOAuth2AuthorizeEndpoint: 'javascript:alert(1)',
      legalUrls: { tosUrl: 'javascript:alert(1)', privacyUrl: 'not-a-url', legalUrl: 123 },
      firebase: { apiKey: '', authDomain: 'localhost', projectId: 'demo', appId: 'app' },
    });

    const stripped = await promise;
    expect(stripped.legalUrls).toBeUndefined();
    expect(stripped.firebase).toBeUndefined();
    expect(stripped.xOAuth2ClientId).toBeUndefined();
    expect(stripped.xOAuth2AuthorizeEndpoint).toBeUndefined();
    expect(stripped.newPurchasesPaused).toBeUndefined();
    expect(stripped.dailySignupCapReached).toBeUndefined();
    expect(stripped.signupsPaused).toBeUndefined();
  });

  it.each([
    ['blank appVersion and 0 disclaimerVersion', { appVersion: '', disclaimerVersion: 0 }],
    ['non-integer disclaimerVersion', { appVersion: 'v1.0.0', disclaimerVersion: '2026', persona: 'invalid' }],
    [
      'incomplete emotionAvatarPaths map',
      {
        appVersion: 'v1.46.1',
        disclaimerVersion: 2,
        persona: { ...validConfig.persona, emotionAvatarPaths: { NEUTRAL: 'ok.png' } },
      },
    ],
  ])('fails fast on invalid runtime config payload: %s', async (_label, payload) => {
    const promise = adapter.getRuntimeConfig();
    httpTesting.expectOne('/api/v1/lounge/config').flush(payload);
    await expect(promise).rejects.toThrow(/Invalid runtime configuration/i);
  });

  it('propagates mapped HTTP error responses when /config is unavailable', async () => {
    const promise = adapter.getRuntimeConfig();
    httpTesting
      .expectOne('/api/v1/lounge/config')
      .flush(
        { error: 'Backend down', code: 'UPSTREAM_UNAVAILABLE' },
        { status: 503, statusText: 'Service Unavailable' },
      );

    await expect(promise).rejects.toMatchObject({
      statusCode: 503,
      message: 'Backend down',
      code: 'UPSTREAM_UNAVAILABLE',
    });
  });
});
