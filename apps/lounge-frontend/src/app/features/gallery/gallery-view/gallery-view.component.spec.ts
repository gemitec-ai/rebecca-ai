import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { LoungeFacadeService } from '../../../core/services/lounge-facade.service';
import {
  InMemoryLoungeBffFake,
  createSyntheticGalleryItem,
  flushMicrotasks,
  provideInMemoryLoungeBff,
  queryRequired,
} from '../../../testing/lounge-test-fixtures.helpers';
import { GalleryViewComponent } from './gallery-view.component';

describe('GalleryViewComponent', () => {
  let fakeBff: InMemoryLoungeBffFake;
  let fixture: ComponentFixture<GalleryViewComponent>;
  let facade: LoungeFacadeService;

  beforeEach(async () => {
    fakeBff = new InMemoryLoungeBffFake();
    await TestBed.configureTestingModule({
      imports: [GalleryViewComponent],
      providers: [provideZonelessChangeDetection(), ...provideInMemoryLoungeBff(fakeBff)],
    }).compileComponents();

    facade = TestBed.inject(LoungeFacadeService);
    await facade.ready;
    await facade.submitLoginWithX();
    facade.navigateTo('GALLERY');

    fixture = TestBed.createComponent(GalleryViewComponent);
    fixture.componentRef.setInput('unlockedGalleryCount', 1);
    fixture.componentRef.setInput('totalGalleryCount', 2);
    fixture.componentRef.setInput('galleryPageSize', 12);
    await fixture.whenStable();
    fixture.detectChanges();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('renders empty state when zero gallery items exist', async () => {
    facade.galleryItems.set([]);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(queryRequired<HTMLElement>(fixture, '#gallery-empty-state').textContent?.trim().length).toBeGreaterThan(0);
  });

  it('renders locked slot semantics with accessible aria-label and emits lightbox request for unlocked tile', () => {
    const requested: string[] = [];
    fixture.componentInstance.imagePreviewRequested.subscribe((ev) => requested.push(ev.imageUrl));

    const lockedTile = queryRequired<HTMLElement>(fixture, '.gallery-tile.locked');
    expect(lockedTile.getAttribute('role')).toBe('img');
    expect(lockedTile.getAttribute('aria-label')).toBe(facade.t('galleryLockedAria'));
    expect(lockedTile.textContent).toContain(facade.t('galleryLockedLabel'));

    queryRequired<HTMLButtonElement>(fixture, '#gallery-card-uid_test_001_bot_img_01').click();
    expect(requested).toEqual(['assets/gallery_morning.webp']);
  });

  it('hides an unlocked gallery tile on img error while keeping valid and locked tiles intact', async () => {
    facade.galleryItems.set([
      createSyntheticGalleryItem({
        id: 'u1_deleted',
        assetId: 'asset_deleted',
        imageUrl: 'https://cdn.example.com/deleted.webp',
      }),
      createSyntheticGalleryItem({
        id: 'u1_alive',
        assetId: 'asset_alive',
        imageUrl: 'https://cdn.example.com/alive.webp',
      }),
      createSyntheticGalleryItem({
        id: 'u1_locked_1',
        assetId: 'locked_1',
        imageUrl: '',
        unlocked: false,
      }),
    ]);
    await fixture.whenStable();
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const deletedImg = queryRequired<HTMLImageElement>(fixture, '#gallery-card-u1_deleted img');
    deletedImg.dispatchEvent(new Event('error'));
    fixture.detectChanges();

    expect(host.querySelector('#gallery-card-u1_deleted')).toBeNull();
    expect(host.querySelector('#gallery-card-u1_alive')).not.toBeNull();
    expect(host.querySelector('#gallery-card-u1_locked_1')).not.toBeNull();

    fixture.componentInstance.onGalleryImageError('https://cdn.example.com/deleted.webp');
    expect(fixture.componentInstance.isImageBroken('https://cdn.example.com/deleted.webp')).toBe(true);
    expect(fixture.componentInstance.isImageBroken(undefined)).toBe(false);
  });

  it('hides an unlocked gallery tile when authenticated BFF image fetch rejects with 404', async () => {
    jest.spyOn(fakeBff, 'fetchGalleryImageBlob').mockRejectedValueOnce(new Error('404 Not Found'));
    facade.galleryItems.set([
      createSyntheticGalleryItem({
        id: 'u1_bff_404',
        assetId: 'asset_bff_404',
        imageUrl: '/api/v1/lounge/gallery/asset_bff_404/image',
      }),
    ]);
    await fixture.whenStable();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).querySelector('#gallery-card-u1_bff_404')).toBeNull();
  });

  it('shows skeleton spinner during BFF thumbnail fetch and swaps to loaded image with zoom badge', async () => {
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = jest.fn(() => 'blob:lounge-gallery-tile-1');
    URL.revokeObjectURL = jest.fn();
    try {
      let resolveBlob!: (blob: Blob) => void;
      const fetchSpy = jest.spyOn(fakeBff, 'fetchGalleryImageBlob').mockImplementationOnce(
        () =>
          new Promise<Blob>((resolve) => {
            resolveBlob = resolve;
          }),
      );
      facade.galleryItems.set([
        createSyntheticGalleryItem({
          id: 'u1_tile_loading',
          assetId: 'asset_tile_loading',
          imageUrl: '/api/v1/lounge/gallery/asset_tile_loading/image',
        }),
      ]);
      fixture.detectChanges();

      expect(fetchSpy).toHaveBeenCalledWith('asset_tile_loading', 'thumbnail');
      const tile = queryRequired<HTMLButtonElement>(fixture, '#gallery-card-u1_tile_loading');
      expect(tile.getAttribute('aria-busy')).toBe('true');
      expect(tile.querySelector('progress.lounge-image-spinner')).not.toBeNull();
      expect(tile.querySelector('img.gallery-tile-img')).toBeNull();

      resolveBlob(new Blob(['webp'], { type: 'image/webp' }));
      await flushMicrotasks();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(tile.getAttribute('aria-busy')).toBeNull();
      expect(tile.querySelector('img.gallery-tile-img')?.getAttribute('src')).toBe(
        'blob:lounge-gallery-tile-1',
      );
      expect(tile.querySelector('.gallery-zoom-badge')).not.toBeNull();
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });
});
