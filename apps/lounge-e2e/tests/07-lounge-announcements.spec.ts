import * as crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import { completeSignUpAndOnboarding } from './lounge-e2e-helper';

const FIRESTORE_BASE =
  'http://127.0.0.1:8080/v1/projects/rebecca-ai-gal-local/databases/(default)/documents';
const WEBHOOK_SECRET = 'whsec_e2e_test_secret';

function signWebhookBody(rawBody: string): string {
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto
    .createHmac('sha256', WEBHOOK_SECRET)
    .update(`${ts}.${rawBody}`, 'utf8')
    .digest('hex');
  return `t=${ts},v1=${sig}`;
}

async function seedAnnouncementDoc(
  docId: string,
  fields: Record<string, unknown>,
): Promise<void> {
  const res = await fetch(`${FIRESTORE_BASE}/lounge_announcements/${encodeURIComponent(docId)}`, {
    method: 'PATCH',
    headers: {
      Authorization: 'Bearer owner',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields }),
  });
  if (!res.ok) {
    throw new Error(`Failed to seed announcement ${docId}: ${res.status} ${await res.text()}`);
  }
}

async function deleteFirestoreDoc(collection: string, docId: string): Promise<void> {
  await fetch(`${FIRESTORE_BASE}/${collection}/${encodeURIComponent(docId)}`, {
    method: 'DELETE',
    headers: { Authorization: 'Bearer owner' },
  });
}

interface FirestoreFieldValue {
  readonly stringValue?: string;
}

interface FirestoreDocument {
  readonly name: string;
  readonly fields?: Record<string, FirestoreFieldValue>;
}

async function queryEmulatorCollection(collectionName: string): Promise<FirestoreDocument[]> {
  const res = await fetch(`${FIRESTORE_BASE}/${collectionName}?pageSize=100`, {
    headers: { Authorization: 'Bearer owner' },
  });
  if (!res.ok) {
    throw new Error(`Firestore emulator read failed (${collectionName}): ${res.status}`);
  }
  const json = (await res.json()) as { readonly documents?: FirestoreDocument[] };
  return json.documents ?? [];
}

