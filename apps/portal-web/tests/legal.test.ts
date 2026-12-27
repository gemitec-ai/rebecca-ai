import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadLegalContactEmail } from '../src/scripts/legal';

describe('Client Script - Legal Contact Email', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    document.body.innerHTML = `
      <div id="contact-email-wrapper">
        <span id="contact-email-text" style="display:none;"></span>
        <span id="contact-email-note" style="display:none;"></span>
        <span id="contact-email-fallback" style="display:inline;">Contact: Official X (@rebecca_ai_gal)</span>
      </div>
    `;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('should reveal contact email and hide X fallback when plans API provides contactEmail', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        plans: [],
        contactEmail: 'support@example.org',
      }),
    } as Response);

    await loadLegalContactEmail();

    const emailText = document.getElementById('contact-email-text');
    const emailNote = document.getElementById('contact-email-note');
    const emailFallback = document.getElementById('contact-email-fallback');

    expect(emailText?.textContent).toBe('support [at mark] example.org');
    expect(emailText?.style.display).toBe('inline');
    expect(emailNote?.style.display).toBe('block');
    expect(emailFallback?.style.display).toBe('none');
  });

  it('should preserve X contact fallback when response is not ok', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
    } as Response);

    await loadLegalContactEmail();

    const emailText = document.getElementById('contact-email-text');
    const emailFallback = document.getElementById('contact-email-fallback');
    expect(emailText?.textContent).toBe('');
    expect(emailText?.style.display).toBe('none');
    expect(emailFallback?.style.display).toBe('inline');
  });

  it('should keep email hidden when contactEmail is missing in response', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        plans: [],
        contactEmail: null,
      }),
    } as Response);

    await loadLegalContactEmail();

    const emailText = document.getElementById('contact-email-text');
    const emailFallback = document.getElementById('contact-email-fallback');
    expect(emailText?.style.display).toBe('none');
    expect(emailFallback?.style.display).toBe('inline');
  });

  it('should run DOMContentLoaded trigger cleanly', () => {
    document.dispatchEvent(new Event('DOMContentLoaded'));
  });

  it('should run safely even if DOM target elements are missing', async () => {
    document.body.innerHTML = '';
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        plans: [],
        contactEmail: 'hello@example.com',
      }),
    } as Response);

    await expect(loadLegalContactEmail()).resolves.toBeUndefined();
  });

  it('should gracefully handle fetch rejection while preserving fallback contact channel', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('Network error'));
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    await loadLegalContactEmail();

    expect(warnSpy).toHaveBeenCalledWith('[Legal] Failed to load contact email:', expect.any(Error));
    expect(document.getElementById('contact-email-text')?.style.display).toBe('none');
    expect(document.getElementById('contact-email-fallback')?.style.display).toBe('inline');
    warnSpy.mockRestore();
  });
});

