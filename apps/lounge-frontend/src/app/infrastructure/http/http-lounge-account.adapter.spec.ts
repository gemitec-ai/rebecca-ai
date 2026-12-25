import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  createSyntheticAccountSummary,
  createSyntheticUser,
} from '../../testing/lounge-test-fixtures.helpers';
import { HttpLoungeAccountAdapter } from './http-lounge-account.adapter';

describe('HttpLoungeAccountAdapter', () => {
  let adapter: HttpLoungeAccountAdapter;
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
    adapter = TestBed.inject(HttpLoungeAccountAdapter);
    httpTesting = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpTesting.verify();
    TestBed.resetTestingModule();
  });

  it('fetches account summary from GET /account', async () => {
    const promise = adapter.getAccountSummary();
    httpTesting
      .expectOne('/api/v1/lounge/account')
      .flush(createSyntheticAccountSummary({ user: sampleUser }));
    expect((await promise).user.xHandle).toBe('@sample_member');
  });

  it('patches preferences and maps server 500 errors cleanly', async () => {
    const okPromise = adapter.updatePreferences({ language: 'en' });
    const reqOk = httpTesting.expectOne('/api/v1/lounge/account/preferences');
    expect(reqOk.request.method).toBe('PATCH');
    reqOk.flush({ ...sampleUser, language: 'en' });
    expect((await okPromise).language).toBe('en');

    const errPromise = adapter.updatePreferences({ language: 'en' });
    httpTesting
      .expectOne('/api/v1/lounge/account/preferences')
      .flush({}, { status: 500, statusText: 'Error' });
    await expect(errPromise).rejects.toMatchObject({ statusCode: 500, message: 'HTTP 500' });
  });

  it('posts disclaimer consent updates to POST /account/consent', async () => {
    const promise = adapter.updateDisclaimerConsent({
      disclaimerConsent: sampleUser.disclaimerConsent,
    });
    const req = httpTesting.expectOne('/api/v1/lounge/account/consent');
    expect(req.request.method).toBe('POST');
    req.flush(sampleUser);
    expect((await promise).uid).toBe('uid_http_1');
  });

  it('sends irreversible deletion confirmations via DELETE /account', async () => {
    const payload = {
      confirmedIrreversibleDeletion: true,
      confirmedNoRefundForRemainingTurns: true,
    } as const;
    const promise = adapter.deleteAccount(payload);
    const req = httpTesting.expectOne({ method: 'DELETE', url: '/api/v1/lounge/account' });
    expect(req.request.body).toEqual(payload);
    req.flush(null);
    await promise;
  });
});
