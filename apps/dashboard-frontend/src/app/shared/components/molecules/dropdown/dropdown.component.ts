import {
  Component,
  ElementRef,
  HostListener,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
  viewChildren,
} from '@angular/core';

/**
 * Strongly typed option contract separating the internal value emitted to domain logic
 * from the localized display label rendered in the UI.
 */
export interface DropdownOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
}

/**
 * Reusable dark-glass accessible dropdown listbox driven by Angular Signals.
 * Always emits the underlying option `value` via `selectionChange`.
 */
@Component({
  selector: 'app-dropdown',
  standalone: true,
  imports: [],
  templateUrl: './dropdown.component.html',
  styleUrls: ['./dropdown.component.css'],
})
export class DropdownComponent {
  private static nextInstanceId = 0;

  /** Unique DOM id linking the trigger button's `aria-controls` to the listbox. */
  public readonly listboxId = `dashboard-dropdown-list-${++DropdownComponent.nextInstanceId}`;

  /** Available selectable value/label pairs. */
  public readonly options = input<readonly DropdownOption[]>([]);
  /** Currently selected internal option value. */
  public readonly selectedValue = input<string>('');
  /** Optional Material Icon name rendered before the active label. */
  public readonly icon = input<string | undefined>(undefined);
  /** Fallback text displayed when `selectedValue` matches no option. */
  public readonly placeholder = input<string>('Select...');
  /** Optional accessible name applied to the trigger and listbox elements. */
  public readonly ariaLabel = input<string | undefined>(undefined);

  /** Emits the selected option's internal `value` (never the display label). */
  public readonly selectionChange = output<string>();

  /** Tracks whether the option listbox popover is currently open. */
  public readonly isOpen = signal<boolean>(false);

  /** Resolves the display label for the currently selected option value. */
  public readonly selectedLabel = computed<string>(
    () =>
      this.options().find((opt) => opt.value === this.selectedValue())?.label ?? this.placeholder(),
  );

  private readonly elementRef = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly toggleButton = viewChild<ElementRef<HTMLButtonElement>>('toggleButton');
  private readonly optionButtons = viewChildren<ElementRef<HTMLButtonElement>>('optionButton');

  /** Toggles listbox visibility. */
  public toggle(): void {
    this.isOpen.update((open) => !open);
  }

  /** Emits the chosen option value, closes the listbox, and restores focus to the trigger. */
  public selectOption(value: string): void {
    this.selectionChange.emit(value);
    this.isOpen.set(false);
    this.toggleButton()?.nativeElement.focus();
  }

  /** Opens the listbox via keyboard and moves focus to the first, last, or selected option. */
  public onToggleKeydown(event: KeyboardEvent): void {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
      return;
    }
    const opts = this.options();
    if (opts.length === 0) {
      return;
    }
    event.preventDefault();
    const selectedIdx = opts.findIndex((opt) => opt.value === this.selectedValue());
    const targetIdx =
      selectedIdx >= 0 ? selectedIdx : event.key === 'ArrowDown' ? 0 : opts.length - 1;
    this.isOpen.set(true);
    queueMicrotask(() => {
      this.optionButtons()[targetIdx]?.nativeElement.focus();
    });
  }

  /** Handles WAI-ARIA listbox keyboard navigation (`ArrowDown`, `ArrowUp`, `Home`, `End`). */
  public onOptionKeydown(event: KeyboardEvent, currentIndex: number): void {
    const buttons = this.optionButtons();
    if (buttons.length === 0) {
      return;
    }
    let nextIndex: number | null = null;
    if (event.key === 'ArrowDown') {
      nextIndex = (currentIndex + 1) % buttons.length;
    } else if (event.key === 'ArrowUp') {
      nextIndex = (currentIndex - 1 + buttons.length) % buttons.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = buttons.length - 1;
    }
    if (nextIndex === null) {
      return;
    }
    event.preventDefault();
    buttons[nextIndex]?.nativeElement.focus();
  }

  /** Closes the listbox when clicking outside the host element. */
  @HostListener('document:click', ['$event'])
  public clickout(event: Event): void {
    const target = event.target;
    if (target instanceof Node && !this.elementRef.nativeElement.contains(target)) {
      this.isOpen.set(false);
    }
  }

  /** Closes the listbox when keyboard focus moves outside the host element. */
  @HostListener('focusout', ['$event'])
  public onFocusOut(event: FocusEvent): void {
    const nextTarget = event.relatedTarget;
    if (nextTarget instanceof Node && !this.elementRef.nativeElement.contains(nextTarget)) {
      this.isOpen.set(false);
    }
  }

  /**
   * Closes the listbox when pressing Escape within the dropdown, restores trigger focus,
   * and stops propagation so enclosing modals remain open.
   */
  @HostListener('keydown.escape', ['$event'])
  public onEscapeKey(event: Event): void {
    if (this.isOpen()) {
      this.isOpen.set(false);
      event.preventDefault();
      event.stopPropagation();
      this.toggleButton()?.nativeElement.focus();
    }
  }
}
