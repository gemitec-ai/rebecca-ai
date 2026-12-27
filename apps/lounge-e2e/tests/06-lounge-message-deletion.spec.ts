import { expect, test } from '@playwright/test';

const VALID_1X1_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test.describe('Private Lounge CUJ 06: User-Sent Message Deletion with Tombstone Placeholder', () => {
  test('confirms deletion in alertdialog, renders tombstone, removes attachment, persists across reload, and preserves scroll position', async ({
    page,
  }) => {
    test.setTimeout(120000);
    const uniqueXId = `e2e_del_${Date.now()}`;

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

    // Send first user message WITH image attachment (target for deletion).
    const validPngBuffer = Buffer.from(VALID_1X1_PNG_BASE64, 'base64');
    await page.locator('#chat-attachment-input').setInputFiles({
      name: 'delete-me.png',
      mimeType: 'image/png',
      buffer: validPngBuffer,
    });
    await page.locator('#chat-composer-input').fill('Accidentally uploaded this image');
    const firstAttachmentPromise = page.waitForResponse(
      (res) =>
        res.url().includes('/api/v1/lounge/attachments/') &&
        res.url().endsWith('/image') &&
        res.status() === 200,
    );
    await page.locator('#btn-send-message').click();
    const firstAttachmentRes = await firstAttachmentPromise;
    const deletedAttachmentUrl = firstAttachmentRes.url();
    const authHeader = firstAttachmentRes.request().headers()['authorization'];
    expect(authHeader).toBeTruthy();
    await expect(page.locator('#topbar-turns-value')).toHaveText(/^\s*22\s+\S+/, {
      timeout: 15000,
    });
    await expect(page.locator('.from-user img.chat-user-attachment-img').first()).toBeVisible({
      timeout: 15000,
    });

    // Send enough subsequent turns to make scrolling non-trivial and verify older-message deletion does not jump scroll.
    const followUpMessages = ['Second turn note', 'Third turn note', 'Fourth turn note', 'Fifth turn note'];
    for (let i = 0; i < followUpMessages.length; i += 1) {
      await page.locator('#chat-composer-input').fill(followUpMessages[i]);
      await page.locator('#btn-send-message').click();
      await expect(page.locator('#topbar-turns-value')).toHaveText(
        new RegExp(`^\\s*${21 - i}\\s+\\S+`),
        { timeout: 15000 },
      );
    }

    // Scroll to top before deleting the first (older) message.
    const stream = page.locator('#chat-message-stream');
    await stream.evaluate((el) => {
      el.scrollTop = 0;
    });

    const firstUserRow = page.locator('.message-row.from-user').first();
    const targetDeleteBtn = firstUserRow.locator('.message-delete-btn');
    await expect(targetDeleteBtn).toBeVisible();
    const targetMessageId = await targetDeleteBtn.getAttribute('data-delete-trigger-id');
    expect(targetMessageId).toBeTruthy();
    await targetDeleteBtn.click();

    // Native alertdialog opens with preview and Cancel focused first.
    const modal = page.locator('#delete-message-modal');
    await expect(modal).toBeVisible();
    await expect(modal).toHaveAttribute('role', 'alertdialog');
    await expect(page.locator('#delete-message-preview')).toContainText(
      'Accidentally uploaded this image',
    );
    await expect(page.locator('#btn-cancel-delete-message')).toBeFocused();

    // Cancel closes dialog without mutating message or quota.
    await page.locator('#btn-cancel-delete-message').click();
    await expect(modal).toBeHidden();
    await expect(firstUserRow).toContainText('Accidentally uploaded this image');
    await expect(page.locator('#topbar-turns-value')).toHaveText(/^\s*18\s+\S+/);

    // Escape key dismisses alertdialog without deleting and restores focus to trigger button.
    await targetDeleteBtn.click();
    await expect(modal).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
    await expect(firstUserRow).toContainText('Accidentally uploaded this image');
    await expect(page.locator('#topbar-turns-value')).toHaveText(/^\s*18\s+\S+/);
    await expect(page.locator(`[data-delete-trigger-id="${targetMessageId}"]`)).toBeFocused();

    // Confirm deletion on older message with attachment.
    await targetDeleteBtn.click();
    await expect(modal).toBeVisible();
    const deleteResPromise = page.waitForResponse(
      (res) =>
        res.request().method() === 'DELETE' &&
        res.url().includes('/api/v1/lounge/session/messages/') &&
        res.status() === 200,
    );
    await page.locator('#btn-confirm-delete-message').click();
    await deleteResPromise;

    await expect(modal).toBeHidden();
    await expect(page.locator(`[data-tombstone-id="${targetMessageId}"]`)).toBeFocused();
    await expect(page.locator('#message-deleted-banner')).toBeVisible({ timeout: 5000 });
    await expect(firstUserRow.locator('.user-bubble.is-deleted')).toBeVisible();
    await expect(firstUserRow).not.toContainText('Accidentally uploaded this image');
    await expect(firstUserRow.locator('img.chat-user-attachment-img')).toHaveCount(0);
    // Consumed turn is NOT refunded.
    await expect(page.locator('#topbar-turns-value')).toHaveText(/^\s*18\s+\S+/);

    // Verify scroll did not jump down to bottom.
    const scrollTopAfterDelete = await stream.evaluate((el) => el.scrollTop);
    expect(scrollTopAfterDelete).toBeLessThan(80);

    // Deleted attachment URL now returns 404 from BFF proxy.
    const deletedImageStatus = await page.evaluate(
      async ({ url, auth }) => {
        const res = await fetch(url, { headers: { Authorization: auth } });
        return res.status;
      },
      { url: deletedAttachmentUrl, auth: authHeader },
    );
    expect(deletedImageStatus).toBe(404);

    // Reload persists the tombstone and removes the delete trigger from it.
    await page.reload();
    await expect(page.locator('#chat-message-stream')).toBeVisible({ timeout: 20000 });
    const reloadedFirstRow = page.locator('.message-row.from-user').first();
    await expect(reloadedFirstRow.locator('.user-bubble.is-deleted')).toBeVisible({
      timeout: 15000,
    });
    await expect(reloadedFirstRow.locator('.message-delete-btn')).toHaveCount(0);
    await expect(reloadedFirstRow.locator('img.chat-user-attachment-img')).toHaveCount(0);
  });
});
