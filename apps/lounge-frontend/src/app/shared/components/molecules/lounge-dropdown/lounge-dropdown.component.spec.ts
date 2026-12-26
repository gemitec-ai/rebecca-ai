import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { LoungeDropdownComponent } from './lounge-dropdown.component';

describe('LoungeDropdownComponent', () => {
  let fixture: ComponentFixture<LoungeDropdownComponent>;

  function getTrigger(): HTMLButtonElement {
    return (fixture.nativeElement as HTMLElement).querySelector(
      'button[role="combobox"]',
    ) as HTMLButtonElement;
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [LoungeDropdownComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();

    fixture = TestBed.createComponent(LoungeDropdownComponent);
    fixture.componentRef.setInput('options', [
      { value: 'ja', label: '日本語' },
      { value: 'en', label: 'English' },
      { value: 'de', label: 'Deutsch' },
    ]);
    fixture.componentRef.setInput('selectedValue', 'en');
    fixture.componentRef.setInput('ariaLabel', 'Select language');
    await fixture.whenStable();
    fixture.detectChanges();
  });

  it('navigates options with Arrow/Home/End keys and emits selection on Enter or Space', async () => {
    const emitted: string[] = [];
    fixture.componentInstance.valueChange.subscribe((val) => emitted.push(val));

    const trigger = getTrigger();
    expect(trigger.textContent).toContain('English');

    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.componentInstance.isOpen()).toBe(true);
    expect(fixture.componentInstance.activeIndex()).toBe(1);

    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
    expect(fixture.componentInstance.activeIndex()).toBe(0);

    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'End' }));
    expect(fixture.componentInstance.activeIndex()).toBe(2);

    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' }));
    expect(fixture.componentInstance.activeIndex()).toBe(0);

    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(emitted).toEqual(['ja']);
    expect(fixture.componentInstance.isOpen()).toBe(false);
  });

  it('opens at last option on ArrowUp and closes on Escape, Tab, toggle click, or outside click', async () => {
    const trigger = getTrigger();
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
    await fixture.whenStable();
    expect(fixture.componentInstance.isOpen()).toBe(true);
    expect(fixture.componentInstance.activeIndex()).toBe(2);

    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(fixture.componentInstance.isOpen()).toBe(false);

    trigger.click();
    expect(fixture.componentInstance.isOpen()).toBe(true);
    trigger.click();
    expect(fixture.componentInstance.isOpen()).toBe(false);

    trigger.click();
    document.body.click();
    expect(fixture.componentInstance.isOpen()).toBe(false);

    trigger.click();
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
    expect(fixture.componentInstance.isOpen()).toBe(false);
  });

  it('returns null for empty or unmatched values and ignores interactions when disabled', () => {
    fixture.componentRef.setInput('selectedValue', '');
    fixture.detectChanges();
    expect(fixture.componentInstance.selectedOption()).toBeNull();

    fixture.componentRef.setInput('selectedValue', 'Europe/Berlin');
    fixture.detectChanges();
    expect(fixture.componentInstance.selectedOption()).toBeNull();

    fixture.componentRef.setInput('disabled', true);
    fixture.detectChanges();
    fixture.componentInstance.toggleOpen();
    fixture.componentInstance.selectOption('ja');
    getTrigger().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(fixture.componentInstance.isOpen()).toBe(false);
  });
});
