import { signal } from '@angular/core';

/** Configuration contract for {@link LoungeToastTimerController}. */
export interface LoungeToastTimerConfig {
  /** Default lifetime in milliseconds before automatic dismissal starts. */
  readonly autoDismissMs: number;
  /** Exit animation window in milliseconds before invoking `onDismiss`. */
  readonly exitAnimationMs: number;
  /** Lazy DOM element getter used for top-layer Popover transitions and focus-within checks. */
  readonly getElement?: () => HTMLElement | null | undefined;
  /** Callback executed after the exit animation completes or on immediate dismissal. */
  readonly onDismiss: () => void;
}

/**
 * Reusable countdown, hover/focus pause, and top-layer Popover API controller for
 * transient Lounge toast notifications.
 *
 * Designed so multiple floating toasts share identical auto-dismiss, remaining-time pause,
 * focus-retention, and exit-animation orchestration without duplicating timer state.
 */
export class LoungeToastTimerController {
  private readonly autoDismissMs: number;
  private readonly exitAnimationMs: number;
  private readonly getElement: () => HTMLElement | null | undefined;
  private readonly onDismiss: () => void;
  private readonly minimumResumeMs = 400;

  private autoDismissTimerId: ReturnType<typeof setTimeout> | null = null;
  private exitTimerId: ReturnType<typeof setTimeout> | null = null;
  private remainingMs: number;
  private startedAtMs: number | null = null;

  /** Emits `true` while the toast is playing its exit transition. */
  public readonly isClosing = signal(false);

  /** Emits `true` while hover or keyboard focus pauses the auto-dismiss countdown. */
  public readonly isPaused = signal(false);

  /** Creates a new controller with explicit countdown, exit duration, and dismiss callback. */
  public constructor(config: LoungeToastTimerConfig) {
    this.autoDismissMs = config.autoDismissMs;
    this.exitAnimationMs = config.exitAnimationMs;
    this.getElement = config.getElement ?? (() => null);
    this.onDismiss = config.onDismiss;
    this.remainingMs = config.autoDismissMs;
  }

  /** Clears active timers and resets closing/paused/remaining state without scheduling dismissal. */
  public resetOnly(): void {
    this.clearTimers();
    this.isClosing.set(false);
    this.isPaused.set(false);
    this.remainingMs = this.autoDismissMs;
  }

  /** Resets all state and starts a fresh auto-dismiss countdown. */
  public resetAndStart(): void {
    this.resetOnly();
    this.scheduleAutoDismiss(this.autoDismissMs);
  }

  /**
   * Pauses the active countdown while preserving elapsed progress so resuming continues from
   * the remaining time (floored at 400ms so users can react after moving away).
   */
  public pause(): void {
    if (this.isClosing() || this.isPaused() || this.startedAtMs === null) {
      return;
    }
    const elapsed = Date.now() - this.startedAtMs;
    this.remainingMs = Math.max(this.minimumResumeMs, this.remainingMs - elapsed);
    if (this.autoDismissTimerId !== null) {
      clearTimeout(this.autoDismissTimerId);
      this.autoDismissTimerId = null;
    }
    this.startedAtMs = null;
    this.isPaused.set(true);
  }

  /**
   * Resumes a paused countdown unless keyboard focus currently remains inside the toast element.
   */
  public resume(): void {
    if (this.isClosing() || !this.isPaused()) {
      return;
    }
    if (this.hasFocusWithin()) {
      return;
    }
    this.isPaused.set(false);
    this.scheduleAutoDismiss(this.remainingMs);
  }

  /**
   * Immediately stops countdown timers, hides any open top-layer popover, and invokes `onDismiss`.
   */
  public dismissNow(): void {
    this.clearTimers();
    this.isClosing.set(false);
    this.isPaused.set(false);
    this.hidePopover();
    this.onDismiss();
  }

  /** Clears any scheduled auto-dismiss or exit transition timeouts. */
  public clearTimers(): void {
    if (this.autoDismissTimerId !== null) {
      clearTimeout(this.autoDismissTimerId);
      this.autoDismissTimerId = null;
    }
    if (this.exitTimerId !== null) {
      clearTimeout(this.exitTimerId);
      this.exitTimerId = null;
    }
    this.startedAtMs = null;
  }

  /**
   * Opens a `popover="manual"` element into the browser top layer when supported by the runtime.
   */
  public showPopover(): void {
    const popoverEl = this.getPopoverElement();
    if (!popoverEl || typeof popoverEl.showPopover !== 'function') {
      return;
    }
    try {
      if (!popoverEl.matches(':popover-open')) {
        popoverEl.showPopover();
      }
    } catch {
      // Ignore unsupported pseudo-classes or detached DOM states in headless/JSDOM runs.
    }
  }

  /**
   * Closes an open `popover="manual"` element from the browser top layer when supported.
   */
  public hidePopover(): void {
    const popoverEl = this.getPopoverElement();
    if (!popoverEl || typeof popoverEl.hidePopover !== 'function') {
      return;
    }
    try {
      if (popoverEl.matches(':popover-open')) {
        popoverEl.hidePopover();
      }
    } catch {
      // Ignore unsupported pseudo-classes or detached DOM states in headless/JSDOM runs.
    }
  }

  private scheduleAutoDismiss(delayMs: number): void {
    if (this.autoDismissTimerId !== null) {
      clearTimeout(this.autoDismissTimerId);
      this.autoDismissTimerId = null;
    }
    this.startedAtMs = Date.now();
    this.autoDismissTimerId = setTimeout(() => {
      this.autoDismissTimerId = null;
      this.startedAtMs = null;
      if (this.hasFocusWithin()) {
        this.isPaused.set(true);
        return;
      }
      this.isClosing.set(true);
      this.exitTimerId = setTimeout(() => {
        this.exitTimerId = null;
        this.hidePopover();
        this.onDismiss();
      }, this.exitAnimationMs);
    }, delayMs);
  }

  private hasFocusWithin(): boolean {
    const el = this.getElement();
    return Boolean(
      el &&
        typeof document !== 'undefined' &&
        document.activeElement &&
        el.contains(document.activeElement),
    );
  }

  private getPopoverElement():
    | (HTMLElement & { showPopover?: () => void; hidePopover?: () => void })
    | null {
    const el = this.getElement();
    return el
      ? (el as HTMLElement & { showPopover?: () => void; hidePopover?: () => void })
      : null;
  }
}
