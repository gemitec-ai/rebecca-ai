import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  LoungeClientApiError,
  LoungeReconsentRequiredClientError,
} from '../../core/errors/lounge-client.errors';
import { LoungeHttpClientHelper } from './lounge-http-client.helpers';

describe('LoungeHttpClientHelper', () => {
  let helper: LoungeHttpClientHelper;
  let httpTesting: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    helper = TestBed.inject(LoungeHttpClientHelper);
    httpTesting = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpTesting.verify();
    TestBed.resetTestingModule();
  });

  it('builds pagination query params omitting undefined and empty fields', () => {
    expect(helper.buildPaginationParams().keys()).toEqual([]);
    const full = helper.buildPaginationParams({ page: 2, limit: 12, cursor: 'msg_10' });
    expect(full.get('page')).toBe('2');
    expect(full.get('limit')).toBe('12');
    expect(full.get('cursor')).toBe('msg_10');

    const emptyCursor = helper.buildPaginationParams({ page: 1, cursor: '' });
    expect(emptyCursor.has('cursor')).toBe(false);
    expect(emptyCursor.has('limit')).toBe(false);
  });

  it('sends DELETE with optional request body when provided and omits it otherwise', async () => {
    const withBody = helper.delete<unknown>('/account', { confirmedIrreversibleDeletion: true });
    const req1 = httpTesting.expectOne({ method: 'DELETE', url: '/api/v1/lounge/account' });
    expect(req1.request.body).toEqual({ confirmedIrreversibleDeletion: true });
    req1.flush(null);
    await withBody;

    const withoutBody = helper.delete<unknown>('/account');
    const req2 = httpTesting.expectOne({ method: 'DELETE', url: '/api/v1/lounge/account' });
    expect(req2.request.body).toBeNull();
    req2.flush(null);
    await withoutBody;
  });

  it('maps HTTP errors with payload message, HTTP status fallback, and status-0 network message', () => {
    const withPayload = helper.mapHttpError(
      new HttpErrorResponse({
        status: 503,
        error: { error: '  Backend down  ', code: 'UPSTREAM_UNAVAILABLE' },
      }),
    );
    expect(withPayload).toBeInstanceOf(LoungeClientApiError);
    expect(withPayload).toMatchObject({
      statusCode: 503,
      message: 'Backend down',
      code: 'UPSTREAM_UNAVAILABLE',
    });

    const emptyBody500 = helper.mapHttpError(
      new HttpErrorResponse({ status: 500, error: {} }),
    );
    expect(emptyBody500).toMatchObject({ statusCode: 500, message: 'HTTP 500' });

    const networkErr = helper.mapHttpError(new HttpErrorResponse({ status: 0, error: null }));
    expect(networkErr).toMatchObject({ statusCode: 0, message: 'Network request failed' });
  });

  it('maps DISCLAIMER_RECONSENT_REQUIRED responses using payload or cached disclaimer version', () => {
    helper.setActiveDisclaimerVersion(4);

    const explicit = helper.mapHttpError(
      new HttpErrorResponse({
        status: 428,
        error: {
          code: 'DISCLAIMER_RECONSENT_REQUIRED',
          requiredDisclaimerVersion: 3,
          acceptedDisclaimerVersion: 1,
        },
      }),
    );
    expect(explicit).toBeInstanceOf(LoungeReconsentRequiredClientError);
    expect(explicit).toMatchObject({
      requiredDisclaimerVersion: 3,
      acceptedDisclaimerVersion: 1,
    });

    const fallback = helper.mapHttpError(
      new HttpErrorResponse({
        status: 428,
        error: { code: 'DISCLAIMER_RECONSENT_REQUIRED' },
      }),
    );
    expect(fallback).toBeInstanceOf(LoungeReconsentRequiredClientError);
    expect(fallback).toMatchObject({
      requiredDisclaimerVersion: 4,
      acceptedDisclaimerVersion: 0,
    });
  });

  it('passes existing Error instances through and wraps non-Error throws with cause', () => {
    const existing = new LoungeClientApiError(400, 'Bad', 'ERR');
    expect(helper.mapHttpError(existing)).toBe(existing);

    const wrapped = helper.mapHttpError('raw-error');
    expect(wrapped).toBeInstanceOf(Error);
    expect(wrapped.message).toBe('Unexpected Private Lounge BFF client error');
    expect(wrapped.cause).toBe('raw-error');
  });

  it('propagates mapped errors from get, post, and patch methods', async () => {
    const getPromise = helper.get('/fail-get');
    httpTesting.expectOne('/api/v1/lounge/fail-get').flush(null, { status: 404, statusText: 'Not Found' });
    await expect(getPromise).rejects.toBeInstanceOf(LoungeClientApiError);

    const postPromise = helper.post('/fail-post', {});
    httpTesting.expectOne('/api/v1/lounge/fail-post').flush(null, { status: 500, statusText: 'Error' });
    await expect(postPromise).rejects.toBeInstanceOf(LoungeClientApiError);

    const patchPromise = helper.patch('/fail-patch', {});
    httpTesting.expectOne('/api/v1/lounge/fail-patch').flush(null, { status: 403, statusText: 'Forbidden' });
    await expect(patchPromise).rejects.toBeInstanceOf(LoungeClientApiError);
  });
});
