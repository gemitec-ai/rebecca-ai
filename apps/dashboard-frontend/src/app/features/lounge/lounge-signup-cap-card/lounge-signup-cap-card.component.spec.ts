import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import type { LoungeAdminSignupCapSettingsDto } from '@rebecca/types';
import {
  LOUNGE_ADMIN_REPOSITORY,
  type LoungeAdminRepository,
} from '../../../core/ports/lounge-admin.repository';
import { SettingsService } from '../../../core/services/settings.service';
import { ToastService } from '../../../shared/services/toast.service';
import { LoungeSignupCapCardComponent } from './lounge-signup-cap-card.component';

function makeCapSettings(
  overrides: Partial<LoungeAdminSignupCapSettingsDto> = {},
): LoungeAdminSignupCapSettingsDto {
  return {
    overrideCap: null,
    todaySignupCount: 3,
    dateUtc: '2026-12-31',
    updatedAt: null,
    updatedBy: null,
    ...overrides,
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('LoungeSignupCapCardComponent', () => {
  let repo: jest.Mocked<LoungeAdminRepository>;
  let toast: { show: jest.Mock };
  let settings: SettingsService;
  let httpMock: HttpTestingController;

  beforeEach(async () => {
    localStorage.clear();
    repo = {
      getSignupCapSettings: jest.fn().mockResolvedValue(makeCapSettings()),
      updateSignupCapSettings: jest.fn().mockImplementation(async ({ globalDailySignupCap }) =>
        makeCapSettings({
          overrideCap: globalDailySignupCap,
          todaySignupCount: 5,
          updatedAt: '2026-12-31T12:00:00.000Z',
          updatedBy: 'admin_1',
        }),
      ),
      listUsers: jest.fn(),
      getUserDetail: jest.fn(),
      suspendUser: jest.fn(),
      unsuspendUser: jest.fn(),
      listAnnouncements: jest.fn(),
      createAnnouncement: jest.fn(),
      translateAnnouncement: jest.fn(),
      updateAnnouncement: jest.fn(),
      deleteAnnouncement: jest.fn(),
    };
    toast = { show: jest.fn() };

    await TestBed.configureTestingModule({
      imports: [LoungeSignupCapCardComponent, HttpClientTestingModule],
      providers: [
        provideZonelessChangeDetection(),
        { provide: LOUNGE_ADMIN_REPOSITORY, useValue: repo },
        { provide: ToastService, useValue: toast },
      ],
    }).compileComponents();

    settings = TestBed.inject(SettingsService);
    httpMock = TestBed.inject(HttpTestingController);
    for (const req of httpMock.match((r) => r.url.endsWith('/settings') && r.method === 'GET')) {
      req.flush({ data: { timezone: 'Asia/Tokyo', language: 'en' } });
    }
  });

  afterEach(() => {
    for (const req of httpMock.match((r) => r.url.endsWith('/settings'))) {
      req.flush({ success: true });
    }
    localStorage.clear();
  });

  it('displays loading state, env default badge, today UTC count, and disables reset', async () => {
    let resolveLoad!: (value: LoungeAdminSignupCapSettingsDto) => void;
    repo.getSignupCapSettings.mockImplementationOnce(
      () => new Promise((resolve) => { resolveLoad = resolve; }),
    );

    const fixture = TestBed.createComponent(LoungeSignupCapCardComponent);
    const root = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();

    expect(root.querySelector('.cap-state-box[role="status"]')).not.toBeNull();

    resolveLoad(makeCapSettings({ overrideCap: null, todaySignupCount: 11, dateUtc: '2026-12-31' }));
    await flushMicrotasks();
    fixture.detectChanges();

    expect(root.querySelector('#lounge-signup-cap-badge')?.getAttribute('data-cap-mode')).toBe(
      'default',
    );
    expect(root.querySelector('#lounge-signup-cap-badge')?.textContent).toContain('Env default');
    expect(root.querySelector('#lounge-signup-cap-today-count')?.textContent?.trim()).toBe('11');
    expect(root.textContent).toContain('2026-12-31');
    expect(
      (root.querySelector('#btn-reset-signup-cap') as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(root.querySelector('.cap-meta')).toBeNull();
  });

  it('renders override and paused badges with timezone-aware updatedAt and updatedBy', async () => {
    repo.getSignupCapSettings.mockResolvedValueOnce(
      makeCapSettings({
        overrideCap: 25,
        todaySignupCount: 4,
        updatedAt: '2026-12-31T00:00:00.000Z',
        updatedBy: 'admin_xyz',
      }),
    );

    const fixture = TestBed.createComponent(LoungeSignupCapCardComponent);
    const comp = fixture.componentInstance;
    const root = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    await flushMicrotasks();
    fixture.detectChanges();

    const badge = root.querySelector('#lounge-signup-cap-badge');
    expect(badge?.getAttribute('data-cap-mode')).toBe('override');
    expect(badge?.textContent).toContain('Override: 25/day');
    expect(root.querySelector('.cap-meta')?.textContent).toContain('2026-12-31 09:00');
    expect(root.querySelector('.cap-meta')?.textContent).toContain('admin_xyz');
    expect(
      (root.querySelector('#btn-reset-signup-cap') as HTMLButtonElement).disabled,
    ).toBe(false);

    settings.selectedTz.set('UTC');
    fixture.detectChanges();
    expect(root.querySelector('.cap-meta')?.textContent).toContain('2026-12-31 00:00');

    comp.settings.set(
      makeCapSettings({
        overrideCap: 0,
        updatedAt: '2026-12-31T01:00:00.000Z',
        updatedBy: 'admin_xyz',
      }),
    );
    fixture.detectChanges();
    expect(badge?.getAttribute('data-cap-mode')).toBe('paused');
    expect(badge?.textContent).toContain('Paused (0)');
  });

  it('validates input range client-side and saves valid integers', async () => {
    const fixture = TestBed.createComponent(LoungeSignupCapCardComponent);
    const comp = fixture.componentInstance;
    const root = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    await flushMicrotasks();
    fixture.detectChanges();

    for (const badValue of ['', '   ', '-1', '100001', '1.5', 'abc', null, undefined]) {
      comp.onCapInputChange(badValue);
      await comp.saveCap();
      expect(comp.validationError()).toBe(true);
    }
    expect(repo.updateSignupCapSettings).not.toHaveBeenCalled();

    comp.onCapInputChange(42);
    expect(comp.validationError()).toBe(false);
    await comp.saveCap();
    fixture.detectChanges();

    expect(repo.updateSignupCapSettings).toHaveBeenCalledWith({ globalDailySignupCap: 42 });
    expect(toast.show).toHaveBeenCalledWith(expect.any(String), 'success');
    expect(root.querySelector('#lounge-signup-cap-badge')?.getAttribute('data-cap-mode')).toBe(
      'override',
    );
    expect(comp.capInput()).toBe('42');

    // Reset back to env default (null)
    await comp.resetToDefault();
    expect(repo.updateSignupCapSettings).toHaveBeenLastCalledWith({ globalDailySignupCap: null });
    expect(comp.settings()?.overrideCap).toBeNull();
    expect(comp.capInput()).toBe('');

    // Reset is a no-op when already at default
    const callsBefore = repo.updateSignupCapSettings.mock.calls.length;
    await comp.resetToDefault();
    expect(repo.updateSignupCapSettings).toHaveBeenCalledTimes(callsBefore);
  });

  it('opens pause confirmation modal, handles escape/cancel/confirm, and keeps modal open on save error', async () => {
    const fixture = TestBed.createComponent(LoungeSignupCapCardComponent);
    const comp = fixture.componentInstance;
    const root = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    await flushMicrotasks();
    fixture.detectChanges();

    (root.querySelector('#btn-open-pause-signup-modal') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(root.querySelector('[role="dialog"]')).not.toBeNull();

    // Prevented Escape does not close modal
    const prevented = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    prevented.preventDefault();
    comp.onEscapeKey(prevented);
    expect(comp.isPauseModalOpen()).toBe(true);

    // Unprevented Escape closes modal
    comp.onEscapeKey(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    expect(comp.isPauseModalOpen()).toBe(false);

    // Cancel closes modal without calling API
    comp.openPauseModal();
    fixture.detectChanges();
    (root.querySelector('#btn-cancel-pause-signup') as HTMLButtonElement).click();
    expect(comp.isPauseModalOpen()).toBe(false);
    expect(repo.updateSignupCapSettings).not.toHaveBeenCalled();

    // Save error keeps modal open and surfaces error toast
    repo.updateSignupCapSettings.mockRejectedValueOnce(new Error('network error'));
    comp.openPauseModal();
    await comp.confirmPause();
    expect(comp.isPauseModalOpen()).toBe(true);
    expect(toast.show).toHaveBeenCalledWith(expect.any(String), 'error');

    // Escape/close blocked while saving
    comp.isSaving.set(true);
    comp.onEscapeKey(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    comp.closePauseModal();
    expect(comp.isPauseModalOpen()).toBe(true);
    comp.isSaving.set(false);

    // Confirm pause sets override to 0 and closes modal
    await comp.confirmPause();
    expect(repo.updateSignupCapSettings).toHaveBeenLastCalledWith({ globalDailySignupCap: 0 });
    expect(comp.isPauseModalOpen()).toBe(false);
    expect(comp.capMode()).toBe('paused');
  });

  it('shows error state with Retry button and ignores stale load responses', async () => {
    repo.getSignupCapSettings.mockRejectedValueOnce(new Error('boom'));
    const fixture = TestBed.createComponent(LoungeSignupCapCardComponent);
    const comp = fixture.componentInstance;
    const root = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    await flushMicrotasks();
    fixture.detectChanges();

    expect(root.querySelector('.cap-state-box.error[role="alert"]')).not.toBeNull();
    expect(toast.show).toHaveBeenCalledWith(expect.any(String), 'error');

    (root.querySelector('#btn-retry-signup-cap') as HTMLButtonElement).click();
    await flushMicrotasks();
    fixture.detectChanges();

    expect(comp.hasError()).toBe(false);
    expect(root.querySelector('#lounge-signup-cap-today-count')?.textContent?.trim()).toBe('3');

    // Stale in-flight response must not overwrite newer result
    let resolveStale!: (value: LoungeAdminSignupCapSettingsDto) => void;
    repo.getSignupCapSettings.mockImplementationOnce(
      () => new Promise((resolve) => { resolveStale = resolve; }),
    );
    const stalePromise = comp.loadSettings();
    repo.getSignupCapSettings.mockResolvedValueOnce(
      makeCapSettings({ overrideCap: 77, todaySignupCount: 9 }),
    );
    await comp.loadSettings();
    resolveStale(makeCapSettings({ overrideCap: 1, todaySignupCount: 1 }));
    await stalePromise;
    expect(comp.settings()?.overrideCap).toBe(77);
  });
});
