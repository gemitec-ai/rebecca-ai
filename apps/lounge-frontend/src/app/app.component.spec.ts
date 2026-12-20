import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { DeferBlockBehavior, TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import type {
  LOUNGE_ERROR_CODE_DISCLAIMER_RECONSENT_REQUIRED,
  LoungeAccountSummaryDto,
  LoungeAuthSessionDto,
  LoungeDeleteAccountRequestDto,
  LoungeEmotionState,
  LoungeGalleryItem,
  LoungeGalleryListResponseDto,
  LoungeLanguage,
  LoungeMessage,
  LoungeMessageListResponseDto,
  LoungePaginationQueryDto,
  LoungePersonaBranding,
  LoungeSendMessageResponseDto,
  LoungeSession,
  LoungeUser,
} from '@rebecca/types';
import {
  AppComponent,
  LOUNGE_BILLING_TOAST_DURATION_MS,
  LOUNGE_BILLING_TOAST_EXIT_MS,
  LOUNGE_DAILY_RESET_JITTER_MAX_MS,
  LOUNGE_DAILY_RESET_JITTER_MIN_MS,
  LOUNGE_ERROR_TOAST_DURATION_MS,
  LOUNGE_ERROR_TOAST_EXIT_MS,
  LOUNGE_OPTIONS_TOAST_DURATION_MS,
  LOUNGE_OPTIONS_TOAST_EXIT_MS,
  LOUNGE_UNLOCK_TOAST_DURATION_MS,
  LOUNGE_UNLOCK_TOAST_EXIT_MS,
} from './app.component';
import { appConfig } from './app.config';
import { HttpLoungeConfigAdapter } from './infrastructure/http/http-lounge-config.adapter';
import { LOUNGE_COPY_JA } from './core/i18n/dictionaries/ja';
import {
  LOUNGE_TIMEZONE_OPTIONS,
  buildLoungeTimezoneOptions,
  detectInitialLoungeLanguage,
  detectInitialLoungeTimezone,
  normalizeLoungeTimezoneId,
} from './core/i18n';
import { LoungeAccountPort } from './core/ports/lounge-account.port';
import { LoungeAuthPort } from './core/ports/lounge-auth.port';
import { LoungeConfigPort } from './core/ports/lounge-config.port';
import { LoungeAttachmentPort } from './core/ports/lounge-attachment.port';
import { LoungeGalleryPort } from './core/ports/lounge-gallery.port';
import { LoungeSessionPort } from './core/ports/lounge-session.port';
import { LoungeFacadeService } from './core/services/lounge-facade.service';
import { LoungeDropdownComponent } from './shared/components/molecules/lounge-dropdown/lounge-dropdown.component';
import { LoungePaginationComponent } from './shared/components/molecules/lounge-pagination/lounge-pagination.component';
import { EntranceViewComponent } from './features/auth/entrance-view/entrance-view.component';
import { ReconsentModalComponent } from './features/auth/reconsent-modal/reconsent-modal.component';
import { ChatViewComponent } from './features/chat/chat-view/chat-view.component';
import { DeleteAccountModalComponent } from './features/options/delete-account-modal/delete-account-modal.component';

const SYNTHETIC_BRANDING: LoungePersonaBranding = {
  displayName: 'レベッカ',
  englishName: 'Rebecca',
  brandName: 'Rebecca Private Lounge',
  avatarPath: 'assets/persona_cutout.webp',
  chatIconPath: 'assets/avatars/persona_icon.png',
  emotionAvatarPaths: {
    NEUTRAL: 'assets/avatars/persona_neutral.png',
    HAPPY: 'assets/avatars/persona_happy.png',
    TEASING: 'assets/avatars/persona_teasing.png',
    SHY: 'assets/avatars/persona_shy.png',
    EXCITED: 'assets/avatars/persona_excited.png',
    THOUGHTFUL: 'assets/avatars/persona_thoughtful.png',
    SURPRISED: 'assets/avatars/persona_surprised.png',
  },
};

function createSyntheticUser(
  language: LoungeLanguage = 'ja',
  timezone = 'Asia/Tokyo',
  onboardingCompleted = true,
  disclaimerVersion = 1,
): LoungeUser {
  const now = '2026-11-22T12:00:00.000Z';
  return {
    uid: 'uid_test_001',
    xUserId: '1000000001',
    xHandle: '@example_user',
    displayName: 'Example Member',
    avatarUrl: 'assets/gemitec_icon.svg',
    status: 'ACTIVE',
    language,
    timezone,
    onboardingCompleted,
    disclaimerConsent: {
      disclaimerVersion,
      agreedToGeminiTrainingUsage: true,
      agreedToZeroPiiProhibition: true,
      agreedToOneWayMemoryIsolation: true,
      scrolledToBottomAt: now,
      consentedAt: now,
    },
    createdAt: now,
    updatedAt: now,
    lastLoginAt: now,
  };
}

class InMemoryLoungeBffFake
  implements
    LoungeConfigPort,
    LoungeAuthPort,
    LoungeAccountPort,
    LoungeSessionPort,
    LoungeGalleryPort
{
  public user = createSyntheticUser();
  public currentSessionUser: LoungeUser | null = null;
  public shouldFailGetCurrentSession = false;
  public remainingTurns = 5;
  public dailyTurnQuota = 10;
  public dailyRemainingTurns?: number;
  public purchasedRemainingTurns = 0;
  public omitPersonaOnSummary = false;
  public shouldFailConfig = false;
  public shouldFailLogin = false;
  public shouldFailSignUp = false;
  public shouldFailPreferences = false;
  public shouldFailReconsent = false;
  public shouldFailDelete = false;
  public shouldFailSend = false;
  public shouldFailLogout = false;
  public shouldFailListMessages = false;
  public shouldFailListGallery = false;
  public simulatedMidSessionRequiredVersion?: number;
  public deleteRequests: LoungeDeleteAccountRequestDto[] = [];
  public lastRequestedLanguage?: LoungeLanguage;
  public lastRequestedTimezone?: string;

  public session: LoungeSession = {
    id: 'uid_test_001',
    uid: 'uid_test_001',
    title: 'Private Lounge',
    messageCount: 2,
    currentEmotion: 'SURPRISED',
    publicXMemorySyncedAt: '2026-11-22T12:00:00.000Z',
    lastMessagePreview: 'おはよう',
    createdAt: '2026-11-22T12:00:00.000Z',
    updatedAt: '2026-11-22T12:05:00.000Z',
  };

  public messages: LoungeMessage[] = [
    {
      id: 'msg_init_u',
      sessionId: 'uid_test_001',
      uid: 'uid_test_001',
      role: 'USER',
      content: 'こんにちは',
      emotion: 'NEUTRAL',
      createdAt: '2026-11-22T12:01:00.000Z',
    },
    {
      id: 'msg_init_a',
      sessionId: 'uid_test_001',
      uid: 'uid_test_001',
      role: 'ASSISTANT',
      content: 'おっ、来たじゃん！',
      emotion: 'SURPRISED',
      imageAssetId: 'bot_img_01',
      imageUrl: 'assets/gallery_morning.webp',
      createdAt: '2026-11-22T12:02:00.000Z',
    },
  ];

  public galleryItems: LoungeGalleryItem[] = [
    {
      id: 'uid_test_001_bot_img_01',
      uid: 'uid_test_001',
      assetId: 'bot_img_01',
      imageUrl: 'assets/gallery_morning.webp',
      unlocked: true,
      unlockedAt: '2026-11-22T12:02:00.000Z',
      sourceSessionId: 'uid_test_001',
    },
    {
      id: 'uid_test_001_bot_img_02',
      uid: 'uid_test_001',
      assetId: 'bot_img_02',
      imageUrl: '',
      unlocked: false,
    },
  ];

  public async getRuntimeConfig() {
    if (this.shouldFailConfig) {
      throw new Error('Config unreachable');
    }
    return {
      appVersion: '1.45.2',
      disclaimerVersion: 1,
      production: false,
      persona: SYNTHETIC_BRANDING,
      legalUrls: {
        tosUrl: 'https://example.com/tos',
        privacyUrl: 'https://example.com/privacy',
        legalUrl: 'https://example.com/legal',
      },
    };
  }

  public async getCurrentSession(): Promise<LoungeAuthSessionDto | null> {
    if (this.shouldFailGetCurrentSession) {
      throw new Error('Session endpoint unavailable');
    }
    if (!this.currentSessionUser) {
      return null;
    }
    return {
      user: this.currentSessionUser,
      appVersion: 'v1.45.2',
      issuedAt: this.currentSessionUser.lastLoginAt,
    };
  }

  public async startXOAuth2Authorize(): Promise<{ authorizeUrl: string }> {
    return { authorizeUrl: 'https://x.com/i/oauth2/authorize?state=synthetic' };
  }

  public async exchangeXOAuth2Code(): Promise<{ customToken: string }> {
    return { customToken: 'synthetic-custom-token' };
  }

  public async loginWithX(): Promise<LoungeAuthSessionDto> {
    if (this.shouldFailLogin) {
      throw new Error('X login rejected');
    }
    this.currentSessionUser = this.user;
    return {
      user: this.user,
      appVersion: 'v1.45.2',
      issuedAt: '2026-11-22T12:00:00.000Z',
    };
  }

  public async signUpWithX(req: {
    language?: LoungeLanguage;
    timezone?: string;
  }): Promise<LoungeAuthSessionDto> {
    if (this.shouldFailSignUp) {
      throw new Error('Sign-up rejected by server');
    }
    this.user = createSyntheticUser(
      req.language ?? this.user.language,
      req.timezone ?? this.user.timezone,
      false,
      1,
    );
    this.currentSessionUser = this.user;
    return {
      user: this.user,
      appVersion: 'v1.45.2',
      issuedAt: '2026-11-22T12:00:00.000Z',
    };
  }

  public async logout(): Promise<void> {
    if (this.shouldFailLogout) {
      throw new Error('Logout endpoint unavailable');
    }
    this.currentSessionUser = null;
  }

  public async getAccountSummary(): Promise<LoungeAccountSummaryDto> {
    const activeUser = this.currentSessionUser ?? this.user;
    return {
      user: activeUser,
      subscription: {
        uid: this.user.uid,
        tier: 'STANDARD',
        status: 'ACTIVE',
        billingCurrency: 'JPY',
        dailyTurnQuota: this.dailyTurnQuota,
        dailyRemainingTurns: this.dailyRemainingTurns ?? this.remainingTurns,
        purchasedRemainingTurns: this.purchasedRemainingTurns,
        remainingChatTurns: this.remainingTurns,
        earliestLotExpiresAt: null,
        lastDailyResetAt: '2026-11-22T00:00:00.000Z',
        lastQuotaResetTimezone: 'Asia/Tokyo',
        nextDailyResetAt: '2026-11-23T00:00:00.000Z',
        currentPeriodEnd: '2026-12-22T00:00:00.000Z',
        trialTicketUsed: false,
        cancelAtPeriodEnd: false,
        updatedAt: '2026-11-22T12:00:00.000Z',
      },
      ...(this.omitPersonaOnSummary ? {} : { persona: SYNTHETIC_BRANDING }),
      unlockedGalleryCount: this.galleryItems.filter((item) => item.unlocked).length,
      totalGalleryCount: this.galleryItems.length,
      appVersion: 'v1.45.2',
    };
  }

  public async updatePreferences(req: {
    language?: LoungeLanguage;
    timezone?: string;
    completeOnboarding?: boolean;
  }): Promise<LoungeUser> {
    if (this.shouldFailPreferences) {
      throw new Error('Failed to persist preferences');
    }
    if (req.language !== undefined) {
      this.lastRequestedLanguage = req.language;
    }
    if (req.timezone !== undefined) {
      this.lastRequestedTimezone = req.timezone;
    }
    this.user = {
      ...this.user,
      language: req.language ?? this.user.language,
      timezone: req.timezone ?? this.user.timezone,
      onboardingCompleted:
        req.completeOnboarding !== undefined
          ? req.completeOnboarding
          : this.user.onboardingCompleted,
    };
    this.currentSessionUser = this.user;
    return this.user;
  }

  public async updateDisclaimerConsent(req: {
    disclaimerConsent: LoungeUser['disclaimerConsent'];
  }): Promise<LoungeUser> {
    if (this.shouldFailReconsent) {
      throw new Error('Consent update temporarily unavailable');
    }
    this.user = {
      ...this.user,
      disclaimerConsent: req.disclaimerConsent,
    };
    this.currentSessionUser = this.user;
    return this.user;
  }

  public async deleteAccount(req: LoungeDeleteAccountRequestDto): Promise<void> {
    if (this.shouldFailDelete) {
      throw new Error('Account deletion temporarily unavailable');
    }
    this.deleteRequests.push(req);
  }

  public async getSession(): Promise<LoungeSession> {
    return this.session;
  }

  public async listMessages(
    query?: LoungePaginationQueryDto,
  ): Promise<LoungeMessageListResponseDto> {
    if (this.shouldFailListMessages) {
      throw new Error('Failed to load conversation history');
    }
    const rawLimit = query?.limit;
    const limit =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit)
        ? Math.min(Math.max(Math.trunc(rawLimit), 1), 100)
        : 20;
    const totalItems = this.messages.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / limit));

    if (query?.cursor) {
      const cursorIndex = this.messages.findIndex((msg) => msg.id === query.cursor);
      if (cursorIndex <= 0) {
        return {
          data: [],
          meta: {
            currentPage: totalPages,
            limit,
            totalItems,
            totalPages,
            nextCursor: null,
            hasMore: false,
          },
        };
      }
      const startIdx = Math.max(0, cursorIndex - limit);
      const data = this.messages.slice(startIdx, cursorIndex);
      const hasMore = startIdx > 0;
      const nextCursor = hasMore && data.length > 0 ? data[0].id : null;
      const page =
        totalItems === 0 ? 1 : Math.min(totalPages, Math.ceil((totalItems - startIdx) / limit));
      return {
        data,
        meta: { currentPage: page, limit, totalItems, totalPages, nextCursor, hasMore },
      };
    }

    const rawPage = query?.page;
    const page =
      typeof rawPage === 'number' && Number.isFinite(rawPage)
        ? Math.max(1, Math.trunc(rawPage))
        : 1;
    const endIdx = Math.max(0, totalItems - (page - 1) * limit);
    const startIdx = Math.max(0, endIdx - limit);
    const data = this.messages.slice(startIdx, endIdx);
    const hasMore = startIdx > 0;
    const nextCursor = hasMore && data.length > 0 ? data[0].id : null;
    return {
      data,
      meta: { currentPage: page, limit, totalItems, totalPages, nextCursor, hasMore },
    };
  }

  public async sendMessage(req: { content: string }): Promise<LoungeSendMessageResponseDto> {
    if (
      this.simulatedMidSessionRequiredVersion !== undefined &&
      this.user.disclaimerConsent.disclaimerVersion < this.simulatedMidSessionRequiredVersion
    ) {
      const code: typeof LOUNGE_ERROR_CODE_DISCLAIMER_RECONSENT_REQUIRED =
        'DISCLAIMER_RECONSENT_REQUIRED';
      throw {
        code,
        requiredDisclaimerVersion: this.simulatedMidSessionRequiredVersion,
        acceptedDisclaimerVersion: this.user.disclaimerConsent.disclaimerVersion,
      };
    }
    if (this.shouldFailSend) {
      throw new Error('Upstream AI service temporary error');
    }
    const unlockedGalleryItem: LoungeGalleryItem = {
      id: 'uid_test_001_bot_img_02',
      uid: 'uid_test_001',
      assetId: 'bot_img_02',
      imageUrl: 'assets/IMG_8649.JPG',
      unlocked: true,
      unlockedAt: '2026-11-22T12:10:00.000Z',
      sourceSessionId: this.session.id,
    };
    const existsInGallery = this.galleryItems.some((item) => item.id === unlockedGalleryItem.id);
    this.galleryItems = existsInGallery
      ? this.galleryItems.map((item) =>
          item.id === unlockedGalleryItem.id ? unlockedGalleryItem : item,
        )
      : [...this.galleryItems, unlockedGalleryItem];
    this.remainingTurns = Math.max(0, this.remainingTurns - 1);

    return {
      session: {
        ...this.session,
        currentEmotion: 'EXCITED',
        messageCount: this.messages.length + 2,
      },
      userMessage: {
        id: 'msg_new_u',
        sessionId: this.session.id,
        uid: 'uid_test_001',
        role: 'USER',
        content: req.content,
        emotion: 'NEUTRAL',
        createdAt: '2026-11-22T12:10:00.000Z',
      },
      assistantMessage: {
        id: 'msg_new_a',
        sessionId: this.session.id,
        uid: 'uid_test_001',
        role: 'ASSISTANT',
        content: '新しいイラスト見つけたよ！',
        emotion: 'EXCITED',
        imageAssetId: 'bot_img_02',
        imageUrl: 'assets/IMG_8649.JPG',
        createdAt: '2026-11-22T12:10:01.000Z',
      },
      remainingChatTurns: this.remainingTurns,
      unlockedGalleryItem,
    };
  }

  public async listGallery(
    query?: LoungePaginationQueryDto,
  ): Promise<LoungeGalleryListResponseDto> {
    if (this.shouldFailListGallery) {
      throw new Error('Failed to load gallery collection');
    }
    const rawLimit = query?.limit;
    const limit =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit)
        ? Math.min(Math.max(Math.trunc(rawLimit), 1), 100)
        : 12;
    const totalItems = this.galleryItems.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / limit));
    const unlockedCount = this.galleryItems.filter((item) => item.unlocked).length;

    const rawPage = query?.page;
    const page =
      typeof rawPage === 'number' && Number.isFinite(rawPage)
        ? Math.max(1, Math.trunc(rawPage))
        : 1;
    const startIdx = (page - 1) * limit;
    const endIdx = Math.min(totalItems, startIdx + limit);
    const data = startIdx < totalItems ? this.galleryItems.slice(startIdx, endIdx) : [];
    const hasMore = endIdx < totalItems;
    const nextCursor = hasMore && data.length > 0 ? data[data.length - 1].id : null;

    return {
      data,
      meta: { currentPage: page, limit, totalItems, totalPages, nextCursor, hasMore },
      summary: { unlockedCount, totalCount: totalItems },
    };
  }

  public async fetchGalleryImageBlob(): Promise<Blob> {
    return new Blob(['webp'], { type: 'image/webp' });
  }
}