test.describe('Private Lounge CUJ 07: Multi-Language Announcements Modal, History & SUSPENDED Continuity', () => {
  test('orders IMPORTANT first, respects Read later & Escape, marks read with reload persistence, and stays accessible while SUSPENDED', async ({
    page,
  }) => {
    test.setTimeout(120000);
    const runId = Date.now();
    const uniqueXId = `e2e_ann_${runId}`;
    const importantId = `e2e_ann_important_${runId}`;
    const infoId = `e2e_ann_info_${runId}`;
    let userUid: string | undefined;

    try {
      await completeSignUpAndOnboarding(page, uniqueXId);

      // Resolve UID so we can clean up read receipts in finally.
      const userDocs = await queryEmulatorCollection('lounge_users');
      const userDoc = userDocs.find((d) => d.fields?.['xUserId']?.stringValue === uniqueXId);
      expect(userDoc).toBeDefined();
      userUid = userDoc!.name.split('/').pop()!;

      // Seed announcements AFTER sign-up so publishedAt > user.createdAt is strictly guaranteed.
      const infoPublishedAt = new Date(Date.now() + 2000).toISOString();
      const importantPublishedAt = new Date(Date.now() + 1000).toISOString();

      await seedAnnouncementDoc(importantId, {
        sourceLocale: { stringValue: 'ja' },
        translations: {
          mapValue: {
            fields: {
              ja: {
                mapValue: {
                  fields: {
                    title: { stringValue: `重要メンテナンス ${runId}` },
                    content: {
                      stringValue:
                        'スケジュール詳細:\n\n| 項目 | 時間 |\n| --- | --- |\n| メンテ | 02:00 |\n\n[詳細ページ](https://example.com/status)',
                    },
                  },
                },
              },
              en: {
                mapValue: {
                  fields: {
                    title: { stringValue: `Important Maintenance ${runId}` },
                    content: {
                      stringValue:
                        'Schedule:\n\n| Item | Time |\n| --- | --- |\n| Window | 02:00 |\n\n[Status](https://example.com/status)',
                    },
                  },
                },
              },
              th: {
                mapValue: {
                  fields: {
                    title: { stringValue: `ปิดปรับปรุงสำคัญ ${runId}` },
                    content: { stringValue: 'รายละเอียด: [สถานะ](https://example.com/status)' },
                  },
                },
              },
            },
          },
        },
        severity: { stringValue: 'IMPORTANT' },
        isPublished: { booleanValue: true },
        publishedAt: { timestampValue: importantPublishedAt },
        createdAt: { timestampValue: importantPublishedAt },
        updatedAt: { timestampValue: importantPublishedAt },
      });

      await seedAnnouncementDoc(infoId, {
        sourceLocale: { stringValue: 'ja' },
        translations: {
          mapValue: {
            fields: {
              ja: {
                mapValue: {
                  fields: {
                    title: { stringValue: `新機能のご案内 ${runId}` },
                    content: { stringValue: '新しいお知らせ機能を追加しました。' },
                  },
                },
              },
            },
          },
        },
        severity: { stringValue: 'INFO' },
        isPublished: { booleanValue: true },
        publishedAt: { timestampValue: infoPublishedAt },
        createdAt: { timestampValue: infoPublishedAt },
        updatedAt: { timestampValue: infoPublishedAt },
      });

      // 1. Reload -> startup unread dialog opens with IMPORTANT FIRST (even though INFO is newer).
      await page.reload();
      const dialog = page.locator('#announcement-modal-dialog');
      await expect(dialog).toBeVisible({ timeout: 20000 });
      await expect(page.locator('#announcement-modal-stepper')).toContainText('1 / 2');
      await expect(page.locator('#announcement-modal-title')).toContainText(
        new RegExp(`(重要メンテナンス|Important Maintenance) ${runId}`),
      );
      await expect(page.locator('#announcement-modal-body table')).toBeVisible();
      const externalLink = page.locator('#announcement-modal-body a');
      await expect(externalLink).toHaveAttribute('target', '_blank');
      await expect(externalLink).toHaveAttribute('rel', 'noopener noreferrer');

      // 2. "Read later" closes dialog WITHOUT marking read; unread badge stays 2.
      await page.locator('#btn-announcement-read-later').click();
      await expect(dialog).toBeHidden();
      await expect(page.locator('#hamburger-unread-dot')).toBeVisible();
      await page.locator('#btn-hamburger').click();
      await expect(page.locator('#nav-announcements-unread-badge')).toHaveText('2');
      await page.locator('#btn-close-sidebar').click();

      // 3. Reload -> Escape key closes dialog WITHOUT marking read; unread badge stays 2.
      await page.reload();
      await expect(dialog).toBeVisible({ timeout: 20000 });
      await expect(page.locator('#announcement-modal-stepper')).toContainText('1 / 2');
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(page.locator('#hamburger-unread-dot')).toBeVisible();

      // 4. Open Announcements history view, inspect both cards, mark IMPORTANT read -> badge becomes 1.
      await page.locator('#btn-hamburger').click();
      await page.locator('#nav-btn-announcements').click();
      await expect(page.locator('#announcements-view')).toBeVisible({ timeout: 10000 });
      const importantCard = page.locator(`#announcement-card-${importantId}`);
      const infoCard = page.locator(`#announcement-card-${infoId}`);
      await expect(importantCard).toHaveClass(/is-unread/);
      await expect(infoCard).toHaveClass(/is-unread/);

      await importantCard.click();
      await expect(dialog).toBeVisible();
      const markReadImportant = page.waitForResponse(
        (res) =>
          res.request().method() === 'POST' &&
          res.url().endsWith(`/api/v1/lounge/announcements/${importantId}/read`) &&
          res.status() === 200,
      );
      await page.locator('#btn-announcement-mark-read').click();
      await markReadImportant;
      await expect(dialog).toBeHidden();
      await expect(importantCard).not.toHaveClass(/is-unread/);

      // 4b. Re-open already-read announcement -> shows simple Close button & aria-label (no "Read later" / "Mark read").
      await importantCard.click();
      await expect(dialog).toBeVisible();
      await expect(page.locator('#btn-announcement-close')).toBeVisible();
      await expect(page.locator('#btn-announcement-close')).toHaveText(/^\s*(閉じる|Close)\s*$/);
      await expect(page.locator('#btn-announcement-read-later')).toHaveCount(0);
      await expect(page.locator('#btn-announcement-mark-read')).toHaveCount(0);
      await expect(page.locator('#btn-close-announcement-modal')).toHaveAttribute(
        'aria-label',
        /^(閉じる|Close)$/,
      );
      await page.locator('#btn-announcement-close').click();
      await expect(dialog).toBeHidden();

      // 5. Reload -> remaining INFO announcement pops up alone (no stepper) -> mark read -> badge cleared.
      await page.reload();
      await expect(dialog).toBeVisible({ timeout: 20000 });
      await expect(page.locator('#announcement-modal-stepper')).toHaveCount(0);
      await expect(page.locator('#announcement-modal-title')).toContainText(
        `新機能のご案内 ${runId}`,
      );
      const markReadInfo = page.waitForResponse(
        (res) =>
          res.request().method() === 'POST' &&
          res.url().endsWith(`/api/v1/lounge/announcements/${infoId}/read`) &&
          res.status() === 200,
      );
      await page.locator('#btn-announcement-mark-read').click();
      await markReadInfo;
      await expect(dialog).toBeHidden();
      await expect(page.locator('#hamburger-unread-dot')).toHaveCount(0);

      // 6. Reload -> no popup opens once all announcements are read.
      await page.reload();
      await expect(page.locator('#chat-message-stream')).toBeVisible({ timeout: 20000 });
      await expect(dialog).toBeHidden();
      await expect(page.locator('#hamburger-unread-dot')).toHaveCount(0);

      // 7. Purchase Charge Ticket, trigger signed charge.dispute.created webhook -> SUSPENDED user
      //    still accesses Announcements history read-only.
      await page.locator('#btn-topbar-billing').click();
      await page.locator('#btn-select-product-CHARGE_TICKET_100').click();
      await page.locator('#chk-precheckout-disclosure').check();
      await page.locator('#chk-precheckout-autorenew').check();
      await page.locator('#chk-precheckout-adult').check();
      await page.locator('#btn-precheckout-proceed').click();
      await expect(page.locator('#topbar-turns-value')).toHaveText(/^\s*123\s+\S+/, {
        timeout: 15000,
      });

      const subDocs = await queryEmulatorCollection('lounge_subscriptions');
      const subDoc = subDocs.find((d) => d.name.endsWith(`/${userUid}`));
      const stripeCustomerId = subDoc?.fields?.['stripeCustomerId']?.stringValue ?? '';
      const lotDocs = await queryEmulatorCollection('lounge_credit_lots');
      const paidLotDoc = lotDocs.find(
        (d) =>
          d.fields?.['uid']?.stringValue === userUid &&
          d.fields?.['productId']?.stringValue === 'CHARGE_TICKET_100',
      );
      const paidPiId = paidLotDoc?.fields?.['stripePaymentIntentId']?.stringValue ?? '';
      expect(stripeCustomerId).toMatch(/^cus_/);
      expect(paidPiId).toMatch(/^pi_/);

      const rawDisputeBody = JSON.stringify({
        id: `evt_disp_ann_${runId}`,
        type: 'charge.dispute.created',
        data: {
          object: {
            id: `dp_ann_${runId}`,
            payment_intent: paidPiId,
            customer: stripeCustomerId,
          },
        },
      });
      const hookRes = await page.request.post('http://127.0.0.1:8083/api/v1/lounge/webhooks/stripe', {
        headers: {
          'Content-Type': 'application/json',
          'stripe-signature': signWebhookBody(rawDisputeBody),
        },
        data: rawDisputeBody,
      });
      expect(hookRes.status()).toBe(200);

      await page.reload();
      await expect(page.locator('#topbar-suspended-value')).toBeVisible({ timeout: 20000 });
      await page.locator('#btn-hamburger').click();
      await page.locator('#nav-btn-announcements').click();
      await expect(page.locator('#announcements-view')).toBeVisible({ timeout: 10000 });
      await expect(page.locator(`#announcement-card-${importantId}`)).toBeVisible();
      await expect(page.locator(`#announcement-card-${infoId}`)).toBeVisible();
    } finally {
      const cleanupTasks: Promise<void>[] = [
        deleteFirestoreDoc('lounge_announcements', importantId),
        deleteFirestoreDoc('lounge_announcements', infoId),
      ];
      if (userUid) {
        cleanupTasks.push(deleteFirestoreDoc('lounge_announcement_reads', `${userUid}_${importantId}`));
        cleanupTasks.push(deleteFirestoreDoc('lounge_announcement_reads', `${userUid}_${infoId}`));
      }
      await Promise.all(cleanupTasks);
    }
  });

  test('shows pre-signup targetAudience=ALL announcement to newly signed-up user while excluding EXISTING_ONLY', async ({
    page,
  }) => {
    test.setTimeout(90000);
    const runId = Date.now();
    const uniqueXId = `e2e_ann_new_${runId}`;
    const preSignupAllId = `e2e_ann_pre_all_${runId}`;
    const preSignupExistingId = `e2e_ann_pre_existing_${runId}`;
    let userUid: string | undefined;

    try {
      const publishedBeforeSignup = new Date(Date.now() - 60 * 60_000).toISOString();
      await seedAnnouncementDoc(preSignupAllId, {
        sourceLocale: { stringValue: 'ja' },
        translations: {
          mapValue: {
            fields: {
              ja: {
                mapValue: {
                  fields: {
                    title: { stringValue: `新規向け重要通知 ${runId}` },
                    content: { stringValue: '新規登録ユーザーにも表示されます。' },
                  },
                },
              },
              en: {
                mapValue: {
                  fields: {
                    title: { stringValue: `Welcome Notice ${runId}` },
                    content: { stringValue: 'Visible to newly signed-up users.' },
                  },
                },
              },
            },
          },
        },
        severity: { stringValue: 'IMPORTANT' },
        targetAudience: { stringValue: 'ALL' },
        isPublished: { booleanValue: true },
        publishedAt: { timestampValue: publishedBeforeSignup },
        createdAt: { timestampValue: publishedBeforeSignup },
        updatedAt: { timestampValue: publishedBeforeSignup },
      });

      await seedAnnouncementDoc(preSignupExistingId, {
        sourceLocale: { stringValue: 'ja' },
        translations: {
          mapValue: {
            fields: {
              ja: {
                mapValue: {
                  fields: {
                    title: { stringValue: `既存限定通知 ${runId}` },
                    content: { stringValue: '新規登録ユーザーには自動表示されません。' },
                  },
                },
              },
            },
          },
        },
        severity: { stringValue: 'INFO' },
        targetAudience: { stringValue: 'EXISTING_ONLY' },
        isPublished: { booleanValue: true },
        publishedAt: { timestampValue: publishedBeforeSignup },
        createdAt: { timestampValue: publishedBeforeSignup },
        updatedAt: { timestampValue: publishedBeforeSignup },
      });

      await completeSignUpAndOnboarding(page, uniqueXId);

      const userDocs = await queryEmulatorCollection('lounge_users');
      const userDoc = userDocs.find((d) => d.fields?.['xUserId']?.stringValue === uniqueXId);
      expect(userDoc).toBeDefined();
      userUid = userDoc!.name.split('/').pop()!;

      const dialog = page.locator('#announcement-modal-dialog');
      await expect(dialog).toBeVisible({ timeout: 20000 });
      await expect(page.locator('#announcement-modal-stepper')).toHaveCount(0);
      await expect(page.locator('#announcement-modal-title')).toContainText(
        new RegExp(`(新規向け重要通知|Welcome Notice) ${runId}`),
      );

      const markReadAll = page.waitForResponse(
        (res) =>
          res.request().method() === 'POST' &&
          res.url().endsWith(`/api/v1/lounge/announcements/${preSignupAllId}/read`) &&
          res.status() === 200,
      );
      await page.locator('#btn-announcement-mark-read').click();
      await markReadAll;
      await expect(dialog).toBeHidden();
      await expect(page.locator('#hamburger-unread-dot')).toHaveCount(0);
    } finally {
      const cleanupTasks: Promise<void>[] = [
        deleteFirestoreDoc('lounge_announcements', preSignupAllId),
        deleteFirestoreDoc('lounge_announcements', preSignupExistingId),
      ];
      if (userUid) {
        cleanupTasks.push(
          deleteFirestoreDoc('lounge_announcement_reads', `${userUid}_${preSignupAllId}`),
        );
        cleanupTasks.push(
          deleteFirestoreDoc('lounge_announcement_reads', `${userUid}_${preSignupExistingId}`),
        );
      }
      await Promise.all(cleanupTasks);
    }
  });
});
