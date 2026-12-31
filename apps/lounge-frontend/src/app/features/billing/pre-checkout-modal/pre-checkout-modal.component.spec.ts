import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { LOUNGE_COPY_EN } from '../../../core/i18n/dictionaries/en';
import { LOUNGE_COPY_JA } from '../../../core/i18n/dictionaries/ja';
import { LoungeFacadeService } from '../../../core/services/lounge-facade.service';
import {
  InMemoryLoungeBffFake,
  createSyntheticCatalog,
  provideInMemoryLoungeBff,
  queryRequired,
} from '../../../testing/lounge-test-fixtures.helpers';
import { PreCheckoutModalComponent } from './pre-checkout-modal.component';

describe('PreCheckoutModalComponent', () => {
  let fakeBff: InMemoryLoungeBffFake;
  let fixture: ComponentFixture<PreCheckoutModalComponent>;
  let facade: LoungeFacadeService;
  const sampleCatalog = createSyntheticCatalog();
  const chargeProduct = sampleCatalog.products[1];
  const subProduct = { ...sampleCatalog.products[2], eligible: true, ineligibleReason: undefined };

  beforeEach(async () => {
    fakeBff = new InMemoryLoungeBffFake();
    await TestBed.configureTestingModule({
      imports: [PreCheckoutModalComponent],
      providers: [provideZonelessChangeDetection(), ...provideInMemoryLoungeBff(fakeBff)],
    }).compileComponents();

    facade = TestBed.inject(LoungeFacadeService);
    jest.spyOn(facade, 'navigateExternalUrl').mockImplementation(() => undefined);
    await facade.ready;

    fixture = TestBed.createComponent(PreCheckoutModalComponent);
    fixture.componentRef.setInput('product', chargeProduct);
    fixture.componentRef.setInput('isEeaResident', false);
    fixture.componentRef.setInput('phase2EeaEnabled', false);
    await fixture.whenStable();
    fixture.detectChanges();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('renders dynamic Portal legal links from /config and resets dialog returnValue on cancel', () => {
    const dialog = queryRequired<HTMLDialogElement>(fixture, '#precheckout-dialog');
    expect(dialog.hasAttribute('open')).toBe(true);

    const links = Array.from(dialog.querySelectorAll<HTMLAnchorElement>('.legal-links-row a')).map(
      (a) => a.getAttribute('href'),
    );
    expect(links).toEqual([
      'https://portal.example.com/tos',
      'https://portal.example.com/privacy',
      'https://portal.example.com/legal',
    ]);

    facade.openPreCheckoutModal(chargeProduct);
    dialog.returnValue = 'dirty';
    const cancelEvent = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(cancelEvent);
    expect(cancelEvent.defaultPrevented).toBe(true);
    expect(dialog.returnValue).toBe('');
    expect(facade.selectedCheckoutProduct()).toBeNull();
  });

  it('enforces all 3 ASCT checkboxes plus EU waiver when enabled before submitting checkout', async () => {
    facade.openPreCheckoutModal(chargeProduct);
    fixture.componentRef.setInput('isEeaResident', true);
    fixture.componentRef.setInput('phase2EeaEnabled', true);
    await fixture.whenStable();
    fixture.detectChanges();

    const proceedBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-precheckout-proceed');
    expect(proceedBtn.disabled).toBe(true);

    for (const selector of [
      '#chk-precheckout-disclosure',
      '#chk-precheckout-autorenew',
      '#chk-precheckout-adult',
    ]) {
      const box = queryRequired<HTMLInputElement>(fixture, selector);
      box.checked = true;
      box.dispatchEvent(new Event('change'));
    }
    await fixture.whenStable();
    fixture.detectChanges();
    expect(proceedBtn.disabled).toBe(true);

    const euBox = queryRequired<HTMLInputElement>(fixture, '#chk-precheckout-eu-waiver');
    euBox.checked = true;
    euBox.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(proceedBtn.disabled).toBe(false);

    proceedBtn.click();
    await fixture.whenStable();
    expect(facade.navigateExternalUrl).toHaveBeenCalledWith(fakeBff.nextCheckoutUrl);
  });

  it('formats subscription monthly suffix and renders inline error alert banner', async () => {
    fixture.componentRef.setInput('product', subProduct);
    facade.errorMessage.set('Temporary checkout error');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(queryRequired<HTMLElement>(fixture, '#precheckout-total-price').textContent).toContain(
      facade.t('billingStandardUnitSuffix'),
    );
    const banner = queryRequired<HTMLElement>(fixture, '#precheckout-error-banner');
    expect(banner.getAttribute('role')).toBe('alert');
    expect(banner.textContent).toContain('Temporary checkout error');
  });

  it('renders strengthened monthly auto-renewal and no-commitment disclosure for STANDARD_MONTHLY', async () => {
    await facade.setLanguage('ja');
    fixture.componentRef.setInput('product', subProduct);
    await fixture.whenStable();
    fixture.detectChanges();

    const summaryTextJa = queryRequired<HTMLElement>(fixture, '.precheckout-summary').textContent ?? '';
    expect(summaryTextJa).toContain(LOUNGE_COPY_JA.preCheckoutTimingMonthly);
    expect(summaryTextJa).toContain('期間の定めなし');
    expect(summaryTextJa).toContain('2回目以降も同額');
    expect(summaryTextJa).toContain(LOUNGE_COPY_JA.preCheckoutCancelMonthly);
    expect(summaryTextJa).toContain('最低利用期間・解約違約金はなく');
    expect(summaryTextJa).toContain(LOUNGE_COPY_JA.billingTabSubscription);

    await facade.setLanguage('en');
    await fixture.whenStable();
    fixture.detectChanges();

    const summaryTextEn = queryRequired<HTMLElement>(fixture, '.precheckout-summary').textContent ?? '';
    expect(summaryTextEn).toContain(LOUNGE_COPY_EN.preCheckoutTimingMonthly);
    expect(summaryTextEn).toContain('no fixed term');
    expect(summaryTextEn).toContain('same amount from the 2nd month onward');
    expect(summaryTextEn).toContain(LOUNGE_COPY_EN.preCheckoutCancelMonthly);
    expect(summaryTextEn).toContain('No minimum commitment or cancellation fee');
    expect(summaryTextEn).toContain(LOUNGE_COPY_EN.billingTabSubscription);
  });

  it('preserves one-time ticket timing and cancellation disclosure copy', async () => {
    await facade.setLanguage('ja');
    fixture.componentRef.setInput('product', chargeProduct);
    await fixture.whenStable();
    fixture.detectChanges();

    const summaryTextJa = queryRequired<HTMLElement>(fixture, '.precheckout-summary').textContent ?? '';
    expect(summaryTextJa).toContain(LOUNGE_COPY_JA.preCheckoutTimingOneTime);
    expect(summaryTextJa).toContain(LOUNGE_COPY_JA.preCheckoutCancelOneTime);
    expect(summaryTextJa).not.toContain('自動更新請求');

    await facade.setLanguage('en');
    await fixture.whenStable();
    fixture.detectChanges();

    const summaryTextEn = queryRequired<HTMLElement>(fixture, '.precheckout-summary').textContent ?? '';
    expect(summaryTextEn).toContain(LOUNGE_COPY_EN.preCheckoutTimingOneTime);
    expect(summaryTextEn).toContain(LOUNGE_COPY_EN.preCheckoutCancelOneTime);
  });

  it('handles null product and non-input change events safely', async () => {
    fixture.componentRef.setInput('product', null);
    await fixture.whenStable();
    fixture.detectChanges();

    const cmp = fixture.componentInstance;
    expect(cmp.productTitle()).toBe('');
    expect(cmp.formattedTotalPrice()).toBe('');
    cmp.onDisclosureChange(new Event('change'));
    cmp.onAutoRenewChange(new Event('change'));
    cmp.onAdultConsentChange(new Event('change'));
    cmp.onEuWaiverChange(new Event('change'));
    await cmp.proceed();
    cmp.cancel();
    expect(facade.selectedCheckoutProduct()).toBeNull();
  });
});
