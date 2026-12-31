import { expect, test } from '@playwright/test';
import { completeSignUpAndOnboarding } from './lounge-e2e-helper';

test.describe('Private Lounge CUJ 01: Scroll-Gated Onboarding, Empty States, Chat, Gallery & Geo-Block', () => {
  test('enforces 4-clause scroll gate, Rebecca branding, empty states, persistent chat/options, and Phase 1 EEA geo-block', async ({
    browser,
    page,
  }) => {
    test.setTimeout(90000);
    const uniqueXId = `e2e_chat_${Date.now()}`;

    await page.goto(`/?emuXUser=${uniqueXId}`);
    await expect(page).toHaveTitle(/Rebecca Private Lounge/, { timeout: 15000 });
    await expect(page.locator('.brand-pill')).toContainText('Rebecca Private Lounge');
    await expect(page.locator('#tab-signup')).toHaveAttribute('aria-selected', 'true', {
      timeout: 15000,
    });
    const tabIds = await page.locator('[role="tab"]').evaluateAll((els) => els.map((el) => el.id));
    expect(tabIds).toEqual(['tab-signup', 'tab-login']);

    // Verify registered-member Login tab and switch back to Sign-Up
    await page.locator('#tab-login').click();
    await expect(page.locator('#btn-x-login')).toBeVisible({ timeout: 15000 });
    await page.locator('#btn-switch-to-signup').click();
    const consentCheckbox = page.locator('#checkbox-disclaimer-consent');
    const nonEeaCheckbox = page.locator('#checkbox-non-eea-eligibility');
    const signUpBtn = page.locator('#btn-x-signup');
    await expect(consentCheckbox).toBeDisabled();
    await expect(nonEeaCheckbox).toBeDisabled();
    await expect(signUpBtn).toBeDisabled();

    // Scroll disclaimer to the bottom -> both checkboxes unlock; both required to enable Sign-Up CTA
    await page.locator('#disclaimer-scroll-box').evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      el.dispatchEvent(new Event('scroll'));
    });
    await expect(consentCheckbox).toBeEnabled();
    await expect(nonEeaCheckbox).toBeEnabled();
    await consentCheckbox.check();
    await expect(signUpBtn).toBeDisabled();

    await nonEeaCheckbox.check();
    await expect(signUpBtn).toBeEnabled();
    // Capture initial page-1 gallery hydration triggered during sign-up
    const galleryResponsePromise = page.waitForResponse(
      (res) =>
        res.url().includes('/api/v1/lounge/gallery') &&
        res.request().method() === 'GET' &&
        res.status() === 200,
    );
    await signUpBtn.click();

    // Confirm Language & Timezone onboarding screen -> enter Chat
    await expect(page.locator('#onboarding-preferences-card')).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: 'screenshots/lounge_01_onboarding.png' });
    await page.locator('#btn-start-lounge').click();

    // Verify 23 initial turns & real empty chat state before first message
    await expect(page.locator('#chat-message-stream')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('#chat-empty-state')).toBeVisible();
    await expect(page.locator('#topbar-turns-value')).toHaveText(/^\s*23\s+\S+/);

    // Verify gallery reflects real backend catalog hydrated at login (locked slots when seeded; empty state when 0)
    await page.locator('#btn-hamburger').click();
    await page.locator('#nav-btn-gallery').click();
    const galleryResponse = await galleryResponsePromise;
    const galleryBody = (await galleryResponse.json()) as {
      data: Array<{ unlocked: boolean }>;
      summary: { unlockedCount: number; totalCount: number };
    };
    await expect(page.locator('#gallery-view')).toBeVisible({ timeout: 10000 });
    expect(galleryBody.summary.unlockedCount).toBe(0);
    await expect(page.locator('.gallery-tile.unlocked')).toHaveCount(0);
    if (galleryBody.summary.totalCount > 0) {
      await expect(page.locator('#gallery-empty-state')).toBeHidden();
      await expect(page.locator('.gallery-tile.locked')).toHaveCount(galleryBody.data.length);
      await expect(page.locator('.gallery-count-pill')).toContainText(
        `0 / ${galleryBody.summary.totalCount}`,
      );
    } else {
      await expect(page.locator('#gallery-empty-state')).toBeVisible();
      await expect(page.locator('.gallery-tile.locked')).toHaveCount(0);
    }

    await page.locator('#btn-back-to-chat').click();
    await expect(page.locator('#chat-message-stream')).toBeVisible({ timeout: 10000 });

    // Send a real turn against BFF + Firestore Emulator -> assistant reply & quota decrement to 22 turns
    await page.locator('#chat-composer-input').fill('E2E hello Rebecca! Tell me about tonight.');
    await page.locator('#btn-send-message').click();
    await expect(page.locator('#chat-message-stream')).toContainText('E2E hello Rebecca!', {
      timeout: 20000,
    });
    await expect(page.locator('#chat-empty-state')).toBeHidden();
    await expect(page.locator('#topbar-turns-value')).toHaveText(/^\s*22\s+\S+/, { timeout: 15000 });
    await page.screenshot({ path: 'screenshots/lounge_02_chat_turn.png' });

    // Update language preference in Options (verifying unimplemented analytics toggle is omitted) and verify reload persistence
    await page.locator('#btn-hamburger').click();
    await page.locator('#nav-btn-options').click();
    await expect(page.locator('#options-view')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('#chk-analytics-optin')).toHaveCount(0);

    const langTriggerLabel = page.locator('#options-lang-dropdown .dropdown-label-text');
    const currentLangLabel = (await langTriggerLabel.textContent()) ?? '';
    const nextLangLabel = currentLangLabel.includes('English') ? '日本語 (JA)' : 'English (EN)';
    const nextLangPattern = nextLangLabel.includes('English') ? /English/ : /日本語/;

    await page.locator('#options-lang-dropdown .dropdown-trigger').click();
    await page
      .locator('#options-lang-dropdown [role="option"]')
      .filter({ hasText: nextLangLabel })
      .click();
    await expect(page.locator('#options-saved-banner')).toBeVisible({ timeout: 10000 });
    await page.screenshot({ path: 'screenshots/lounge_03_options_saved.png' });

    await page.reload();
    await expect(page.locator('#chat-message-stream')).toBeVisible({ timeout: 20000 });
    await expect(page.locator('#topbar-turns-value')).toHaveText(/^\s*22\s+\S+/);

    await page.locator('#btn-hamburger').click();
    await page.locator('#nav-btn-options').click();
    await expect(langTriggerLabel).toHaveText(nextLangPattern, {
      timeout: 10000,
    });

    // Verify Phase 1 EEA Geo-Blocking (x-client-country: DE -> 403 GEO_BLOCKED toast in UI)
    const eeaContext = await browser.newContext({
      extraHTTPHeaders: { 'x-client-country': 'DE' },
    });
    try {
      const eeaPage = await eeaContext.newPage();
      await eeaPage.goto(`http://127.0.0.1:4300/?emuXUser=e2e_eea_${Date.now()}`);
      await expect(eeaPage.locator('#disclaimer-scroll-box')).toBeVisible({ timeout: 15000 });
      await eeaPage.locator('#disclaimer-scroll-box').evaluate((el) => {
        el.scrollTop = el.scrollHeight;
        el.dispatchEvent(new Event('scroll'));
      });
      await eeaPage.locator('#checkbox-disclaimer-consent').check();
      await eeaPage.locator('#checkbox-non-eea-eligibility').check();
      await eeaPage.locator('#btn-x-signup').click();
      await expect(eeaPage.locator('#lounge-error-toast')).toBeVisible({ timeout: 15000 });
    } finally {
      await eeaContext.close();
    }
  });

  test('redirects unregistered 401 login seamlessly to Sign Up with guidance banner and no error toast', async ({
    page,
  }) => {
    const unregXId = `e2e_unreg_${Date.now()}`;
    await page.goto(`/?emuXUser=${encodeURIComponent(unregXId)}`);
    await expect(page.locator('#tab-signup')).toHaveAttribute('aria-selected', 'true', {
      timeout: 15000,
    });

    await page.locator('#tab-login').click();
    await expect(page.locator('#btn-x-login')).toBeVisible({ timeout: 15000 });
    await page.locator('#btn-x-login').click();

    await expect(page.locator('#tab-signup')).toHaveAttribute('aria-selected', 'true', {
      timeout: 15000,
    });
    await expect(page.locator('#signup-account-not-found-banner')).toBeVisible({
      timeout: 15000,
    });
    await expect(page.locator('#lounge-error-toast')).toHaveCount(0);
  });

  test('shows inline 503 retry banner without duplicate toast, preserves draft, and succeeds on one-tap retry', async ({
    page,
  }) => {
    test.setTimeout(90000);
    const uniqueXId = `e2e_retry_${Date.now()}`;
    await completeSignUpAndOnboarding(page, uniqueXId);

    let interceptedFirstSend = false;
    await page.route('**/api/v1/lounge/session/messages', async (route) => {
      if (route.request().method() === 'POST' && !interceptedFirstSend) {
        interceptedFirstSend = true;
        await route.fulfill({
          status: 503,
          headers: {
            'Content-Type': 'application/json',
            'Retry-After': '3',
            'Access-Control-Expose-Headers': 'Retry-After',
          },
          body: JSON.stringify({
            error: 'AI service is temporarily experiencing high demand; please retry shortly',
            code: 'AI_TEMPORARILY_UNAVAILABLE',
          }),
        });
        return;
      }
      await route.continue();
    });

    const draftText = 'E2E retry after transient 503!';
    const composer = page.locator('#chat-composer-input');
    await composer.fill(draftText);
    await page.locator('#btn-send-message').click();

    await expect(page.locator('#chat-retry-banner')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('#lounge-error-toast')).toHaveCount(0);
    await expect(composer).toHaveValue(draftText);

    await page.locator('#btn-retry-send').click();
    await expect(page.locator('#chat-retry-banner')).toBeHidden({ timeout: 15000 });
    await expect(page.locator('#chat-message-stream')).toContainText(draftText, {
      timeout: 20000,
    });
    await expect(page.locator('#topbar-turns-value')).toHaveText(/^\s*22\s+\S+/, {
      timeout: 15000,
    });
  });
});
