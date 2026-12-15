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

    // Invalidates in-flight fetches across revokeAll() without leaking ObjectURLs or evicting newer fetches
    let resolveStale!: (blob: Blob) => void;
    fetchSpy.mockImplementationOnce(
      () =>
        new Promise<Blob>((resolve) => {
          resolveStale = resolve;
        }),
    );
    const stalePromise = service.getOrFetchObjectUrl('asset_race', 'thumbnail');
    const callsBeforeRevoke = createObjectUrlSpy.mock.calls.length;
    const genBeforeRevoke = service.currentGeneration();
    service.revokeAll();
    expect(service.currentGeneration()).toBe(genBeforeRevoke + 1);
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:lounge-gallery/1');
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:lounge-gallery/2');

    let resolveFresh!: (blob: Blob) => void;
    fetchSpy.mockImplementationOnce(
      () =>
        new Promise<Blob>((resolve) => {
          resolveFresh = resolve;
        }),
    );
    const freshPromise = service.getOrFetchObjectUrl('asset_race', 'thumbnail');
    resolveStale(new Blob(['stale'], { type: 'image/webp' }));
    await expect(stalePromise).rejects.toThrow(/invalidated before fetch completed/i);
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(callsBeforeRevoke);
    expect(service.getCachedObjectUrl('asset_race', 'thumbnail')).toBeNull();

    resolveFresh(new Blob(['fresh'], { type: 'image/webp' }));
    const freshUrl = await freshPromise;
    expect(freshUrl).toBe('blob:lounge-gallery/3');
    expect(service.getCachedObjectUrl('asset_race', 'thumbnail')).toBe(freshUrl);
  });

  it('evicts least-recently-used ObjectURLs when cache exceeds bounded capacity', async () => {
    for (let i = 0; i < 64; i += 1) {
      await service.getOrFetchObjectUrl(`asset_${i}`, 'thumbnail');
    }
    // Touch asset_0 so asset_1 becomes the oldest LRU entry
    expect(service.getCachedObjectUrl('asset_0', 'thumbnail')).toBe('blob:lounge-gallery/1');
    expect(service.getCachedObjectUrl('   ', 'thumbnail')).toBeNull();

    await service.getOrFetchObjectUrl('asset_64', 'thumbnail');
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:lounge-gallery/2');
    expect(service.getCachedObjectUrl('asset_1', 'thumbnail')).toBeNull();
    expect(service.getCachedObjectUrl('asset_0', 'thumbnail')).toBe('blob:lounge-gallery/1');
    expect(service.getCachedObjectUrl('asset_64', 'thumbnail')).toBe('blob:lounge-gallery/65');
  });
});
