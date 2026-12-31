import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { LOUNGE_LANGUAGE_OPTIONS, LOUNGE_TIMEZONE_OPTIONS } from '../../../core/i18n';
import { LOUNGE_COPY_JA } from '../../../core/i18n/dictionaries/ja';
import { LoungeFacadeService } from '../../../core/services/lounge-facade.service';
import {
  InMemoryLoungeBffFake,
  flushMicrotasks,
  provideInMemoryLoungeBff,
  queryRequired,
} from '../../../testing/lounge-test-fixtures.helpers';
import { EntranceViewComponent } from './entrance-view.component';

describe('EntranceViewComponent', () => {
  let fakeBff: InMemoryLoungeBffFake;
  let fixture: ComponentFixture<EntranceViewComponent>;
  let facade: LoungeFacadeService;

  beforeEach(async () => {
    fakeBff = new InMemoryLoungeBffFake();
    await TestBed.configureTestingModule({
      imports: [EntranceViewComponent],
      providers: [provideZonelessChangeDetection(), ...provideInMemoryLoungeBff(fakeBff)],
    }).compileComponents();

    facade = TestBed.inject(LoungeFacadeService);
    await facade.ready;
    await facade.setLanguage('ja');

    fixture = TestBed.createComponent(EntranceViewComponent);
    fixture.componentRef.setInput('languageOptions', LOUNGE_LANGUAGE_OPTIONS);
    fixture.componentRef.setInput('timezoneOptions', LOUNGE_TIMEZONE_OPTIONS);
    fixture.componentRef.setInput('formattedVersion', 'v1.46.0');
    await fixture.whenStable();
    fixture.detectChanges();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('defaults to SIGNUP tab first (left) and supports roving keyboard focus across auth tabs', () => {
    const tabButtons = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    );
    expect(tabButtons.map((b) => b.id)).toEqual(['tab-signup', 'tab-login']);
    const [signUpTab, loginTab] = tabButtons;
    expect(facade.authMode()).toBe('SIGNUP');
    expect(signUpTab.getAttribute('aria-selected')).toBe('true');

    signUpTab.focus();
    signUpTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(document.activeElement).toBe(loginTab);
    loginTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(document.activeElement).toBe(signUpTab);
    signUpTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(document.activeElement).toBe(loginTab);
    loginTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(document.activeElement).toBe(signUpTab);
    signUpTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    expect(document.activeElement).toBe(signUpTab);
  });

  it('renders a concise login callout with registered-user CTA and omits removed body copy', async () => {
    queryRequired<HTMLButtonElement>(fixture, '#tab-login').click();
    await fixture.whenStable();
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const callout = queryRequired<HTMLElement>(fixture, '.login-callout');
    expect(callout.querySelector('.login-callout-body')).toBeNull();
    expect(queryRequired<HTMLElement>(fixture, '.login-callout-title').textContent?.trim()).toBe(
      LOUNGE_COPY_JA.loginCalloutTitle,
    );
    expect(queryRequired<HTMLButtonElement>(fixture, '#btn-x-login').textContent?.trim()).toBe(
      LOUNGE_COPY_JA.loginCta,
    );
    expect(root.querySelector('.login-panel-body')?.textContent ?? '').not.toContain('復元');
  });

  it('renders inline guidance banner inside Sign Up panel when account-not-found redirect occurs', async () => {
    expect((fixture.nativeElement as HTMLElement).querySelector('#signup-account-not-found-banner')).toBeNull();
    facade.showAccountNotFoundSignUpBanner.set(true);
    await fixture.whenStable();
    fixture.detectChanges();

    const banner = queryRequired<HTMLElement>(fixture, '#signup-account-not-found-banner');
    expect(banner.getAttribute('role')).toBe('status');
    expect(banner.getAttribute('aria-live')).toBe('polite');
    expect(banner.textContent).toContain(LOUNGE_COPY_JA.loginAccountNotFoundBanner);
  });

  it('renders 6 disclaimer clauses, 3 safe legal links, and omits native select or forbidden UI text', async () => {
    expect(facade.authMode()).toBe('SIGNUP');
    await fixture.whenStable();
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const text = root.textContent ?? '';
    expect(text).not.toContain('STEP 01');
    expect(text).not.toContain('暗号化');
    expect(text).not.toContain('ONE-WAY X SYNC');
    expect(text).not.toContain('DB ISOLATED');
    expect(root.querySelector('select')).toBeNull();
    expect(text).toContain(LOUNGE_COPY_JA.appVersionLabel);
    expect(text).not.toContain('規約バージョン');
    expect(text).toContain('v1.46.0');

    expect(root.querySelectorAll('#disclaimer-scroll-box .disclaimer-clause')).toHaveLength(6);
    const links = Array.from(root.querySelectorAll<HTMLAnchorElement>('.auth-legal-links a'));
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      'https://portal.example.com/tos',
      'https://portal.example.com/privacy',
      'https://portal.example.com/legal',
    ]);
    for (const anchor of links) {
      expect(anchor.getAttribute('rel')).toBe('noopener noreferrer');
    }
  });

  it('gates sign-up checkboxes until disclaimer scroll reaches bottom and auto-unlocks zero-overflow containers', async () => {
    expect(facade.authMode()).toBe('SIGNUP');
    await fixture.whenStable();
    fixture.detectChanges();

    const checkbox = queryRequired<HTMLInputElement>(fixture, '#checkbox-disclaimer-consent');
    const signUpBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-x-signup');
    expect(checkbox.disabled).toBe(true);
    expect(signUpBtn.disabled).toBe(true);

    await facade.submitSignUpWithX();
    expect(facade.errorMessage()).toBe(LOUNGE_COPY_JA.scrollRequiredError);

    // Non-element / non-input event guards
    fixture.componentInstance.onDisclaimerScroll(new Event('scroll'));
    fixture.componentInstance.onConsentChange(new Event('change'));
    fixture.componentInstance.onNonEeaChange(new Event('change'));

    const box = queryRequired<HTMLElement>(fixture, '#disclaimer-scroll-box');
    Object.defineProperty(box, 'clientHeight', { value: 220, configurable: true });
    Object.defineProperty(box, 'scrollHeight', { value: 220, configurable: true });
    fixture.componentInstance.onWindowResize();
    expect(facade.disclaimerScrollProgress()).toBe(100);
    expect(facade.disclaimerScrolledToBottom()).toBe(true);

    facade.disclaimerScrolledToBottom.set(false);
    Object.defineProperty(box, 'scrollTop', { value: 400, configurable: true });
    Object.defineProperty(box, 'clientHeight', { value: 200, configurable: true });
    Object.defineProperty(box, 'scrollHeight', { value: 600, configurable: true });
    box.dispatchEvent(new Event('scroll'));
    await fixture.whenStable();
    fixture.detectChanges();

    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change'));
    const nonEeaCheckbox = queryRequired<HTMLInputElement>(fixture, '#checkbox-non-eea-eligibility');
    nonEeaCheckbox.checked = true;
    nonEeaCheckbox.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(signUpBtn.disabled).toBe(false);
  });

  it('completes sign-up -> ONBOARDING language/timezone confirmation -> CHAT transition', async () => {
    expect(facade.authMode()).toBe('SIGNUP');
    await fixture.whenStable();
    fixture.detectChanges();

    facade.updateDisclaimerScroll(100, 100, 100);
    facade.setDisclaimerChecked(true);
    facade.setNonEeaEligibilityChecked(true);
    await fixture.whenStable();
    fixture.detectChanges();

    queryRequired<HTMLButtonElement>(fixture, '#btn-x-signup').click();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.activeView()).toBe('ONBOARDING');
    const card = queryRequired<HTMLElement>(fixture, '#onboarding-preferences-card');
    expect(card.textContent).toContain('Example Member');
    expect(card.textContent).not.toContain('@example_user');
    expect(card.textContent).toContain('オプション');

    queryRequired<HTMLButtonElement>(fixture, '#btn-start-lounge').click();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.activeView()).toBe('CHAT');
    expect(fakeBff.lastRequestedLanguage).toBe('ja');
  });

  it('shows daily sign-up cap banner, disables sign-up CTA with paused copy, and keeps login tab functional', async () => {
    expect((fixture.nativeElement as HTMLElement).querySelector('#signup-cap-reached-banner')).toBeNull();

    facade.updateDisclaimerScroll(100, 100, 100);
    facade.setDisclaimerChecked(true);
    facade.setNonEeaEligibilityChecked(true);
    facade.dailySignupCapReached.set(true);
    await fixture.whenStable();
    fixture.detectChanges();

    const banner = queryRequired<HTMLElement>(fixture, '#signup-cap-reached-banner');
    expect(banner.getAttribute('role')).toBe('status');
    expect(banner.getAttribute('aria-live')).toBe('polite');
    expect(banner.textContent).toContain(LOUNGE_COPY_JA.signUpCapReachedBanner);

    const signUpBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-x-signup');
    expect(signUpBtn.disabled).toBe(true);
    expect(signUpBtn.textContent?.trim()).toContain(LOUNGE_COPY_JA.signUpPausedBtn);

    const switchBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-cap-switch-to-login');
    switchBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.authMode()).toBe('LOGIN');
    const loginBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-x-login');
    expect(loginBtn.disabled).toBe(false);
    expect(loginBtn.textContent?.trim()).toBe(LOUNGE_COPY_JA.loginCta);
  });

  it('displays paused sign-up banner and button label when signupsPaused is true', async () => {
    facade.signupsPaused.set(true);
    await fixture.whenStable();
    fixture.detectChanges();

    const banner = queryRequired<HTMLElement>(fixture, '#signup-cap-reached-banner');
    expect(banner.textContent).toContain(LOUNGE_COPY_JA.signUpCapReachedBanner);
    const signUpBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-x-signup');
    expect(signUpBtn.disabled).toBe(true);
    expect(signUpBtn.textContent?.trim()).toContain(LOUNGE_COPY_JA.signUpPausedBtn);
  });
});
