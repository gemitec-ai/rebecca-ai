import { TestBed } from '@angular/core/testing';
import {
  LoungeGalleryPort,
  type LoungeGalleryImageSize,
} from '../ports/lounge-gallery.port';
import {
  LoungeGalleryBlobCacheService,
  parseLoungeGalleryImageAssetId,
} from './lounge-gallery-blob-cache.service';

describe('LoungeGalleryBlobCacheService & parseLoungeGalleryImageAssetId', () => {
  let service: LoungeGalleryBlobCacheService;
  let fetchSpy: jest.Mock<Promise<Blob>, [string, LoungeGalleryImageSize]>;
  let seq = 0;

  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;
  let createObjectUrlSpy: jest.Mock<string, [Blob | MediaSource]>;
  let revokeObjectUrlSpy: jest.Mock<void, [string]>;

  beforeEach(() => {
    seq = 0;
    fetchSpy = jest.fn(
      async (assetId: string, size: LoungeGalleryImageSize) =>
        new Blob([`${assetId}:${size}`], { type: 'image/webp' }),
    );
    createObjectUrlSpy = jest.fn(() => `blob:lounge-gallery/${++seq}`);
    revokeObjectUrlSpy = jest.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: createObjectUrlSpy,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: revokeObjectUrlSpy,
    });

    TestBed.configureTestingModule({
      providers: [
        LoungeGalleryBlobCacheService,
        {
          provide: LoungeGalleryPort,
          useValue: {
            listGallery: jest.fn(),
            fetchGalleryImageBlob: fetchSpy,
          },
        },
      ],
    });
    service = TestBed.inject(LoungeGalleryBlobCacheService);
  });

  afterEach(() => {
    service.ngOnDestroy();
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: origCreateObjectURL,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: origRevokeObjectURL,
    });
  });

  it('extracts validated assetIds strictly from /api/v1/lounge/gallery/:assetId/image URLs', () => {
    expect(parseLoungeGalleryImageAssetId('/api/v1/lounge/gallery/asset_01-AB/image')).toBe(
      'asset_01-AB',
    );
    expect(
      parseLoungeGalleryImageAssetId(
        'https://lounge.example.com/api/v1/lounge/gallery/asset_02/image?size=thumbnail',
      ),
    ).toBe('asset_02');
    expect(parseLoungeGalleryImageAssetId('gs://bot-images/images/a1.jpg')).toBeNull();
    expect(parseLoungeGalleryImageAssetId('assets/sample.png')).toBeNull();
    expect(parseLoungeGalleryImageAssetId('/api/v1/lounge/gallery/..%2Fsecret/image')).toBeNull();
    expect(parseLoungeGalleryImageAssetId('   ')).toBeNull();
  });

  it('coalesces concurrent BFF blob requests per (assetId, size), separates variants, and revokes on logout/destroy', async () => {
    const [u1, u2] = await Promise.all([
      service.getOrFetchObjectUrl('asset_01', 'thumbnail'),
      service.getOrFetchObjectUrl('asset_01', 'thumbnail'),
    ]);
    expect(u1).toBe('blob:lounge-gallery/1');
    expect(u2).toBe('blob:lounge-gallery/1');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith('asset_01', 'thumbnail');

    const fullUrl = await service.getOrFetchObjectUrl('asset_01', 'full');
    expect(fullUrl).toBe('blob:lounge-gallery/2');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy).toHaveBeenLastCalledWith('asset_01', 'full');

    // Subsequent cache hit uses cached ObjectURL without network call
    expect(await service.getOrFetchObjectUrl('asset_01', 'thumbnail')).toBe('blob:lounge-gallery/1');
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    await expect(service.getOrFetchObjectUrl('../bad', 'thumbnail')).rejects.toThrow(
      /Invalid gallery assetId/,
    );

    service.revokeAll();
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:lounge-gallery/1');
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:lounge-gallery/2');
  });
});
