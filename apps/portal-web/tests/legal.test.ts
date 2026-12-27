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

  it('includes Tokushoho Art. 11 disclosure-on-request proviso in the Seller / Operator row (JA & EN)', () => {
    const rows = Array.from(legalDoc.querySelectorAll('.tokushoho-table tbody tr'));
    const sellerRow = rows.find((row) =>
      row.querySelector('th')?.textContent?.includes('販売業者（運営者）'),
    );
    expect(sellerRow).toBeDefined();

    const sellerCellText = sellerRow?.querySelector('td')?.textContent ?? '';
    expect(sellerCellText).toContain('特定商取引法第11条ただし書');
    expect(sellerCellText).toContain('遅滞なく電子メール等で開示');
    expect(sellerCellText).toContain('proviso to Article 11');
    expect(sellerCellText).toContain(
      'disclosed without delay by email or equivalent electronic means upon request',
    );
  });

  it('removes erroneous FIPA reference and discloses X Corp., U.S. framework, and styled PPC links in privacy.html', () => {
    expect(privacyDoc.documentElement.textContent ?? '').not.toMatch(/\bFIPA\b/i);

    const sections = Array.from(privacyDoc.querySelectorAll('section.legal-section'));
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
      expect(text).toContain('CCPA/CPRA');
      expect(text).toContain('APEC CBPR / Global CBPR');

      const ppcAnchor = block?.querySelector<HTMLAnchorElement>(`a[href="${ppcUrl}"]`);
      expect(ppcAnchor).not.toBeNull();
      expect(ppcAnchor?.classList.contains('legal-link')).toBe(true);
      expect(ppcAnchor?.getAttribute('target')).toBe('_blank');
      expect(ppcAnchor?.getAttribute('rel')).toBe('noopener noreferrer');
    }

    expect(jaBlock?.textContent ?? '').toContain('各事業者に該当するものに限る');
  });
});
