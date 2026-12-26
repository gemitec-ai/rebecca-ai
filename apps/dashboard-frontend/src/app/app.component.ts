import { Component, DestroyRef, ElementRef, computed, inject, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterOutlet } from '@angular/router';
import { filter } from 'rxjs';
import { SidebarComponent } from './layout/sidebar/sidebar.component';
import { TopNavComponent } from './layout/top-nav/top-nav.component';
import { AiDrawerComponent } from './layout/ai-drawer/ai-drawer.component';
import { ToastComponent } from './shared/components/atoms/toast/toast.component';
import { AuthService } from './core/services/auth.service';

/**
 * Root component managing global layout shells and authentication context.
 */
@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    RouterOutlet,
    SidebarComponent,
    TopNavComponent,
    AiDrawerComponent,
    ToastComponent
  ],
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.css']
})
export class AppComponent {
  private readonly authService = inject(AuthService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly mainScrollViewport = viewChild<ElementRef<HTMLElement>>('mainScrollViewport');

  readonly currentUser = this.authService.currentUserSignal;

  readonly isLoggedIn = computed<boolean>(() => {
    return !!this.currentUser();
  });

  constructor() {
    this.router.events
      .pipe(
        filter((event): event is NavigationEnd => event instanceof NavigationEnd),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(() => {
        const viewportEl = this.mainScrollViewport()?.nativeElement;
        if (viewportEl) {
          viewportEl.scrollTop = 0;
        }
      });
  }
}
