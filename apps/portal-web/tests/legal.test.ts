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

describe('Static Legal HTML Governance Disclosures (#625)', () => {
  const parser = new DOMParser();
  const legalDoc = parser.parseFromString(
    fs.readFileSync(path.resolve(__dirname, '../legal.html'), 'utf8'),
    'text/html',
  );
  const privacyDoc = parser.parseFromString(
    fs.readFileSync(path.resolve(__dirname, '../privacy.html'), 'utf8'),
    'text/html',
  );

  it('uses understated, uniform Tokushoho Art. 11 disclosure-on-request wording across operator name, address, and phone rows (JA & EN)', () => {
    const rows = Array.from(legalDoc.querySelectorAll('.tokushoho-table tbody tr'));
    const sellerRow = rows.find((row) =>
      row.querySelector('th')?.textContent?.includes('販売業者（屋号・運営）'),
    );
    expect(sellerRow).toBeDefined();
    const sellerText = sellerRow?.querySelector('td')?.textContent ?? '';
    expect(sellerText).toContain('{{LEGAL_OPERATOR_NAME}}');
    expect(sellerText).not.toContain('本名');
    expect(sellerText).not.toContain('第11条ただし書');

    const expectedDisclosureRows = ['事業者氏名・代表責任者', '所在地', '電話番号'];
    for (const label of expectedDisclosureRows) {
      const targetRow = rows.find((row) => row.querySelector('th')?.textContent?.includes(label));
      expect(targetRow).toBeDefined();
      const cellText = targetRow?.querySelector('td')?.textContent ?? '';
      expect(cellText).toContain(
        'お取引・ご利用に際し下記お問い合わせ窓口宛にご請求があった場合、遅滞なく電子メール等で開示します',
      );
      expect(cellText).toContain(
        'Disclosed without delay by email or equivalent electronic means upon request via the contact channel below in connection with using or purchasing the Services',
      );
    }
  });

  it('removes erroneous FIPA/statute clutter, fixes section headings, and discloses X Corp., OECD safeguards, and styled PPC links in privacy.html', () => {
    const fullText = privacyDoc.documentElement.textContent ?? '';
    expect(fullText).not.toMatch(/\bFIPA\b/i);
    expect(fullText).not.toContain('GLBA');
    expect(fullText).not.toContain('HIPAA');

    const sections = Array.from(privacyDoc.querySelectorAll('section.legal-section'));
    const section1 = sections.find(
      (section) => section.querySelector('.section-num')?.textContent?.trim() === '01',
    );
    expect(section1?.querySelector('.t-ja')?.textContent?.trim()).toBe('取得する情報');
    expect(section1?.querySelector('.t-en')?.textContent?.trim()).toBe('Information Collected');

    const section2 = sections.find(
      (section) => section.querySelector('.section-num')?.textContent?.trim() === '02',
    );
    expect(section2?.querySelector('.t-ja')?.textContent?.trim()).toBe('利用目的');

    const section4 = sections.find(
      (section) => section.querySelector('.section-num')?.textContent?.trim() === '04',
    );
    expect(section4).toBeDefined();

    const jaBlock = section4?.querySelector('.block-ja');
    const enBlock = section4?.querySelector('.block-en');
    expect(jaBlock).not.toBeNull();
    expect(enBlock).not.toBeNull();

    const ppcUrl = 'https://www.ppc.go.jp/personalinfo/legal/kaiseihogohou/#gaikoku';
    for (const block of [jaBlock, enBlock]) {
      const text = block?.textContent ?? '';
      expect(text).toContain('X Corp.');
      expect(text).toContain('Google LLC / Firebase');
      expect(text).toContain('Stripe, Inc.');
      expect(text).toContain('OECD');

      const ppcAnchor = block?.querySelector<HTMLAnchorElement>(`a[href="${ppcUrl}"]`);
      expect(ppcAnchor).not.toBeNull();
      expect(ppcAnchor?.classList.contains('legal-link')).toBe(true);
      expect(ppcAnchor?.getAttribute('target')).toBe('_blank');
      expect(ppcAnchor?.getAttribute('rel')).toBe('noopener noreferrer');
    }

    expect(jaBlock?.textContent ?? '').toContain('各事業者に該当するセキュリティ認証への準拠等');
  });
});
