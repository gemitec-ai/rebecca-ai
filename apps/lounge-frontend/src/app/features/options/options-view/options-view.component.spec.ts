import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { LOUNGE_LANGUAGE_OPTIONS, LOUNGE_TIMEZONE_OPTIONS } from '../../../core/i18n';
import { LoungeFacadeService } from '../../../core/services/lounge-facade.service';
import {
  InMemoryLoungeBffFake,
  flushMicrotasks,
  provideInMemoryLoungeBff,
  queryRequired,
} from '../../../testing/lounge-test-fixtures.helpers';
import { OptionsViewComponent } from './options-view.component';

describe('OptionsViewComponent', () => {
  let fakeBff: InMemoryLoungeBffFake;
  let fixture: ComponentFixture<OptionsViewComponent>;
  let facade: LoungeFacadeService;

  beforeEach(async () => {
    fakeBff = new InMemoryLoungeBffFake();
    await TestBed.configureTestingModule({
      imports: [OptionsViewComponent],
      providers: [provideZonelessChangeDetection(), ...provideInMemoryLoungeBff(fakeBff)],
    }).compileComponents();

    facade = TestBed.inject(LoungeFacadeService);
    await facade.ready;
    await facade.submitLoginWithX();
    facade.navigateTo('OPTIONS');

    fixture = TestBed.createComponent(OptionsViewComponent);
    fixture.componentRef.setInput('languageOptions', LOUNGE_LANGUAGE_OPTIONS);
    fixture.componentRef.setInput('timezoneOptions', LOUNGE_TIMEZONE_OPTIONS);
    await fixture.whenStable();
    fixture.detectChanges();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('omits unimplemented analytics opt-out toggle and opens delete account modal on click', () => {
    expect((fixture.nativeElement as HTMLElement).querySelector('#chk-analytics-optin')).toBeNull();
    queryRequired<HTMLButtonElement>(fixture, '#btn-open-delete-account').click();
    expect(facade.deleteAccountStep()).toBe(1);
  });

  it('restores keyboard focus to #btn-open-delete-account via focusOpenDeleteButton()', async () => {
    const openBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-open-delete-account');
    const focusSpy = jest.spyOn(openBtn, 'focus');

    fixture.componentInstance.focusOpenDeleteButton();
    await flushMicrotasks();
    expect(focusSpy).toHaveBeenCalledTimes(1);
  });

  it('emits languageChange and timezoneChange events from custom dropdown selectors', () => {
    const langEvents: string[] = [];
    const tzEvents: string[] = [];
    fixture.componentInstance.languageChange.subscribe((val) => langEvents.push(val));
    fixture.componentInstance.timezoneChange.subscribe((val) => tzEvents.push(val));

    const langTrigger = queryRequired<HTMLButtonElement>(
      fixture,
      '#options-lang-dropdown .dropdown-trigger',
    );
    langTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    langTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    langTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(langEvents).toEqual(['en']);

    const tzTrigger = queryRequired<HTMLButtonElement>(
      fixture,
      '#options-timezone-dropdown .dropdown-trigger',
    );
    tzTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    tzTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    tzTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(tzEvents).toHaveLength(1);
  });
});
