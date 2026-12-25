import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LoungeReconsentRequiredClientError } from '../../core/errors/lounge-client.errors';
import { createSyntheticSubscription } from '../../testing/lounge-test-fixtures.helpers';
import { HttpLoungeSessionAdapter } from './http-lounge-session.adapter';

describe('HttpLoungeSessionAdapter', () => {
  let adapter: HttpLoungeSessionAdapter;
  let httpTesting: HttpTestingController;
  const sampleSub = createSyntheticSubscription({ uid: 'uid_http_1' });

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    adapter = TestBed.inject(HttpLoungeSessionAdapter);
    httpTesting = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpTesting.verify();
    TestBed.resetTestingModule();
  });

  it('fetches session metadata and paginated message history', async () => {
    const sesPromise = adapter.getSession();
    httpTesting.expectOne('/api/v1/lounge/session').flush({ id: 'uid_http_1' });
    expect((await sesPromise).id).toBe('uid_http_1');

    const listPromise = adapter.listMessages({ page: 1, limit: 20, cursor: 'msg_1' });
    httpTesting.expectOne('/api/v1/lounge/session/messages?page=1&limit=20&cursor=msg_1').flush({
      data: [],
      meta: { currentPage: 1, limit: 20, totalItems: 0, totalPages: 1, nextCursor: null, hasMore: false },
    });
    await listPromise;
  });

  it('maps HTTP 428 DISCLAIMER_RECONSENT_REQUIRED into LoungeReconsentRequiredClientError', async () => {
    const promise = adapter.sendMessage({ content: 'hello' });
    httpTesting.expectOne('/api/v1/lounge/session/messages').flush(
      {
        error: 'Reconsent needed',
        code: 'DISCLAIMER_RECONSENT_REQUIRED',
        requiredDisclaimerVersion: 3,
        acceptedDisclaimerVersion: 1,
      },
      { status: 428, statusText: 'Precondition Required' },
    );

    await expect(promise).rejects.toBeInstanceOf(LoungeReconsentRequiredClientError);
  });

  it('submits multipart FormData when an image attachment File is provided', async () => {
    const fakeFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'art.png', {
      type: 'image/png',
    });
    const promise = adapter.sendMessage({ content: '' }, fakeFile);
    const req = httpTesting.expectOne('/api/v1/lounge/session/messages');
    expect(req.request.body).toBeInstanceOf(FormData);
    expect((req.request.body as FormData).get('content')).toBe('');
    const uploaded = (req.request.body as FormData).get('image') as File | null;
    expect(uploaded?.name).toBe('art.png');
    expect(uploaded?.type).toBe('image/png');

    req.flush({
      session: { id: 'uid_http_1' },
      userMessage: { id: 'm1', attachmentId: 'att_http_1', attachmentMimeType: 'image/webp' },
      assistantMessage: { id: 'm2', content: 'ok' },
      remainingChatTurns: 98,
      subscription: sampleSub,
    });
    expect((await promise).userMessage.attachmentId).toBe('att_http_1');
  });
});
