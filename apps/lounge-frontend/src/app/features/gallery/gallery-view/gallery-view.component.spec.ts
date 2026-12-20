import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { LoungeGalleryItem, LoungeMessage } from '@rebecca/types';
import { LoungeGalleryPort } from '../../../core/ports/lounge-gallery.port';
import { LoungeFacadeService } from '../../../core/services/lounge-facade.service';
import { ChatViewComponent } from '../../chat/chat-view/chat-view.component';
import { GalleryViewComponent } from './gallery-view.component';

function createStubFacade(overrides?: {
  messages?: LoungeMessage[];
  galleryItems?: LoungeGalleryItem[];
}): Partial<LoungeFacadeService> {
  return {
    personaBranding: signal({
      displayName: 'Rebecca',
      englishName: 'Rebecca',
      brandName: 'Rebecca Private Lounge',
      avatarPath: 'assets/persona_cutout.webp',
      chatIconPath: 'assets/avatars/persona_icon.png',
      emotionAvatarPaths: {
        NEUTRAL: 'assets/avatars/persona_neutral.png',
        HAPPY: 'assets/avatars/persona_happy.png',
        EXCITED: 'assets/avatars/persona_excited.png',
        SHY: 'assets/avatars/persona_shy.png',
        THOUGHTFUL: 'assets/avatars/persona_thoughtful.png',
        SAD: 'assets/avatars/persona_sad.png',
        SURPRISED: 'assets/avatars/persona_surprised.png',
      },
    }).asReadonly(),
    personaDisplayName: signal('Rebecca').asReadonly(),
    activeView: signal<'AUTH' | 'ONBOARDING' | 'CHAT' | 'GALLERY' | 'BILLING' | 'OPTIONS'>('GALLERY'),
    latestMessageAnchorSeq: signal(0),
    messages: signal<LoungeMessage[]>(overrides?.messages ?? []),
    hasMoreMessages: signal(false),
    isLoadingOlderMessages: signal(false),
    isSendingMessage: signal(false),
    isLoading: signal(false),
    isPastDue: signal(false),
    isLowQuotaNudge: signal(false),
    accountSummary: signal(null),
    composerDraft: signal(''),
    composerCharCount: signal(0),
    pendingAttachment: signal(null),
    optimisticAttachmentUrls: signal({}),
    lang: signal<'ja'>('ja'),
    timezone: signal('Asia/Tokyo'),
    galleryItems: signal<LoungeGalleryItem[]>(overrides?.galleryItems ?? []),
    isLoadingGalleryPage: signal(false),
    galleryCurrentPage: signal(1),
    galleryTotalPages: signal(1),
    galleryTotalItems: signal(overrides?.galleryItems?.length ?? 0),
    isNewlyUnlockedAsset: () => false,
    t: (key) => String(key),
    navigateTo: jest.fn(),
  };
}

