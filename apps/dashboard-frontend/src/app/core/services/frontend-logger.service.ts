import { InjectionToken, Injectable, inject } from '@angular/core';
import { environment } from '../../../environments/environment';

/**
 * Supported structured severity levels for dashboard frontend logging.
 */
export type FrontendLogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';

/**
 * Minimal sink contract used by {@link FrontendLoggerService} to emit formatted log entries.
 */
export interface FrontendLogSink {
  debug(message: string, ...args: unknown[]): void;
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
}

/**
 * Injection token providing the output sink for {@link FrontendLoggerService}.
 * Defaults to the browser `console` object and can be overridden cleanly in tests.
 */
export const FRONTEND_LOG_SINK = new InjectionToken<FrontendLogSink>('FRONTEND_LOG_SINK', {
  providedIn: 'root',
  factory: () => console,
});

/**
 * Injection token controlling whether verbose (`DEBUG`/`INFO`) logs are suppressed.
 * Defaults to `environment.production`.
 */
export const FRONTEND_LOGGER_PRODUCTION = new InjectionToken<boolean>(
  'FRONTEND_LOGGER_PRODUCTION',
  {
    providedIn: 'root',
    factory: () => environment.production,
  },
);

/**
 * Centralized, zero-I/O structured logger for the Admin Dashboard SPA.
 *
 * Keeps `DEBUG` and `INFO` logs suppressed in production builds, strips CR/LF characters
 * from scope and message strings to prevent log injection, and avoids injecting `HttpBackend`
 * or `ConfigService` so leaf specs never require extra HTTP providers.
 */
@Injectable({
  providedIn: 'root',
})
export class FrontendLoggerService {
  private readonly sink = inject(FRONTEND_LOG_SINK);
  private readonly isProduction = inject(FRONTEND_LOGGER_PRODUCTION);

  /**
   * Emits a diagnostic debug entry when not running in production mode.
   */
  debug(scope: string, message: string, detail?: unknown): void {
    if (this.isProduction) {
      return;
    }
    this.emit('DEBUG', scope, message, detail);
  }

  /**
   * Emits an operational informational entry when not running in production mode.
   */
  info(scope: string, message: string, detail?: unknown): void {
    if (this.isProduction) {
      return;
    }
    this.emit('INFO', scope, message, detail);
  }

  /**
   * Emits a warning entry in all environments for recoverable anomalies.
   */
  warn(scope: string, message: string, detail?: unknown): void {
    this.emit('WARN', scope, message, detail);
  }

  /**
   * Emits an error entry in all environments for unexpected failures.
   */
  error(scope: string, message: string, error?: unknown): void {
    this.emit('ERROR', scope, message, error);
  }

  private emit(level: FrontendLogLevel, scope: string, message: string, detail?: unknown): void {
    const formatted = this.formatEntry(level, scope, message);
    const hasDetail = detail !== undefined;
    switch (level) {
      case 'DEBUG':
        if (hasDetail) {
          this.sink.debug(formatted, detail);
        } else {
          this.sink.debug(formatted);
        }
        return;
      case 'INFO':
        if (hasDetail) {
          this.sink.info(formatted, detail);
        } else {
          this.sink.info(formatted);
        }
        return;
      case 'WARN':
        if (hasDetail) {
          this.sink.warn(formatted, detail);
        } else {
          this.sink.warn(formatted);
        }
        return;
      case 'ERROR':
        if (hasDetail) {
          this.sink.error(formatted, detail);
        } else {
          this.sink.error(formatted);
        }
        return;
    }
  }

  private formatEntry(level: FrontendLogLevel, scope: string, message: string): string {
    const safeScope = scope.replace(/[\r\n]+/g, ' ').trim();
    const safeMessage = message.replace(/[\r\n]+/g, ' ').trim();
    return `[${level}][${safeScope}] ${safeMessage}`;
  }
}
