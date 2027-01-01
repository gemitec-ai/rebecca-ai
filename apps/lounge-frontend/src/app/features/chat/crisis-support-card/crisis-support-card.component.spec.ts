import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LoungeFacadeService } from '../../../core/services/lounge-facade.service';
import {
  InMemoryLoungeBffFake,
  provideInMemoryLoungeBff,
} from '../../../testing/lounge-test-fixtures.helpers';
import { CrisisSupportCardComponent } from './crisis-support-card.component';

describe('CrisisSupportCardComponent', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  const setup = async (
    regionHint: 'JP' | 'US' | 'GLOBAL',
    lang: 'ja' | 'en' = 'ja',
  ) => {
    const fakeBff = new InMemoryLoungeBffFake();
    await TestBed.configureTestingModule({
      imports: [CrisisSupportCardComponent],
      providers: [provideZonelessChangeDetection(), ...provideInMemoryLoungeBff(fakeBff)],
    }).compileComponents();

    const facade = TestBed.inject(LoungeFacadeService);
    await facade.ready;
    await facade.setLanguage(lang);

    const fixture = TestBed.createComponent(CrisisSupportCardComponent);
    fixture.componentRef.setInput('messageId', 'msg_crisis_01');
    fixture.componentRef.setInput('regionHint', regionHint);
    fixture.detectChanges();
    return { fixture, component: fixture.componentInstance, facade };
  };

  it('renders verified Japanese helplines and reassurance footer for JP region', async () => {
    const { fixture } = await setup('JP', 'ja');
    const el = fixture.nativeElement as HTMLElement;

    expect(el.textContent).toContain('厚生労働省「まもろうよ こころ」');
    expect(el.textContent).toContain('#いのちSOS');
    expect(el.textContent).toContain('よりそいホットライン');
    expect(el.textContent).toContain('※ 会話内容が外部の相談窓口に共有されることはありません（匿名・無料）');

    const mhlwLink = el.querySelector('a[href="https://www.mhlw.go.jp/mamorouyokokoro/"]');
    expect(mhlwLink?.getAttribute('target')).toBe('_blank');
    expect(mhlwLink?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(el.querySelector('a[href="tel:0120061338"]')).not.toBeNull();
    expect(el.querySelector('a[href="tel:0120279338"]')).not.toBeNull();
  });

  it('renders 988 Suicide & Crisis Lifeline tel, sms, and safe web links for US region', async () => {
    const { fixture } = await setup('US', 'en');
    const el = fixture.nativeElement as HTMLElement;

    expect(el.textContent).toContain('988 Suicide & Crisis Lifeline');
    expect(el.textContent).toContain('Your chat history is never shared with external helplines');
    expect(el.querySelector('a[href="tel:988"]')).not.toBeNull();
    expect(el.querySelector('a[href="sms:988"]')).not.toBeNull();

    const webLink = el.querySelector('a[href="https://988lifeline.org/"]');
    expect(webLink?.getAttribute('target')).toBe('_blank');
    expect(webLink?.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('renders Find A Helpline for GLOBAL region and emits messageId on dismiss click', async () => {
    const { fixture, component } = await setup('GLOBAL', 'en');
    const el = fixture.nativeElement as HTMLElement;
    const emittedIds: string[] = [];
    component.dismissed.subscribe((id) => emittedIds.push(id));

    const globalLink = el.querySelector('a[href="https://findahelpline.com/"]');
    expect(globalLink?.getAttribute('target')).toBe('_blank');
    expect(globalLink?.getAttribute('rel')).toBe('noopener noreferrer');

    const dismissBtn = el.querySelector<HTMLButtonElement>('.crisis-card-dismiss-btn');
    expect(dismissBtn?.getAttribute('aria-label')).toBeTruthy();
    dismissBtn?.click();
    expect(emittedIds).toEqual(['msg_crisis_01']);
  });

  it('provides non-empty crisisSupport copy across all 9 supported Lounge locales', async () => {
    const locales = ['ja', 'en', 'de', 'pt', 'es', 'zh-HK', 'vi', 'th', 'ko'] as const;
    const keys = [
      'crisisSupportCardTitle',
      'crisisSupportCardSubtitle',
      'crisisSupportReassuranceNote',
      'crisisSupportDismissAria',
      'crisisSupportCallAction',
      'crisisSupportTextAction',
      'crisisSupportWebsiteAction',
    ] as const;

    const { facade } = await setup('GLOBAL', 'ja');
    for (const locale of locales) {
      await facade.setLanguage(locale);
      for (const key of keys) {
        const value = facade.t(key);
        expect(value.trim().length).toBeGreaterThan(0);
        expect(value).not.toBe(key);
      }
    }
  });
});
