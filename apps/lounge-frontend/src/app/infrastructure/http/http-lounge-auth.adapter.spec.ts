import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { createSyntheticUser } from '../../testing/lounge-test-fixtures.helpers';
import { HttpLoungeAuthAdapter } from './http-lounge-auth.adapter';

describe('HttpLoungeAuthAdapter', () => {
  let adapter: HttpLoungeAuthAdapter;
  let httpTesting: HttpTestingController;
  const sampleUser = createSyntheticUser({ uid: 'uid_http_1', xHandle: '@sample_member' });

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    adapter = TestBed.inject(HttpLoungeAuthAdapter);
    httpTesting = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpTesting.verify();
    TestBed.resetTestingModule();
  });

  it('fails closed in getCurrentSession without sending an HTTP request', async () => {
    expect(await adapter.getCurrentSession()).toBeNull();
    httpTesting.expectNone('/api/v1/lounge/auth/login');
  });

  it('rejects blank idToken locally with 401 before calling /auth/login or /auth/signup', async () => {
    await expect(adapter.loginWithX({ idToken: '   ' })).rejects.toMatchObject({
      statusCode: 401,
    });
    await expect(
      adapter.signUpWithX({ idToken: '', disclaimerConsent: sampleUser.disclaimerConsent }),
    ).rejects.toMatchObject({ statusCode: 401 });
    httpTesting.expectNone('/api/v1/lounge/auth/login');
    httpTesting.expectNone('/api/v1/lounge/auth/signup');
  });

  it('trims OAuth authorize and exchange payloads and omits blank emuXUser', async () => {
    const authPromise = adapter.startXOAuth2Authorize({
      redirectUri: '  https://lounge.example.com/auth/x/callback  ',
      emuXUser: '  emu_1  ',
    });
    const reqAuth = httpTesting.expectOne('/api/v1/lounge/auth/x/authorize');
    expect(reqAuth.request.method).toBe('POST');
    expect(reqAuth.request.body).toEqual({
      redirectUri: 'https://lounge.example.com/auth/x/callback',
      emuXUser: 'emu_1',
    });
    reqAuth.flush({ authorizeUrl: 'https://x.com/i/oauth2/authorize?state=s1' });
    expect(await authPromise).toEqual({
      authorizeUrl: 'https://x.com/i/oauth2/authorize?state=s1',
    });

    const exchangePromise = adapter.exchangeXOAuth2Code({
      code: '  x_auth_code_1  ',
      state: '  csrf_state_1  ',
    });
    const reqExchange = httpTesting.expectOne('/api/v1/lounge/auth/x/exchange');
    expect(reqExchange.request.body).toEqual({ code: 'x_auth_code_1', state: 'csrf_state_1' });
    reqExchange.flush({ customToken: 'minted-firebase-custom-token' });
    expect(await exchangePromise).toEqual({ customToken: 'minted-firebase-custom-token' });
  });

  it('posts trimmed login and signup payloads (omitting absent xOAuthCode) and logout', async () => {
    const loginPromise = adapter.loginWithX({
      idToken: '  provided-login-token  ',
      xOAuthCode: '  x_code_2  ',
    });
    const reqLogin = httpTesting.expectOne('/api/v1/lounge/auth/login');
    expect(reqLogin.request.body).toEqual({
      idToken: 'provided-login-token',
      xOAuthCode: 'x_code_2',
    });
    reqLogin.flush({
      user: sampleUser,
      appVersion: 'v1.46.0',
      issuedAt: '2026-11-24T00:00:01.000Z',
    });
    expect((await loginPromise).user.uid).toBe('uid_http_1');

    const signUpPromise = adapter.signUpWithX({
      idToken: 'provided-token',
      disclaimerConsent: sampleUser.disclaimerConsent,
    });
    const reqSignUp = httpTesting.expectOne('/api/v1/lounge/auth/signup');
    expect(reqSignUp.request.body).not.toHaveProperty('xOAuthCode');
    reqSignUp.flush({
      user: sampleUser,
      appVersion: 'v1.46.0',
      issuedAt: '2026-11-24T00:00:01.000Z',
    });
    expect((await signUpPromise).user.uid).toBe('uid_http_1');

    const logoutPromise = adapter.logout();
    httpTesting.expectOne('/api/v1/lounge/auth/logout').flush({});
    await logoutPromise;
  });
});
