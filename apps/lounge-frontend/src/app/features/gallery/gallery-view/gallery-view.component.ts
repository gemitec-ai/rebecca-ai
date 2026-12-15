import { Component, inject, input, output, signal } from '@angular/core';
import { LoungeFacadeService } from '../../../core/services/lounge-facade.service';
import { LoungePaginationComponent } from '../../../shared/components/molecules/lounge-pagination/lounge-pagination.component';
import { LoungeGalleryImagePipe } from '../../../shared/pipes/lounge-gallery-image.pipe';
import type { LoungeImagePreviewEvent } from '../../chat/chat-view/chat-view.component';

/**
 * Paginated Gallery collection view displaying unlocked companion illustrations
 * with bounded page navigation and fullscreen lightbox preview triggers.
 */
@Component({
  selector: 'app-gallery-view',
  imports: [LoungePaginationComponent, LoungeGalleryImagePipe],
  templateUrl: './gallery-view.component.html',
  styleUrl: './gallery-view.component.css',
})
export class GalleryViewComponent {
  public readonly facade = inject(LoungeFacadeService);
  private readonly brokenImageUrls = signal<ReadonlySet<string>>(new Set());

  public readonly unlockedGalleryCount = input.required<number>();
  public readonly totalGalleryCount = input.required<number>();
  public readonly galleryPageSize = input.required<number>();

  public readonly imagePreviewRequested = output<LoungeImagePreviewEvent>();
  public readonly pageChange = output<number>();

  /** Returns true when a gallery illustration URL failed to load (e.g., recently deleted asset). */
  public isImageBroken(imageUrl: string | undefined): boolean {
    return Boolean(imageUrl && this.brokenImageUrls().has(imageUrl));
  }

  /** Hides broken unlocked gallery tiles cleanly when GCS returns 404 during async purge lag. */
  public onGalleryImageError(imageUrl: string): void {
    this.brokenImageUrls.update((current) => {
      if (current.has(imageUrl)) {
        return current;
      }
      const next = new Set(current);
      next.add(imageUrl);
      return next;
    });
  }
}
