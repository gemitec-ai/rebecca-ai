import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { LoungeFacadeService } from '../../../core/services/lounge-facade.service';
import {
  InMemoryLoungeBffFake,
  flushMicrotasks,
  provideInMemoryLoungeBff,
  queryRequired,
} from '../../../testing/lounge-test-fixtures.helpers';
import { DeleteAccountModalComponent } from './delete-account-modal.component';

describe('DeleteAccountModalComponent', () => {
  let fakeBff: InMemoryLoungeBffFake;
  let fixture: ComponentFixture<DeleteAccountModalComponent>;
  let facade: LoungeFacadeService;

  beforeEach(async () => {
    fakeBff = new InMemoryLoungeBffFake();
    await TestBed.configureTestingModule({
      imports: [DeleteAccountModalComponent],
      providers: [provideZonelessChangeDetection(), ...provideInMemoryLoungeBff(fakeBff)],
    }).compileComponents();

    facade = TestBed.inject(LoungeFacadeService);
    await facade.ready;
    await facade.submitLoginWithX();

    fixture = TestBed.createComponent(DeleteAccountModalComponent);
    facade.openDeleteAccountModal();
    await fixture.whenStable();
    fixture.detectChanges();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('opens native <dialog> at Step 1, advances to Step 2 with focus shift, and requires both checkboxes', async () => {
    const dialogEl = queryRequired<HTMLDialogElement>(fixture, '#delete-account-modal');
    expect(dialogEl.tagName).toBe('DIALOG');
    expect(dialogEl.open).toBe(true);
    expect(facade.deleteAccountStep()).toBe(1);

    queryRequired<HTMLButtonElement>(fixture, '#btn-delete-step1-next').click();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.deleteAccountStep()).toBe(2);
    const checkIrrev = queryRequired<HTMLInputElement>(fixture, '#checkbox-delete-irreversible');
    const checkNoRefund = queryRequired<HTMLInputElement>(fixture, '#checkbox-delete-no-refund');
    const confirmBtn = queryRequired<HTMLButtonElement>(fixture, '#btn-confirm-delete-account');
    expect(document.activeElement).toBe(checkIrrev);
    expect(confirmBtn.disabled).toBe(true);

    checkIrrev.checked = true;
    checkIrrev.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(confirmBtn.disabled).toBe(true);

    checkNoRefund.checked = true;
    checkNoRefund.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(confirmBtn.disabled).toBe(false);

    confirmBtn.click();
    await flushMicrotasks();
    expect(fakeBff.deleteRequests).toEqual([
      { confirmedIrreversibleDeletion: true, confirmedNoRefundForRemainingTurns: true },
    ]);
    expect(facade.activeView()).toBe('AUTH');
    expect(facade.authMode()).toBe('SIGNUP');
  });

  it('redirects to BILLING/SUBSCRIPTION via Step 1 subscription management escape hatch', async () => {
    queryRequired<HTMLButtonElement>(fixture, '#btn-delete-manage-subscription').click();
    await fixture.whenStable();
    expect(facade.deleteAccountStep()).toBe(0);
    expect(facade.activeView()).toBe('BILLING');
    expect(facade.billingTab()).toBe('SUBSCRIPTION');
  });

  it('keeps dialog open and shows alert banner on 502 STRIPE_CANCELLATION_FAILED', async () => {
    fakeBff.shouldFailDeleteWith502 = true;
    facade.proceedToDeleteAccountStep2();
    facade.setDeleteConfirmIrreversible(true);
    facade.setDeleteConfirmNoRefund(true);
    await fixture.whenStable();
    fixture.detectChanges();

    queryRequired<HTMLButtonElement>(fixture, '#btn-confirm-delete-account').click();
    await flushMicrotasks();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(facade.deleteAccountStep()).toBe(2);
    expect(queryRequired<HTMLElement>(fixture, '#delete-stripe-error-banner').getAttribute('role')).toBe('alert');
  });

  it('closes on Escape cancel and emits closed once', async () => {
    const closedSpy = jest.fn();
    fixture.componentInstance.closed.subscribe(closedSpy);

    const dialogEl = queryRequired<HTMLDialogElement>(fixture, '#delete-account-modal');
    dialogEl.dispatchEvent(new Event('cancel', { cancelable: true }));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.deleteAccountStep()).toBe(0);
    expect(closedSpy).toHaveBeenCalledTimes(1);
  });

  it('closes on native close event and backdrop click and ignores non-input change events', async () => {
    fixture.componentInstance.onDeleteIrreversibleChange(new Event('change'));
    fixture.componentInstance.onDeleteNoRefundChange(new Event('change'));
    expect(facade.deleteConfirmIrreversible()).toBe(false);
    expect(facade.deleteConfirmNoRefund()).toBe(false);

    fixture.componentInstance.onDeleteDialogClose();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.deleteAccountStep()).toBe(0);

    facade.openDeleteAccountModal();
    await fixture.whenStable();
    fixture.detectChanges();
    const dialogEl = queryRequired<HTMLDialogElement>(fixture, '#delete-account-modal');
    dialogEl.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(facade.deleteAccountStep()).toBe(0);
  });
});
