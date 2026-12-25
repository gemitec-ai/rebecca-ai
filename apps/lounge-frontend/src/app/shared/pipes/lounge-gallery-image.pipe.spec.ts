import { ChangeDetectionStrategy, Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { LoungeGalleryImageSize } from '../../core/ports/lounge-gallery.port';
import { LoungeGalleryBlobCacheService } from '../../core/services/lounge-gallery-blob-cache.service';
import { LoungeGalleryImagePipe } from './lounge-gallery-image.pipe';

@Component({
  standalone: true,
  imports: [LoungeGalleryImagePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let state = imageUrl() | loungeGalleryImage:size();
    <span id="resolved">{{ state.status }}:{{ state.src }}</span>
  `,
})
class PipeHostComponent {
  public readonly imageUrl = signal<string | null | undefined>(null);
  public readonly size = signal<LoungeGalleryImageSize>('thumbnail');
}

describe('LoungeGalleryImagePipe', () => {
  const generation = signal(0);
  let syncCache: Map<string, string>;
  let getOrFetchSpy: jest.Mock<Promise<string>, [string, LoungeGalleryImageSize]>;
  let fixture: ComponentFixture<PipeHostComponent>;

  function readState(): string {
    return (fixture.nativeElement.querySelector('#resolved') as HTMLElement).textContent?.trim() ?? '';
  }

  beforeEach(async () => {
    generation.set(0);
    syncCache = new Map<string, string>();
    getOrFetchSpy = jest.fn();
    await TestBed.configureTestingModule({
      imports: [PipeHostComponent],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: LoungeGalleryBlobCacheService,
          useValue: {
            currentGeneration: () => generation(),
            getCachedObjectUrl: (id: string, size: LoungeGalleryImageSize) =>
              syncCache.get(`${id}:${size}`) ?? null,
            getOrFetchObjectUrl: getOrFetchSpy,
          },
        },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(PipeHostComponent);
  });

  it('passes through safe static asset and HTTPS URLs without calling the BFF cache', () => {
    fixture.detectChanges();
    expect(readState()).toBe('empty:');

    fixture.componentInstance.imageUrl.set('assets/test.webp');
    fixture.detectChanges();
    expect(readState()).toBe('ready:assets/test.webp');

    fixture.componentInstance.imageUrl.set('https://cdn.example.com/ok.webp');
    fixture.detectChanges();
    expect(readState()).toBe('ready:https://cdn.example.com/ok.webp');
    expect(getOrFetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    'gs://private-bucket/images/raw.jpg',
    'GS://private-bucket/images/raw.jpg',
    'javascript:alert(1)',
  ])('suppresses unsafe or raw storage URL %s without network fetch', (unsafeUrl) => {
    fixture.componentInstance.imageUrl.set(unsafeUrl);
    fixture.detectChanges();
    expect(readState()).toBe('empty:');
    expect(getOrFetchSpy).not.toHaveBeenCalled();
  });

  it('transitions loading -> ready and serves synchronous cache hits immediately', async () => {
    let resolveBlob!: (url: string) => void;
    getOrFetchSpy.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveBlob = resolve;
        }),
    );

    fixture.componentInstance.imageUrl.set('/api/v1/lounge/gallery/asset_live_01/image');
    fixture.detectChanges();
    expect(readState()).toBe('loading:');
    expect(getOrFetchSpy).toHaveBeenCalledWith('asset_live_01', 'thumbnail');

    resolveBlob('blob:lounge-gallery/thumb-1');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(readState()).toBe('ready:blob:lounge-gallery/thumb-1');

    syncCache.set('asset_cached_01:thumbnail', 'blob:lounge-gallery/cached-1');
    fixture.componentInstance.imageUrl.set('/api/v1/lounge/gallery/asset_cached_01/image');
    fixture.detectChanges();
    expect(readState()).toBe('ready:blob:lounge-gallery/cached-1');
  });

  it('refetches without leaking prior URL when switching from thumbnail to full size', async () => {
    syncCache.set('asset_live_01:thumbnail', 'blob:lounge-gallery/thumb-1');
    fixture.componentInstance.imageUrl.set('/api/v1/lounge/gallery/asset_live_01/image');
    fixture.detectChanges();
    expect(readState()).toBe('ready:blob:lounge-gallery/thumb-1');

    let resolveFull!: (url: string) => void;
    getOrFetchSpy.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveFull = resolve;
        }),
    );
    fixture.componentInstance.size.set('full');
    fixture.detectChanges();
    expect(readState()).toBe('loading:');
    expect(getOrFetchSpy).toHaveBeenCalledWith('asset_live_01', 'full');

    resolveFull('blob:lounge-gallery/full-1');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(readState()).toBe('ready:blob:lounge-gallery/full-1');
  });

  it('emits error state on BFF failure and retries after cache generation bump', async () => {
    getOrFetchSpy.mockRejectedValueOnce(new Error('404'));
    fixture.componentInstance.imageUrl.set('/api/v1/lounge/gallery/asset_missing/image');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(readState()).toBe('error:');

    generation.update((n) => n + 1);
    getOrFetchSpy.mockResolvedValueOnce('blob:lounge-gallery/recovered-1');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(readState()).toBe('ready:blob:lounge-gallery/recovered-1');
  });
});
