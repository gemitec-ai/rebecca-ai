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

  it('inserts newly unlocked item into empty gallery using authoritative serverUnlockedCount and messageId', () => {
    store.hydrateInitialGallery(
      {
        data: [],
        meta: { currentPage: 1, limit: 12, totalItems: 0, totalPages: 1, nextCursor: null, hasMore: false },
        summary: { unlockedCount: 0, totalCount: 0 },
      },
      0,
    );

    const unlocked = createSyntheticGalleryItem({ id: 'u1_bot_img_02', assetId: 'bot_img_02' });
    const result = store.applyUnlockedItem(unlocked, 1, 'msg_unlock_01');

    expect(result).toEqual({ nextUnlockedCount: 1, nextCatalogTotal: 1 });
    expect(store.galleryItems().map((item) => item.assetId)).toEqual(['bot_img_02']);
    expect(store.galleryTotalItems()).toBe(1);
    expect(store.isNewlyUnlockedMessage('msg_unlock_01')).toBe(true);
    expect(store.isNewlyUnlockedMessage('msg_repeat_02')).toBe(false);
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

    store.applyUnlockedItem(
      createSyntheticGalleryItem({ id: 'u1_bot_img_02', assetId: 'bot_img_02' }),
      2,
      'msg_append_01',
    );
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

    store.applyUnlockedItem(
      createSyntheticGalleryItem({ id: 'u1_bot_img_02', assetId: 'bot_img_02' }),
      2,
      'msg_slot_01',
    );
    expect(store.galleryItems().map((item) => item.assetId)).toEqual([
      'bot_img_01',
      'bot_img_02',
      'locked_3',
    ]);
    expect(store.galleryTotalItems()).toBe(3);
    expect(store.galleryUnlockedCount()).toBe(2);
  });

  it('does not show badge, toast, or increment count when already-unlocked item on page 2+ omits unlockedGalleryItem', () => {
    store.hydrateInitialGallery(
      {
        data: Array.from({ length: 12 }, (_, idx) =>
          createSyntheticGalleryItem({
            id: `u1_img_${idx + 1}`,
            assetId: `img_${idx + 1}`,
            unlocked: true,
          }),
        ),
        meta: { currentPage: 1, limit: 12, totalItems: 20, totalPages: 2, nextCursor: null, hasMore: true },
        summary: { unlockedCount: 15, totalCount: 20 },
      },
      20,
    );

    // Server omits unlockedGalleryItem on already-unlocked Page 2+ re-display
    const result = store.applyUnlockedItem(undefined, undefined, 'msg_repeat_page2');
    expect(result).toEqual({ nextUnlockedCount: 15, nextCatalogTotal: 20 });
    expect(store.galleryUnlockedCount()).toBe(15);
    expect(store.newlyUnlockedGalleryItem()).toBeNull();
    expect(store.isNewlyUnlockedMessage('msg_repeat_page2')).toBe(false);
  });

  it('auto-heals stale client unlockedCount using authoritative serverUnlockedCount and schedules refresh', async () => {
    store.hydrateInitialGallery(
      {
        data: Array.from({ length: 12 }, (_, idx) =>
          createSyntheticGalleryItem({
            id: `u1_img_${idx + 1}`,
            assetId: `img_${idx + 1}`,
            unlocked: true,
          }),
        ),
        meta: { currentPage: 1, limit: 12, totalItems: 20, totalPages: 2, nextCursor: null, hasMore: true },
        summary: { unlockedCount: 12, totalCount: 20 },
      },
      20,
    );

    // Stale client had 12, server reports authoritative 15 after a genuine new unlock from another device + this turn
    const unlocked = createSyntheticGalleryItem({ id: 'u1_img_15', assetId: 'img_15' });
    const result = store.applyUnlockedItem(unlocked, 15, 'msg_heal_01');
    expect(result).toEqual({ nextUnlockedCount: 15, nextCatalogTotal: 20 });
    expect(store.galleryUnlockedCount()).toBe(15);
    expect(accountStore.accountSummary()?.unlockedGalleryCount).toBe(15);
    expect(store.isNewlyUnlockedMessage('msg_heal_01')).toBe(true);

    const listSpy = jest.spyOn(fakeBff, 'listGallery').mockResolvedValueOnce({
      data: [createSyntheticGalleryItem({ id: 'u1_img_15', assetId: 'img_15' })],
      meta: { currentPage: 1, limit: 12, totalItems: 20, totalPages: 2, nextCursor: null, hasMore: true },
      summary: { unlockedCount: 15, totalCount: 20 },
    });
    store.onEnterGallery(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(store.newlyUnlockedGalleryItem()).toBeNull();
    expect(listSpy).toHaveBeenCalledWith({ page: 1, limit: 12 });
    expect(store.galleryItems()[0]?.assetId).toBe('img_15');
    expect(store.galleryUnlockedCount()).toBe(15);
    expect(store.isLoadingGalleryPage()).toBe(false);
  });

  it('ignores invalid serverUnlockedCount values (-1, 1.5, NaN) without corrupting count and flags refresh', async () => {
    for (const invalidCount of [-1, 1.5, Number.NaN]) {
      store.hydrateInitialGallery(
        {
          data: [createSyntheticGalleryItem({ assetId: 'bot_img_01' })],
          meta: { currentPage: 1, limit: 12, totalItems: 1, totalPages: 1, nextCursor: null, hasMore: false },
          summary: { unlockedCount: 3, totalCount: 10 },
        },
        10,
      );
      accountStore.syncGalleryTotals(3, 10);

      const res = store.applyUnlockedItem(
        createSyntheticGalleryItem({ id: `u1_bad_${String(invalidCount)}`, assetId: `bad_${String(invalidCount)}` }),
        invalidCount,
        `msg_invalid_${String(invalidCount)}`,
      );
      expect(res).toEqual({ nextUnlockedCount: 3, nextCatalogTotal: 10 });
      expect(store.galleryUnlockedCount()).toBe(3);
      expect(accountStore.accountSummary()?.unlockedGalleryCount).toBe(3);
      expect(store.isNewlyUnlockedMessage(`msg_invalid_${String(invalidCount)}`)).toBe(true);

      const listSpy = jest.spyOn(fakeBff, 'listGallery').mockResolvedValueOnce({
        data: [createSyntheticGalleryItem({ assetId: 'bot_img_01' })],
        meta: { currentPage: 1, limit: 12, totalItems: 1, totalPages: 1, nextCursor: null, hasMore: false },
        summary: { unlockedCount: 4, totalCount: 10 },
      });
      store.onEnterGallery(true);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(listSpy).toHaveBeenCalledWith({ page: 1, limit: 12 });
      expect(store.galleryUnlockedCount()).toBe(4);
      listSpy.mockRestore();
    }
  });

  it('scopes badge strictly to the unlocking messageId and flags refresh without guessing +1 when serverUnlockedCount is omitted', async () => {
    store.hydrateInitialGallery(
      {
        data: [createSyntheticGalleryItem({ assetId: 'bot_img_01' })],
        meta: { currentPage: 1, limit: 12, totalItems: 1, totalPages: 1, nextCursor: null, hasMore: false },
        summary: { unlockedCount: 1, totalCount: 10 },
      },
      10,
    );

    const unlocked = createSyntheticGalleryItem({ id: 'u1_bot_img_02', assetId: 'bot_img_02' });
    const res = store.applyUnlockedItem(unlocked, undefined, 'msg_first');
    expect(res).toEqual({ nextUnlockedCount: 1, nextCatalogTotal: 10 });
    expect(store.galleryUnlockedCount()).toBe(1);
    expect(store.isNewlyUnlockedMessage('msg_first')).toBe(true);
    expect(store.isNewlyUnlockedMessage('msg_second_same_asset')).toBe(false);

    // Re-displaying same assetId later omits unlockedGalleryItem -> zero extra badges or count changes
    expect(store.applyUnlockedItem(undefined, undefined, 'msg_second_same_asset')).toEqual({
      nextUnlockedCount: 1,
      nextCatalogTotal: 10,
    });
    expect(store.isNewlyUnlockedMessage('msg_second_same_asset')).toBe(false);

    const listSpy = jest.spyOn(fakeBff, 'listGallery');
    store.onEnterGallery(true);
    await Promise.resolve();
    expect(listSpy).toHaveBeenCalledWith({ page: 1, limit: 12 });
  });

  it('handles dismiss and full reset cleanly', () => {
    store.applyUnlockedItem(createSyntheticGalleryItem({ assetId: 'bot_img_x' }), 1, 'msg_reset_01');
    store.dismissUnlockedGalleryNotice();
    expect(store.newlyUnlockedGalleryItem()).toBeNull();

    store.reset();
    expect(store.galleryItems()).toEqual([]);
    expect(store.galleryCurrentPage()).toBe(1);
    expect(store.galleryTotalPages()).toBe(1);
    expect(store.galleryTotalItems()).toBe(0);
    expect(store.galleryUnlockedCount()).toBe(0);
    expect(store.isNewlyUnlockedMessage('msg_reset_01')).toBe(false);
  });
});
