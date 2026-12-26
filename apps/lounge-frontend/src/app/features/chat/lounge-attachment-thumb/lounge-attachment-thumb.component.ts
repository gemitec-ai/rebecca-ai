import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { LoungeAttachmentBlobCacheService } from '../../../core/services/lounge-attachment-blob-cache.service';

type ThumbLoadState = 'loading' | 'loaded' | 'error';

/**
 * Renders a user-uploaded chat thumbnail backed by the authenticated BFF image proxy.
 * Shows an accessible spinning loader while streaming the private Blob and falls back cleanly with retry.
 */
@Component({
  selector: 'app-lounge-attachment-thumb',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @switch (loadState()) {
      @case ('loading') {
        <div
          class="chat-attachment-thumb-skeleton lounge-media-skeleton"
          role="status"
          aria-busy="true"
          [attr.aria-label]="loadingLabel()"
        >
          <progress class="lounge-image-spinner" aria-hidden="true"></progress>
        </div>
      }
      @case ('loaded') {
        @if (resolvedUrl(); as src) {
          <img
            class="chat-user-attachment-img"
            [src]="src"
            [alt]="alt()"
            loading="lazy"
            (error)="onImageError()"
          />
        }
      }
      @case ('error') {
        <button
          type="button"
          class="chat-attachment-retry-btn"
          [attr.aria-label]="retryLabel()"
          (click)="retry()"
        >
          <span class="material-icons" aria-hidden="true">broken_image</span>
          <span>{{ retryLabel() }}</span>
        </button>
      }
    }
  `,
  styles: `
    :host {
      display: block;
    }

    .chat-attachment-thumb-skeleton {
      width: min(220px, 100%);
      aspect-ratio: 4 / 3;
      border-radius: 0.75rem;
      display: grid;
      place-items: center;
      border: 1px solid rgba(148, 163, 184, 0.25);
    }

    .chat-user-attachment-img {
      display: block;
      max-width: min(260px, 100%);
      max-height: 260px;
      width: auto;
      height: auto;
      border-radius: 0.75rem;
      object-fit: cover;
      border: 1px solid rgba(255, 255, 255, 0.14);
    }

    .chat-attachment-retry-btn {
      display: inline-flex;
      align-items: center;
      gap: 0.4rem;
      min-height: 44px;
      padding: 0.5rem 0.85rem;
      border-radius: 0.75rem;
      border: 1px solid rgba(248, 113, 113, 0.35);
      background: rgba(127, 29, 29, 0.28);
      color: #fecaca;
      font-size: 0.8rem;
      cursor: pointer;
    }
  `,
})
export class LoungeAttachmentThumbComponent {
  private readonly blobCache = inject(LoungeAttachmentBlobCacheService);
  private readonly retryTick = signal(0);
  private requestEpoch = 0;

  /** Unique server attachment ID (`attachmentId`) OR temporary optimistic placeholder ID. */
  public readonly attachmentId = input<string | undefined>(undefined);
  /** Optional local `blob:` preview URL rendered transiently while the initial upload commits. */
  public readonly optimisticUrl = input<string | undefined>(undefined);
  public readonly alt = input<string>('');
  public readonly loadingLabel = input<string>('Loading image');
  public readonly retryLabel = input<string>('Retry');

  public readonly loadState = signal<ThumbLoadState>('loading');
  public readonly resolvedUrl = signal<string | null>(null);

  constructor() {
    effect(() => {
      const id = this.attachmentId()?.trim();
      const optUrl = this.optimisticUrl()?.trim();
      this.retryTick();

      untracked(() => {
        if (optUrl) {
          this.requestEpoch += 1;
          this.resolvedUrl.set(optUrl);
          this.loadState.set('loaded');
          return;
        }
        if (!id) {
          this.requestEpoch += 1;
          this.resolvedUrl.set(null);
          this.loadState.set('error');
          return;
        }
        void this.loadFromBff(id);
      });
    });
  }

  /** Re-requests the thumbnail from the authenticated BFF after a transient load error. */
  public retry(): void {
    this.retryTick.update((n) => n + 1);
  }

  /** Evicts a corrupt cached BFF blob URL and transitions to the retryable error state. */
  public onImageError(): void {
    this.requestEpoch += 1;
    const id = this.attachmentId()?.trim();
    if (!this.optimisticUrl()?.trim() && id) {
      this.blobCache.invalidate(id);
    }
    this.resolvedUrl.set(null);
    this.loadState.set('error');
  }

  private async loadFromBff(id: string): Promise<void> {
    const epoch = ++this.requestEpoch;
    this.loadState.set('loading');
    try {
      const objectUrl = await this.blobCache.getOrFetchObjectUrl(id);
      if (epoch !== this.requestEpoch) {
        return;
      }
      this.resolvedUrl.set(objectUrl);
      this.loadState.set('loaded');
    } catch {
      if (epoch !== this.requestEpoch) {
        return;
      }
      this.resolvedUrl.set(null);
      this.loadState.set('error');
    }
  }
}
