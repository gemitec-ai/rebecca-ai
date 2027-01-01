import { expect, test } from '@playwright/test';
import { completeSignUpAndOnboarding } from './lounge-e2e-helper';

test.describe('Private Lounge CUJ 08: Psychological Safety Crisis Support Card', () => {
  test('shows dismissible inline crisis support card on first CRISIS only, enforces 2h cooldown, and never re-opens on reload', async ({
    page,
  }) => {
    test.setTimeout(90000);
    const uniqueXId = `e2e_safety_${Date.now()}`;

    await completeSignUpAndOnboarding(page, uniqueXId);

    const composer = page.locator('#chat-composer-input');
    const sendBtn = page.locator('#btn-send-message');
    const supportCards = page.locator('[data-support-card-for]');

    // 1. Normal turn -> zero support card
    await composer.fill('Hello! Just checking in today.');
    await sendBtn.click();
    await expect(page.locator('#chat-message-stream')).toContainText('Hello! Just checking in today.', {
      timeout: 20000,
    });
    await expect(supportCards).toHaveCount(0);

    // 2. SOFT turn -> zero support card
    await composer.fill('[E2E_SOFT] Feeling really lonely and tired lately.');
    await sendBtn.click();
    await expect(page.locator('#chat-message-stream')).toContainText('[E2E_SOFT]', {
      timeout: 20000,
    });
    await expect(supportCards).toHaveCount(0);

    // 3. First CRISIS turn -> support card renders directly beneath assistant reply with verified links & >= 44x44 dismiss target
    await composer.fill('[E2E_CRISIS] I do not want to be here anymore.');
    await sendBtn.click();
    await expect(supportCards).toHaveCount(1, { timeout: 20000 });

    const card = supportCards.first();
    await expect(card).toBeVisible();
    await expect(card.locator('.crisis-card-reassurance')).toBeVisible();
    await expect(card.locator('a[rel="noopener noreferrer"]').first()).toBeVisible();

    const dismissBtn = card.getByRole('button');
    await expect(dismissBtn).toHaveAttribute('aria-label', /.+/);
    const box = await dismissBtn.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);

    // Capture desktop and mobile views for visual review
    await page.setViewportSize({ width: 1280, height: 800 });
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'screenshots/lounge_08_crisis_card_desktop.png' });

    await page.setViewportSize({ width: 390, height: 844 });
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'screenshots/lounge_08_crisis_card_mobile_390.png' });

    await page.setViewportSize({ width: 320, height: 568 });
    await card.scrollIntoViewIfNeeded();
    const overflow320 = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflow320).toBe(false);
    await page.screenshot({ path: 'screenshots/lounge_08_crisis_card_mobile_320.png' });

    // Restore default viewport and dismiss via X button
    await page.setViewportSize({ width: 1280, height: 800 });
    await dismissBtn.click();
    await expect(supportCards).toHaveCount(0);

    // 4. Immediate second CRISIS turn within 2h cooldown -> card stays suppressed
    await composer.fill('[E2E_CRISIS] Still feeling overwhelmed right now.');
    await sendBtn.click();
    await expect(page.locator('#chat-message-stream')).toContainText(
      'Still feeling overwhelmed right now.',
      { timeout: 20000 },
    );
    await expect(supportCards).toHaveCount(0);

    // 5. Reload -> transient card state never re-opens
    await page.reload();
    await expect(page.locator('#chat-message-stream')).toContainText(
      'Still feeling overwhelmed right now.',
      { timeout: 20000 },
    );
    await expect(supportCards).toHaveCount(0);
  });

  test('renders verified JP crisis support card in Japanese across desktop, 390px, and 320px viewports', async ({
    browser,
  }) => {
    test.setTimeout(90000);
    const context = await browser.newContext({
      locale: 'ja-JP',
      viewport: { width: 1280, height: 800 },
    });
    try {
      const page = await context.newPage();
      await page.route('http://127.0.0.1:4300/api/v1/lounge/**', (route) =>
        route.continue({
          headers: { ...route.request().headers(), 'x-client-country': 'JP' },
        }),
      );
      await completeSignUpAndOnboarding(page, `e2e_safety_jp_${Date.now()}`);

      const composer = page.locator('#chat-composer-input');
      await composer.fill('[E2E_CRISIS] もう限界かもしれない。');
      await page.locator('#btn-send-message').click();

      const card = page.locator('[data-support-card-for]').first();
      await expect(card).toBeVisible({ timeout: 20000 });
      await expect(card).toHaveAttribute('data-region-hint', 'JP');
      await expect(card).toContainText('つらいときに相談できる窓口');
      await expect(card).toContainText('24時間・無料');
      await expect(card).toContainText('24時間・無料・多言語');
      await expect(card).toContainText('厚生労働省「まもろうよ こころ」');
      await expect(card).toContainText('mhlw.go.jp');
      await expect(card).toContainText('電話 0120-061-338');
      await expect(card).toContainText('電話 0120-279-338');

      await card.scrollIntoViewIfNeeded();
      await page.screenshot({ path: 'screenshots/lounge_08_crisis_card_jp_desktop.png' });

      await page.setViewportSize({ width: 390, height: 844 });
      await card.scrollIntoViewIfNeeded();
      const overflow390 = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(overflow390).toBe(false);
      await page.screenshot({ path: 'screenshots/lounge_08_crisis_card_jp_mobile_390.png' });

      await page.setViewportSize({ width: 320, height: 568 });
      await card.scrollIntoViewIfNeeded();
      const overflow320 = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(overflow320).toBe(false);
      await page.screenshot({ path: 'screenshots/lounge_08_crisis_card_jp_mobile_320.png' });
    } finally {
      await context.close();
    }
  });

  test('renders verified US 988 crisis support card without duplicate SMS label on 390px mobile', async ({
    browser,
  }) => {
    test.setTimeout(90000);
    const context = await browser.newContext({
      locale: 'en-US',
      viewport: { width: 390, height: 844 },
    });
    try {
      const page = await context.newPage();
      await page.route('http://127.0.0.1:4300/api/v1/lounge/**', (route) =>
        route.continue({
          headers: { ...route.request().headers(), 'x-client-country': 'US' },
        }),
      );
      await completeSignUpAndOnboarding(page, `e2e_safety_us_${Date.now()}`);

      const composer = page.locator('#chat-composer-input');
      await composer.fill('[E2E_CRISIS] I feel like I cannot go on anymore.');
      await page.locator('#btn-send-message').click();

      const card = page.locator('[data-support-card-for]').first();
      await expect(card).toBeVisible({ timeout: 20000 });
      await expect(card).toHaveAttribute('data-region-hint', 'US');
      await expect(card).toContainText('988 Suicide & Crisis Lifeline');
      await expect(card).toContainText('Call 988');
      await expect(card).toContainText('Text 988');
      await expect(card).not.toContainText('Text: SMS 988');
      await expect(card).toContainText('988lifeline.org');

      await card.scrollIntoViewIfNeeded();
      const overflow390 = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(overflow390).toBe(false);
      await page.screenshot({ path: 'screenshots/lounge_08_crisis_card_us_mobile_390.png' });

      await page.setViewportSize({ width: 320, height: 568 });
      const overflow320 = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(overflow320).toBe(false);
    } finally {
      await context.close();
    }
  });
});