describe('Rebecca Private Lounge Root Shell (AppComponent)', () => {
  let fakeBff: InMemoryLoungeBffFake;
  let fixture: ComponentFixture<AppComponent>;
  let component: AppComponent;
  let facade: LoungeFacadeService;

  beforeEach(async () => {
    fakeBff = new InMemoryLoungeBffFake();
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      deferBlockBehavior: DeferBlockBehavior.Playthrough,
      providers: [
        provideZonelessChangeDetection(),
        { provide: LoungeConfigPort, useValue: fakeBff },
        { provide: LoungeAuthPort, useValue: fakeBff },
        { provide: LoungeAccountPort, useValue: fakeBff },
        { provide: LoungeSessionPort, useValue: fakeBff },
        { provide: LoungeGalleryPort, useValue: fakeBff },
        {
          provide: LoungeAttachmentPort,
          useValue: { fetchAttachmentBlob: jest.fn(async () => new Blob(['webp'], { type: 'image/webp' })) },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(AppComponent);
    component = fixture.componentInstance;
    facade = fixture.componentInstance.facade;
    await facade.ready;
    await fixture.whenStable();
    fixture.detectChanges();
  });

  function query<T extends HTMLElement>(selector: string): T {
    const el = fixture.nativeElement.querySelector(selector) as T | null;
    if (!el) {
      throw new Error(`Expected DOM element matching selector: ${selector}`);
    }
    return el;
  }

  function flushMicrotasks(): Promise<void> {
    return Promise.resolve().then(() => Promise.resolve());
  }

  it('wires Angular Zoneless appConfig providers, defaults to LOGIN tab, and omits forbidden UI artifacts', async () => {
    expect(appConfig.providers.length).toBeGreaterThanOrEqual(5);
    expect(facade.isBootstrapping()).toBe(false);
    expect(facade.activeView()).toBe('AUTH');
    expect(facade.authMode()).toBe('LOGIN');

    const tabs = (fixture.nativeElement as HTMLElement).querySelectorAll('.auth-tab');
    expect(tabs[0]?.id).toBe('tab-login');
    expect(tabs[1]?.id).toBe('tab-signup');

    await facade.setLanguage('ja');
    facade.setAuthMode('SIGNUP');
    await fixture.whenStable();
    fixture.detectChanges();

    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).not.toContain('STEP 01');
    expect(text).not.toContain('暗号化');
    expect(text).not.toContain('ONE-WAY X SYNC');
    expect(text).not.toContain('DB ISOLATED');
    expect(text).not.toContain('✨');
    expect(text).not.toContain('●');
    expect(fixture.nativeElement.querySelector('select')).toBeNull();
    expect(text).toContain('v1.45.2');

    facade.appVersion.set('   ');
    expect(component.formattedVersion()).toBe('');
  });

  it('auto-dismisses the clickable gallery unlock toast after duration and pauses on hover or focus', async () => {
    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();

    jest.useFakeTimers();
    try {
      facade.newlyUnlockedGalleryItem.set(fakeBff.galleryItems[1]);
      fixture.detectChanges();

      const toastEl = query<HTMLButtonElement>('#gallery-unlock-toast');
      expect(toastEl.getAttribute('popover')).toBe('manual');
      expect(fixture.nativeElement.querySelector('#btn-unlock-toast-gallery')).toBeNull();
      expect(fixture.nativeElement.querySelector('#btn-dismiss-unlock-toast')).toBeNull();

      // Pause on pointer hover prevents dismissal past full duration
      jest.advanceTimersByTime(2000);
      toastEl.dispatchEvent(new Event('pointerenter'));
      fixture.detectChanges();
      expect(component.isUnlockToastPaused()).toBe(true);

      jest.advanceTimersByTime(LOUNGE_UNLOCK_TOAST_DURATION_MS + LOUNGE_UNLOCK_TOAST_EXIT_MS);
      fixture.detectChanges();
      expect(facade.newlyUnlockedGalleryItem()).not.toBeNull();
      expect(component.isUnlockToastClosing()).toBe(false);

      // Resume on pointer leave -> enters closing state after remaining ms, then clears
      toastEl.dispatchEvent(new Event('pointerleave'));
      fixture.detectChanges();
      expect(component.isUnlockToastPaused()).toBe(false);

      jest.advanceTimersByTime(LOUNGE_UNLOCK_TOAST_DURATION_MS - 2000);
      fixture.detectChanges();
      expect(component.isUnlockToastClosing()).toBe(true);
      expect(toastEl.hasAttribute('data-closing')).toBe(true);

      jest.advanceTimersByTime(LOUNGE_UNLOCK_TOAST_EXIT_MS);
      fixture.detectChanges();
      expect(facade.newlyUnlockedGalleryItem()).toBeNull();

      // Keyboard focus also pauses dismissal until blur
      facade.newlyUnlockedGalleryItem.set(fakeBff.galleryItems[1]);
      fixture.detectChanges();
      const refocusedToastEl = query<HTMLButtonElement>('#gallery-unlock-toast');
      refocusedToastEl.focus();
      refocusedToastEl.dispatchEvent(new FocusEvent('focus'));
      fixture.detectChanges();
      expect(component.isUnlockToastPaused()).toBe(true);

      jest.advanceTimersByTime(LOUNGE_UNLOCK_TOAST_DURATION_MS + 500);
      expect(facade.newlyUnlockedGalleryItem()).not.toBeNull();

      refocusedToastEl.blur();
      refocusedToastEl.dispatchEvent(new FocusEvent('blur'));
      fixture.detectChanges();
      expect(component.isUnlockToastPaused()).toBe(false);

      jest.advanceTimersByTime(LOUNGE_UNLOCK_TOAST_DURATION_MS + LOUNGE_UNLOCK_TOAST_EXIT_MS);
      fixture.detectChanges();
      expect(facade.newlyUnlockedGalleryItem()).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows a thumbnail spinner while unlock toast BFF image is loading, swaps to img on resolve, and shows fallback icon on error', async () => {
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: jest.fn(() => 'blob:lounge-toast-thumb-1'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: jest.fn(),
    });

    const fetchSpy = jest.spyOn(fakeBff, 'fetchGalleryImageBlob');
    try {
      await facade.submitLoginWithX();
      await fixture.whenStable();
      fixture.detectChanges();

      let resolveBlob!: (blob: Blob) => void;
      fetchSpy.mockImplementationOnce(
        () =>
          new Promise<Blob>((resolve) => {
            resolveBlob = resolve;
          }),
      );

      facade.newlyUnlockedGalleryItem.set({
        id: 'uid_test_001_toast_loading',
        uid: 'uid_test_001',
        assetId: 'toast_loading_asset',
        imageUrl: '/api/v1/lounge/gallery/toast_loading_asset/image',
        unlocked: true,
        unlockedAt: '2026-12-20T12:00:00.000Z',
        sourceSessionId: 'uid_test_001',
      });
      fixture.detectChanges();

      const toastEl = query<HTMLButtonElement>('#gallery-unlock-toast');
      expect(fetchSpy).toHaveBeenCalledWith('toast_loading_asset', 'thumbnail');
      const placeholder = toastEl.querySelector<HTMLElement>('.unlock-toast-thumb-placeholder');
      expect(placeholder).not.toBeNull();
      expect(placeholder?.classList.contains('lounge-media-skeleton')).toBe(true);
      expect(placeholder?.getAttribute('aria-hidden')).toBe('true');
      expect(placeholder?.querySelector('progress.unlock-toast-thumb-spinner')).not.toBeNull();
      expect(toastEl.querySelector('img.unlock-toast-thumb')).toBeNull();

      resolveBlob(new Blob(['webp'], { type: 'image/webp' }));
      await flushMicrotasks();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(toastEl.querySelector('.unlock-toast-thumb-placeholder')).toBeNull();
      const loadedImg = toastEl.querySelector<HTMLImageElement>('img.unlock-toast-thumb');
      expect(loadedImg).not.toBeNull();
      expect(loadedImg?.getAttribute('src')).toBe('blob:lounge-toast-thumb-1');

      // Error fallback renders static photo icon without spinner, shimmer, or <img>
      fetchSpy.mockRejectedValueOnce(new Error('404 Not Found'));
      facade.newlyUnlockedGalleryItem.set({
        id: 'uid_test_001_toast_error',
        uid: 'uid_test_001',
        assetId: 'toast_error_asset',
        imageUrl: '/api/v1/lounge/gallery/toast_error_asset/image',
        unlocked: true,
        unlockedAt: '2026-12-20T12:01:00.000Z',
        sourceSessionId: 'uid_test_001',
      });
      fixture.detectChanges();
      await flushMicrotasks();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(fetchSpy).toHaveBeenCalledWith('toast_error_asset', 'thumbnail');
      const errorPlaceholder = toastEl.querySelector<HTMLElement>('.unlock-toast-thumb-placeholder');
      expect(errorPlaceholder).not.toBeNull();
      expect(errorPlaceholder?.classList.contains('lounge-media-skeleton')).toBe(false);
      expect(errorPlaceholder?.getAttribute('aria-busy')).toBeNull();
      expect(errorPlaceholder?.querySelector('progress.unlock-toast-thumb-spinner')).toBeNull();
      expect(errorPlaceholder?.querySelector('.unlock-toast-thumb-fallback-icon')).not.toBeNull();
      expect(toastEl.querySelector('img.unlock-toast-thumb')).toBeNull();
    } finally {
      fetchSpy.mockRestore();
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

  it('auto-dismisses the floating billing status toast, pauses on hover or focus, and supports manual close across tones', async () => {
    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();

    jest.useFakeTimers();
    try {
      facade.billingBannerNotice.set({
        tone: 'info',
        text: facade.t('billingPortalReturnedNotice'),
      });
      fixture.detectChanges();

      const toastEl = query<HTMLDivElement>('#billing-status-banner');
      const closeBtn = query<HTMLButtonElement>('#btn-dismiss-billing-banner');
      expect(toastEl.getAttribute('popover')).toBe('manual');
      expect(toastEl.getAttribute('role')).toBe('status');
      expect(toastEl.classList.contains('tone-info')).toBe(true);
      expect(closeBtn.getAttribute('popovertarget')).toBe('billing-status-banner');
      expect(closeBtn.getAttribute('popovertargetaction')).toBe('hide');

      // Pause on pointer hover prevents dismissal past full duration
      jest.advanceTimersByTime(1500);
      toastEl.dispatchEvent(new Event('pointerenter'));
      fixture.detectChanges();
      expect(component.isBillingToastPaused()).toBe(true);

      jest.advanceTimersByTime(LOUNGE_BILLING_TOAST_DURATION_MS + LOUNGE_BILLING_TOAST_EXIT_MS);
      fixture.detectChanges();
      expect(facade.billingBannerNotice()).not.toBeNull();
      expect(component.isBillingToastClosing()).toBe(false);

      // Resume on pointer leave -> enters closing state after remaining ms, then clears
      toastEl.dispatchEvent(new Event('pointerleave'));
      fixture.detectChanges();
      expect(component.isBillingToastPaused()).toBe(false);

      jest.advanceTimersByTime(LOUNGE_BILLING_TOAST_DURATION_MS - 1500);
      fixture.detectChanges();
      expect(component.isBillingToastClosing()).toBe(true);
      expect(toastEl.hasAttribute('data-closing')).toBe(true);

      jest.advanceTimersByTime(LOUNGE_BILLING_TOAST_EXIT_MS);
      fixture.detectChanges();
      expect(facade.billingBannerNotice()).toBeNull();

      // Keyboard focus inside toast pauses dismissal until focus leaves
      facade.billingBannerNotice.set({
        tone: 'warning',
        text: facade.t('billingCheckoutAutoRefundNotice'),
      });
      fixture.detectChanges();
      const warningToast = query<HTMLDivElement>('#billing-status-banner');
      const warningCloseBtn = query<HTMLButtonElement>('#btn-dismiss-billing-banner');
      expect(warningToast.classList.contains('tone-warning')).toBe(true);
      warningCloseBtn.focus();
      warningToast.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      fixture.detectChanges();
      expect(component.isBillingToastPaused()).toBe(true);

      jest.advanceTimersByTime(LOUNGE_BILLING_TOAST_DURATION_MS + 500);
      expect(facade.billingBannerNotice()).not.toBeNull();

      warningCloseBtn.blur();
      warningToast.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      fixture.detectChanges();
      expect(component.isBillingToastPaused()).toBe(false);

      // Explicit close button dismisses toast immediately for success tone too
      warningCloseBtn.click();
      fixture.detectChanges();
      expect(facade.billingBannerNotice()).toBeNull();

      facade.billingBannerNotice.set({
        tone: 'success',
        text: facade.t('billingCheckoutSuccessNotice'),
      });
      fixture.detectChanges();
      expect(query<HTMLDivElement>('#billing-status-banner').classList.contains('tone-success')).toBe(
        true,
      );
      query<HTMLButtonElement>('#btn-dismiss-billing-banner').click();
      fixture.detectChanges();
      expect(facade.billingBannerNotice()).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('renders #lounge-error-toast in top layer across AUTH and authenticated views with pause and auto-dismiss', async () => {
    const rateLimitMsg = 'アクセスが集中しています。少し時間をおいてから再度お試しください。';

    // Visible on unauthenticated Entrance view (AUTH) and dismissible manually
    facade.errorMessage.set(rateLimitMsg);
    fixture.detectChanges();
    const authToast = query<HTMLDivElement>('#lounge-error-toast');
    const authCloseBtn = query<HTMLButtonElement>('#btn-dismiss-error');
    expect(authToast.getAttribute('popover')).toBe('manual');
    expect(authToast.getAttribute('role')).toBe('alert');
    expect(authToast.classList.contains('lounge-status-toast')).toBe(true);
    expect(authToast.classList.contains('tone-error')).toBe(true);
    expect(authToast.textContent).toContain(rateLimitMsg);
    authCloseBtn.click();
    fixture.detectChanges();
    expect(facade.errorMessage()).toBeNull();

    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();

    jest.useFakeTimers();
    try {
      facade.errorMessage.set(rateLimitMsg);
      fixture.detectChanges();

      const toastEl = query<HTMLDivElement>('#lounge-error-toast');
      jest.advanceTimersByTime(1200);
      toastEl.dispatchEvent(new Event('pointerenter'));
      fixture.detectChanges();
      expect(component.isErrorToastPaused()).toBe(true);

      jest.advanceTimersByTime(LOUNGE_ERROR_TOAST_DURATION_MS + LOUNGE_ERROR_TOAST_EXIT_MS);
      fixture.detectChanges();
      expect(facade.errorMessage()).toBe(rateLimitMsg);
      expect(component.isErrorToastClosing()).toBe(false);

      toastEl.dispatchEvent(new Event('pointerleave'));
      fixture.detectChanges();
      expect(component.isErrorToastPaused()).toBe(false);

      jest.advanceTimersByTime(LOUNGE_ERROR_TOAST_DURATION_MS - 1200);
      fixture.detectChanges();
      expect(component.isErrorToastClosing()).toBe(true);
      expect(toastEl.hasAttribute('data-closing')).toBe(true);

      jest.advanceTimersByTime(LOUNGE_ERROR_TOAST_EXIT_MS);
      fixture.detectChanges();
      expect(facade.errorMessage()).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('renders #options-saved-banner as a floating success toast in top layer and auto-dismisses', async () => {
    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();

    jest.useFakeTimers();
    try {
      facade.optionsSavedNotice.set('設定を保存しました。');
      fixture.detectChanges();

      const toastEl = query<HTMLDivElement>('#options-saved-banner');
      const closeBtn = query<HTMLButtonElement>('#btn-dismiss-options-banner');
      expect(toastEl.getAttribute('popover')).toBe('manual');
      expect(toastEl.getAttribute('role')).toBe('status');
      expect(toastEl.classList.contains('lounge-status-toast')).toBe(true);
      expect(toastEl.classList.contains('tone-success')).toBe(true);
      expect(closeBtn.getAttribute('popovertarget')).toBe('options-saved-banner');

      closeBtn.focus();
      toastEl.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      fixture.detectChanges();
      expect(component.isOptionsToastPaused()).toBe(true);

      jest.advanceTimersByTime(LOUNGE_OPTIONS_TOAST_DURATION_MS + 500);
      expect(facade.optionsSavedNotice()).toBe('設定を保存しました。');

      closeBtn.blur();
      toastEl.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      fixture.detectChanges();
      expect(component.isOptionsToastPaused()).toBe(false);

      jest.advanceTimersByTime(LOUNGE_OPTIONS_TOAST_DURATION_MS + LOUNGE_OPTIONS_TOAST_EXIT_MS);
      fixture.detectChanges();
      expect(facade.optionsSavedNotice()).toBeNull();

      facade.optionsSavedNotice.set('設定を保存しました。');
      fixture.detectChanges();
      query<HTMLButtonElement>('#btn-dismiss-options-banner').click();
      fixture.detectChanges();
      expect(facade.optionsSavedNotice()).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('guides sign-up through Consent -> X Link -> Language & Timezone Confirmation -> Start Chatting', async () => {
    await facade.setLanguage('ja');
    await fixture.whenStable();
    fixture.detectChanges();

    query<HTMLButtonElement>('#btn-switch-to-signup').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.authMode()).toBe('SIGNUP');

    const signUpClauses = (fixture.nativeElement as HTMLElement).querySelectorAll(
      '#disclaimer-scroll-box .disclaimer-clause',
    );
    expect(signUpClauses.length).toBe(6);
    const disclaimerText = query<HTMLElement>('#disclaimer-scroll-box').textContent ?? '';
    expect(disclaimerText).toContain('記憶の分離');
    expect(disclaimerText).toContain('アメリカ合衆国');
    const authLegalLinks = (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLAnchorElement>(
      '.auth-legal-links a',
    );
    expect(authLegalLinks.length).toBe(3);
    expect(Array.from(authLegalLinks).map((a) => a.getAttribute('href'))).toEqual([
      'https://example.com/tos',
      'https://example.com/privacy',
      'https://example.com/legal',
    ]);
    for (const anchor of Array.from(authLegalLinks)) {
      expect(anchor.getAttribute('rel')).toBe('noopener noreferrer');
    }

    const checkbox = query<HTMLInputElement>('#checkbox-disclaimer-consent');
    const signUpBtn = query<HTMLButtonElement>('#btn-x-signup');

    expect(checkbox.disabled).toBe(true);
    expect(signUpBtn.disabled).toBe(true);

    // Attempt submit before scrolling fails safely
    await facade.submitSignUpWithX();
    expect(facade.errorMessage()).toBe(LOUNGE_COPY_JA.scrollRequiredError);
    facade.setDisclaimerChecked(true);
    expect(facade.disclaimerChecked()).toBe(false);

    // Guard non-element / non-input events
    const entranceView = fixture.debugElement.query(
      By.directive(EntranceViewComponent),
    ).componentInstance as EntranceViewComponent;
    entranceView.onDisclaimerScroll(new Event('scroll'));
    entranceView.onConsentChange(new Event('change'));
    entranceView.onNonEeaChange(new Event('change'));

    // Auto-unlock non-overflowing disclaimer containers on window resize while on AUTH view
    const box = query<HTMLElement>('#disclaimer-scroll-box');
    Object.defineProperty(box, 'clientHeight', { value: 220, configurable: true });
    Object.defineProperty(box, 'scrollHeight', { value: 220, configurable: true });
    entranceView.onWindowResize();
    expect(facade.disclaimerScrollProgress()).toBe(100);
    expect(facade.disclaimerScrolledToBottom()).toBe(true);

    // Also verify scrollable disclaimer box unlocks via scroll listener
    facade.disclaimerScrolledToBottom.set(false);
    facade.disclaimerScrollProgress.set(0);
    Object.defineProperty(box, 'scrollTop', { value: 400, configurable: true });
    Object.defineProperty(box, 'clientHeight', { value: 200, configurable: true });
    Object.defineProperty(box, 'scrollHeight', { value: 600, configurable: true });
    box.dispatchEvent(new Event('scroll'));
    await fixture.whenStable();
    fixture.detectChanges();

    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change'));
    const nonEeaCheckbox = query<HTMLInputElement>('#checkbox-non-eea-eligibility');
    nonEeaCheckbox.checked = true;
    nonEeaCheckbox.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(signUpBtn.disabled).toBe(false);

    signUpBtn.click();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    // Step 3: ONBOARDING confirms Language & Timezone + shows "can change later in Options" note
    expect(facade.activeView()).toBe('ONBOARDING');
    const onboardingCard = query<HTMLElement>('#onboarding-preferences-card');
    expect(onboardingCard.textContent).toContain('オプション');
    expect(onboardingCard.textContent).toContain('Example Member');
    expect(onboardingCard.textContent).not.toContain('@example_user');

    // Selecting language/timezone during ONBOARDING updates signals without premature save
    component.onLanguageChange('en');
    component.onTimezoneChange('America/Los_Angeles');
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(onboardingCard.textContent).toContain('Options');
    expect(fakeBff.lastRequestedLanguage).toBeUndefined();

    // Clicking "Start Using" confirms preferences via PATCH /account/preferences and opens CHAT
    query<HTMLButtonElement>('#btn-start-lounge').click();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.activeView()).toBe('CHAT');
    expect(query<HTMLElement>('.topbar-title').textContent?.trim()).toBe('Rebecca Private Lounge');
    expect(fakeBff.lastRequestedLanguage).toBe('en');
    expect(fakeBff.lastRequestedTimezone).toBe('America/Los_Angeles');
    expect(query<HTMLElement>('#chat-message-stream').textContent).toContain('おっ、来たじゃん！');
  });

  it('supports full keyboard/pointer dropdown navigation and preserves non-preset timezone values', async () => {
    await facade.setLanguage('ja');
    await fixture.whenStable();
    fixture.detectChanges();

    const authDropdown = query<HTMLElement>('#auth-lang-dropdown');
    const trigger = authDropdown.querySelector<HTMLButtonElement>('.dropdown-trigger');
    expect(trigger).not.toBeNull();

    trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }));
    expect(authDropdown.querySelector('[role="listbox"]')).toBeNull();

    trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    await fixture.whenStable();
    fixture.detectChanges();

    trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.lang()).toBe('en');

    trigger?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(authDropdown.querySelector('[role="listbox"]')).toBeNull();

    // Unmatched values in LoungeDropdownComponent return null instead of substituting opts[0]
    const customDropdownFixture = TestBed.createComponent(LoungeDropdownComponent);
    customDropdownFixture.componentRef.setInput('options', [
      { label: '(UTC-12:00) Baker Island', value: 'Etc/GMT+12' },
    ]);
    customDropdownFixture.componentRef.setInput('selectedValue', 'Europe/Berlin');
    customDropdownFixture.detectChanges();
    expect(customDropdownFixture.componentInstance.selectedOption()).toBeNull();

    // AppComponent dynamically prepends non-preset valid IANA timezones with UTC offset
    facade.timezone.set('Europe/Berlin');
    expect(component.timezoneOptions()[0]?.value).toBe('Europe/Berlin');
    component.onTimezoneChange('Europe/Berlin');
    expect(facade.timezone()).toBe('Europe/Berlin');
    facade.timezone.set('Asia/Tokyo');

    // Empty options and disabled guard checks
    customDropdownFixture.componentRef.setInput('options', []);
    customDropdownFixture.componentRef.setInput('selectedValue', '');
    customDropdownFixture.componentRef.setInput('disabled', true);
    customDropdownFixture.detectChanges();
    customDropdownFixture.componentInstance.toggleOpen();
    customDropdownFixture.componentInstance.selectOption('x');
    customDropdownFixture.componentInstance.onTriggerKeydown(
      new KeyboardEvent('keydown', { key: 'Enter' }),
    );
    expect(customDropdownFixture.componentInstance.selectedOption()).toBeNull();
    expect(customDropdownFixture.componentInstance.isOpen()).toBe(false);

    // Verify all 8 locales switch document lang cleanly
    const locales: LoungeLanguage[] = ['ja', 'en', 'de', 'pt', 'es', 'zh-HK', 'vi', 'th'];
    for (const locale of locales) {
      component.onLanguageChange(locale);
      await flushMicrotasks();
      expect(facade.lang()).toBe(locale);
      expect(document.documentElement.lang).toBe(locale);
    }

    // Outside click, toggle-close, ArrowUp, Enter open/select, and Escape close dropdown
    trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(authDropdown.querySelector('[role="listbox"]')).not.toBeNull();
    trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(authDropdown.querySelector('[role="listbox"]')).toBeNull();

    trigger?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    trigger?.click(); // Clicking trigger again closes menu
    await fixture.whenStable();
    fixture.detectChanges();
    expect(authDropdown.querySelector('[role="listbox"]')).toBeNull();

    trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    await fixture.whenStable();
    fixture.detectChanges();
    document.dispatchEvent(new Event('click'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(authDropdown.querySelector('[role="listbox"]')).toBeNull();
  });

  it('renders emotion-mapped circular avatars in Chat, formats midnight as 00:xx, and enforces focus traps', async () => {
    facade.setAuthMode('LOGIN');
    await fixture.whenStable();
    fixture.detectChanges();

    query<HTMLButtonElement>('#btn-x-login').click();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.activeView()).toBe('CHAT');
    const avatarImg = query<HTMLImageElement>('.from-assistant .ai-chat-avatar');
    expect(avatarImg.getAttribute('src')).toBe('assets/avatars/persona_surprised.png');

    const chatView = fixture.debugElement.query(
      By.directive(ChatViewComponent),
    ).componentInstance as ChatViewComponent;
    chatView.onComposerInput(new Event('input'));

    const emotions: LoungeEmotionState[] = [
      'NEUTRAL',
      'HAPPY',
      'TEASING',
      'SHY',
      'EXCITED',
      'THOUGHTFUL',
      'SURPRISED',
    ];
    for (const emotion of emotions) {
      expect(chatView.getEmotionAvatarPath(emotion)).toContain(emotion.toLowerCase());
    }
    expect(chatView.getEmotionAvatarPath(undefined)).toBe('assets/avatars/persona_icon.png');

    // Midnight formatting uses h23 (00:00, never 24:00) + invalid date/zone fallbacks
    facade.lang.set('en');
    facade.timezone.set('Asia/Tokyo');
    expect(chatView.formatMessageTime('2026-11-22T15:00:00.000Z')).toBe('00:00');
    expect(chatView.formatMessageTime('not-a-date')).toBe('');
    facade.timezone.set('Invalid/Zone_Test');
    expect(chatView.formatMessageTime('2026-11-22T12:08:00.000Z')).toBe('12:08');
    facade.timezone.set('Asia/Tokyo');
    facade.lang.set('ja');

    // Zero text emotion badges in Chat; own user bubbles omit redundant display-name headers
    expect(query<HTMLElement>('#chat-message-stream').textContent).not.toContain('SURPRISED');
    expect(fixture.nativeElement.querySelector('.from-user .sender-name')).toBeNull();
    expect(query<HTMLElement>('.from-user .message-time').textContent?.trim().length).toBeGreaterThan(0);

    // Lightbox uses native modal <dialog> and closes cleanly via Escape/cancel event
    component.openImagePreview('');
    expect(component.selectedImageUrl()).toBeNull();

    const inlineBtn = query<HTMLButtonElement>('.chat-inline-image-btn');
    inlineBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();

    const lightboxDialog = query<HTMLDialogElement>('#gallery-lightbox-modal');
    expect(lightboxDialog.tagName).toBe('DIALOG');
    expect(lightboxDialog.hasAttribute('open')).toBe(true);
    lightboxDialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#gallery-lightbox-modal')).toBeNull();
  });

  it('executes single-session Chat turns, unlocks Gallery artwork, rolls back failed preferences, and completes 2-step Account Deletion', async () => {
    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();

    // Chat turn, auto-grow composer & Enter submit + empty/error send guards
    const textarea = query<HTMLTextAreaElement>('#chat-composer-input');
    Object.defineProperty(textarea, 'scrollHeight', { value: 96, configurable: true });
    textarea.value = '今日の写真見せて！';
    textarea.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(textarea.style.height).toBe('96px');

    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.messages().length).toBe(4);
    expect(component.unlockedGalleryCount()).toBe(2);

    // Newly unlocked Bot artwork triggers clickable celebratory toast and luminous inline badge
    const unlockToast = query<HTMLButtonElement>('#gallery-unlock-toast');
    expect(unlockToast).toBeTruthy();
    expect(fixture.nativeElement.querySelector('#btn-unlock-toast-gallery')).toBeNull();
    expect(fixture.nativeElement.querySelector('#btn-dismiss-unlock-toast')).toBeNull();
    expect(query<HTMLElement>('.chat-inline-image-btn.is-newly-unlocked')).toBeTruthy();
    expect(query<HTMLElement>('.inline-new-gallery-badge')).toBeTruthy();
    unlockToast.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.activeView()).toBe('GALLERY');
    expect(facade.newlyUnlockedGalleryItem()).toBeNull();

    // Re-appearing toast also auto-clears when navigating directly to GALLERY via sidebar/shortcut
    facade.newlyUnlockedGalleryItem.set(fakeBff.galleryItems[1]);
    facade.navigateTo('GALLERY');
    expect(facade.newlyUnlockedGalleryItem()).toBeNull();

    facade.navigateTo('CHAT');
    await fixture.whenStable();
    fixture.detectChanges();

    await facade.sendMessage('   ');
    expect(facade.messages().length).toBe(4);

    fakeBff.shouldFailSend = true;
    await facade.sendMessage('エラー系テスト');
    expect(facade.errorMessage()).toBe(facade.t('errorGeneric'));
    expect(facade.messages().length).toBe(4);
    expect(facade.composerDraft()).toBe('エラー系テスト');
    facade.composerDraft.set('');
    facade.dismissError();
    fakeBff.shouldFailSend = false;

    // Companion Gallery shortcut -> concise navGallery label & visual-only gallery (zero rarity / titles)
    const companionGalleryBtn = query<HTMLButtonElement>('#btn-companion-gallery');
    expect(
      companionGalleryBtn.querySelector('.companion-gallery-label')?.textContent?.trim(),
    ).toBe(facade.t('navGallery'));
    companionGalleryBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.activeView()).toBe('GALLERY');

    query<HTMLButtonElement>('#gallery-card-uid_test_001_bot_img_02').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(query<HTMLImageElement>('#gallery-lightbox-modal .lightbox-img').getAttribute('src')).toBe(
      'assets/IMG_8649.JPG',
    );
    query<HTMLButtonElement>('#btn-close-lightbox').click();
    await fixture.whenStable();
    fixture.detectChanges();

    // Hamburger -> Options -> test preference rollback when BFF fails
    query<HTMLButtonElement>('#btn-hamburger').click();
    await fixture.whenStable();
    fixture.detectChanges();
    query<HTMLButtonElement>('#nav-btn-options').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.activeView()).toBe('OPTIONS');

    fakeBff.shouldFailPreferences = true;
    await facade.setLanguage('en'); // BFF failure rolls back optimistic language switch to ja
    expect(facade.lang()).toBe('ja');
    expect(document.documentElement.lang).toBe('ja');
    await facade.setTimezone('Europe/Paris'); // BFF failure rolls back optimistic timezone switch
    expect(facade.timezone()).toBe('Asia/Tokyo');
    facade.dismissError();
    fakeBff.shouldFailPreferences = false;

    // Success update in Options
    component.onLanguageChange('es');
    await flushMicrotasks();
    component.onTimezoneChange('America/New_York');
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(query<HTMLElement>('#options-saved-banner').textContent).toContain('Preferencias guardadas');

    // Multi-Step Account Deletion Flow in Options:
    // Step 1 Warning -> Step 2 Checkboxes -> Disabled until BOTH checkboxes ticked -> Confirm -> Wipes to AUTH/SIGNUP
    query<HTMLButtonElement>('#btn-open-delete-account').click();
    await fixture.whenStable();
    fixture.detectChanges();

    // Native <dialog> open confirmation (browser top-layer handles Tab trapping natively)
    const modalEl = query<HTMLDialogElement>('#delete-account-modal');
    expect(modalEl.tagName).toBe('DIALOG');
    expect(modalEl.open).toBe(true);
    expect(facade.deleteAccountStep()).toBe(1);
    const nextBtnStep1 = query<HTMLButtonElement>('#btn-delete-step1-next');

    // Advance to Step 2 and assert focus shifts cleanly to the first checkbox
    nextBtnStep1.click();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.deleteAccountStep()).toBe(2);

    const checkIrrev = query<HTMLInputElement>('#checkbox-delete-irreversible');
    expect(document.activeElement).toBe(checkIrrev);
    const checkNoRefund = query<HTMLInputElement>('#checkbox-delete-no-refund');
    const confirmDeleteBtn = query<HTMLButtonElement>('#btn-confirm-delete-account');
    expect(confirmDeleteBtn.disabled).toBe(true);

    checkIrrev.checked = true;
    checkIrrev.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(confirmDeleteBtn.disabled).toBe(true); // Still disabled until second box checked

    checkNoRefund.checked = true;
    checkNoRefund.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(confirmDeleteBtn.disabled).toBe(false);

    confirmDeleteBtn.click();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fakeBff.deleteRequests).toEqual([
      { confirmedIrreversibleDeletion: true, confirmedNoRefundForRemainingTurns: true },
    ]);
    expect(facade.activeView()).toBe('AUTH');
    expect(facade.authMode()).toBe('SIGNUP');
    expect(facade.accountSummary()).toBeNull();
    expect(facade.messages().length).toBe(0);
    expect(facade.galleryItems().length).toBe(0);
    void modalEl;
  });

  it('handles quota exhaustion, BFF error paths, Escape drawer close, and HttpLoungeBffAdapter lifecycle', async () => {
    fakeBff.shouldFailConfig = true;
    await facade.retryInitializeLounge();
    fixture.detectChanges();
    expect(facade.configLoadError()).toBe(facade.t('configLoadErrorBody'));
    expect(query<HTMLElement>('#lounge-config-error')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.config-error-detail')).toBeNull();
    fakeBff.shouldFailConfig = false;
    await facade.retryInitializeLounge();
    expect(facade.configLoadError()).toBeNull();

    fakeBff.shouldFailLogin = true;
    await facade.submitLoginWithX();
    expect(facade.errorMessage()).toBe(facade.t('errorGeneric'));
    fakeBff.shouldFailLogin = false;

    fakeBff.remainingTurns = 0;
    fakeBff.dailyTurnQuota = 0;
    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.remainingTurnsPercent()).toBe(0);
    expect(query<HTMLTextAreaElement>('#chat-composer-input').disabled).toBe(true);
    expect(fixture.nativeElement.querySelector('.quota-exhausted-banner')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.quota-breakdown-bonus')).toBeNull();

    // Dual-bucket quota progress bar tracks dailyRemainingTurns / dailyTurnQuota and displays breakdown cleanly
    fakeBff.dailyTurnQuota = 5;
    fakeBff.dailyRemainingTurns = 3;
    fakeBff.purchasedRemainingTurns = 20;
    fakeBff.remainingTurns = 23;
    await facade.submitLoginWithX();
    fakeBff.dailyRemainingTurns = undefined;
    fakeBff.purchasedRemainingTurns = 0;
    facade.toggleSidebar(true);
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.remainingTurnsPercent()).toBe(60);
    expect(query<HTMLElement>('#topbar-turns-value').textContent).toMatch(/23\s+回/);
    expect(query<HTMLElement>('#topbar-turns-value').textContent).not.toContain('/');
    expect(query<HTMLElement>('.quota-value').textContent).toMatch(/23\s+回/);
    expect(query<HTMLElement>('.quota-breakdown').textContent).toContain('3 / 5');
    expect(query<HTMLElement>('.quota-breakdown-bonus').textContent).toMatch(/\+20\s+回/);
    facade.toggleSidebar(false);
    await fixture.whenStable();
    fixture.detectChanges();

    // Drawer focus trap & progressive blur shell assert focus/inert/modal states cleanly
    const shellEl = query<HTMLElement>('.lounge-shell');
    const canvasEl = query<HTMLElement>('.lounge-canvas');
    const backdropEl = query<HTMLElement>('.drawer-backdrop');
    const drawerEl = query<HTMLElement>('#lounge-sidebar-drawer');
    expect(shellEl.classList.contains('is-drawer-open')).toBe(false);
    expect(canvasEl.hasAttribute('inert')).toBe(false);
    expect(backdropEl.classList.contains('is-open')).toBe(false);
    expect(drawerEl.classList.contains('is-open')).toBe(false);
    expect(drawerEl.hasAttribute('inert')).toBe(true);
    expect(drawerEl.getAttribute('aria-hidden')).toBe('true');
    expect(drawerEl.getAttribute('aria-modal')).toBeNull();

    query<HTMLButtonElement>('#btn-hamburger').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(shellEl.classList.contains('is-drawer-open')).toBe(true);
    expect(canvasEl.hasAttribute('inert')).toBe(true);
    expect(backdropEl.classList.contains('is-open')).toBe(true);
    expect(drawerEl.classList.contains('is-open')).toBe(true);
    expect(drawerEl.hasAttribute('inert')).toBe(false);
    expect(drawerEl.getAttribute('aria-hidden')).toBeNull();
    expect(drawerEl.getAttribute('aria-modal')).toBe('true');

    // Selected pre-checkout modal skips document Escape handler cleanly
    facade.selectedCheckoutProduct.set({
      productId: 'CHARGE_TICKET_100',
      mode: 'payment',
      currency: 'JPY',
      unitAmountMinor: 500,
      formattedPrice: '¥500',
      grantedTurns: 100,
      validityDays: 180,
      taxInclusive: true,
      promotionCodesAllowed: true,
      available: true,
      eligible: true,
    });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(facade.isSidebarOpen()).toBe(true);
    facade.selectedCheckoutProduct.set(null);

    const hiddenProbeBtn = document.createElement('button');
    hiddenProbeBtn.hidden = true;
    drawerEl.appendChild(hiddenProbeBtn);
    const invisibleProbeBtn = document.createElement('button');
    invisibleProbeBtn.style.display = 'none';
    drawerEl.appendChild(invisibleProbeBtn);

    const drawerButtons = (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>(
      '#lounge-sidebar-drawer button:not([hidden])',
    );
    const firstBtn = drawerButtons[0];
    const lastVisibleBtn = Array.from(drawerButtons).filter(
      (b) => b.style.display !== 'none',
    ).pop();
    if (!lastVisibleBtn) {
      throw new Error('Expected visible drawer button');
    }
    lastVisibleBtn.focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(document.activeElement).toBe(firstBtn);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
    expect(document.activeElement).toBe(lastVisibleBtn);
    hiddenProbeBtn.remove();
    invisibleProbeBtn.remove();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.isSidebarOpen()).toBe(false);
    expect(shellEl.classList.contains('is-drawer-open')).toBe(false);
    expect(canvasEl.hasAttribute('inert')).toBe(false);
    expect(backdropEl.classList.contains('is-open')).toBe(false);
    expect(drawerEl.classList.contains('is-open')).toBe(false);
    expect(drawerEl.hasAttribute('inert')).toBe(true);
    expect(drawerEl.getAttribute('aria-hidden')).toBe('true');
    expect(drawerEl.getAttribute('aria-modal')).toBeNull();

    // Guard & error paths for native <dialog> delete modal cancellation, sign-up, onboarding & logout
    await facade.confirmDeleteAccount(); // no-op when modal is closed
    facade.openDeleteAccountModal();
    await fixture.whenStable();
    fixture.detectChanges();
    const deleteDialogEl = query<HTMLDialogElement>('#delete-account-modal');
    expect(deleteDialogEl.tagName).toBe('DIALOG');
    deleteDialogEl.dispatchEvent(new Event('cancel', { cancelable: true }));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.deleteAccountStep()).toBe(0);

    facade.openDeleteAccountModal();
    facade.proceedToDeleteAccountStep2();
    facade.setDeleteConfirmIrreversible(true);
    facade.setDeleteConfirmNoRefund(true);
    fakeBff.shouldFailDelete = true;
    await facade.confirmDeleteAccount();
    expect(facade.errorMessage()).toBe(facade.t('errorGeneric'));
    facade.closeDeleteAccountModal();
    facade.dismissError();
    fakeBff.shouldFailDelete = false;

    fakeBff.shouldFailPreferences = true;
    await facade.completeOnboarding();
    expect(facade.errorMessage()).toBe(facade.t('errorGeneric'));
    fakeBff.shouldFailPreferences = false;

    fakeBff.shouldFailLogout = true;
    await facade.logout();
    expect(facade.errorMessage()).toBe(facade.t('errorGeneric'));
    expect(facade.activeView()).toBe('AUTH');
    fakeBff.shouldFailLogout = false;

    fakeBff.shouldFailSignUp = true;
    facade.disclaimerScrolledToBottom.set(true);
    facade.disclaimerChecked.set(true);
    facade.nonEeaEligibilityChecked.set(true);
    await facade.submitSignUpWithX();
    expect(facade.errorMessage()).toBe(facade.t('errorGeneric'));
    fakeBff.shouldFailSignUp = false;

    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();

    // Formatting, emotion avatar fallback & empty state verification (Chat & Gallery)
    const chatView = fixture.debugElement.query(
      By.directive(ChatViewComponent),
    ).componentInstance as ChatViewComponent;
    expect(chatView.formatResetTimestamp(undefined)).toBe('');
    expect(chatView.formatResetTimestamp('not-a-date')).toBe('');
    expect(chatView.formatResetTimestamp('2026-11-25T15:30:00.000Z').length).toBeGreaterThan(0);
    expect(chatView.formatMessageTime('not-a-date')).toBe('');
    expect(chatView.getEmotionAvatarPath(undefined)).toBe(facade.personaBranding().chatIconPath);

    fakeBff.messages = [];
    fakeBff.galleryItems = [];
    await facade.logout();
    await fixture.whenStable();
    fixture.detectChanges();

    // Entrance auth tab keyboard roving navigation (0 = #tab-login, 1 = #tab-signup)
    const loginTab = query<HTMLButtonElement>('#tab-login');
    const signUpTab = query<HTMLButtonElement>('#tab-signup');
    loginTab.focus();
    loginTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(document.activeElement).toBe(signUpTab);
    signUpTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(document.activeElement).toBe(loginTab);
    loginTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(document.activeElement).toBe(signUpTab);
    signUpTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(document.activeElement).toBe(loginTab);
    loginTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    expect(document.activeElement).toBe(loginTab);

    // Log back in with empty messages & empty gallery to verify real empty-state DOM elements
    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(query<HTMLElement>('#chat-empty-state')).toBeTruthy();

    facade.navigateTo('GALLERY');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(query<HTMLElement>('#gallery-empty-state')).toBeTruthy();

    // Native <dialog> lightbox cancel/close & delete modal backdrop/subscription navigation
    component.openImagePreview('assets/avatars/persona_happy.png');
    await fixture.whenStable();
    fixture.detectChanges();
    const lightboxEl = query<HTMLDialogElement>('#gallery-lightbox-modal');
    expect(lightboxEl.open).toBe(true);
    lightboxEl.dispatchEvent(new Event('cancel', { cancelable: true }));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(component.selectedImageUrl()).toBeNull();

    component.openImagePreview('assets/avatars/persona_happy.png');
    await fixture.whenStable();
    fixture.detectChanges();
    query<HTMLDialogElement>('#gallery-lightbox-modal').dispatchEvent(
      new MouseEvent('click', { bubbles: true }),
    );
    await fixture.whenStable();
    fixture.detectChanges();
    expect(component.selectedImageUrl()).toBeNull();

    component.openImagePreview('assets/avatars/persona_happy.png');
    await fixture.whenStable();
    fixture.detectChanges();
    query<HTMLDialogElement>('#gallery-lightbox-modal').dispatchEvent(new Event('close'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(component.selectedImageUrl()).toBeNull();

    facade.openDeleteAccountModal();
    await fixture.whenStable();
    fixture.detectChanges();
    query<HTMLDialogElement>('#delete-account-modal').dispatchEvent(new Event('close'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.deleteAccountStep()).toBe(0);

    facade.openDeleteAccountModal();
    await fixture.whenStable();
    fixture.detectChanges();
    const deleteModal = fixture.debugElement.query(
      By.directive(DeleteAccountModalComponent),
    ).componentInstance as DeleteAccountModalComponent;
    deleteModal.onDeleteIrreversibleChange(new Event('change'));
    deleteModal.onDeleteNoRefundChange(new Event('change'));
    deleteModal.openSubscriptionFromDeleteModal();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.deleteAccountStep()).toBe(0);
    expect(facade.activeView()).toBe('BILLING');
    expect(facade.billingTab()).toBe('SUBSCRIPTION');

    // Opening lightbox then signing out automatically dismisses lightbox overlay
    component.openImagePreview('assets/avatars/persona_happy.png');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(query<HTMLDialogElement>('#gallery-lightbox-modal').open).toBe(true);

    await facade.logout();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(component.selectedImageUrl()).toBeNull();
    expect(fixture.nativeElement.querySelector('#gallery-lightbox-modal')).toBeNull();
    expect(facade.authMode()).toBe('LOGIN');
    expect(facade.errorMessage()).toBeNull();

    // Direct HttpLoungeConfigAdapter fail-fast verification on /config without fallback fixtures
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const httpTesting = TestBed.inject(HttpTestingController);
    const configAdapter = TestBed.inject(HttpLoungeConfigAdapter);

    const cfg1Promise = configAdapter.getRuntimeConfig();
    httpTesting.expectOne('/api/v1/lounge/config').flush({
      appVersion: 'v9.9.9',
      disclaimerVersion: 2,
      persona: SYNTHETIC_BRANDING,
    });
    expect((await cfg1Promise).appVersion).toBe('v9.9.9');

    const cfg2Promise = configAdapter.getRuntimeConfig();
    httpTesting
      .expectOne('/api/v1/lounge/config')
      .flush({ error: 'Down' }, { status: 500, statusText: 'Server Error' });
    await expect(cfg2Promise).rejects.toThrow('Down');

    const cfg3Promise = configAdapter.getRuntimeConfig();
    httpTesting
      .expectOne('/api/v1/lounge/config')
      .flush({ appVersion: 'v1.0.0', disclaimerVersion: '2026', persona: 'invalid' });
    await expect(cfg3Promise).rejects.toThrow(/Invalid runtime configuration/i);

    httpTesting.verify();
  });

  it('auto-detects initial browser language and timezone across 8 locales with fallback to en/UTC', () => {
    expect(detectInitialLoungeLanguage({ languages: ['   ', 'ja-JP', 'en-US'], language: 'en' })).toBe('ja');
    expect(detectInitialLoungeLanguage({ languages: ['zh-TW'], language: 'zh-TW' })).toBe('zh-HK');
    expect(detectInitialLoungeLanguage({ languages: ['zh-Hant'] })).toBe('zh-HK');
    expect(detectInitialLoungeLanguage({ languages: ['de-DE'] })).toBe('de');
    expect(detectInitialLoungeLanguage({ languages: ['es-MX'] })).toBe('es');
    expect(detectInitialLoungeLanguage({ languages: ['pt-BR'] })).toBe('pt');
    expect(detectInitialLoungeLanguage({ languages: ['vi-VN'] })).toBe('vi');
    expect(detectInitialLoungeLanguage({ languages: ['th-TH'] })).toBe('th');
    expect(detectInitialLoungeLanguage({ languages: ['fr-FR'] })).toBe('en');
    expect(detectInitialLoungeLanguage({ languages: [], language: '' })).toBe('en');

    expect(normalizeLoungeTimezoneId('Etc/GMT-9')).toBe('Asia/Tokyo');
    expect(normalizeLoungeTimezoneId('Etc/UTC')).toBe('UTC');
    expect(normalizeLoungeTimezoneId('Etc/GMT+12')).toBe('Etc/GMT+12');
    expect(normalizeLoungeTimezoneId('Europe/Berlin')).toBe('Europe/Berlin');
    expect(normalizeLoungeTimezoneId('   ')).toBe('');
    expect(buildLoungeTimezoneOptions('Etc/GMT-9')).toEqual(LOUNGE_TIMEZONE_OPTIONS);

    const dateTimeFormatSpy = jest.spyOn(Intl, 'DateTimeFormat').mockImplementation((...args) => {
      const options = args[1];
      if (options?.timeZone === 'Invalid/Mock_Zone') {
        throw new Error('Invalid timezone');
      }
      return {
        resolvedOptions: () => ({ timeZone: 'Asia/Tokyo' }),
        format: () => '2026',
      } as unknown as Intl.DateTimeFormat;
    });
    try {
      expect(detectInitialLoungeTimezone()).toBe('Asia/Tokyo');

      dateTimeFormatSpy.mockImplementationOnce(() => ({
        resolvedOptions: () => ({ timeZone: 'Etc/GMT-9' }),
        format: () => '2026',
      }) as unknown as Intl.DateTimeFormat);
      dateTimeFormatSpy.mockImplementationOnce(() => ({
        resolvedOptions: () => ({ timeZone: 'Etc/GMT-9' }),
        format: () => '2026',
      }) as unknown as Intl.DateTimeFormat);
      expect(detectInitialLoungeTimezone()).toBe('Asia/Tokyo');

      dateTimeFormatSpy.mockImplementationOnce(() => {
        throw new Error('Intl unavailable');
      });
      expect(detectInitialLoungeTimezone()).toBe('UTC');
    } finally {
      dateTimeFormatSpy.mockRestore();
    }
  });

  it('renders non-dismissible 3-choice Re-Consent popup over preserved Chat and enforces mid-session gate', async () => {
    // 0. Session check error degrades cleanly to AUTH screen without throwing
    fakeBff.shouldFailGetCurrentSession = true;
    await facade.initializeLounge();
    expect(facade.isBootstrapping()).toBe(false);
    expect(facade.activeView()).toBe('AUTH');
    expect(facade.isReconsentRequired()).toBe(false);
    fakeBff.shouldFailGetCurrentSession = false;

    // 1. Outdated consent version (< 1) mounts preserved CHAT behind non-dismissible #reconsent-modal
    const outdatedUser = createSyntheticUser('ja', 'Asia/Tokyo', true, 0);
    fakeBff.user = outdatedUser;
    fakeBff.currentSessionUser = outdatedUser;
    await facade.initializeLounge();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.isBootstrapping()).toBe(false);
    expect(facade.activeView()).toBe('CHAT');
    expect(facade.isReconsentRequired()).toBe(true);
    expect(query<HTMLElement>('#chat-message-stream').textContent).toContain('おっ、来たじゃん！');

    const modal = query<HTMLElement>('#reconsent-modal');
    expect(modal.textContent).toContain('v1');
    expect(modal.textContent).toContain('同意してチャットに戻る');
    expect(modal.querySelector('.reconsent-summary-card')).toBeNull();
    expect(modal.querySelector('.reconsent-preserved-callout')).toBeNull();
    expect(modal.querySelector('.reconsent-footer')).toBeNull();

    // Native <dialog> cancel event MUST NOT close #reconsent-modal
    expect(modal.tagName).toBe('DIALOG');
    const cancelEv = new Event('cancel', { cancelable: true });
    modal.dispatchEvent(cancelEv);
    expect(cancelEv.defaultPrevented).toBe(true);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.isReconsentRequired()).toBe(true);

    // Exercise resize zero-overflow auto-unlock and non-element event guards on ReconsentModalComponent
    const reconsentComp = fixture.debugElement.query(
      By.directive(ReconsentModalComponent),
    ).componentInstance as ReconsentModalComponent;
    reconsentComp.onDisclaimerScroll(new Event('scroll'));
    reconsentComp.onConsentChange(new Event('change'));
    reconsentComp.onNonEeaChange(new Event('change'));
    const box = query<HTMLElement>('#reconsent-scroll-box');
    Object.defineProperty(box, 'clientHeight', { value: 200, configurable: true });
    Object.defineProperty(box, 'scrollHeight', { value: 200, configurable: true });
    reconsentComp.onWindowResize();
    expect(facade.disclaimerScrolledToBottom()).toBe(true);
    facade.disclaimerScrolledToBottom.set(false);
    facade.disclaimerScrollProgress.set(0);

    expect(query<HTMLElement>('.lounge-shell').hasAttribute('inert')).toBe(true);

    const submitReconsentBtn = query<HTMLButtonElement>('#btn-submit-reconsent');
    expect(submitReconsentBtn.disabled).toBe(true);

    // Attempt premature submit fails safely
    await facade.submitDisclaimerReconsent();
    expect(facade.errorMessage()).toBe(LOUNGE_COPY_JA.scrollRequiredError);

    // Scroll to bottom, tick both consent & Phase 1 non-EEA checkboxes, surface BFF error cleanly, then unlock Chat
    Object.defineProperty(box, 'scrollTop', { value: 420, configurable: true });
    Object.defineProperty(box, 'clientHeight', { value: 140, configurable: true });
    Object.defineProperty(box, 'scrollHeight', { value: 560, configurable: true });
    box.dispatchEvent(new Event('scroll'));
    await fixture.whenStable();
    fixture.detectChanges();

    const checkbox = query<HTMLInputElement>('#checkbox-reconsent');
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change'));
    const reconsentNonEea = query<HTMLInputElement>('#checkbox-reconsent-non-eea');
    reconsentNonEea.checked = true;
    reconsentNonEea.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(submitReconsentBtn.disabled).toBe(false);

    fakeBff.shouldFailReconsent = true;
    submitReconsentBtn.click();
    await flushMicrotasks();
    expect(facade.errorMessage()).toBe(facade.t('errorGeneric'));
    expect(facade.isReconsentRequired()).toBe(true);
    fakeBff.shouldFailReconsent = false;

    submitReconsentBtn.click();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.activeView()).toBe('CHAT');
    expect(facade.isReconsentRequired()).toBe(false);
    expect(fixture.nativeElement.querySelector('#reconsent-modal')).toBeNull();

    // 2. Choice 2 (Logout) exits cleanly to AUTH
    const outdatedAgain = createSyntheticUser('ja', 'Asia/Tokyo', true, 0);
    fakeBff.user = outdatedAgain;
    fakeBff.currentSessionUser = outdatedAgain;
    await facade.initializeLounge();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.isReconsentRequired()).toBe(true);
    query<HTMLButtonElement>('#btn-reconsent-logout').click();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.activeView()).toBe('AUTH');
    expect(facade.isReconsentRequired()).toBe(false);

    // 3. Choice 3 (Decline & Delete Account) opens Step 1/Step 2 deletion modal over #reconsent-modal
    fakeBff.user = outdatedAgain;
    fakeBff.currentSessionUser = outdatedAgain;
    await facade.initializeLounge();
    await fixture.whenStable();
    fixture.detectChanges();

    const reconsentDeleteBtn = query<HTMLButtonElement>('#btn-reconsent-delete');
    reconsentDeleteBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.deleteAccountStep()).toBe(1);
    expect(query<HTMLElement>('#delete-account-modal')).toBeTruthy();

    // Canceling deletion keeps #reconsent-modal active and restores focus cleanly to #btn-reconsent-delete
    query<HTMLButtonElement>('#btn-delete-cancel').click();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.deleteAccountStep()).toBe(0);
    expect(facade.isReconsentRequired()).toBe(true);
    expect(document.activeElement).toBe(reconsentDeleteBtn);

    // Confirming Step 2 executes DELETE /account and resets cleanly to SIGNUP
    reconsentDeleteBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();
    query<HTMLButtonElement>('#btn-delete-step1-next').click();
    await fixture.whenStable();
    fixture.detectChanges();
    const checkIrrev = query<HTMLInputElement>('#checkbox-delete-irreversible');
    checkIrrev.checked = true;
    checkIrrev.dispatchEvent(new Event('change'));
    const checkNoRef = query<HTMLInputElement>('#checkbox-delete-no-refund');
    checkNoRef.checked = true;
    checkNoRef.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();
    query<HTMLButtonElement>('#btn-confirm-delete-account').click();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.activeView()).toBe('AUTH');
    expect(facade.authMode()).toBe('SIGNUP');
    expect(facade.isReconsentRequired()).toBe(false);

    // 4. Mid-session loophole closure: server 403 DISCLAIMER_RECONSENT_REQUIRED on POST /session/messages
    // pops #reconsent-modal (v1 -> v2) while preserving the user's unsent composer draft!
    const activeV1User = createSyntheticUser('ja', 'Asia/Tokyo', true, 1);
    fakeBff.user = activeV1User;
    fakeBff.currentSessionUser = activeV1User;
    fakeBff.simulatedMidSessionRequiredVersion = undefined;
    await facade.initializeLounge();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.activeView()).toBe('CHAT');
    expect(facade.isReconsentRequired()).toBe(false);

    facade.composerDraft.set('送信前に規約が上がったケース');
    fakeBff.simulatedMidSessionRequiredVersion = 2;
    await facade.sendMessage(facade.composerDraft());
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.isReconsentRequired()).toBe(true);
    expect(facade.disclaimerVersion()).toBe(2);
    expect(facade.errorMessage()).toBeNull();
    expect(facade.composerDraft()).toBe('送信前に規約が上がったケース');
    expect(query<HTMLElement>('#reconsent-modal').textContent).toContain('v1 → v2');
    fakeBff.simulatedMidSessionRequiredVersion = undefined;

    // Agree to v2 inside #reconsent-modal and immediately resend preserved composerDraft cleanly!
    const midBox = query<HTMLElement>('#reconsent-scroll-box');
    Object.defineProperty(midBox, 'scrollTop', { value: 420, configurable: true });
    Object.defineProperty(midBox, 'clientHeight', { value: 140, configurable: true });
    Object.defineProperty(midBox, 'scrollHeight', { value: 560, configurable: true });
    midBox.dispatchEvent(new Event('scroll'));
    await fixture.whenStable();
    fixture.detectChanges();
    const midCheck = query<HTMLInputElement>('#checkbox-reconsent');
    midCheck.checked = true;
    midCheck.dispatchEvent(new Event('change'));
    const midNonEea = query<HTMLInputElement>('#checkbox-reconsent-non-eea');
    midNonEea.checked = true;
    midNonEea.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();
    query<HTMLButtonElement>('#btn-submit-reconsent').click();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.isReconsentRequired()).toBe(false);
    expect(facade.composerDraft()).toBe('送信前に規約が上がったケース');
    await facade.sendMessage(facade.composerDraft());
    expect(facade.composerDraft()).toBe('');

    // 5. Unfinished onboarding resumes straight into ONBOARDING
    const unfinishedUser = createSyntheticUser('en', 'UTC', false, 2);
    fakeBff.user = unfinishedUser;
    fakeBff.currentSessionUser = unfinishedUser;
    facade.disclaimerVersion.set(2);
    await facade.initializeLounge();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.activeView()).toBe('ONBOARDING');
    expect(facade.isReconsentRequired()).toBe(false);
    expect(facade.lang()).toBe('en');
  });

  it('supports Gallery multi-page navigation, preserves unlocked count across pages, and refreshes on out-of-page unlock', async () => {
    fakeBff.galleryItems = Array.from({ length: 18 }, (_, idx) => {
      const seq = String(idx + 1).padStart(2, '0');
      const assetId = `bot_img_${seq}`;
      const unlocked = idx < 5;
      return {
        id: `uid_test_001_${assetId}`,
        uid: 'uid_test_001',
        assetId,
        imageUrl: unlocked ? 'assets/gallery_morning.webp' : '',
        unlocked,
        ...(unlocked
          ? { unlockedAt: '2026-11-22T12:00:00.000Z', sourceSessionId: 'uid_test_001' }
          : {}),
      };
    });

    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();

    facade.navigateTo('GALLERY');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.galleryCurrentPage()).toBe(1);
    expect(facade.galleryTotalPages()).toBe(2);
    expect(facade.galleryItems().length).toBe(12);
    expect(component.unlockedGalleryCount()).toBe(5);
    expect(component.totalGalleryCount()).toBe(18);
    expect(fixture.nativeElement.querySelectorAll('.gallery-tile.unlocked').length).toBe(5);
    expect(fixture.nativeElement.querySelectorAll('.gallery-tile.locked').length).toBe(7);

    const paginationEl = query<HTMLElement>('#gallery-pagination');
    const page2Btn = Array.from(paginationEl.querySelectorAll('button')).find(
      (btn) => btn.textContent?.trim() === '2',
    );
    if (!page2Btn) {
      throw new Error('Expected page 2 button');
    }
    page2Btn.click();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.galleryCurrentPage()).toBe(2);
    expect(facade.galleryItems().length).toBe(6);
    expect(fixture.nativeElement.querySelectorAll('.gallery-tile.unlocked').length).toBe(0);
    const page2LockedTiles = fixture.nativeElement.querySelectorAll('.gallery-tile.locked');
    expect(page2LockedTiles.length).toBe(6);
    expect(query<HTMLElement>('.gallery-grid').children.length).toBe(6);
    expect(page2LockedTiles[0].getAttribute('role')).toBe('img');
    expect(page2LockedTiles[0].getAttribute('aria-label')).toBe(facade.t('galleryLockedAria'));
    expect(page2LockedTiles[0].textContent).toContain(facade.t('galleryLockedLabel'));
    expect(page2LockedTiles[0].textContent).toContain(facade.t('galleryLockedHint'));
    expect(component.unlockedGalleryCount()).toBe(5);

    // Out-of-page already-unlocked encounter while viewing Page 2 must NOT inflate count
    // and refreshes Page 1 cleanly upon returning to GALLERY
    await facade.sendMessage('Page 2滞在中の既存アンロック確認');
    expect(component.unlockedGalleryCount()).toBe(5);
    facade.navigateTo('GALLERY');
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.galleryCurrentPage()).toBe(1);
    expect(component.unlockedGalleryCount()).toBe(5);

    // Gallery fetch failure sets explicit errorMessage and resets loading flag
    fakeBff.shouldFailListGallery = true;
    await facade.loadGalleryPage(2);
    expect(facade.errorMessage()).toBe(facade.t('errorGeneric'));
    expect(facade.isLoadingGalleryPage()).toBe(false);
    fakeBff.shouldFailListGallery = false;

    // Catalog total stays separate from unlocked row count (1 unlocked of 50 catalog items)
    await facade.logout();
    fakeBff.galleryItems = [
      {
        id: 'uid_test_001_bot_img_01',
        uid: 'uid_test_001',
        assetId: 'bot_img_01',
        imageUrl: 'assets/gallery_morning.webp',
        unlocked: true,
        unlockedAt: '2026-11-22T12:02:00.000Z',
        sourceSessionId: 'uid_test_001',
      },
    ];
    const listGallerySpy = jest.spyOn(fakeBff, 'listGallery').mockResolvedValueOnce({
      data: fakeBff.galleryItems,
      meta: { currentPage: 1, limit: 12, totalItems: 1, totalPages: 1, nextCursor: null, hasMore: false },
      summary: { unlockedCount: 1, totalCount: 50 },
    });
    await facade.submitLoginWithX();
    expect(facade.galleryTotalItems()).toBe(1);
    expect(component.totalGalleryCount()).toBe(50);
    expect(component.unlockedGalleryCount()).toBe(1);
    listGallerySpy.mockRestore();

    // Unlocking a brand-new item when a session starts with an empty gallery increments counts 0 -> 1
    await facade.logout();
    fakeBff.galleryItems = [];
    await facade.submitLoginWithX();
    expect(component.totalGalleryCount()).toBe(0);
    await facade.sendMessage('空ギャラリーからの初回解放');
    expect(facade.galleryTotalItems()).toBe(1);
    expect(component.totalGalleryCount()).toBe(1);
    expect(component.unlockedGalleryCount()).toBe(1);

    // Live unlock appends newly acquired item after existing unlocked items without locked slots
    await facade.logout();
    fakeBff.galleryItems = [
      {
        id: 'uid_test_001_bot_img_01',
        uid: 'uid_test_001',
        assetId: 'bot_img_01',
        imageUrl: 'assets/gallery_morning.webp',
        unlocked: true,
        unlockedAt: '2026-11-22T12:02:00.000Z',
        sourceSessionId: 'uid_test_001',
      },
    ];
    await facade.submitLoginWithX();
    await facade.sendMessage('既存1件の後ろに獲得順で追加');
    expect(facade.galleryItems().map((item) => item.assetId)).toEqual(['bot_img_01', 'bot_img_02']);
    expect(facade.galleryTotalItems()).toBe(2);
    expect(component.unlockedGalleryCount()).toBe(2);

    // Live unlock while Page 1 holds virtual locked slots replaces the first locked slot in acquisition order
    await facade.logout();
    fakeBff.galleryItems = [
      {
        id: 'uid_test_001_bot_img_01',
        uid: 'uid_test_001',
        assetId: 'bot_img_01',
        imageUrl: 'assets/gallery_morning.webp',
        unlocked: true,
        unlockedAt: '2026-11-22T12:02:00.000Z',
        sourceSessionId: 'uid_test_001',
      },
      {
        id: 'uid_test_001_locked_2',
        uid: 'uid_test_001',
        assetId: 'locked_2',
        imageUrl: '',
        unlocked: false,
      },
      {
        id: 'uid_test_001_locked_3',
        uid: 'uid_test_001',
        assetId: 'locked_3',
        imageUrl: '',
        unlocked: false,
      },
    ];
    await facade.submitLoginWithX();
    expect(facade.galleryItems().length).toBe(3);
    expect(facade.galleryTotalItems()).toBe(3);
    expect(component.unlockedGalleryCount()).toBe(1);
    await facade.sendMessage('未解放枠を1つ解放');
    expect(facade.galleryItems().map((item) => item.assetId)).toEqual([
      'bot_img_01',
      'bot_img_02',
      'locked_3',
    ]);
    expect(facade.galleryItems().filter((item) => item.unlocked).length).toBe(2);
    expect(facade.galleryItems().filter((item) => !item.unlocked).length).toBe(1);
    expect(facade.galleryTotalItems()).toBe(3);
    expect(component.unlockedGalleryCount()).toBe(2);
  });

  it('lazy-loads older Chat turns upward without a sort toggle, anchors scroll position, and toggles Jump-to-latest', async () => {
    fakeBff.messages = Array.from({ length: 26 }, (_, idx) => {
      const seq = String(idx + 1).padStart(3, '0');
      return {
        id: `msg_${seq}`,
        sessionId: 'uid_test_001',
        uid: 'uid_test_001',
        role: idx % 2 === 0 ? 'ASSISTANT' : 'USER',
        content: `Conversation message ${seq}`,
        emotion: idx % 2 === 0 ? 'HAPPY' : 'NEUTRAL',
        createdAt: new Date(Date.parse('2026-11-21T10:00:00.000Z') + idx * 60_000).toISOString(),
      };
    });

    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.messages().length).toBe(20);
    expect(facade.messages()[0].id).toBe('msg_007');
    expect(facade.messages()[19].id).toBe('msg_026');
    expect(facade.hasMoreMessages()).toBe(true);
    expect(facade.oldestMessageCursor()).toBe('msg_007');
    expect(facade.messagesTotalItems()).toBe(26);
    expect(query<HTMLButtonElement>('#btn-load-older-messages')).toBeTruthy();

    // Verify no oldest-first / newest-first sort toggle exists anywhere in Chat DOM
    const chatPanelText = query<HTMLElement>('.chat-panel').textContent ?? '';
    expect(chatPanelText).not.toMatch(/古い順|新しい順|Sort order/i);

    const streamEl = query<HTMLElement>('#chat-message-stream');
    let currentScrollTop = 500;
    const getScrollHeight = () => (facade.messages().length >= 26 ? 1480 : 1000);
    Object.defineProperty(streamEl, 'scrollHeight', {
      get: getScrollHeight,
      configurable: true,
    });
    Object.defineProperty(streamEl, 'clientHeight', {
      value: 400,
      configurable: true,
    });
    Object.defineProperty(streamEl, 'scrollTop', {
      get: () => currentScrollTop,
      set: (val: number) => {
        currentScrollTop = val;
      },
      configurable: true,
    });

    // Scrolled far from bottom (> 80px) reveals Jump-to-latest pill & guards onInlineImageLoad()
    const chatView = fixture.debugElement.query(
      By.directive(ChatViewComponent),
    ).componentInstance as ChatViewComponent;
    streamEl.dispatchEvent(new Event('scroll'));
    fixture.detectChanges();
    expect(chatView.showJumpToLatest()).toBe(true);
    expect(query<HTMLButtonElement>('#btn-jump-to-latest')).toBeTruthy();
    chatView.onInlineImageLoad();
    expect(currentScrollTop).toBe(500);

    // Trigger upward boundary at scrollTop <= 40 -> prepends msg_001..006 & anchors scrollTop by delta (+480)
    currentScrollTop = 10;
    streamEl.dispatchEvent(new Event('scroll'));
    await flushMicrotasks();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.messages().length).toBe(26);
    expect(facade.messages()[0].id).toBe('msg_001');
    expect(facade.hasMoreMessages()).toBe(false);
    expect(facade.oldestMessageCursor()).toBeNull();
    expect(currentScrollTop).toBe(490);
    expect(query<HTMLElement>('#chat-history-beginning')).toBeTruthy();

    // Scrolling again once exhausted or without cursor returns false safely
    expect(await facade.loadOlderMessages()).toBe(false);
    facade.hasMoreMessages.set(true);
    facade.oldestMessageCursor.set(null);
    expect(await facade.loadOlderMessages()).toBe(false);

    // Jump-to-latest pill returns scroll position to bottom & hides pill; positive onInlineImageLoad anchors bottom
    query<HTMLButtonElement>('#btn-jump-to-latest').click();
    fixture.detectChanges();
    expect(currentScrollTop).toBe(getScrollHeight());
    expect(chatView.showJumpToLatest()).toBe(false);
    currentScrollTop = 120;
    chatView.onInlineImageLoad();
    expect(currentScrollTop).toBe(getScrollHeight());

    // Upward fetch error populates errorMessage cleanly
    fakeBff.shouldFailListMessages = true;
    facade.hasMoreMessages.set(true);
    facade.oldestMessageCursor.set('msg_007');
    expect(await facade.loadOlderMessages()).toBe(false);
    expect(facade.errorMessage()).toBe(facade.t('errorGeneric'));
    expect(facade.isLoadingOlderMessages()).toBe(false);

    // Logout resets all pagination state cleanly
    await facade.logout();
    expect(facade.hasMoreMessages()).toBe(false);
    expect(facade.oldestMessageCursor()).toBeNull();
    expect(facade.messagesTotalItems()).toBe(0);
    expect(facade.galleryCurrentPage()).toBe(1);
    expect(facade.galleryTotalPages()).toBe(1);
    expect(facade.galleryTotalItems()).toBe(0);
    expect(facade.galleryUnlockedCount()).toBe(0);
  });

  it('hides history-beginning banner for single-page histories, shows optimistic bubble + thinking indicator, and rolls back failed sends', async () => {
    // Boundary check 1: 2 messages -> neither #chat-history-beginning nor #chat-empty-state is shown
    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.messages().length).toBe(2);
    expect(facade.hasMoreMessages()).toBe(false);
    expect(fixture.nativeElement.querySelector('#chat-history-beginning')).toBeNull();
    expect(fixture.nativeElement.querySelector('#chat-empty-state')).toBeNull();

    // Boundary check 2: exact single-page limit (20 messages, hasMore = false) still hides #chat-history-beginning
    facade.messages.set(
      Array.from({ length: 20 }, (_, idx) => ({
        id: `msg_boundary_${idx + 1}`,
        sessionId: 'uid_test_001',
        uid: 'uid_test_001',
        role: idx % 2 === 0 ? ('ASSISTANT' as const) : ('USER' as const),
        content: `Message ${idx + 1}`,
        emotion: 'NEUTRAL' as const,
        createdAt: new Date(Date.parse('2026-11-22T10:00:00.000Z') + idx * 60_000).toISOString(),
      })),
    );
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#chat-history-beginning')).toBeNull();

    // Reset to 2 messages for deferred optimistic send verification
    await facade.logout();
    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();

    let resolveSend!: (value: LoungeSendMessageResponseDto) => void;
    const deferredPromise = new Promise<LoungeSendMessageResponseDto>((resolve) => {
      resolveSend = resolve;
    });
    const sendSpy = jest.spyOn(fakeBff, 'sendMessage').mockReturnValueOnce(deferredPromise);

    facade.composerDraft.set('今夜も楽しみにしてるよ');
    const pendingSend = facade.sendMessage(facade.composerDraft());
    await fixture.whenStable();
    fixture.detectChanges();

    // Immediately clears composer, renders optimistic user bubble, and shows animated thinking indicator
    expect(facade.composerDraft()).toBe('');
    expect(facade.isSendingMessage()).toBe(true);
    expect(facade.messages().length).toBe(3);
    expect(query<HTMLElement>('#chat-message-stream').textContent).toContain('今夜も楽しみにしてるよ');
    const thinkingEl = query<HTMLElement>('#chat-thinking-indicator');
    expect(thinkingEl).toBeTruthy();
    expect(thinkingEl.querySelectorAll('.typing-dots span').length).toBe(3);

    // Resolve authoritative response -> replaces optimistic message cleanly without duplication
    const serverReply: LoungeSendMessageResponseDto = {
      session: {
        ...fakeBff.session,
        messageCount: 4,
      },
      userMessage: {
        id: 'msg_server_u_1',
        sessionId: fakeBff.session.id,
        uid: fakeBff.user.uid,
        role: 'USER',
        content: '今夜も楽しみにしてるよ',
        emotion: 'NEUTRAL',
        createdAt: '2026-11-22T12:15:00.000Z',
      },
      assistantMessage: {
        id: 'msg_server_a_1',
        sessionId: fakeBff.session.id,
        uid: fakeBff.user.uid,
        role: 'ASSISTANT',
        content: 'おっ、待ってたわよ！',
        emotion: 'HAPPY',
        createdAt: '2026-11-22T12:15:02.000Z',
      },
      remainingChatTurns: 4,
    };
    resolveSend(serverReply);
    await pendingSend;
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.isSendingMessage()).toBe(false);
    expect(fixture.nativeElement.querySelector('#chat-thinking-indicator')).toBeNull();
    expect(facade.messages().length).toBe(4);
    expect(facade.messages().some((m) => m.id.startsWith('optimistic_user_'))).toBe(false);
    expect(facade.messages()[2].id).toBe('msg_server_u_1');
    expect(facade.messages()[3].id).toBe('msg_server_a_1');
    sendSpy.mockRestore();

    // Failed send rolls back optimistic bubble, restores original text to composer, and sets error banner
    let rejectSend!: (reason: unknown) => void;
    const failedPromise = new Promise<LoungeSendMessageResponseDto>((_resolve, reject) => {
      rejectSend = reject;
    });
    const failSpy = jest.spyOn(fakeBff, 'sendMessage').mockReturnValueOnce(failedPromise);

    facade.composerDraft.set('送信失敗時に戻すべきテキスト');
    const pendingFail = facade.sendMessage(facade.composerDraft());
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.messages().length).toBe(5);
    expect(facade.composerDraft()).toBe('');

    rejectSend(new Error('Network timeout'));
    await pendingFail;
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.isSendingMessage()).toBe(false);
    expect(facade.messages().length).toBe(4);
    expect(facade.messages().some((m) => m.id.startsWith('optimistic_user_'))).toBe(false);
    expect(facade.composerDraft()).toBe('送信失敗時に戻すべきテキスト');
    expect(facade.errorMessage()).toBe(facade.t('errorGeneric'));
    expect(fixture.nativeElement.querySelector('#chat-thinking-indicator')).toBeNull();
    failSpy.mockRestore();
  });

  it('synchronously clears #chat-composer-input on submit, ignores stale in-flight IME input events, and restores on failure', async () => {
    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();

    const textarea = query<HTMLTextAreaElement>('#chat-composer-input');
    const form = query<HTMLFormElement>('form.composer-bar');

    let resolveSend!: (value: LoungeSendMessageResponseDto) => void;
    const deferredSend = new Promise<LoungeSendMessageResponseDto>((resolve) => {
      resolveSend = resolve;
    });
    const sendSpy = jest.spyOn(fakeBff, 'sendMessage').mockReturnValueOnce(deferredSend);

    textarea.value = 'レベッカの誕生日は？';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(facade.composerDraft()).toBe('レベッカの誕生日は？');

    form.dispatchEvent(new Event('submit'));
    // Must clear DOM textarea immediately before Angular change detection or iOS blur/IME commit fires
    expect(textarea.value).toBe('');
    expect(facade.composerDraft()).toBe('');
    expect(facade.isSendingMessage()).toBe(true);

    // Simulate a late WebKit/Safari compositionend or blur input event carrying stale text mid-flight
    textarea.value = 'レベッカの誕生日は？';
    textarea.dispatchEvent(new Event('input'));
    expect(facade.composerDraft()).toBe('');
    expect(textarea.value).toBe('');

    resolveSend({
      session: { ...fakeBff.session, messageCount: 4 },
      userMessage: {
        id: 'msg_ime_u_1',
        sessionId: fakeBff.session.id,
        uid: fakeBff.user.uid,
        role: 'USER',
        content: 'レベッカの誕生日は？',
        emotion: 'NEUTRAL',
        createdAt: '2026-12-06T14:49:00.000Z',
      },
      assistantMessage: {
        id: 'msg_ime_a_1',
        sessionId: fakeBff.session.id,
        uid: fakeBff.user.uid,
        role: 'ASSISTANT',
        content: '4月24日よ。',
        emotion: 'HAPPY',
        createdAt: '2026-12-06T14:49:02.000Z',
      },
      remainingChatTurns: 4,
    });
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.composerDraft()).toBe('');
    expect(textarea.value).toBe('');
    expect(query<HTMLButtonElement>('#btn-send-message').disabled).toBe(true);
    sendSpy.mockRestore();

    // Verify failure rollback restores both signal and textarea DOM value
    let rejectFail!: (reason: unknown) => void;
    const failedSend = new Promise<LoungeSendMessageResponseDto>((_resolve, reject) => {
      rejectFail = reject;
    });
    const failSpy = jest.spyOn(fakeBff, 'sendMessage').mockReturnValueOnce(failedSend);

    textarea.value = '送信失敗時の復元確認';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    form.dispatchEvent(new Event('submit'));
    expect(textarea.value).toBe('');

    rejectFail(new Error('Network error'));
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.composerDraft()).toBe('送信失敗時の復元確認');
    expect(textarea.value).toBe('送信失敗時の復元確認');
    failSpy.mockRestore();
  });

  it('allows dismissing #chat-low-quota-nudge with #btn-dismiss-low-quota-nudge and persists dismissal across view switches', async () => {
    await facade.submitLoginWithX();
    facade.accountSummary.update((prev) =>
      prev
        ? {
            ...prev,
            subscription: { ...prev.subscription, remainingChatTurns: 2, dailyRemainingTurns: 2 },
          }
        : prev,
    );
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('#chat-low-quota-nudge')).toBeTruthy();
    const dismissBtn = query<HTMLButtonElement>('#btn-dismiss-low-quota-nudge');
    expect(dismissBtn.getAttribute('aria-label')).toBe(facade.t('dismissLowQuotaNudgeAria'));

    dismissBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#chat-low-quota-nudge')).toBeNull();

    // Navigating across views keeps both the nudge dismissed and .topbar-title fixed at brandName
    for (const view of ['GALLERY', 'BILLING', 'OPTIONS', 'CHAT'] as const) {
      facade.navigateTo(view);
      await fixture.whenStable();
      fixture.detectChanges();
      expect(query<HTMLElement>('.topbar-title').textContent?.trim()).toBe('Rebecca Private Lounge');
    }
    expect(fixture.nativeElement.querySelector('#chat-low-quota-nudge')).toBeNull();
  });

  it('silently refreshes quota on visibilitychange return and after nextDailyResetAt + jitter timer', async () => {
    await facade.submitLoginWithX();
    await fixture.whenStable();
    fixture.detectChanges();

    jest.useFakeTimers();
    const initialNow = Date.parse('2026-12-06T23:59:50.000Z');
    jest.setSystemTime(initialNow);

    const visibilityDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    const baseSummary = await fakeBff.getAccountSummary();
    const summarySpy = jest.spyOn(fakeBff, 'getAccountSummary');
    try {
      facade.accountSummary.update((prev) =>
        prev
          ? {
              ...prev,
              subscription: {
                ...prev.subscription,
                remainingChatTurns: 0,
                dailyRemainingTurns: 0,
                purchasedRemainingTurns: 0,
                nextDailyResetAt: '2026-12-07T00:00:00.000Z',
              },
            }
          : prev,
      );
      fixture.detectChanges();
      summarySpy.mockClear();

      expect(query<HTMLElement>('#chat-quota-exhausted-banner')).toBeTruthy();
      expect(query<HTMLTextAreaElement>('#chat-composer-input').disabled).toBe(true);

      // 1. Before nextDailyResetAt (+0ms .. 10s + minJitter-1ms), one-shot timer must NOT fire early
      jest.advanceTimersByTime(10_000 + LOUNGE_DAILY_RESET_JITTER_MIN_MS - 1);
      expect(summarySpy).not.toHaveBeenCalled();

      // Prepare rolled-over quota for when timer completes jitter window
      summarySpy.mockResolvedValueOnce({
        ...baseSummary,
        subscription: {
          ...baseSummary.subscription,
          remainingChatTurns: 5,
          dailyTurnQuota: 5,
          dailyRemainingTurns: 5,
          purchasedRemainingTurns: 0,
          nextDailyResetAt: '2026-12-08T00:00:00.000Z',
        },
      });
      jest.advanceTimersByTime(LOUNGE_DAILY_RESET_JITTER_MAX_MS);
      await flushMicrotasks();
      fixture.detectChanges();

      expect(summarySpy).toHaveBeenCalledTimes(1);
      expect(query<HTMLElement>('#topbar-turns-value').textContent?.trim()).toMatch(/^5\s/);
      expect(fixture.nativeElement.querySelector('#chat-quota-exhausted-banner')).toBeNull();
      expect(query<HTMLTextAreaElement>('#chat-composer-input').disabled).toBe(false);

      // 2. Hidden tab visibilitychange does nothing; visible return within cooldown does nothing
      summarySpy.mockClear();
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      expect(summarySpy).not.toHaveBeenCalled();

      // Visible return once nextDailyResetAt has passed triggers silent refresh immediately
      jest.setSystemTime(Date.parse('2026-12-08T00:00:01.000Z'));
      summarySpy.mockResolvedValueOnce({
        ...baseSummary,
        subscription: {
          ...baseSummary.subscription,
          remainingChatTurns: 100,
          dailyTurnQuota: 100,
          dailyRemainingTurns: 100,
          purchasedRemainingTurns: 0,
          nextDailyResetAt: '2026-12-09T00:00:00.000Z',
        },
      });
      document.dispatchEvent(new Event('visibilitychange'));
      await flushMicrotasks();
      fixture.detectChanges();

      expect(summarySpy).toHaveBeenCalledTimes(1);
      expect(query<HTMLElement>('#topbar-turns-value').textContent?.trim()).toMatch(/^100\s/);

      // Unauthenticated visibilitychange after logout triggers no API calls
      summarySpy.mockClear();
      await facade.logout();
      await flushMicrotasks();
      fixture.detectChanges();
      document.dispatchEvent(new Event('visibilitychange'));
      expect(summarySpy).not.toHaveBeenCalled();
    } finally {
      if (visibilityDescriptor) {
        Object.defineProperty(document, 'visibilityState', visibilityDescriptor);
      } else {
        delete (document as unknown as { visibilityState?: unknown }).visibilityState;
      }
      summarySpy.mockRestore();
      jest.useRealTimers();
    }
  });
});

