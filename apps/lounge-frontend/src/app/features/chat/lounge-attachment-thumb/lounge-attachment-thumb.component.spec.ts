import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { LoungeAttachmentBlobCacheService } from '../../../core/services/lounge-attachment-blob-cache.service';
import { LoungeAttachmentThumbComponent } from './lounge-attachment-thumb.component';

describe('LoungeAttachmentThumbComponent', () => {
  let getOrFetchMock: jest.Mock<Promise<string>, [string]>;
  let invalidateMock: jest.Mock<void, [string]>;
  let fixture: ComponentFixture<LoungeAttachmentThumbComponent>;

  beforeEach(async () => {
    getOrFetchMock = jest.fn();
    invalidateMock = jest.fn();
    await TestBed.configureTestingModule({
      imports: [LoungeAttachmentThumbComponent],
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: LoungeAttachmentBlobCacheService,
          useValue: { getOrFetchObjectUrl: getOrFetchMock, invalidate: invalidateMock },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(LoungeAttachmentThumbComponent);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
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
    expect(skeletonEl?.getAttribute('aria-busy')).toBe('true');
    expect(skeletonEl?.querySelector('progress.lounge-image-spinner')).not.toBeNull();

    resolveBlob('blob:lounge-test/resolved-1');
    await fixture.whenStable();
    fixture.detectChanges();

    const imgEl = fixture.nativeElement.querySelector('img.chat-user-attachment-img') as HTMLImageElement;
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
    ) as HTMLButtonElement | null;
    expect(retryBtn).not.toBeNull();

    retryBtn?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    const imgEl = fixture.nativeElement.querySelector('img.chat-user-attachment-img') as HTMLImageElement;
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
    expect(imgEl.src).toContain('blob:lounge-test/opt');
  });

  it('shows retry state without fetching when attachmentId is empty or undefined', async () => {
    fixture.componentRef.setInput('attachmentId', '');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(getOrFetchMock).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('button.chat-attachment-retry-btn')).not.toBeNull();

    fixture.componentRef.setInput('attachmentId', undefined);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(getOrFetchMock).not.toHaveBeenCalled();
  });

  it('transitions from optimistic preview to BFF image fetch once server attachmentId replaces optimisticUrl', async () => {
    getOrFetchMock.mockResolvedValueOnce('blob:lounge-test/server-1');
    fixture.componentRef.setInput('attachmentId', 'optimistic_1');
    fixture.componentRef.setInput('optimisticUrl', 'blob:lounge-test/opt');
    fixture.detectChanges();
    expect(getOrFetchMock).not.toHaveBeenCalled();

    fixture.componentRef.setInput('attachmentId', 'att_server_1');
    fixture.componentRef.setInput('optimisticUrl', undefined);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(getOrFetchMock).toHaveBeenCalledWith('att_server_1');
    const imgEl = fixture.nativeElement.querySelector('img.chat-user-attachment-img') as HTMLImageElement;
    expect(imgEl.src).toContain('blob:lounge-test/server-1');
  });

  it('shows retry state without fetching when attachmentId is whitespace-only', async () => {
    fixture.componentRef.setInput('attachmentId', '   \t\n  ');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(getOrFetchMock).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('button.chat-attachment-retry-btn')).not.toBeNull();
  });

  it('evicts cached blob URL on image decode error and re-fetches from BFF on retry', async () => {
    getOrFetchMock
      .mockResolvedValueOnce('blob:lounge-test/corrupt')
      .mockResolvedValueOnce('blob:lounge-test/fresh');

    fixture.componentRef.setInput('attachmentId', '  att_decode_err  ');
    fixture.componentRef.setInput('retryLabel', 'Retry');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const imgEl = fixture.nativeElement.querySelector(
      'img.chat-user-attachment-img',
    ) as HTMLImageElement;
    imgEl.dispatchEvent(new Event('error'));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(invalidateMock).toHaveBeenCalledWith('att_decode_err');
    const retryBtn = fixture.nativeElement.querySelector(
      'button.chat-attachment-retry-btn',
    ) as HTMLButtonElement | null;
    expect(retryBtn).not.toBeNull();

    retryBtn?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(getOrFetchMock).toHaveBeenLastCalledWith('att_decode_err');
    const recoveredImg = fixture.nativeElement.querySelector(
      'img.chat-user-attachment-img',
    ) as HTMLImageElement;
    expect(recoveredImg.src).toContain('blob:lounge-test/fresh');
  });

  it('switches to retry state on optimistic preview decode error without invalidating cache', async () => {
    fixture.componentRef.setInput('attachmentId', 'att_opt_err');
    fixture.componentRef.setInput('optimisticUrl', 'blob:lounge-test/bad-local');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const imgEl = fixture.nativeElement.querySelector(
      'img.chat-user-attachment-img',
    ) as HTMLImageElement;
    imgEl.dispatchEvent(new Event('error'));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(invalidateMock).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('button.chat-attachment-retry-btn')).not.toBeNull();
  });

  it('ignores stale in-flight BFF fetch when attachmentId becomes blank before resolve', async () => {
    let resolveStale!: (url: string) => void;
    getOrFetchMock.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveStale = resolve;
        }),
    );

    fixture.componentRef.setInput('attachmentId', 'att_stale');
    fixture.detectChanges();

    fixture.componentRef.setInput('attachmentId', '   ');
    fixture.detectChanges();
    resolveStale('blob:lounge-test/stale');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('img.chat-user-attachment-img')).toBeNull();
    expect(fixture.nativeElement.querySelector('button.chat-attachment-retry-btn')).not.toBeNull();
  });
});
