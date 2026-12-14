import { ChangeDetectionStrategy, Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { LoungeGalleryImageSize } from '../../core/ports/lounge-gallery.port';
import { LoungeGalleryBlobCacheService } from '../../core/services/lounge-gallery-blob-cache.service';
import { LoungeGalleryImagePipe } from './lounge-gallery-image.pipe';

@Component({
  standalone: true,
  imports: [LoungeGalleryImagePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<span id="resolved">{{ imageUrl() | loungeGalleryImage:size() }}</span>`,
})
class PipeHostComponent {
  public readonly imageUrl = signal<string | null | undefined>(null);
  public readonly size = signal<LoungeGalleryImageSize>('thumbnail');
}

describe('LoungeGalleryImagePipe', () => {
  let getOrFetchSpy: jest.Mock<Promise<string>, [string, LoungeGalleryImageSize]>;

  beforeEach(async () => {
    getOrFetchSpy = jest.fn();
    await TestBed.configureTestingModule({
      imports: [PipeHostComponent],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: LoungeGalleryBlobCacheService,
          useValue: { getOrFetchObjectUrl: getOrFetchSpy },
        },
      ],
    }).compileComponents();
  });

  it('passes static asset paths through, suppresses gs:// URIs, and streams authenticated BFF blobs', async () => {
    const fixture = TestBed.createComponent(PipeHostComponent);
    const host = fixture.componentInstance;
    const span = (): string =>
      (fixture.nativeElement.querySelector('#resolved') as HTMLElement).textContent ?? '';

    host.imageUrl.set('assets/test.webp');
    fixture.detectChanges();
    expect(span()).toBe('assets/test.webp');
    expect(getOrFetchSpy).not.toHaveBeenCalled();

    host.imageUrl.set('gs://private-bucket/images/raw.jpg');
    fixture.detectChanges();
    expect(span()).toBe('');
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
    expect(span()).toBe('');
    expect(getOrFetchSpy).toHaveBeenCalledWith('asset_live_01', 'thumbnail');

    resolveBlob('blob:lounge-gallery/thumb-1');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(span()).toBe('blob:lounge-gallery/thumb-1');

    // Switching size requests full variant without leaking prior URL during fetch
    let resolveFull!: (url: string) => void;
    getOrFetchSpy.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveFull = resolve;
        }),
    );
    host.size.set('full');
    fixture.detectChanges();
    expect(span()).toBe('');
    expect(getOrFetchSpy).toHaveBeenLastCalledWith('asset_live_01', 'full');

    resolveFull('blob:lounge-gallery/full-1');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(span()).toBe('blob:lounge-gallery/full-1');

    // Error resolves cleanly to empty string
    getOrFetchSpy.mockRejectedValueOnce(new Error('404'));
    host.imageUrl.set('/api/v1/lounge/gallery/asset_missing/image');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(span()).toBe('');
  });
});
