import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LoungeGalleryPort } from '../../../core/ports/lounge-gallery.port';
import { LoungeFacadeService } from '../../../core/services/lounge-facade.service';
import { GalleryLightboxModalComponent } from './gallery-lightbox-modal.component';

function createLightboxStubFacade(): Partial<LoungeFacadeService> {
  return {
    personaDisplayName: signal('Rebecca').asReadonly(),
    t: (key) => String(key),
  };
}

describe('GalleryLightboxModalComponent', () => {
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;
  let createObjectUrlSpy: jest.Mock<string, [Blob | MediaSource]>;
  let revokeObjectUrlSpy: jest.Mock<void, [string]>;

  beforeEach(() => {
    createObjectUrlSpy = jest.fn(() => 'blob:lounge-lightbox-full-1');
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
  });

  afterEach(() => {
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

  it('shows a polite status spinner while full-size BFF image fetch is pending, then renders the resolved image', async () => {
    let resolveBlob!: (blob: Blob) => void;
    const fetchGalleryImageBlob = jest.fn(
      () =>
        new Promise<Blob>((resolve) => {
          resolveBlob = resolve;
        }),
    );

    await TestBed.configureTestingModule({
      imports: [GalleryLightboxModalComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: LoungeFacadeService, useValue: createLightboxStubFacade() },
        {
          provide: LoungeGalleryPort,
          useValue: { listGallery: jest.fn(), fetchGalleryImageBlob },
        },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(GalleryLightboxModalComponent);
    fixture.componentRef.setInput('imageUrl', '/api/v1/lounge/gallery/asset_lb_1/image');
    fixture.detectChanges();

    expect(fetchGalleryImageBlob).toHaveBeenCalledWith('asset_lb_1', 'full');

    const host = fixture.nativeElement as HTMLElement;
    const statusEl = host.querySelector<HTMLElement>('.lightbox-status');
    expect(statusEl).not.toBeNull();
    expect(statusEl?.getAttribute('role')).toBe('status');
    expect(statusEl?.getAttribute('aria-busy')).toBe('true');

    const spinnerEl = statusEl?.querySelector<HTMLProgressElement>(
      'progress.lounge-image-spinner.lightbox-spinner',
    );
    expect(spinnerEl).not.toBeNull();
    expect(spinnerEl?.getAttribute('aria-hidden')).toBe('true');
    expect(statusEl?.querySelector('.sr-only')?.textContent?.trim()).toBe('attachmentLoadingLabel');
    expect(host.querySelector('img.lightbox-img')).toBeNull();

    resolveBlob(new Blob(['webp'], { type: 'image/webp' }));
    await Promise.resolve();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(host.querySelector('.lightbox-status')).toBeNull();
    const imgEl = host.querySelector<HTMLImageElement>('img.lightbox-img');
    expect(imgEl).not.toBeNull();
    expect(imgEl?.getAttribute('src')).toBe('blob:lounge-lightbox-full-1');
  });

  it('renders an alert error fallback without spinner or image when full-size BFF fetch rejects', async () => {
    const fetchGalleryImageBlob = jest.fn().mockRejectedValue(new Error('404 Not Found'));

    await TestBed.configureTestingModule({
      imports: [GalleryLightboxModalComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: LoungeFacadeService, useValue: createLightboxStubFacade() },
        {
          provide: LoungeGalleryPort,
          useValue: { listGallery: jest.fn(), fetchGalleryImageBlob },
        },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(GalleryLightboxModalComponent);
    fixture.componentRef.setInput('imageUrl', '/api/v1/lounge/gallery/asset_lb_404/image');
    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fetchGalleryImageBlob).toHaveBeenCalledWith('asset_lb_404', 'full');

    const host = fixture.nativeElement as HTMLElement;
    const errorEl = host.querySelector<HTMLElement>('.lightbox-status-error');
    expect(errorEl).not.toBeNull();
    expect(errorEl?.getAttribute('role')).toBe('alert');
    expect(errorEl?.textContent?.trim()).toBe('broken_image');
    expect(host.querySelector('progress.lounge-image-spinner')).toBeNull();
    expect(host.querySelector('img.lightbox-img')).toBeNull();
  });
});
