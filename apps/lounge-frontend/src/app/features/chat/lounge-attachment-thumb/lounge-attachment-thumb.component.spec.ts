import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { LoungeAttachmentBlobCacheService } from '../../../core/services/lounge-attachment-blob-cache.service';
import { LoungeAttachmentThumbComponent } from './lounge-attachment-thumb.component';

describe('LoungeAttachmentThumbComponent', () => {
  let getOrFetchMock: jest.Mock<Promise<string>, [string]>;
  let fixture: ComponentFixture<LoungeAttachmentThumbComponent>;

  beforeEach(async () => {
    getOrFetchMock = jest.fn();
    await TestBed.configureTestingModule({
      imports: [LoungeAttachmentThumbComponent],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: LoungeAttachmentBlobCacheService,
          useValue: { getOrFetchObjectUrl: getOrFetchMock },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(LoungeAttachmentThumbComponent);
  });

  it('displays a spinning loader while streaming the BFF blob, then renders the resolved image', async () => {
    let resolveBlob!: (url: string) => void;
    getOrFetchMock.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveBlob = resolve;
        }),
    );

    fixture.componentRef.setInput('attachmentId', 'att_spinner_01');
    fixture.componentRef.setInput('alt', 'Attached illustration');
    fixture.componentRef.setInput('loadingLabel', 'Loading image...');
    fixture.detectChanges();

    const skeletonEl = fixture.nativeElement.querySelector(
      '.chat-attachment-thumb-skeleton.lounge-media-skeleton',
    ) as HTMLElement | null;
    expect(skeletonEl).toBeTruthy();
    expect(skeletonEl?.getAttribute('aria-busy')).toBe('true');
    const spinnerEl = skeletonEl?.querySelector('progress.lounge-image-spinner');
    expect(spinnerEl).toBeTruthy();
    expect(spinnerEl?.getAttribute('aria-hidden')).toBe('true');

    resolveBlob('blob:lounge-test/resolved-1');
    await fixture.whenStable();
    fixture.detectChanges();

    const imgEl = fixture.nativeElement.querySelector('img.chat-user-attachment-img') as HTMLImageElement;
    expect(imgEl).toBeTruthy();
    expect(imgEl.src).toContain('blob:lounge-test/resolved-1');
    expect(fixture.nativeElement.querySelector('progress.lounge-image-spinner')).toBeNull();
  });

  it('shows fallback retry button on BFF error and recovers on click', async () => {
    getOrFetchMock
      .mockRejectedValueOnce(new Error('404'))
      .mockResolvedValueOnce('blob:lounge-test/retry-ok');

    fixture.componentRef.setInput('attachmentId', 'att_retry_01');
    fixture.componentRef.setInput('retryLabel', 'Retry');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const retryBtn = fixture.nativeElement.querySelector(
      'button.chat-attachment-retry-btn',
    ) as HTMLButtonElement;
    expect(retryBtn).toBeTruthy();

    retryBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();

    const imgEl = fixture.nativeElement.querySelector('img.chat-user-attachment-img') as HTMLImageElement;
    expect(imgEl).toBeTruthy();
    expect(imgEl.src).toContain('blob:lounge-test/retry-ok');
  });

  it('renders optimistic preview immediately without BFF lookup when optimisticUrl is present', async () => {
    fixture.componentRef.setInput('attachmentId', 'optimistic_1');
    fixture.componentRef.setInput('optimisticUrl', 'blob:lounge-test/opt');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(getOrFetchMock).not.toHaveBeenCalled();
    const imgEl = fixture.nativeElement.querySelector('img.chat-user-attachment-img') as HTMLImageElement;
    expect(imgEl?.src).toContain('blob:lounge-test/opt');
  });
});