describe('LoungePaginationComponent (Smart Windowing & Boundary Contract)', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [LoungePaginationComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
  });

  it('renders contiguous pages when totalPages <= 5 and handles 0-item edge range', () => {
    const fixture = TestBed.createComponent(LoungePaginationComponent);
    fixture.componentRef.setInput('currentPage', 1);
    fixture.componentRef.setInput('totalPages', 1);
    fixture.componentRef.setInput('totalItems', 0);
    fixture.componentRef.setInput('pageSize', 12);
    fixture.detectChanges();

    expect(fixture.componentInstance.rangeStart()).toBe(0);
    expect(fixture.componentInstance.rangeEnd()).toBe(0);
    expect(fixture.componentInstance.paginationTokens()).toEqual([
      { key: 'page-1', kind: 'page', page: 1 },
    ]);

    fixture.componentRef.setInput('totalPages', 4);
    fixture.componentRef.setInput('totalItems', 42);
    fixture.componentRef.setInput('currentPage', 2);
    fixture.detectChanges();

    expect(fixture.componentInstance.rangeStart()).toBe(13);
    expect(fixture.componentInstance.rangeEnd()).toBe(24);
    expect(fixture.componentInstance.paginationTokens().map((t) => t.key)).toEqual([
      'page-1',
      'page-2',
      'page-3',
      'page-4',
    ]);
  });

  it('windows start, middle (unique left/right ellipses), and end ranges across > 5 pages and guards emits', () => {
    const fixture = TestBed.createComponent(LoungePaginationComponent);
    const emitted: number[] = [];
    fixture.componentInstance.pageChange.subscribe((page) => emitted.push(page));

    // Start window (page 2 of 8)
    fixture.componentRef.setInput('currentPage', 2);
    fixture.componentRef.setInput('totalPages', 8);
    fixture.componentRef.setInput('totalItems', 96);
    fixture.detectChanges();
    expect(fixture.componentInstance.paginationTokens().map((t) => t.key)).toEqual([
      'page-1',
      'page-2',
      'page-3',
      'page-4',
      'ellipsis-right',
      'page-8',
    ]);

    // Middle window (page 4 of 8 -> both ellipsis-left and ellipsis-right must have distinct keys)
    fixture.componentRef.setInput('currentPage', 4);
    fixture.detectChanges();
    expect(fixture.componentInstance.paginationTokens().map((t) => t.key)).toEqual([
      'page-1',
      'ellipsis-left',
      'page-3',
      'page-4',
      'page-5',
      'ellipsis-right',
      'page-8',
    ]);

    // End window (page 7 of 8)
    fixture.componentRef.setInput('currentPage', 7);
    fixture.detectChanges();
    expect(fixture.componentInstance.paginationTokens().map((t) => t.key)).toEqual([
      'page-1',
      'ellipsis-left',
      'page-5',
      'page-6',
      'page-7',
      'page-8',
    ]);

    // Interactive click emits valid page, while active / out-of-range / loading suppress emission
    fixture.componentInstance.selectPage(5);
    fixture.componentInstance.selectPage(7);
    fixture.componentInstance.selectPage(0);
    fixture.componentInstance.selectPage(9);
    fixture.componentRef.setInput('loading', true);
    fixture.detectChanges();
    fixture.componentInstance.selectPage(3);

    expect(emitted).toEqual([5]);
  });
});
