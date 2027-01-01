import { Component, computed, inject, input, output } from '@angular/core';
import type { LoungeSupportRegionHint } from '@rebecca/types';
import { LoungeFacadeService } from '../../../core/services/lounge-facade.service';
import {
  LOUNGE_SUPPORT_RESOURCES_BY_REGION,
  type LoungeSupportContactLink,
} from './lounge-support-resources.constants';

/**
 * Calm, dismissible inline card rendered directly below an assistant reply when the backend
 * psychological safety state machine returns `supportResource.show === true`.
 * All contact URLs and phone numbers originate strictly from the verified static regional table.
 */
@Component({
  selector: 'app-crisis-support-card',
  templateUrl: './crisis-support-card.component.html',
  styleUrl: './crisis-support-card.component.css',
})
export class CrisisSupportCardComponent {
  public readonly facade = inject(LoungeFacadeService);

  public readonly messageId = input.required<string>();
  public readonly regionHint = input<LoungeSupportRegionHint>('GLOBAL');

  public readonly dismissed = output<string>();

  public readonly resources = computed(
    () => LOUNGE_SUPPORT_RESOURCES_BY_REGION[this.regionHint()],
  );

  /** Emits the message ID so the chat store removes the transient support card immediately. */
  public onDismiss(): void {
    this.dismissed.emit(this.messageId());
  }

  /** Returns the localized action label for each helpline contact link kind. */
  public getLinkActionLabel(kind: LoungeSupportContactLink['kind']): string {
    if (kind === 'tel') {
      return this.facade.t('crisisSupportCallAction');
    }
    if (kind === 'sms') {
      return this.facade.t('crisisSupportTextAction');
    }
    return this.facade.t('crisisSupportWebsiteAction');
  }

  /** Builds a concise accessible name pairing the localized action label and destination text. */
  public getLinkAriaLabel(link: LoungeSupportContactLink): string {
    return `${this.getLinkActionLabel(link.kind)} ${link.displayLabel}`;
  }
}
