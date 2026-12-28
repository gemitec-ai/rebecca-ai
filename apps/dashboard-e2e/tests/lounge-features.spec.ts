import { expect, test } from '@playwright/test';
import { loginWithEmulatorAndSeedDB } from './auth-helper';

const FIRESTORE_BASE =
  'http://127.0.0.1:8080/v1/projects/rebecca-ai-gal-local/databases/(default)/documents';
const AUTH_HEADERS = {
  Authorization: 'Bearer owner',
  'Content-Type': 'application/json',
};

type FirestoreValue = Record<string, unknown>;

async function setFirestoreDoc(
  collection: string,
  docId: string,
  fields: Record<string, FirestoreValue>,
): Promise<void> {
  const res = await fetch(`${FIRESTORE_BASE}/${collection}/${encodeURIComponent(docId)}`, {
    method: 'PATCH',
    headers: AUTH_HEADERS,
    body: JSON.stringify({ fields }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Failed to seed ${collection}/${docId}: ${res.status} ${body}`);
  }
}

async function deleteFirestoreDoc(collection: string, docId: string): Promise<void> {
  await fetch(`${FIRESTORE_BASE}/${collection}/${encodeURIComponent(docId)}`, {
    method: 'DELETE',
    headers: { Authorization: 'Bearer owner' },
  });
}

function makeUserFields(params: {
  xUserId: string;
  xHandle: string;
  displayName: string;
  status: 'ACTIVE' | 'SUSPENDED';
  suspensionCategory?: string;
  suspensionSource?: string;
  suspensionReason?: string;
  suspendedBy?: string;
  suspendedAt?: string;
  deletionHoldUntil?: string;
  nowIso: string;
}): Record<string, FirestoreValue> {
  const fields: Record<string, FirestoreValue> = {
    xUserId: { stringValue: params.xUserId },
    xHandle: { stringValue: params.xHandle },
    displayName: { stringValue: params.displayName },
    avatarUrl: { stringValue: 'https://example.com/avatar.png' },
    status: { stringValue: params.status },
    language: { stringValue: 'ja' },
    timezone: { stringValue: 'Asia/Tokyo' },
    onboardingCompleted: { booleanValue: true },
    disclaimerConsent: {
      mapValue: {
        fields: {
          disclaimerVersion: { integerValue: '1' },
          agreedToGeminiTrainingUsage: { booleanValue: true },
          agreedToZeroPiiProhibition: { booleanValue: true },
          agreedToOneWayMemoryIsolation: { booleanValue: true },
          agreedToNonEeaEligibility: { booleanValue: true },
          scrolledToBottomAt: { timestampValue: params.nowIso },
          consentedAt: { timestampValue: params.nowIso },
        },
      },
    },
    unlockedGalleryCount: { integerValue: '2' },
    createdAt: { timestampValue: params.nowIso },
    updatedAt: { timestampValue: params.nowIso },
    lastLoginAt: { timestampValue: params.nowIso },
  };
  if (params.suspensionCategory) {
    fields['suspensionCategory'] = { stringValue: params.suspensionCategory };
  }
  if (params.suspensionSource) {
    fields['suspensionSource'] = { stringValue: params.suspensionSource };
  }
  if (params.suspensionReason) {
    fields['suspensionReason'] = { stringValue: params.suspensionReason };
  }
  if (params.suspendedBy) {
    fields['suspendedBy'] = { stringValue: params.suspendedBy };
  }
  if (params.suspendedAt) {
    fields['suspendedAt'] = { timestampValue: params.suspendedAt };
  }
  if (params.deletionHoldUntil) {
    fields['deletionHoldUntil'] = { timestampValue: params.deletionHoldUntil };
  }
  return fields;
}

function makeSubFields(params: {
  tier: 'FREE' | 'STANDARD';
  status: 'NONE' | 'ACTIVE';
  dailyTurnQuota: number;
  dailyRemainingTurns: number;
  purchasedRemainingTurns: number;
  nowIso: string;
  futureIso: string;
}): Record<string, FirestoreValue> {
  return {
    tier: { stringValue: params.tier },
    status: { stringValue: params.status },
    dailyTurnQuota: { integerValue: String(params.dailyTurnQuota) },
    dailyRemainingTurns: { integerValue: String(params.dailyRemainingTurns) },
    purchasedRemainingTurns: { integerValue: String(params.purchasedRemainingTurns) },
    remainingChatTurns: {
      integerValue: String(params.dailyRemainingTurns + params.purchasedRemainingTurns),
    },
    earliestLotExpiresAt:
      params.purchasedRemainingTurns > 0
        ? { timestampValue: params.futureIso }
        : { nullValue: null },
    lastDailyResetAt: { timestampValue: params.nowIso },
    lastQuotaResetTimezone: { stringValue: 'Asia/Tokyo' },
    nextDailyResetAt: { timestampValue: params.futureIso },
    currentPeriodEnd: { timestampValue: params.futureIso },
    trialTicketUsed: { booleanValue: params.purchasedRemainingTurns > 0 },
    cancelAtPeriodEnd: { booleanValue: false },
    todaysConsumedDailyTurns: { integerValue: '0' },
    updatedAt: { timestampValue: params.nowIso },
  };
}

test.describe('Dashboard Private Lounge Admin & Multi-Language Announcements E2E Tests', () => {
  const runId = Date.now();
  const activeUid = `e2e_lounge_active_${runId}`;
  const disputeUid = `e2e_lounge_dispute_${runId}`;
  const activeLotId = `e2e_lot_${runId}`;
  const createdAnnouncementIds: string[] = [];

  test.beforeAll(async () => {
    const nowIso = new Date().toISOString();
    const futureIso = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    await setFirestoreDoc(
      'lounge_users',
      activeUid,
      makeUserFields({
        xUserId: `x_act_${runId}`,
        xHandle: `@e2e_active_${runId}`,
        displayName: `E2E Active ${runId}`,
        status: 'ACTIVE',
        nowIso,
      }),
    );
    await setFirestoreDoc(
      'lounge_subscriptions',
      activeUid,
      makeSubFields({
        tier: 'STANDARD',
        status: 'ACTIVE',
        dailyTurnQuota: 50,
        dailyRemainingTurns: 45,
        purchasedRemainingTurns: 20,
        nowIso,
        futureIso,
      }),
    );
    await setFirestoreDoc('lounge_credit_lots', activeLotId, {
      uid: { stringValue: activeUid },
      productId: { stringValue: 'CHARGE_TICKET_100' },
      isPaid: { booleanValue: true },
      initialTurns: { integerValue: '100' },
      remainingTurns: { integerValue: '20' },
      currency: { stringValue: 'JPY' },
      unitAmount: { integerValue: '500' },
      status: { stringValue: 'ACTIVE' },
      purchasedAt: { timestampValue: nowIso },
      expiresAt: { timestampValue: futureIso },
    });

    await setFirestoreDoc(
      'lounge_users',
      disputeUid,
      makeUserFields({
        xUserId: `x_disp_${runId}`,
        xHandle: `@e2e_dispute_${runId}`,
        displayName: `E2E Dispute ${runId}`,
        status: 'SUSPENDED',
        suspensionCategory: 'DISPUTE_HOLD',
        suspensionSource: 'STRIPE_DISPUTE',
        suspensionReason: 'Chargeback under review',
        suspendedBy: 'system',
        suspendedAt: nowIso,
        deletionHoldUntil: futureIso,
        nowIso,
      }),
    );
    await setFirestoreDoc(
      'lounge_subscriptions',
      disputeUid,
      makeSubFields({
        tier: 'FREE',
        status: 'NONE',
        dailyTurnQuota: 3,
        dailyRemainingTurns: 3,
        purchasedRemainingTurns: 0,
        nowIso,
        futureIso,
      }),
    );
  });

  test.afterAll(async () => {
    await Promise.all([
      deleteFirestoreDoc('lounge_users', activeUid),
      deleteFirestoreDoc('lounge_subscriptions', activeUid),
      deleteFirestoreDoc('lounge_credit_lots', activeLotId),
      deleteFirestoreDoc('lounge_users', disputeUid),
      deleteFirestoreDoc('lounge_subscriptions', disputeUid),
      ...createdAnnouncementIds.map((id) => deleteFirestoreDoc('lounge_announcements', id)),
    ]);
  });

  test.beforeEach(async ({ page }) => {
    await loginWithEmulatorAndSeedDB(page, 'admin@example.com', 'password123');
    await page.goto('/lounge');
    await expect(page.locator('#lounge-tab-accounts')).toBeVisible({ timeout: 15000 });
  });

  test('filters accounts, searches with clear button, inspects right drawer, and syncs AI Copilot context', async ({
    page,
  }) => {
    const tableBody = page.locator('.lounge-table tbody');
    await expect(tableBody).toContainText(`E2E Active ${runId}`, { timeout: 15000 });
    await expect(tableBody).toContainText(`E2E Dispute ${runId}`);

    // Status pill filter
    const suspendedRes = page.waitForResponse(
      (res) =>
        res.url().includes('/api/v1/lounge/users') &&
        res.url().includes('status=SUSPENDED') &&
        res.status() === 200,
    );
    await page.locator('#lounge-status-pill-suspended').click();
    await suspendedRes;
    await expect(tableBody).toContainText(`E2E Dispute ${runId}`);
    await expect(tableBody).not.toContainText(`E2E Active ${runId}`);

    // Reset to ALL and search active user
    const allRes = page.waitForResponse(
      (res) =>
        res.url().includes('/api/v1/lounge/users') &&
        res.url().includes('status=ALL') &&
        res.status() === 200,
    );
    await page.locator('#lounge-status-pill-all').click();
    await allRes;

    const searchInput = page.locator('#lounge-user-search');
    const searchRes = page.waitForResponse(
      (res) =>
        res.url().includes('/api/v1/lounge/users') &&
        res.url().includes(`e2e_active_${runId}`) &&
        res.status() === 200,
    );
    await searchInput.fill(`e2e_active_${runId}`);
    await searchRes;
    await expect(tableBody).toContainText(`E2E Active ${runId}`);
    await expect(tableBody).not.toContainText(`E2E Dispute ${runId}`);

    // Open Right Drawer and inspect plan, turns, and credit lots
    await page.locator('.lounge-table tbody tr', { hasText: `E2E Active ${runId}` }).click();
    const rightDrawer = page.locator('app-right-drawer .right-drawer');
    await expect(rightDrawer).toHaveClass(/open/, { timeout: 5000 });
    await expect(rightDrawer).toContainText('STANDARD');
    await expect(rightDrawer).toContainText(/チャージチケット（100回）|Charge Ticket \(100\)/);
    await expect(rightDrawer).not.toContainText('CHARGE_TICKET_100');

    // Trigger AI Copilot and confirm focused Lounge user context is passed
    await page.locator('app-right-drawer .sparkle-btn').click();
    const aiDrawer = page.locator('.ai-drawer');
    await expect(aiDrawer).toHaveClass(/open/, { timeout: 5000 });
    await expect(page.locator('#ai-context-indicator')).toContainText(`@e2e_active_${runId}`, {
      timeout: 5000,
    });
    await aiDrawer.locator('#ai-close-btn').click();
    await expect(aiDrawer).not.toHaveClass(/open/, { timeout: 5000 });
    await rightDrawer.locator('.close-btn').click();
    await expect(rightDrawer).not.toHaveClass(/open/, { timeout: 5000 });

    // Clear search button restores full table
    const clearRes = page.waitForResponse(
      (res) =>
        res.url().includes('/api/v1/lounge/users') &&
        !res.url().includes('search=') &&
        res.status() === 200,
    );
    await page.locator('.clear-btn').click();
    await clearRes;
    await expect(searchInput).toHaveValue('');
    await expect(tableBody).toContainText(`E2E Dispute ${runId}`);
  });

  test('renders suspend/unsuspend modals above drawer and enforces STRIPE_DISPUTE override guard', async ({
    page,
  }) => {
    const capturedBodies: Record<string, unknown> = {};

    await page.route(`**/api/v1/lounge/users/${activeUid}/suspend`, async (route) => {
      capturedBodies['suspend'] = route.request().postDataJSON();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          uid: activeUid,
          xHandle: `@e2e_active_${runId}`,
          displayName: `E2E Active ${runId}`,
          avatarUrl: 'https://example.com/avatar.png',
          status: 'SUSPENDED',
          tier: 'STANDARD',
          subscriptionStatus: 'CANCELING',
          cancelAtPeriodEnd: true,
          currentPeriodEnd: '2099-01-01T00:00:00.000Z',
          dailyRemainingTurns: 45,
          dailyTurnQuota: 50,
          purchasedRemainingTurns: 20,
          remainingChatTurns: 65,
          earliestLotExpiresAt: '2099-02-01T00:00:00.000Z',
          trialTicketUsed: true,
          unlockedGalleryCount: 2,
          createdAt: '2026-12-01T00:00:00.000Z',
          lastLoginAt: '2026-12-27T00:00:00.000Z',
          suspendedAt: '2026-12-27T01:00:00.000Z',
          suspendedBy: 'admin_e2e',
          suspensionCategory: 'TOS_VIOLATION',
          suspensionSource: 'ADMIN',
          suspensionReason: 'Repeated spam test',
          activeLots: [],
          historicalLots: [],
        }),
      });
    });

    await page.route(`**/api/v1/lounge/users/${disputeUid}/unsuspend`, async (route) => {
      capturedBodies['unsuspend'] = route.request().postDataJSON();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          uid: disputeUid,
          xHandle: `@e2e_dispute_${runId}`,
          displayName: `E2E Dispute ${runId}`,
          avatarUrl: 'https://example.com/avatar.png',
          status: 'ACTIVE',
          tier: 'FREE',
          subscriptionStatus: 'NONE',
          cancelAtPeriodEnd: false,
          currentPeriodEnd: '2099-01-01T00:00:00.000Z',
          dailyRemainingTurns: 3,
          dailyTurnQuota: 3,
          purchasedRemainingTurns: 0,
          remainingChatTurns: 3,
          earliestLotExpiresAt: null,
          trialTicketUsed: false,
          unlockedGalleryCount: 2,
          createdAt: '2026-12-01T00:00:00.000Z',
          lastLoginAt: '2026-12-27T00:00:00.000Z',
          activeLots: [],
          historicalLots: [],
        }),
      });
    });

    // 1. Open active user drawer and submit Suspend modal above drawer
    await page.locator('.lounge-table tbody tr', { hasText: `E2E Active ${runId}` }).click();
    const rightDrawer = page.locator('app-right-drawer .right-drawer');
    await expect(rightDrawer).toHaveClass(/open/, { timeout: 5000 });
    await page.locator('#btn-open-suspend-modal').click();

    await expect(page.locator('#suspend-modal-heading')).toBeVisible();
    const suspendDropdown = page.locator('.modal-card app-dropdown');
    await suspendDropdown.getByRole('button').click();
    const suspendListbox = suspendDropdown.getByRole('listbox');
    await expect(suspendListbox).toBeVisible();
    await expect(suspendListbox).toContainText(
      /利用規約違反|Terms of Service Violation/,
    );
    await expect(suspendListbox).not.toContainText('TOS_VIOLATION');
    await suspendListbox
      .getByRole('option', { name: /利用規約違反|Terms of Service Violation/ })
      .click();
    await page.locator('#suspend-reason-input').fill('Repeated spam test');
    await page.locator('#btn-confirm-suspend').click();

    await expect(page.locator('#suspend-modal-heading')).toBeHidden();
    await expect(rightDrawer.locator('.detail-header .status-badge')).toContainText('SUSPENDED');
    expect(capturedBodies['suspend']).toEqual({
      suspensionCategory: 'TOS_VIOLATION',
      subscriptionAction: 'cancel_at_period_end',
      reason: 'Repeated spam test',
    });
    await rightDrawer.locator('.close-btn').click();
    await expect(rightDrawer).not.toHaveClass(/open/);

    // 2. Open STRIPE_DISPUTE suspended user drawer and verify override checkbox guard
    await page.locator('.lounge-table tbody tr', { hasText: `E2E Dispute ${runId}` }).click();
    await expect(rightDrawer).toHaveClass(/open/, { timeout: 5000 });
    await page.locator('#btn-open-unsuspend-modal').click();

    await expect(page.locator('#unsuspend-modal-heading')).toBeVisible();
    const confirmUnsuspendBtn = page.locator('#btn-confirm-unsuspend');
    await expect(confirmUnsuspendBtn).toBeDisabled();
    await page.locator('#unsuspend-dispute-override').check();
    await expect(confirmUnsuspendBtn).toBeEnabled();
    await confirmUnsuspendBtn.click();

    await expect(page.locator('#unsuspend-modal-heading')).toBeHidden();
    await expect(rightDrawer.locator('.detail-header .status-badge')).toContainText('ACTIVE');
    expect(capturedBodies['unsuspend']).toEqual({ confirmDisputeOverride: true });
  });

  test('supports 8-language announcements CRUD, WAI-ARIA tabs, Markdown preview, AI translate, and overwrite modal', async ({
    page,
  }) => {
    const titleJa = `E2E メンテナンス通知 ${runId}`;
    const updatedTitleJa = `E2E 更新済み通知 ${runId}`;

    // Stub AI translation endpoint to avoid burning real Gemini quota in CI.
    let translateCallCount = 0;
    await page.route('**/api/v1/lounge/announcements/translate', async (route) => {
      translateCallCount += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sourceLocale: 'ja',
          translations: {
            en: { title: `E2E Maintenance ${runId}`, content: '# Notice\n**Scheduled** [Details](https://example.com/status)' },
            de: { title: 'E2E Wartung', content: '# Hinweis' },
            pt: { title: 'E2E Manutenção', content: '# Aviso' },
            es: { title: 'E2E Mantenimiento', content: '# Aviso' },
            'zh-HK': { title: 'E2E 維護通知', content: '# 通知' },
            vi: { title: 'E2E Bảo trì', content: '# Thông báo' },
            th: { title: 'แจ้งปิดปรับปรุง E2E', content: '# ประกาศ' },
          },
        }),
      });
    });

    await page.locator('#lounge-tab-announcements').click();
    await expect(page.locator('#ann-title-input')).toBeVisible({ timeout: 15000 });

    // Enter Japanese source title + Markdown body and verify sanitized live preview
    await page.locator('#ann-title-input').fill(titleJa);
    await page
      .locator('#ann-body-input')
      .fill('# 見出し\n**重要** - [ステータス](https://example.com/status)');
    const preview = page.locator('#ann-live-preview');
    await expect(preview.locator('h1')).toHaveCount(0);
    await expect(preview.locator('h3')).toContainText('見出し');
    await expect(preview.locator('strong')).toContainText('重要');
    const previewLink = preview.locator('a');
    await expect(previewLink).toHaveAttribute('target', '_blank');
    await expect(previewLink).toHaveAttribute('rel', 'noopener noreferrer');

    // WAI-ARIA keyboard tab navigation (`ArrowRight` from JA -> EN)
    await page.locator('#ann-lang-tab-ja').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#ann-lang-tab-en')).toBeFocused();
    await expect(page.locator('#ann-lang-tab-en')).toHaveAttribute('aria-selected', 'true');

    // AI Translate Missing fills all 7 target locales and applies AI badges
    await page.locator('#btn-translate-missing').click();
    await expect(page.locator('#ann-lang-tab-th .lang-chip.ai')).toBeVisible({ timeout: 5000 });
    await page.locator('#ann-lang-tab-th').click();
    await expect(page.locator('#ann-title-input')).toHaveValue('แจ้งปิดปรับปรุง E2E');

    // Human edit on EN clears its AI draft badge
    await page.locator('#ann-lang-tab-en').click();
    await expect(page.locator('#ann-lang-tab-en .lang-chip.ai')).toBeVisible();
    await page.locator('#ann-title-input').fill(`E2E Maintenance Edited ${runId}`);
    await expect(page.locator('#ann-lang-tab-en .lang-chip.ai')).toHaveCount(0);

    // Re-translate All triggers overwrite confirmation modal
    await page.locator('#btn-translate-all').click();
    await expect(page.locator('#overwrite-translate-modal-heading')).toBeVisible();
    await page.locator('#btn-confirm-overwrite-translate').click();
    await expect(page.locator('#overwrite-translate-modal-heading')).toBeHidden();
    expect(translateCallCount).toBe(2);

    // Select targetAudience = ALL on create
    const audienceDropdown = page.locator('.ann-form-grid app-dropdown').nth(1);
    await audienceDropdown.getByRole('button').click();
    const audienceListbox = audienceDropdown.getByRole('listbox');
    await expect(audienceListbox).toBeVisible();
    await audienceListbox
      .getByRole('option', { name: /全ユーザー（新規含む）|All Users \(incl\. New\)/ })
      .click();

    // Save via real Dashboard BFF + Firestore Emulator
    const createResPromise = page.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        res.url().endsWith('/api/v1/lounge/announcements') &&
        res.status() === 201,
    );
    await page.locator('#btn-save-announcement').click();
    const createRes = await createResPromise;
    expect(createRes.request().postDataJSON()).toMatchObject({ targetAudience: 'ALL' });
    const createdDoc = (await createRes.json()) as { id: string; targetAudience: string };
    expect(createdDoc.targetAudience).toBe('ALL');
    createdAnnouncementIds.push(createdDoc.id);

    const createdRow = page.locator('.lounge-table tbody tr', { hasText: String(runId) });
    await expect(createdRow).toBeVisible({ timeout: 10000 });
    await expect(createdRow).toContainText('8/8');
    await expect(createdRow.locator('.status-badge[data-audience="ALL"]')).toBeVisible();

    // Edit & PATCH both JA/EN titles and toggle targetAudience ALL -> EXISTING_ONLY
    await createdRow.getByRole('button', { name: /Edit|編集/i }).click();
    await expect(audienceDropdown.getByRole('button')).toContainText(
      /全ユーザー（新規含む）|All Users \(incl\. New\)/,
    );
    await audienceDropdown.getByRole('button').click();
    await audienceDropdown
      .getByRole('listbox')
      .getByRole('option', { name: /既存ユーザーのみ|Existing Users Only/ })
      .click();
    await page.locator('#ann-title-input').fill(updatedTitleJa);
    await page.locator('#ann-lang-tab-en').click();
    await page.locator('#ann-title-input').fill(`E2E Maintenance Updated ${runId}`);
    const patchResPromise = page.waitForResponse(
      (res) =>
        res.request().method() === 'PATCH' &&
        res.url().endsWith(`/api/v1/lounge/announcements/${createdDoc.id}`) &&
        res.status() === 200,
    );
    await page.locator('#btn-save-announcement').click();
    const patchRes = await patchResPromise;
    expect(patchRes.request().postDataJSON()).toMatchObject({ targetAudience: 'EXISTING_ONLY' });
    const updatedRow = page.locator('.lounge-table tbody tr', {
      hasText: new RegExp(`E2E (更新済み通知|Maintenance Updated) ${runId}`),
    });
    await expect(updatedRow).toBeVisible({ timeout: 10000 });
    await expect(updatedRow.locator('.status-badge[data-audience="EXISTING_ONLY"]')).toBeVisible();

    // Delete via confirmation modal and verify removal
    await updatedRow.getByRole('button', { name: /Delete|削除/i }).click();
    await expect(page.locator('#delete-ann-modal-heading')).toBeVisible();
    const deleteResPromise = page.waitForResponse(
      (res) =>
        res.request().method() === 'DELETE' &&
        res.url().endsWith(`/api/v1/lounge/announcements/${createdDoc.id}`) &&
        res.status() === 204,
    );
    await page.locator('#btn-confirm-delete-announcement').click();
    await deleteResPromise;
    await expect(updatedRow).toHaveCount(0);
  });
});
