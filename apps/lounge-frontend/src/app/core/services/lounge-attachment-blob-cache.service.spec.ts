import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LoungeAttachmentPort } from '../ports/lounge-attachment.port';
import { LoungeAttachmentBlobCacheService } from './lounge-attachment-blob-cache.service';

describe('LoungeAttachmentBlobCacheService', () => {
  let fetchAttachmentBlobMock: jest.Mock<Promise<Blob>, [string]>;
  let service: LoungeAttachmentBlobCacheService;
  let createUrlSpy: jest.SpyInstance | undefined;
  let revokeUrlSpy: jest.SpyInstance | undefined;
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    let counter = 0;
    URL.createObjectURL = jest.fn(() => `blob:lounge-test/${++counter}`);
    URL.revokeObjectURL = jest.fn();
    createUrlSpy = jest.spyOn(URL, 'createObjectURL');
    revokeUrlSpy = jest.spyOn(URL, 'revokeObjectURL');

    fetchAttachmentBlobMock = jest.fn(async (id: string) => new Blob([`bytes-${id}`]));
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        LoungeAttachmentBlobCacheService,
        {
          provide: LoungeAttachmentPort,
          useValue: { fetchAttachmentBlob: fetchAttachmentBlobMock },
        },
      ],
    });
    service = TestBed.inject(LoungeAttachmentBlobCacheService);
  });

  afterEach(() => {
    createUrlSpy?.mockRestore();
    revokeUrlSpy?.mockRestore();
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
  });

  it('caches resolved ObjectURLs across calls and deduplicates concurrent in-flight fetches', async () => {
    const [u1, u2] = await Promise.all([
      service.getOrFetchObjectUrl('att_1'),
      service.getOrFetchObjectUrl('att_1'),
    ]);
    expect(u1).toBe('blob:lounge-test/1');
    expect(u2).toBe('blob:lounge-test/1');
    expect(fetchAttachmentBlobMock).toHaveBeenCalledTimes(1);

    const u3 = await service.getOrFetchObjectUrl('att_1');
    expect(u3).toBe('blob:lounge-test/1');
    expect(fetchAttachmentBlobMock).toHaveBeenCalledTimes(1);
  });

  it('supports manual priming and revokes all ObjectURLs on logout/destroy cleanup', async () => {
    const primedUrl = service.prime('att_2', new Blob(['x']));
    expect(primedUrl).toBe('blob:lounge-test/1');
    const replacedUrl = service.prime('att_2', new Blob(['y']));
    expect(replacedUrl).toBe('blob:lounge-test/2');
    expect(revokeUrlSpy).toHaveBeenCalledWith('blob:lounge-test/1');

    service.revokeAll();
    expect(revokeUrlSpy).toHaveBeenCalledWith('blob:lounge-test/2');
  });

  it('invalidates in-flight fetches across revokeAll() without leaking ObjectURLs or evicting newer fetches', async () => {
    let resolveStale!: (blob: Blob) => void;
    fetchAttachmentBlobMock.mockImplementationOnce(
      () =>
        new Promise<Blob>((resolve) => {
          resolveStale = resolve;
        }),
    );

    const stalePromise = service.getOrFetchObjectUrl('att_race');
    const callsBeforeRevoke = createUrlSpy?.mock.calls.length ?? 0;
    const genBeforeRevoke = service.currentGeneration();
    service.revokeAll();
    expect(service.currentGeneration()).toBe(genBeforeRevoke + 1);

    let resolveFresh!: (blob: Blob) => void;
    fetchAttachmentBlobMock.mockImplementationOnce(
      () =>
        new Promise<Blob>((resolve) => {
          resolveFresh = resolve;
        }),
    );
    const freshPromise = service.getOrFetchObjectUrl('att_race');
    resolveStale(new Blob(['stale']));
    await expect(stalePromise).rejects.toThrow(/invalidated before fetch completed/i);
    expect(createUrlSpy).toHaveBeenCalledTimes(callsBeforeRevoke);

    resolveFresh(new Blob(['fresh']));
    const freshUrl = await freshPromise;
    expect(freshUrl).toBe('blob:lounge-test/1');
    expect(await service.getOrFetchObjectUrl('att_race')).toBe('blob:lounge-test/1');
  });

  it('evicts least-recently-used ObjectURLs when cache exceeds bounded capacity', async () => {
    for (let i = 0; i < 64; i += 1) {
      await service.getOrFetchObjectUrl(`att_${i}`);
    }
    // Touch att_0 so att_1 becomes the oldest LRU entry
    expect(await service.getOrFetchObjectUrl('att_0')).toBe('blob:lounge-test/1');

    service.prime('att_64', new Blob(['newest']));
    expect(revokeUrlSpy).toHaveBeenCalledWith('blob:lounge-test/2');
    expect(fetchAttachmentBlobMock).toHaveBeenCalledTimes(64);
  });

  it('revokes and removes only the targeted entry on invalidate()', async () => {
    const first = service.prime('att_keep', new Blob(['keep']));
    const second = service.prime('att_drop', new Blob(['drop']));

    service.invalidate('  att_drop  ');
    expect(revokeUrlSpy).toHaveBeenCalledWith(second);
    expect(revokeUrlSpy).not.toHaveBeenCalledWith(first);

    expect(await service.getOrFetchObjectUrl('att_keep')).toBe(first);
    expect(fetchAttachmentBlobMock).not.toHaveBeenCalled();

    const refetched = await service.getOrFetchObjectUrl('att_drop');
    expect(refetched).not.toBe(second);
    expect(fetchAttachmentBlobMock).toHaveBeenCalledWith('att_drop');
  });

  it('treats blank and unknown IDs as no-ops on invalidate()', () => {
    service.prime('att_keep', new Blob(['keep']));
    revokeUrlSpy?.mockClear();

    service.invalidate('');
    service.invalidate('   ');
    service.invalidate('att_missing');

    expect(revokeUrlSpy).not.toHaveBeenCalled();
  });

  it('prevents an in-flight download for an invalidated attachment ID from repopulating cache without affecting other IDs', async () => {
    let resolveStale!: (blob: Blob) => void;
    let resolveOther!: (blob: Blob) => void;
    fetchAttachmentBlobMock
      .mockImplementationOnce(
        () =>
          new Promise<Blob>((resolve) => {
            resolveStale = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<Blob>((resolve) => {
            resolveOther = resolve;
          }),
      );

    const staleTarget = service.getOrFetchObjectUrl('att_del');
    const unrelated = service.getOrFetchObjectUrl('att_other');
    const callsBeforeInvalidate = createUrlSpy?.mock.calls.length ?? 0;

    service.invalidate('att_del');
    resolveStale(new Blob(['deleted-bytes']));
    await expect(staleTarget).rejects.toThrow(/invalidated before fetch completed/i);
    expect(createUrlSpy).toHaveBeenCalledTimes(callsBeforeInvalidate);

    resolveOther(new Blob(['other-bytes']));
    const otherUrl = await unrelated;
    expect(otherUrl).toBe('blob:lounge-test/1');
  });
});
