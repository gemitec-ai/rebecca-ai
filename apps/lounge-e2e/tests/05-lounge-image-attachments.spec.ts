import { expect, test } from '@playwright/test';

const VALID_1X1_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test.describe('Private Lounge CUJ 05: User Image Attachment Upload, BFF Proxy Delivery & Error Toasts', () => {
  test('validates invalid uploads via toast without quota loss, supports image-only send, renders BFF thumbnail, and persists across reload', async ({
    page,
  }) => {
    test.setTimeout(90000);
    const uniqueXId = `e2e_img_${Date.now()}`;

    await page.goto(`/?emuXUser=${uniqueXId}`);
    await expect(page.locator('#btn-switch-to-signup')).toBeVisible({ timeout: 15000 });
    await page.locator('#btn-switch-to-signup').click();
    await page.locator('#disclaimer-scroll-box').evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      el.dispatchEvent(new Event('scroll'));
    });
    await page.locator('#checkbox-disclaimer-consent').check();
    await page.locator('#checkbox-non-eea-eligibility').check();
    await page.locator('#btn-x-signup').click();

    await expect(page.locator('#onboarding-preferences-card')).toBeVisible({ timeout: 20000 });
    await page.locator('#btn-start-lounge').click();
    await expect(page.locator('#chat-message-stream')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('#topbar-turns-value')).toHaveText(/^\s*23\s+\S+/);

    // 1) Invalid SVG upload -> localized #lounge-error-toast without deducting turns
    const fileInput = page.locator('#chat-attachment-input');
    await fileInput.setInputFiles({
      name: 'malicious.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
    });
    await expect(page.locator('#lounge-error-toast')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('#composer-attachment-preview')).toHaveCount(0);
    await expect(page.locator('#topbar-turns-value')).toHaveText(/^\s*23\s+\S+/);

    // 2) Valid PNG shows preview chip + 1-line Layer 3 rights microcopy + remove button
    const validPngBuffer = Buffer.from(VALID_1X1_PNG_BASE64, 'base64');
    await fileInput.setInputFiles({
      name: 'sketch.png',
      mimeType: 'image/png',
      buffer: validPngBuffer,
    });
    await expect(page.locator('#composer-attachment-preview')).toBeVisible({ timeout: 5000 });
    await expect(page.locator('#composer-attachment-rights-hint')).toBeVisible();
    await expect(page.locator('#btn-remove-attachment')).toBeVisible();

    await page.locator('#btn-remove-attachment').click();
    await expect(page.locator('#composer-attachment-preview')).toHaveCount(0);

    // 3) Re-attach valid PNG & submit image-only turn (empty textarea)
    await fileInput.setInputFiles({
      name: 'sketch-final.png',
      mimeType: 'image/png',
      buffer: validPngBuffer,
    });
    await expect(page.locator('#composer-attachment-preview')).toBeVisible();
    await expect(page.locator('#btn-send-message')).toBeEnabled();

    const attachmentImageResponsePromise = page.waitForResponse(
      (res) =>
        res.url().includes('/api/v1/lounge/attachments/') &&
        res.url().endsWith('/image') &&
        res.status() === 200,
    );
    await page.locator('#btn-send-message').click();

    await attachmentImageResponsePromise;
    await expect(page.locator('#composer-attachment-preview')).toHaveCount(0);
    await expect(page.locator('#topbar-turns-value')).toHaveText(/^\s*22\s+\S+/, {
      timeout: 15000,
    });

    const userThumbImg = page.locator('.from-user img.chat-user-attachment-img').first();
    await expect(userThumbImg).toBeVisible({ timeout: 15000 });
    await expect
      .poll(
        () =>
          userThumbImg.evaluate((el: HTMLImageElement) => (el.complete ? el.naturalWidth : 0)),
        { timeout: 10000 },
      )
      .toBeGreaterThan(0);

    // 4) Reload persists thumbnail streamed securely via authenticated BFF proxy
    const reloadImagePromise = page.waitForResponse(
      (res) =>
        res.url().includes('/api/v1/lounge/attachments/') &&
        res.url().endsWith('/image') &&
        res.status() === 200,
    );
    await page.reload();
    await expect(page.locator('#chat-message-stream')).toBeVisible({ timeout: 20000 });
    await reloadImagePromise;

    const reloadedThumb = page.locator('.from-user img.chat-user-attachment-img').first();
    await expect(reloadedThumb).toBeVisible({ timeout: 15000 });
    await expect
      .poll(
        () =>
          reloadedThumb.evaluate((el: HTMLImageElement) => (el.complete ? el.naturalWidth : 0)),
        { timeout: 10000 },
      )
      .toBeGreaterThan(0);
    await expect(page.locator('#topbar-turns-value')).toHaveText(/^\s*22\s+\S+/);
  });
});
