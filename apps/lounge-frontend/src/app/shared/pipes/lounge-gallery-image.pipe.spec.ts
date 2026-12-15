import { ChangeDetectionStrategy, Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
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
  });

  it('emits structured render states, suppresses gs:// and unsafe schemes, and invalidates across cache generations', async () => {
    const fixture = TestBed.createComponent(PipeHostComponent);
    const host = fixture.componentInstance;
    const span = (): string =>
      (fixture.nativeElement.querySelector('#resolved') as HTMLElement).textContent?.trim() ?? '';

    fixture.detectChanges();
    expect(span()).toBe('empty:');

    host.imageUrl.set('assets/test.webp');
    fixture.detectChanges();
    expect(span()).toBe('ready:assets/test.webp');
    expect(getOrFetchSpy).not.toHaveBeenCalled();

    host.imageUrl.set('https://cdn.example.com/ok.webp');
    fixture.detectChanges();
    expect(span()).toBe('ready:https://cdn.example.com/ok.webp');

    host.imageUrl.set('gs://private-bucket/images/raw.jpg');
    fixture.detectChanges();
    expect(span()).toBe('empty:');

    host.imageUrl.set('GS://private-bucket/images/raw.jpg');
    fixture.detectChanges();
    expect(span()).toBe('empty:');

    host.imageUrl.set('javascript:alert(1)');
    fixture.detectChanges();
    expect(span()).toBe('empty:');
    expect(getOrFetchSpy).not.toHaveBeenCalled();

    let resolveBlob!: (url: string) => void;
    getOrFetchSpy.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveBlob = resolve;
        }),
    );

    host.imageUrl.set('/api/v1/lounge/gallery/asset_live_01/image');
    host.size.set('thumbnail');
    fixture.detectChanges();
    expect(span()).toBe('loading:');
    expect(getOrFetchSpy).toHaveBeenCalledWith('asset_live_01', 'thumbnail');

    resolveBlob('blob:lounge-gallery/thumb-1');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(span()).toBe('ready:blob:lounge-gallery/thumb-1');

    // Synchronous cache hit resolves immediately without network call
    syncCache.set('asset_cached_01:thumbnail', 'blob:lounge-gallery/cached-1');
    host.imageUrl.set('/api/v1/lounge/gallery/asset_cached_01/image');
    fixture.detectChanges();
    expect(span()).toBe('ready:blob:lounge-gallery/cached-1');

    // Switching size requests full variant without leaking prior URL during fetch
    let resolveFull!: (url: string) => void;
    getOrFetchSpy.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveFull = resolve;
        }),
    );
    host.imageUrl.set('/api/v1/lounge/gallery/asset_live_01/image');
    host.size.set('full');
    fixture.detectChanges();
    expect(span()).toBe('loading:');
    expect(getOrFetchSpy).toHaveBeenLastCalledWith('asset_live_01', 'full');

    resolveFull('blob:lounge-gallery/full-1');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(span()).toBe('ready:blob:lounge-gallery/full-1');

    // Error resolves cleanly to structured error state, and generation bump triggers fresh retry
    getOrFetchSpy.mockRejectedValueOnce(new Error('404'));
    host.imageUrl.set('/api/v1/lounge/gallery/asset_missing/image');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(span()).toBe('error:');

    generation.update((n) => n + 1);
    getOrFetchSpy.mockResolvedValueOnce('blob:lounge-gallery/recovered-1');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(span()).toBe('ready:blob:lounge-gallery/recovered-1');
  });
});
