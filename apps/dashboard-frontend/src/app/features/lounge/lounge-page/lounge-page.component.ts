import { Component, signal } from '@angular/core';
import { TranslatePipe } from '../../../shared/pipes/translate.pipe';
import { LoungeAccountsTabComponent } from '../lounge-accounts-tab/lounge-accounts-tab.component';
import { LoungeAnnouncementsTabComponent } from '../lounge-announcements-tab/lounge-announcements-tab.component';

/** Active tab inside the unified Admin Dashboard `/lounge` page. */
export type LoungeAdminTab = 'ACCOUNTS' | 'ANNOUNCEMENTS';

/**
 * Thin shell component for the unified Admin Dashboard `/lounge` page delegating
 * account management (#611) and announcements (#612) to dedicated tab components.
 */
@Component({
  selector: 'app-lounge-page',
  standalone: true,
  imports: [LoungeAccountsTabComponent, LoungeAnnouncementsTabComponent, TranslatePipe],
  templateUrl: './lounge-page.component.html',
  styleUrls: ['./lounge-page.component.css'],
})
export class LoungePageComponent {
  public readonly activeTab = signal<LoungeAdminTab>('ACCOUNTS');

  /** Switches between Accounts and Announcements tabs inside `/lounge`. */
  public switchTab(tab: LoungeAdminTab): void {
    this.activeTab.set(tab);
  }
}
