import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DropdownComponent, type DropdownOption } from './dropdown.component';

describe('DropdownComponent', () => {
  let component: DropdownComponent;
  let fixture: ComponentFixture<DropdownComponent>;

  const sampleOptions: readonly DropdownOption[] = [
    { value: 'TOS_VIOLATION', label: '利用規約違反' },
    { value: 'DISPUTE_HOLD', label: '決済異議・チャージバック保留' },
    { value: 'COMPLIANCE_INVESTIGATION', label: '法令・コンプライアンス調査' },
  ];

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [DropdownComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(DropdownComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('options', sampleOptions);
    fixture.componentRef.setInput('selectedValue', 'TOS_VIOLATION');
    fixture.componentRef.setInput('ariaLabel', '停止区分');
    fixture.detectChanges();
  });

  it('renders selected label, title tooltip, and ARIA listbox attributes closed by default', () => {
    const toggle = fixture.nativeElement.querySelector('.dropdown-toggle') as HTMLButtonElement;
    const labelSpan = fixture.nativeElement.querySelector('.dropdown-toggle-label') as HTMLElement;
    expect(component.isOpen()).toBeFalse();
    expect(toggle.getAttribute('aria-haspopup')).toBe('listbox');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-controls')).toBe(component.listboxId);
    expect(toggle.getAttribute('aria-label')).toBe('停止区分');
    expect(labelSpan.getAttribute('title')).toBe('利用規約違反');
    expect(toggle.textContent?.trim()).toContain('利用規約違反');
    expect(fixture.nativeElement.querySelector('.dropdown-menu')).toBeNull();
  });

  it('falls back to placeholder when selectedValue matches no option', () => {
    fixture.componentRef.setInput('selectedValue', 'UNKNOWN_VALUE');
    fixture.componentRef.setInput('placeholder', '選択してください');
    fixture.detectChanges();

    expect(component.selectedLabel()).toBe('選択してください');
  });

  it('toggles open, emits option value (not label), restores trigger focus, and sets aria-selected', () => {
    spyOn(component.selectionChange, 'emit');
    const toggle = fixture.nativeElement.querySelector('.dropdown-toggle') as HTMLButtonElement;
    const focusSpy = spyOn(toggle, 'focus');

    toggle.click();
    fixture.detectChanges();

    const listbox = fixture.nativeElement.querySelector('[role="listbox"]') as HTMLElement;
    expect(listbox.id).toBe(component.listboxId);
    expect(listbox.getAttribute('aria-label')).toBe('停止区分');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    const optionButtons = Array.from(
      fixture.nativeElement.querySelectorAll('.dropdown-item') as NodeListOf<HTMLButtonElement>,
    );
    expect(optionButtons.length).toBe(3);
    expect(optionButtons[0].getAttribute('role')).toBe('option');
    expect(optionButtons[0].getAttribute('aria-selected')).toBe('true');
    expect(optionButtons[1].getAttribute('aria-selected')).toBe('false');
    expect(optionButtons[1].textContent?.trim()).toBe('決済異議・チャージバック保留');

    optionButtons[1].click();
    fixture.detectChanges();

    expect(component.selectionChange.emit).toHaveBeenCalledWith('DISPUTE_HOLD');
    expect(component.isOpen()).toBeFalse();
    expect(focusSpy).toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('.dropdown-menu')).toBeNull();
  });

  it('supports ArrowDown/ArrowUp/Home/End navigation and opens via ArrowDown on toggle', async () => {
    const toggle = fixture.nativeElement.querySelector('.dropdown-toggle') as HTMLButtonElement;
    toggle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    fixture.detectChanges();
    await Promise.resolve();

    const optionButtons = Array.from(
      fixture.nativeElement.querySelectorAll('.dropdown-item') as NodeListOf<HTMLButtonElement>,
    );
    const focusSpies = optionButtons.map((btn) => spyOn(btn, 'focus'));
    optionButtons[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(focusSpies[1]).toHaveBeenCalled();
    optionButtons[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    expect(focusSpies[2]).toHaveBeenCalled();
    optionButtons[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(focusSpies[0]).toHaveBeenCalled();
    optionButtons[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    expect(focusSpies[2]).toHaveBeenCalled();
    optionButtons[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
    expect(focusSpies[0]).toHaveBeenCalled();
  });

  it('closes on outside click and focusout, stops bubbling Escape before document, and ignores inside clicks', () => {
    const toggle = fixture.nativeElement.querySelector('.dropdown-toggle') as HTMLButtonElement;
    const focusSpy = spyOn(toggle, 'focus');

    toggle.click();
    fixture.detectChanges();
    expect(component.isOpen()).toBeTrue();

    // Inside click (outside toggle button) keeps menu open.
    const menu = fixture.nativeElement.querySelector('.dropdown-menu') as HTMLElement;
    menu.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(component.isOpen()).toBeTrue();

    // Escape inside open option closes dropdown, restores focus, and never reaches document listener.
    const optionBtn = fixture.nativeElement.querySelector('.dropdown-item') as HTMLButtonElement;
    let documentSawEscape = false;
    const docListener = (): void => {
      documentSawEscape = true;
    };
    document.addEventListener('keydown', docListener);
    try {
      const escEvent = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      optionBtn.dispatchEvent(escEvent);
      fixture.detectChanges();
      expect(component.isOpen()).toBeFalse();
      expect(escEvent.defaultPrevented).toBeTrue();
      expect(documentSawEscape).toBeFalse();
      expect(focusSpy).toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', docListener);
    }

    // Outside click closes menu.
    toggle.click();
    fixture.detectChanges();
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    fixture.detectChanges();
    expect(component.isOpen()).toBeFalse();

    // Focus moving outside host closes menu.
    toggle.click();
    fixture.detectChanges();
    const outsideEl = document.createElement('button');
    fixture.nativeElement.dispatchEvent(
      new FocusEvent('focusout', { bubbles: true, relatedTarget: outsideEl }),
    );
    expect(component.isOpen()).toBeFalse();
  });
});
