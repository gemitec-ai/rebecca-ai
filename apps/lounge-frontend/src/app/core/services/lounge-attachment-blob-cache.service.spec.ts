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
});
