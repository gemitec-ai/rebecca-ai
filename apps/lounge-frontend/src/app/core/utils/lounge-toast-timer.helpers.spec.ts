import { LoungeToastTimerController } from './lounge-toast-timer.helpers';

describe('LoungeToastTimerController', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    document.body.innerHTML = '';
  });

  it('auto-dismisses after autoDismissMs plus exitAnimationMs and invokes onDismiss once', () => {
    const onDismiss = jest.fn();
    let isOpen = true;
    const hidePopover = jest.fn(() => {
      isOpen = false;
    });
    const el = document.createElement('div') as HTMLDivElement & {
      hidePopover: () => void;
    };
    el.hidePopover = hidePopover;
    el.matches = jest.fn(() => isOpen);

    const controller = new LoungeToastTimerController({
      autoDismissMs: 5000,
      exitAnimationMs: 240,
      getElement: () => el,
      onDismiss,
    });

    controller.resetAndStart();
    expect(controller.isClosing()).toBe(false);
    expect(controller.isPaused()).toBe(false);

    jest.advanceTimersByTime(4999);
    expect(controller.isClosing()).toBe(false);
    expect(onDismiss).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1);
    expect(controller.isClosing()).toBe(true);
    expect(onDismiss).not.toHaveBeenCalled();

    jest.advanceTimersByTime(240);
    expect(hidePopover).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('pauses on hover, preserves remaining duration with 400ms floor, and resumes cleanly', () => {
    const onDismiss = jest.fn();
    const controller = new LoungeToastTimerController({
      autoDismissMs: 2000,
      exitAnimationMs: 200,
      onDismiss,
    });

    // Edge guard: pause/resume before starting are safe no-ops
    controller.pause();
    controller.resume();
    expect(controller.isPaused()).toBe(false);

    controller.resetAndStart();
    jest.advanceTimersByTime(1850);
    controller.pause();
    expect(controller.isPaused()).toBe(true);

    // Duplicate pause is a no-op
    controller.pause();
    jest.advanceTimersByTime(5000);
    expect(controller.isClosing()).toBe(false);

    // Only 150ms left mathematically, floored to 400ms
    controller.resume();
    expect(controller.isPaused()).toBe(false);
    jest.advanceTimersByTime(399);
    expect(controller.isClosing()).toBe(false);
    jest.advanceTimersByTime(1);
    expect(controller.isClosing()).toBe(true);
    jest.advanceTimersByTime(200);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('keeps toast visible while focus remains inside the toast element and dismisses after blur', () => {
    const onDismiss = jest.fn();
    const toastEl = document.createElement('div');
    const closeBtn = document.createElement('button');
    toastEl.appendChild(closeBtn);
    document.body.appendChild(toastEl);

    const controller = new LoungeToastTimerController({
      autoDismissMs: 1000,
      exitAnimationMs: 200,
      getElement: () => toastEl,
      onDismiss,
    });

    controller.resetAndStart();
    closeBtn.focus();

    jest.advanceTimersByTime(1000);
    expect(controller.isPaused()).toBe(true);
    expect(controller.isClosing()).toBe(false);
    expect(onDismiss).not.toHaveBeenCalled();

    // Calling resume while focus still sits inside keeps it paused
    controller.resume();
    expect(controller.isPaused()).toBe(true);

    closeBtn.blur();
    controller.resume();
    expect(controller.isPaused()).toBe(false);
    jest.advanceTimersByTime(1200);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('cancels pending timers via dismissNow and resetOnly and tolerates Popover API errors', () => {
    const onDismiss = jest.fn();
    const el = document.createElement('div') as HTMLDivElement & {
      showPopover: () => void;
      hidePopover: () => void;
    };
    el.showPopover = jest.fn(() => {
      throw new DOMException('detached');
    });
    el.hidePopover = jest.fn(() => {
      throw new DOMException('closed');
    });
    el.matches = jest.fn((selector: string) => selector === ':popover-open');

    const controller = new LoungeToastTimerController({
      autoDismissMs: 1000,
      exitAnimationMs: 200,
      getElement: () => el,
      onDismiss,
    });

    // No-op when element does not support showPopover
    const noApiController = new LoungeToastTimerController({
      autoDismissMs: 1000,
      exitAnimationMs: 200,
      onDismiss,
    });
    noApiController.showPopover();
    noApiController.hidePopover();

    // Safe error tolerance when Popover API throws
    el.matches = jest.fn(() => false);
    expect(() => controller.showPopover()).not.toThrow();
    el.matches = jest.fn(() => true);
    expect(() => controller.hidePopover()).not.toThrow();

    controller.resetAndStart();
    jest.advanceTimersByTime(1000);
    expect(controller.isClosing()).toBe(true);

    controller.dismissNow();
    expect(controller.isClosing()).toBe(false);
    expect(controller.isPaused()).toBe(false);
    expect(onDismiss).toHaveBeenCalledTimes(1);

    controller.resetAndStart();
    controller.resetOnly();
    jest.advanceTimersByTime(3000);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
