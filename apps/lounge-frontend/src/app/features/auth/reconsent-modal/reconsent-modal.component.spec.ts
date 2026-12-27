import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { LOUNGE_LANGUAGE_OPTIONS } from '../../../core/i18n';
import { LoungeFacadeService } from '../../../core/services/lounge-facade.service';
import {
  InMemoryLoungeBffFake,
  createSyntheticAccountSummary,
  flushMicrotasks,
  provideInMemoryLoungeBff,
  queryRequired,
} from '../../../testing/lounge-test-fixtures.helpers';
import { ReconsentModalComponent } from './reconsent-modal.component';

describe('ReconsentModalComponent (native <dialog> gate)', () => {
  let fakeBff: InMemoryLoungeBffFake;
  let fixture: ComponentFixture<ReconsentModalComponent>;
  let facade: LoungeFacadeService;

  beforeEach(async () => {
    fakeBff = new InMemoryLoungeBffFake();
    await TestBed.configureTestingModule({
      imports: [ReconsentModalComponent],
      providers: [provideZonelessChangeDetection(), ...provideInMemoryLoungeBff(fakeBff)],
    }).compileComponents();

    facade = TestBed.inject(LoungeFacadeService);
    await facade.ready;

    fixture = TestBed.createComponent(ReconsentModalComponent);
    fixture.componentRef.setInput('languageOptions', LOUNGE_LANGUAGE_OPTIONS);
    await fixture.whenStable();
    fixture.detectChanges();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('opens a native modal <dialog> without redundant ARIA dialog roles and blocks Escape dismissal', () => {
    const dialog = queryRequired<HTMLDialogElement>(fixture, '#reconsent-modal');
    expect(dialog.tagName).toBe('DIALOG');
    expect(dialog.getAttribute('role')).toBeNull();
    expect(dialog.getAttribute('aria-modal')).toBeNull();
    expect(dialog.hasAttribute('open')).toBe(true);

    const cancelEvent = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(cancelEvent);
    expect(cancelEvent.defaultPrevented).toBe(true);

    dialog.returnValue = 'stale';
    dialog.dispatchEvent(new Event('close'));
    expect(dialog.returnValue).toBe('');
  });

  it('requires both terms consent and Phase 1 non-EEA checkbox after scrolling to bottom', async () => {
    const box = queryRequired<HTMLElement>(fixture, '#reconsent-scroll-box');
    const agreeBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-submit-reconsent');
    const chkTerms = queryRequired<HTMLInputElement>(fixture, '#checkbox-reconsent');
    const chkNonEea = queryRequired<HTMLInputElement>(fixture, '#checkbox-reconsent-non-eea');

    expect(agreeBtn.disabled).toBe(true);
    expect(chkTerms.disabled).toBe(true);
    expect(chkNonEea.disabled).toBe(true);

    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelectorAll('#reconsent-scroll-box .disclaimer-clause')).toHaveLength(6);
    const links = Array.from(root.querySelectorAll<HTMLAnchorElement>('.reconsent-legal-links a'));
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      'https://portal.example.com/tos',
      'https://portal.example.com/privacy',
      'https://portal.example.com/legal',
    ]);

    Object.defineProperty(box, 'scrollHeight', { value: 400, configurable: true });
    Object.defineProperty(box, 'clientHeight', { value: 200, configurable: true });
    box.scrollTop = 200;
    box.dispatchEvent(new Event('scroll'));
    await fixture.whenStable();
    fixture.detectChanges();

    chkTerms.checked = true;
    chkTerms.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(agreeBtn.disabled).toBe(true);

    chkNonEea.checked = true;
    chkNonEea.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(agreeBtn.disabled).toBe(false);

    facade.phase2EeaEnabled.set(true);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelectorAll('#reconsent-scroll-box .disclaimer-clause')).toHaveLength(5);
  });

  it('auto-unlocks zero-overflow box on resize and ignores non-element event guards', () => {
    const cmp = fixture.componentInstance;
    cmp.onDisclaimerScroll(new Event('scroll'));
    cmp.onConsentChange(new Event('change'));
    cmp.onNonEeaChange(new Event('change'));

    const box = queryRequired<HTMLElement>(fixture, '#reconsent-scroll-box');
    Object.defineProperty(box, 'clientHeight', { value: 200, configurable: true });
    Object.defineProperty(box, 'scrollHeight', { value: 200, configurable: true });
    cmp.onWindowResize();
    expect(facade.disclaimerScrolledToBottom()).toBe(true);
  });

  it('emits requestDeleteAccount and focuses the delete button on focusDeleteButton()', async () => {
    const emitSpy = jest.fn();
    fixture.componentInstance.requestDeleteAccount.subscribe(emitSpy);

    const deleteBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-reconsent-delete');
    const focusSpy = jest.spyOn(deleteBtn, 'focus');
    deleteBtn.click();
    expect(emitSpy).toHaveBeenCalledTimes(1);

    fixture.componentInstance.focusDeleteButton();
    await flushMicrotasks();
    expect(focusSpy).toHaveBeenCalledTimes(1);
  });

  it('logs out cleanly to AUTH and clears re-consent gate when clicking #btn-reconsent-logout', async () => {
    facade.isReconsentRequired.set(true);
    const logoutSpy = jest.spyOn(fakeBff, 'logout');

    queryRequired<HTMLButtonElement>(fixture, '#btn-reconsent-logout').click();
    await flushMicrotasks();
    await fixture.whenStable();

    expect(logoutSpy).toHaveBeenCalledTimes(1);
    expect(facade.activeView()).toBe('AUTH');
    expect(facade.isReconsentRequired()).toBe(false);
  });

  it('disables #btn-reconsent-delete and shows deletion-held notice when account deletion is held', async () => {
    const summary = createSyntheticAccountSummary();
    facade.accountSummary.set({
      ...summary,
      user: {
        ...summary.user,
        status: 'SUSPENDED',
        suspensionCategory: 'DISPUTE_HOLD',
        isDisputeSuspension: true,
        deletionHeld: true,
      },
    });
    facade.contactEmail.set('support@example.com');
    await fixture.whenStable();
    fixture.detectChanges();

    const deleteBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-reconsent-delete');
    expect(deleteBtn.disabled).toBe(true);
    const notice = queryRequired<HTMLElement>(fixture, '#reconsent-deletion-held-notice');
    expect(notice.textContent).toContain('support@example.com');

    facade.contactEmail.set(null);
    await fixture.whenStable();
    fixture.detectChanges();
    const fallbackLink = notice.querySelector<HTMLAnchorElement>('a');
    expect(fallbackLink?.getAttribute('href')).toBe('https://portal.example.com/legal');
  });
});
