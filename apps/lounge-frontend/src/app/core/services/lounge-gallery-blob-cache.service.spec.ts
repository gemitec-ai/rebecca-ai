import { TestBed } from '@angular/core/testing';
import {
  LoungeGalleryPort,
  type LoungeGalleryImageSize,
} from '../ports/lounge-gallery.port';
import {
  LoungeGalleryBlobCacheService,
  parseLoungeGalleryImageAssetId,
} from './lounge-gallery-blob-cache.service';

describe('parseLoungeGalleryImageAssetId', () => {
  it.each([
    ['/api/v1/lounge/gallery/asset_01-AB/image', 'asset_01-AB'],
    ['https://lounge.example.com/api/v1/lounge/gallery/asset_02/image?size=thumbnail', 'asset_02'],
    ['gs://bot-images/images/a1.jpg', null],
    ['assets/sample.png', null],
    ['/api/v1/lounge/gallery/..%2Fsecret/image', null],
    ['   ', null],
  ])('parses %j -> %j', (raw, expected) => {
    expect(parseLoungeGalleryImageAssetId(raw)).toBe(expected);
  });
});

describe('LoungeGalleryBlobCacheService', () => {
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
          useValue: { listGallery: jest.fn(), fetchGalleryImageBlob: fetchSpy },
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

  it('coalesces concurrent requests per (assetId, size) and separates thumbnail vs full variants', async () => {
    const [u1, u2] = await Promise.all([
      service.getOrFetchObjectUrl('asset_01', 'thumbnail'),
      service.getOrFetchObjectUrl('asset_01', 'thumbnail'),
    ]);
    expect(u1).toBe('blob:lounge-gallery/1');
    expect(u2).toBe('blob:lounge-gallery/1');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const fullUrl = await service.getOrFetchObjectUrl('asset_01', 'full');
    expect(fullUrl).toBe('blob:lounge-gallery/2');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(await service.getOrFetchObjectUrl('asset_01', 'thumbnail')).toBe('blob:lounge-gallery/1');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('rejects invalid assetId values before calling the BFF port', async () => {
    await expect(service.getOrFetchObjectUrl('../bad', 'thumbnail')).rejects.toThrow(
      /Invalid gallery assetId/,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('invalidates in-flight fetches across revokeAll() without leaking ObjectURLs', async () => {
    let resolveStale!: (blob: Blob) => void;
    fetchSpy.mockImplementationOnce(
      () =>
        new Promise<Blob>((resolve) => {
          resolveStale = resolve;
        }),
    );
    const stalePromise = service.getOrFetchObjectUrl('asset_race', 'thumbnail');
    const genBefore = service.currentGeneration();
    service.revokeAll();
    expect(service.currentGeneration()).toBe(genBefore + 1);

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
    expect(createObjectUrlSpy).not.toHaveBeenCalled();

    resolveFresh(new Blob(['fresh'], { type: 'image/webp' }));
    const freshUrl = await freshPromise;
    expect(freshUrl).toBe('blob:lounge-gallery/1');
    expect(service.getCachedObjectUrl('asset_race', 'thumbnail')).toBe(freshUrl);
  });

  it('evicts least-recently-used ObjectURLs once cache exceeds bounded 64-entry capacity', async () => {
    for (let i = 0; i < 64; i += 1) {
      await service.getOrFetchObjectUrl(`asset_${i}`, 'thumbnail');
    }
    expect(service.getCachedObjectUrl('asset_0', 'thumbnail')).toBe('blob:lounge-gallery/1');
    expect(service.getCachedObjectUrl('   ', 'thumbnail')).toBeNull();

    await service.getOrFetchObjectUrl('asset_64', 'thumbnail');
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:lounge-gallery/2');
    expect(service.getCachedObjectUrl('asset_1', 'thumbnail')).toBeNull();
    expect(service.getCachedObjectUrl('asset_0', 'thumbnail')).toBe('blob:lounge-gallery/1');
  });
});