describe('Static Legal HTML Governance Disclosures (#625 & Legal Audit)', () => {
  const parser = new DOMParser();
  const legalDoc = parser.parseFromString(
    fs.readFileSync(path.resolve(__dirname, '../legal.html'), 'utf8'),
    'text/html',
  );
  const privacyDoc = parser.parseFromString(
    fs.readFileSync(path.resolve(__dirname, '../privacy.html'), 'utf8'),
    'text/html',
  );
  const tosDoc = parser.parseFromString(
    fs.readFileSync(path.resolve(__dirname, '../tos.html'), 'utf8'),
    'text/html',
  );

  it('renders understated Tokushoho Art. 11 rows, clickable fallback, territorial scope, and 6-month PSA ceiling in legal.html', () => {
    const rows = Array.from(legalDoc.querySelectorAll('.tokushoho-table tbody tr'));
    const sellerRow = rows.find((row) =>
      row.querySelector('th')?.textContent?.includes('販売業者（屋号・運営）'),
    );
    expect(sellerRow).toBeDefined();
    const sellerText = sellerRow?.querySelector('td')?.textContent ?? '';
    expect(sellerText).toContain('{{LEGAL_OPERATOR_NAME}}');
    expect(sellerText).not.toContain('本名');
    expect(sellerText).not.toContain('第11条ただし書');

    for (const label of ['事業者氏名・代表責任者', '所在地', '電話番号']) {
      const targetRow = rows.find((row) => row.querySelector('th')?.textContent?.includes(label));
      expect(targetRow).toBeDefined();
      const cellText = targetRow?.querySelector('td')?.textContent ?? '';
      expect(cellText).toContain(
        '下記お問い合わせ窓口宛にご請求があった場合、遅滞なく電子メール等で開示します',
      );
      expect(cellText).toContain(
        'Disclosed without delay by email or equivalent electronic means upon request via the contact channel below',
      );
    }

    const fallbackLink = legalDoc.querySelector<HTMLAnchorElement>('#contact-email-fallback a[href="{{X_URL}}"]');
    expect(fallbackLink).not.toBeNull();
    expect(fallbackLink?.classList.contains('legal-link')).toBe(true);
    expect(fallbackLink?.getAttribute('rel')).toBe('noopener noreferrer');

    const legalText = legalDoc.documentElement.textContent ?? '';
    expect(legalText).toContain('発行から6か月以内');
    expect(legalText).not.toContain('180日以内');
    expect(legalText).toContain('欧州経済領域（EEA）・英国・スイス');
    expect(legalText).not.toContain('非EEA圏USD');
  });

  it('ensures privacy.html complies with APPI Arts. 28 & 32(1) and removes mis-citations and raw internal identifiers', () => {
    const fullText = privacyDoc.documentElement.textContent ?? '';
    expect(fullText).not.toMatch(/\bFIPA\b/i);
    expect(fullText).not.toContain('GLBA');
    expect(fullText).not.toContain('HIPAA');
    expect(fullText).not.toContain('search_web');
    expect(fullText).not.toContain('customers.del');
    expect(fullText).not.toContain('lounge_trial_grants');
    expect(fullText).not.toContain('個人情報保護法第35条');
    expect(fullText).toContain('未払い残高');
    expect(fullText).toContain('unpaid balances');

    const sections = Array.from(privacyDoc.querySelectorAll('section.legal-section'));
    const findSection = (num: string): Element | undefined =>
      sections.find((s) => s.querySelector('.section-num')?.textContent?.trim() === num);

    expect(findSection('01')?.querySelector('.t-ja')?.textContent?.trim()).toBe('取得する情報');
    expect(findSection('02')?.querySelector('.t-ja')?.textContent?.trim()).toBe('利用目的');
    expect(findSection('03')?.textContent ?? '').toContain('担当者による確認');
    expect(findSection('03')?.textContent ?? '').toContain('human reviewers');

    const section4 = findSection('04');
    expect(section4).toBeDefined();
    const jaBlock = section4?.querySelector('.block-ja');
    const enBlock = section4?.querySelector('.block-en');
    const ppcUrl = 'https://www.ppc.go.jp/personalinfo/legal/kaiseihogohou/#gaikoku';
    for (const block of [jaBlock, enBlock]) {
      const text = block?.textContent ?? '';
      expect(text).toContain('X Corp.');
      expect(text).toContain('Google LLC / Firebase');
      expect(text).toContain('Stripe, Inc.');
      expect(text).toContain('OECD');
      const ppcAnchor = block?.querySelector<HTMLAnchorElement>(`a[href="${ppcUrl}"]`);
      expect(ppcAnchor?.classList.contains('legal-link')).toBe(true);
      expect(ppcAnchor?.getAttribute('target')).toBe('_blank');
      expect(ppcAnchor?.getAttribute('rel')).toBe('noopener noreferrer');
    }
    expect(jaBlock?.textContent ?? '').toContain('スイス');
    expect(enBlock?.textContent ?? '').toContain('Switzerland');

    const section8 = findSection('08');
    expect(section8).toBeDefined();
    expect(section8?.textContent ?? '').toContain('安全管理措置');
    expect(section8?.textContent ?? '').toContain('開示・訂正・削除・利用停止等');
    expect(section8?.textContent ?? '').toContain('苦情・お問い合わせ窓口');
    expect(section8?.querySelector('a[href="/legal"]')?.classList.contains('legal-link')).toBe(true);
  });

  it('removes mis-citations, patch relics, internal IDs, and blanket negligence exemptions in tos.html', () => {
    const tosText = tosDoc.documentElement.textContent ?? '';
    expect(tosText).not.toContain('消費者契約法第8条第3項');
    expect(tosText).not.toContain('対象外地域はUSD');
    expect(tosText).not.toContain('本変更前に付与・購入された');
    expect(tosText).not.toContain('非PIIハッシュ');
    expect(tosText).not.toContain('disclaimerVersion');
    expect(tosText).not.toContain('lounge_trial_grants');
    expect(tosText).toContain('運営者の責めに帰すべき事由による場合（第2条第4項の範囲で責任を負います）');
    expect(tosText).toContain('損害賠償および返金の扱い');
  });
});
