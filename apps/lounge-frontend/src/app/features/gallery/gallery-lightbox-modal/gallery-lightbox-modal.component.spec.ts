import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LoungeGalleryPort } from '../../../core/ports/lounge-gallery.port';
import { LoungeFacadeService } from '../../../core/services/lounge-facade.service';
import { flushMicrotasks, queryRequired } from '../../../testing/lounge-test-fixtures.helpers';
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

  beforeEach(() => {
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: jest.fn(() => 'blob:lounge-lightbox-full-1'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: jest.fn(),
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
    TestBed.resetTestingModule();
  });

  it('shows a polite status spinner while full-size BFF fetch is pending, then renders image', async () => {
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
        { provide: LoungeGalleryPort, useValue: { listGallery: jest.fn(), fetchGalleryImageBlob } },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(GalleryLightboxModalComponent);
    fixture.componentRef.setInput('imageUrl', '/api/v1/lounge/gallery/asset_lb_1/image');
    fixture.detectChanges();

    expect(fetchGalleryImageBlob).toHaveBeenCalledWith('asset_lb_1', 'full');
    const statusEl = queryRequired<HTMLElement>(fixture, '.lightbox-status');
    expect(statusEl.getAttribute('role')).toBe('status');
    expect(statusEl.getAttribute('aria-busy')).toBe('true');
    expect(statusEl.querySelector('progress.lounge-image-spinner.lightbox-spinner')).not.toBeNull();

    resolveBlob(new Blob(['webp'], { type: 'image/webp' }));
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).querySelector('.lightbox-status')).toBeNull();
    expect(queryRequired<HTMLImageElement>(fixture, 'img.lightbox-img').getAttribute('src')).toBe(
      'blob:lounge-lightbox-full-1',
    );
  });

  it('renders an alert error fallback without spinner or image when full-size BFF fetch rejects', async () => {
    const fetchGalleryImageBlob = jest.fn().mockRejectedValue(new Error('404 Not Found'));

    await TestBed.configureTestingModule({
      imports: [GalleryLightboxModalComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: LoungeFacadeService, useValue: createLightboxStubFacade() },
        { provide: LoungeGalleryPort, useValue: { listGallery: jest.fn(), fetchGalleryImageBlob } },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(GalleryLightboxModalComponent);
    fixture.componentRef.setInput('imageUrl', '/api/v1/lounge/gallery/asset_lb_404/image');
    fixture.detectChanges();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    const errorEl = queryRequired<HTMLElement>(fixture, '.lightbox-status-error');
    expect(errorEl.getAttribute('role')).toBe('alert');
    expect(errorEl.textContent?.trim()).toBe('broken_image');
    expect((fixture.nativeElement as HTMLElement).querySelector('img.lightbox-img')).toBeNull();
  });

  it.each([
    ['Escape cancel', (dialog: HTMLDialogElement) => dialog.dispatchEvent(new Event('cancel', { cancelable: true }))],
    ['backdrop click', (dialog: HTMLDialogElement) => dialog.dispatchEvent(new MouseEvent('click', { bubbles: true }))],
    ['native close event', (dialog: HTMLDialogElement) => dialog.dispatchEvent(new Event('close'))],
    [
      'close button click',
      (_dialog: HTMLDialogElement, fixture: { nativeElement: HTMLElement }) =>
        (fixture.nativeElement.querySelector('#btn-close-lightbox') as HTMLButtonElement).click(),
    ],
  ])('emits closed on %s', async (_label, trigger) => {
    await TestBed.configureTestingModule({
      imports: [GalleryLightboxModalComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: LoungeFacadeService, useValue: createLightboxStubFacade() },
        { provide: LoungeGalleryPort, useValue: { listGallery: jest.fn(), fetchGalleryImageBlob: jest.fn() } },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(GalleryLightboxModalComponent);
    const closeSpy = jest.fn();
    fixture.componentInstance.closed.subscribe(closeSpy);
    fixture.componentRef.setInput('imageUrl', 'assets/avatars/persona_happy.png');
    await fixture.whenStable();
    fixture.detectChanges();

    const dialog = queryRequired<HTMLDialogElement>(fixture, '#gallery-lightbox-modal');
    expect(dialog.open).toBe(true);
    trigger(dialog, fixture);
    expect(closeSpy).toHaveBeenCalled();
  });
});
