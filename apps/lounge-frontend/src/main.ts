import { bootstrapApplication } from '@angular/platform-browser';
import { AppComponent } from './app/app.component';
import { appConfig } from './app/app.config';

const GOOGLE_FONT_STYLESHEETS: readonly string[] = [
  'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600;700&family=Noto+Sans+JP:wght@400;500;600;700;800&family=Noto+Sans+KR:wght@400;500;600;700;800&display=swap',
  'https://fonts.googleapis.com/icon?family=Material+Icons',
];

/**
 * Attaches Google Font stylesheets asynchronously via bundled module script (avoiding CSP-blocked
 * inline event handlers and non-blocking initial HTML render).
 */
function attachDeferredFontStylesheets(): void {
  if (typeof document === 'undefined' || !document.head) {
    return;
  }
  for (const href of GOOGLE_FONT_STYLESHEETS) {
    if (document.querySelector(`link[rel="stylesheet"][href="${href}"]`)) {
      continue;
    }
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    document.head.appendChild(link);
  }
}

attachDeferredFontStylesheets();

bootstrapApplication(AppComponent, appConfig).catch((err) => console.error(err));
