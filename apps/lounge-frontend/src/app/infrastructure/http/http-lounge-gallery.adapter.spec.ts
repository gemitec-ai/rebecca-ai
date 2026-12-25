import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LoungeClientApiError } from '../../core/errors/lounge-client.errors';
import { HttpLoungeGalleryAdapter } from './http-lounge-gallery.adapter';

describe('HttpLoungeGalleryAdapter', () => {
  let adapter: HttpLoungeGalleryAdapter;
  let httpTesting: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    adapter = TestBed.inject(HttpLoungeGalleryAdapter);
    httpTesting = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpTesting.verify();
    TestBed.resetTestingModule();
  });

  it('lists gallery pages with bounded pagination query params', async () => {
    const promise = adapter.listGallery({ page: 2, limit: 12, cursor: 'c_1' });
    httpTesting.expectOne('/api/v1/lounge/gallery?page=2&limit=12&cursor=c_1').flush({
      data: [],
      meta: { currentPage: 2, limit: 12, totalItems: 0, totalPages: 1, nextCursor: null, hasMore: false },
      summary: { unlockedCount: 0, totalCount: 0 },
    });
    const res = await promise;
    expect(res.meta.currentPage).toBe(2);
  });

  it('streams gallery image blobs with trimmed encoded assetId and size parameter', async () => {
    const promise = adapter.fetchGalleryImageBlob(' asset_01 ', 'thumbnail');
    const req = httpTesting.expectOne('/api/v1/lounge/gallery/asset_01/image?size=thumbnail');
    expect(req.request.responseType).toBe('blob');
    req.flush(new Blob(['webp-data'], { type: 'image/webp' }));
    expect((await promise).size).toBe(9);
  });

  it('maps 404 image fetch errors into LoungeClientApiError', async () => {
    const promise = adapter.fetchGalleryImageBlob('asset_missing', 'full');
    httpTesting
      .expectOne('/api/v1/lounge/gallery/asset_missing/image?size=full')
      .flush(null, { status: 404, statusText: 'Not Found' });
    await expect(promise).rejects.toBeInstanceOf(LoungeClientApiError);
  });
});
