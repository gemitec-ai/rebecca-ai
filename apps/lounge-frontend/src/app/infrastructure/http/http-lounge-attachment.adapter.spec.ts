import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LoungeClientApiError } from '../../core/errors/lounge-client.errors';
import { HttpLoungeAttachmentAdapter } from './http-lounge-attachment.adapter';

describe('HttpLoungeAttachmentAdapter', () => {
  let adapter: HttpLoungeAttachmentAdapter;
  let httpTesting: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    adapter = TestBed.inject(HttpLoungeAttachmentAdapter);
    httpTesting = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpTesting.verify();
    TestBed.resetTestingModule();
  });

  it('streams private attachment blob using trimmed encoded attachmentId', async () => {
    const promise = adapter.fetchAttachmentBlob(' att_http_1 ');
    const req = httpTesting.expectOne('/api/v1/lounge/attachments/att_http_1/image');
    expect(req.request.responseType).toBe('blob');
    req.flush(new Blob(['webp-data'], { type: 'image/webp' }));
    expect((await promise).size).toBe(9);
  });

  it('maps 404 errors into LoungeClientApiError', async () => {
    const promise = adapter.fetchAttachmentBlob('att_missing');
    httpTesting
      .expectOne('/api/v1/lounge/attachments/att_missing/image')
      .flush(null, { status: 404, statusText: 'Not Found' });
    await expect(promise).rejects.toBeInstanceOf(LoungeClientApiError);
  });
});
