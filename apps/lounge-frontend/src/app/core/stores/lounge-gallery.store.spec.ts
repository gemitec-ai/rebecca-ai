import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LoungeAccountPort } from '../ports/lounge-account.port';
import { LoungeConfigPort } from '../ports/lounge-config.port';
import { LoungeGalleryPort } from '../ports/lounge-gallery.port';
import {
  InMemoryLoungeBffFake,
  createSyntheticAccountSummary,
  createSyntheticGalleryItem,
} from '../../testing/lounge-test-fixtures.helpers';
import { LoungeAccountOptionsStore } from './lounge-account-options.store';
import { LoungeGalleryStore } from './lounge-gallery.store';
import { LoungeShellStore } from './lounge-shell.store';

describe('LoungeGalleryStore', () => {
  let fakeBff: InMemoryLoungeBffFake;
  let store: LoungeGalleryStore;
  let accountStore: LoungeAccountOptionsStore;
  let shell: LoungeShellStore;

  beforeEach(() => {
    fakeBff = new InMemoryLoungeBffFake();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: LoungeConfigPort, useValue: fakeBff },
        { provide: LoungeAccountPort, useValue: fakeBff },
        { provide: LoungeGalleryPort, useValue: fakeBff },
      ],
    });
    store = TestBed.inject(LoungeGalleryStore);
    accountStore = TestBed.inject(LoungeAccountOptionsStore);
    shell = TestBed.inject(LoungeShellStore);
    accountStore.applyHydratedSummary(createSyntheticAccountSummary(), 0);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('hydrates initial page keeping catalog total separate from unlocked row count', () => {
    const item = createSyntheticGalleryItem();
    store.hydrateInitialGallery(
      {
        data: [item],
        meta: { currentPage: 1, limit: 12, totalItems: 1, totalPages: 1, nextCursor: null, hasMore: false },
        summary: { unlockedCount: 1, totalCount: 50 },
      },
      50,
    );

    expect(store.galleryTotalItems()).toBe(1);
    expect(store.galleryCatalogTotalCount()).toBe(50);
    expect(store.galleryUnlockedCount()).toBe(1);
  });

  it('loads a bounded gallery page and guards invalid or unauthenticated requests', async () => {
    fakeBff.galleryItems = Array.from({ length: 14 }, (_, idx) =>
      createSyntheticGalleryItem({
        id: `uid_test_001_img_${idx + 1}`,
        assetId: `img_${idx + 1}`,
        unlocked: idx < 5,
      }),
    );

    const listSpy = jest.spyOn(fakeBff, 'listGallery');
    await store.loadGalleryPage(Number.NaN, true);
    await store.loadGalleryPage(2, false);
    expect(listSpy).not.toHaveBeenCalled();

    await store.loadGalleryPage(2, true);
    expect(store.galleryCurrentPage()).toBe(2);
    expect(store.galleryItems()).toHaveLength(2);
    expect(store.galleryUnlockedCount()).toBe(5);
    expect(store.galleryCatalogTotalCount()).toBe(14);
  });

  it('surfaces localized error and resets loading flag when listGallery rejects', async () => {
    fakeBff.shouldFailListGallery = true;
    await store.loadGalleryPage(1, true);
    expect(shell.errorMessage()).toBe(shell.t('errorGeneric'));
    expect(store.isLoadingGalleryPage()).toBe(false);
  });

  it('inserts newly unlocked item into empty gallery and increments totals 0 -> 1', () => {
    store.hydrateInitialGallery(
      {
        data: [],
        meta: { currentPage: 1, limit: 12, totalItems: 0, totalPages: 1, nextCursor: null, hasMore: false },
        summary: { unlockedCount: 0, totalCount: 0 },
      },
      0,
    );

    const unlocked = createSyntheticGalleryItem({ id: 'u1_bot_img_02', assetId: 'bot_img_02' });
    const result = store.applyUnlockedItem(unlocked);

    expect(result).toEqual({ nextUnlockedCount: 1, nextCatalogTotal: 1 });
    expect(store.galleryItems().map((item) => item.assetId)).toEqual(['bot_img_02']);
    expect(store.galleryTotalItems()).toBe(1);
    expect(store.isNewlyUnlockedAsset('bot_img_02')).toBe(true);
    expect(store.newlyUnlockedGalleryItem()).toEqual(unlocked);
  });

  it('appends newly unlocked item after existing unlocked items when no locked slot exists', () => {
    const first = createSyntheticGalleryItem({ assetId: 'bot_img_01' });
    store.hydrateInitialGallery(
      {
        data: [first],
        meta: { currentPage: 1, limit: 12, totalItems: 1, totalPages: 1, nextCursor: null, hasMore: false },
        summary: { unlockedCount: 1, totalCount: 1 },
      },
      1,
    );

    store.applyUnlockedItem(createSyntheticGalleryItem({ id: 'u1_bot_img_02', assetId: 'bot_img_02' }));
    expect(store.galleryItems().map((item) => item.assetId)).toEqual(['bot_img_01', 'bot_img_02']);
    expect(store.galleryTotalItems()).toBe(2);
    expect(store.galleryUnlockedCount()).toBe(2);
  });

  it('replaces the first locked slot on page 1 in acquisition order without inflating totalItems', () => {
    store.hydrateInitialGallery(
      {
        data: [
          createSyntheticGalleryItem({ assetId: 'bot_img_01', unlocked: true }),
          createSyntheticGalleryItem({ id: 'u1_locked_2', assetId: 'locked_2', imageUrl: '', unlocked: false }),
          createSyntheticGalleryItem({ id: 'u1_locked_3', assetId: 'locked_3', imageUrl: '', unlocked: false }),
        ],
        meta: { currentPage: 1, limit: 12, totalItems: 3, totalPages: 1, nextCursor: null, hasMore: false },
        summary: { unlockedCount: 1, totalCount: 3 },
      },
      3,
    );

    store.applyUnlockedItem(createSyntheticGalleryItem({ id: 'u1_bot_img_02', assetId: 'bot_img_02' }));
    expect(store.galleryItems().map((item) => item.assetId)).toEqual([
      'bot_img_01',
      'bot_img_02',
      'locked_3',
    ]);
    expect(store.galleryTotalItems()).toBe(3);
    expect(store.galleryUnlockedCount()).toBe(2);
  });

  it('does not double-count an already unlocked item encountered off-page and refreshes on enter', async () => {
    const alreadyUnlocked = createSyntheticGalleryItem({ id: 'u1_bot_img_01', assetId: 'bot_img_01' });
    store.hydrateInitialGallery(
      {
        data: [alreadyUnlocked],
        meta: { currentPage: 1, limit: 12, totalItems: 18, totalPages: 2, nextCursor: null, hasMore: true },
        summary: { unlockedCount: 5, totalCount: 18 },
      },
      18,
    );

    fakeBff.galleryItems = [
      ...Array.from({ length: 5 }, (_, idx) =>
        createSyntheticGalleryItem({
          id: `u1_unlocked_${idx + 1}`,
          assetId: `unlocked_${idx + 1}`,
          unlocked: true,
        }),
      ),
      createSyntheticGalleryItem({ id: 'u1_locked_p2', assetId: 'locked_p2', imageUrl: '', unlocked: false }),
    ];
    await store.loadGalleryPage(2, true);
    const result = store.applyUnlockedItem(alreadyUnlocked);
    expect(result.nextUnlockedCount).toBe(5);

    const listSpy = jest.spyOn(fakeBff, 'listGallery');
    store.onEnterGallery(true);
    await Promise.resolve();
    expect(store.newlyUnlockedGalleryItem()).toBeNull();
    expect(listSpy).toHaveBeenCalledWith({ page: 1, limit: 12 });
  });

  it('handles undefined unlock payload, dismiss, and full reset cleanly', () => {
    store.applyUnlockedItem(createSyntheticGalleryItem({ assetId: 'bot_img_x' }));
    expect(store.applyUnlockedItem(undefined)).toEqual({
      nextUnlockedCount: 1,
      nextCatalogTotal: 1,
    });
    store.dismissUnlockedGalleryNotice();
    expect(store.newlyUnlockedGalleryItem()).toBeNull();

    store.reset();
    expect(store.galleryItems()).toEqual([]);
    expect(store.galleryCurrentPage()).toBe(1);
    expect(store.galleryTotalPages()).toBe(1);
    expect(store.galleryTotalItems()).toBe(0);
    expect(store.galleryUnlockedCount()).toBe(0);
    expect(store.isNewlyUnlockedAsset('bot_img_x')).toBe(false);
  });
});