describe('Broken-image fallback guards (GalleryViewComponent & ChatViewComponent)', () => {
  it('hides an unlocked gallery tile when its image emits an error event while keeping valid and locked tiles', async () => {
    const stubFacade = createStubFacade({
      galleryItems: [
        {
          id: 'u1_deleted',
          uid: 'u1',
          assetId: 'asset_deleted',
          imageUrl: 'https://cdn.example.com/deleted.webp',
          unlocked: true,
          unlockedAt: '2026-12-01T00:00:00.000Z',
          sourceSessionId: 'u1',
        },
        {
          id: 'u1_alive',
          uid: 'u1',
          assetId: 'asset_alive',
          imageUrl: 'https://cdn.example.com/alive.webp',
          unlocked: true,
          unlockedAt: '2026-12-01T00:01:00.000Z',
          sourceSessionId: 'u1',
        },
        {
          id: 'u1_locked_1',
          uid: 'u1',
          assetId: 'locked_1',
          imageUrl: '',
          unlocked: false,
        },
      ],
    });

    await TestBed.configureTestingModule({
      imports: [GalleryViewComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: LoungeFacadeService, useValue: stubFacade },
        {
          provide: LoungeGalleryPort,
          useValue: { listGallery: jest.fn(), fetchGalleryImageBlob: jest.fn() },
        },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(GalleryViewComponent);
    fixture.componentRef.setInput('unlockedGalleryCount', 2);
    fixture.componentRef.setInput('totalGalleryCount', 3);
    fixture.componentRef.setInput('galleryPageSize', 12);
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const deletedCard = host.querySelector('#gallery-card-u1_deleted');
    expect(deletedCard).not.toBeNull();
    const deletedImg = deletedCard?.querySelector('img') as HTMLImageElement;

    deletedImg.dispatchEvent(new Event('error'));
    fixture.detectChanges();

    // Deleted unlocked tile disappears completely (does not fall back into a locked tile)
    expect(host.querySelector('#gallery-card-u1_deleted')).toBeNull();
    expect(host.querySelector('#gallery-card-u1_alive')).not.toBeNull();
    expect(host.querySelector('#gallery-card-u1_locked_1')).not.toBeNull();

    // Idempotent duplicate error call is a safe no-op
    fixture.componentInstance.onGalleryImageError('https://cdn.example.com/deleted.webp');
    expect(fixture.componentInstance.isImageBroken('https://cdn.example.com/deleted.webp')).toBe(true);
    expect(fixture.componentInstance.isImageBroken(undefined)).toBe(false);
  });

  it('hides a broken inline chat illustration while keeping the assistant text message intact', async () => {
    const stubFacade = createStubFacade({
      messages: [
        {
          id: 'msg_assistant_1',
          sessionId: 'u1',
          uid: 'u1',
          role: 'ASSISTANT',
          content: 'Still keeping Rebecca reply text!',
          emotion: 'HAPPY',
          imageAssetId: 'asset_deleted',
          imageUrl: 'https://cdn.example.com/deleted-chat.webp',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ],
    });

    await TestBed.configureTestingModule({
      imports: [ChatViewComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: LoungeFacadeService, useValue: stubFacade },
        {
          provide: LoungeGalleryPort,
          useValue: { listGallery: jest.fn(), fetchGalleryImageBlob: jest.fn() },
        },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(ChatViewComponent);
    fixture.componentRef.setInput('unlockedGalleryCount', 1);
    fixture.componentRef.setInput('totalGalleryCount', 1);
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const inlineImg = host.querySelector('.chat-inline-image') as HTMLImageElement | null;
    expect(inlineImg).not.toBeNull();

    inlineImg?.dispatchEvent(new Event('error'));
    fixture.detectChanges();

    // Inline image button is hidden, while assistant text remains visible
    expect(host.querySelector('.chat-inline-image-btn')).toBeNull();
    expect(host.querySelector('.message-text')?.textContent).toContain(
      'Still keeping Rebecca reply text!',
    );

    // Idempotent duplicate error call is a safe no-op
    fixture.componentInstance.onInlineImageError('https://cdn.example.com/deleted-chat.webp');
    expect(fixture.componentInstance.isImageBroken('https://cdn.example.com/deleted-chat.webp')).toBe(
      true,
    );
    expect(fixture.componentInstance.isImageBroken(undefined)).toBe(false);
  });

  it('hides an unlocked gallery tile when authenticated BFF image fetch rejects with 404', async () => {
    const stubFacade = createStubFacade({
      galleryItems: [
        {
          id: 'u1_bff_404',
          uid: 'u1',
          assetId: 'asset_bff_404',
          imageUrl: '/api/v1/lounge/gallery/asset_bff_404/image',
          unlocked: true,
          unlockedAt: '2026-12-01T00:00:00.000Z',
          sourceSessionId: 'u1',
        },
      ],
    });

    await TestBed.configureTestingModule({
      imports: [GalleryViewComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: LoungeFacadeService, useValue: stubFacade },
        {
          provide: LoungeGalleryPort,
          useValue: {
            listGallery: jest.fn(),
            fetchGalleryImageBlob: jest.fn().mockRejectedValue(new Error('404 Not Found')),
          },
        },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(GalleryViewComponent);
    fixture.componentRef.setInput('unlockedGalleryCount', 1);
    fixture.componentRef.setInput('totalGalleryCount', 1);
    fixture.componentRef.setInput('galleryPageSize', 12);
    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).querySelector('#gallery-card-u1_bff_404')).toBeNull();
  });

  it('shows a skeleton spinner while a chat inline BFF illustration fetch is pending, then swaps to image and zoom hint', async () => {
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: jest.fn(() => 'blob:lounge-chat-inline-1'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: jest.fn(),
    });

    try {
      let resolveBlob!: (blob: Blob) => void;
      const pendingBlob = new Promise<Blob>((resolve) => {
        resolveBlob = resolve;
      });
      const fetchGalleryImageBlob = jest.fn(() => pendingBlob);
      const stubFacade = createStubFacade({
        messages: [
          {
            id: 'msg_assistant_loading',
            sessionId: 'u1',
            uid: 'u1',
            role: 'ASSISTANT',
            content: 'Loading illustration reply',
            emotion: 'HAPPY',
            imageAssetId: 'asset_inline_loading',
            imageUrl: '/api/v1/lounge/gallery/asset_inline_loading/image',
            createdAt: '2026-12-01T00:00:00.000Z',
          },
        ],
      });

      await TestBed.configureTestingModule({
        imports: [ChatViewComponent],
        providers: [
          provideZonelessChangeDetection(),
          { provide: LoungeFacadeService, useValue: stubFacade },
          {
            provide: LoungeGalleryPort,
            useValue: {
              listGallery: jest.fn(),
              fetchGalleryImageBlob,
            },
          },
        ],
      }).compileComponents();

      const fixture = TestBed.createComponent(ChatViewComponent);
      fixture.componentRef.setInput('unlockedGalleryCount', 1);
      fixture.componentRef.setInput('totalGalleryCount', 1);
      fixture.detectChanges();

      expect(fetchGalleryImageBlob).toHaveBeenCalledWith('asset_inline_loading', 'thumbnail');

      const host = fixture.nativeElement as HTMLElement;
      const btn = host.querySelector<HTMLButtonElement>('.chat-inline-image-btn');
      expect(btn).not.toBeNull();
      expect(btn?.getAttribute('aria-busy')).toBe('true');
      expect(btn?.getAttribute('aria-label')).toBe('attachmentLoadingLabel');
      expect(btn?.classList.contains('is-loading')).toBe(true);
      const spinner = btn?.querySelector<HTMLProgressElement>(
        '.chat-inline-image-loading progress.lounge-image-spinner',
      );
      expect(spinner).not.toBeNull();
      expect(spinner?.getAttribute('aria-hidden')).toBe('true');
      expect(btn?.querySelector('img.chat-inline-image')).toBeNull();
      expect(btn?.querySelector('.inline-image-zoom-hint')).toBeNull();

      resolveBlob(new Blob(['webp'], { type: 'image/webp' }));
      await Promise.resolve();
      await Promise.resolve();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(btn?.getAttribute('aria-busy')).toBeNull();
      expect(btn?.getAttribute('aria-label')).toBe('viewFullImageAria');
      expect(btn?.classList.contains('is-loading')).toBe(false);
      expect(btn?.querySelector('progress.lounge-image-spinner')).toBeNull();
      const loadedImg = btn?.querySelector<HTMLImageElement>('img.chat-inline-image');
      expect(loadedImg).not.toBeNull();
      expect(loadedImg?.getAttribute('src')).toBe('blob:lounge-chat-inline-1');
      expect(btn?.querySelector('.inline-image-zoom-hint')).not.toBeNull();
    } finally {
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
    }
  });

  it('hides an inline chat illustration when authenticated BFF image fetch rejects while keeping reply text', async () => {
    const fetchGalleryImageBlob = jest.fn().mockRejectedValue(new Error('404 Not Found'));
    const stubFacade = createStubFacade({
      messages: [
        {
          id: 'msg_assistant_bff_404',
          sessionId: 'u1',
          uid: 'u1',
          role: 'ASSISTANT',
          content: 'Text survives missing illustration',
          emotion: 'HAPPY',
          imageAssetId: 'asset_chat_bff_404',
          imageUrl: '/api/v1/lounge/gallery/asset_chat_bff_404/image',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ],
    });

    await TestBed.configureTestingModule({
      imports: [ChatViewComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: LoungeFacadeService, useValue: stubFacade },
        {
          provide: LoungeGalleryPort,
          useValue: {
            listGallery: jest.fn(),
            fetchGalleryImageBlob,
          },
        },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(ChatViewComponent);
    fixture.componentRef.setInput('unlockedGalleryCount', 1);
    fixture.componentRef.setInput('totalGalleryCount', 1);
    fixture.detectChanges();
    await Promise.resolve();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fetchGalleryImageBlob).toHaveBeenCalledWith('asset_chat_bff_404', 'thumbnail');
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('.chat-inline-image-btn')).toBeNull();
    expect(host.querySelector('.message-text')?.textContent).toContain(
      'Text survives missing illustration',
    );
  });

  it('shows a skeleton spinner while an unlocked gallery tile BFF thumbnail fetch is pending, then swaps to image and zoom badge', async () => {
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: jest.fn(() => 'blob:lounge-gallery-tile-1'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: jest.fn(),
    });

    try {
      let resolveBlob!: (blob: Blob) => void;
      const pendingBlob = new Promise<Blob>((resolve) => {
        resolveBlob = resolve;
      });
      const fetchGalleryImageBlob = jest.fn(() => pendingBlob);
      const stubFacade = createStubFacade({
        galleryItems: [
          {
            id: 'u1_tile_loading',
            uid: 'u1',
            assetId: 'asset_tile_loading',
            imageUrl: '/api/v1/lounge/gallery/asset_tile_loading/image',
            unlocked: true,
            unlockedAt: '2026-12-01T00:00:00.000Z',
            sourceSessionId: 'u1',
          },
        ],
      });

      await TestBed.configureTestingModule({
        imports: [GalleryViewComponent],
        providers: [
          provideZonelessChangeDetection(),
          { provide: LoungeFacadeService, useValue: stubFacade },
          {
            provide: LoungeGalleryPort,
            useValue: {
              listGallery: jest.fn(),
              fetchGalleryImageBlob,
            },
          },
        ],
      }).compileComponents();

      const fixture = TestBed.createComponent(GalleryViewComponent);
      fixture.componentRef.setInput('unlockedGalleryCount', 1);
      fixture.componentRef.setInput('totalGalleryCount', 1);
      fixture.componentRef.setInput('galleryPageSize', 12);
      fixture.detectChanges();

      expect(fetchGalleryImageBlob).toHaveBeenCalledWith('asset_tile_loading', 'thumbnail');

      const host = fixture.nativeElement as HTMLElement;
      const tile = host.querySelector<HTMLButtonElement>('#gallery-card-u1_tile_loading');
      expect(tile).not.toBeNull();
      expect(tile?.getAttribute('aria-busy')).toBe('true');
      expect(tile?.getAttribute('aria-label')).toBe('attachmentLoadingLabel');
      expect(tile?.classList.contains('is-loading')).toBe(true);
      const spinner = tile?.querySelector<HTMLProgressElement>(
        '.gallery-tile-loading progress.lounge-image-spinner',
      );
      expect(spinner).not.toBeNull();
      expect(spinner?.getAttribute('aria-hidden')).toBe('true');
      expect(tile?.querySelector('img.gallery-tile-img')).toBeNull();
      expect(tile?.querySelector('.gallery-zoom-badge')).toBeNull();

      resolveBlob(new Blob(['webp'], { type: 'image/webp' }));
      await Promise.resolve();
      await Promise.resolve();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(tile?.getAttribute('aria-busy')).toBeNull();
      expect(tile?.getAttribute('aria-label')).toBe('viewFullImageAria');
      expect(tile?.classList.contains('is-loading')).toBe(false);
      expect(tile?.querySelector('progress.lounge-image-spinner')).toBeNull();
      const loadedImg = tile?.querySelector<HTMLImageElement>('img.gallery-tile-img');
      expect(loadedImg).not.toBeNull();
      expect(loadedImg?.getAttribute('src')).toBe('blob:lounge-gallery-tile-1');
      expect(tile?.querySelector('.gallery-zoom-badge')).not.toBeNull();
    } finally {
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
    }
  });
});
