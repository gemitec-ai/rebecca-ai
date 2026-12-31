import { Injectable, signal, computed, inject } from '@angular/core';
import { HttpBackend, HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';

export interface RuntimeConfig {
  firebase: {
    apiKey: string;
    authDomain: string;
    projectId: string;
    storageBucket: string;
    messagingSenderId: string;
    appId: string;
  };
  appTimezone?: string;
  apiUrl: string;
  version?: string;
  publicSiteUrl: string;
  production: boolean;
  useEmulators: boolean;
  persona?: {
    id: string;
    displayName: string;
    englishName: string;
    adminTitle: string;
    brandName: string;
    avatarUrl: string;
  };
}

/**
 * Service responsible for asynchronously loading runtime application configurations
 * from the backend `/api/v1/config` endpoint during application bootstrap.
 * 
 * Adheres to the 12-Factor App methodology by keeping client build artifacts environment-agnostic
 * and loading configurations dynamically at runtime without hardcoded keys in source code.
 */
@Injectable({
  providedIn: 'root',
})
export class ConfigService {
  private config: RuntimeConfig | null = null;
  readonly appTimezone = signal<string>('Asia/Tokyo');
  readonly publicSiteUrl = signal<string>('https://rebecca-ai.net');
  readonly version = signal<string>('');
  /**
   * Returns the display-ready application version prefixed with a single lowercase `'v'`
   * (e.g. `'1.59.0'` or `'v1.59.0'` -> `'v1.59.0'`), or `''` when no version is configured.
   */
  readonly formattedVersion = computed(() => {
    const raw = this.version().trim();
    if (!raw) {
      return '';
    }
    return /^v/i.test(raw) ? `v${raw.slice(1)}` : `v${raw}`;
  });
  readonly brandName = signal<string>('Rebecca AI');
  readonly adminTitle = signal<string>('REBECCA AI CORE ADMIN');
  readonly personaDisplayName = signal<string>('レベッカ');
  readonly personaEnglishName = signal<string>('Rebecca');
  readonly personaName = signal<string>('Rebecca');
  readonly avatarUrl = signal<string>('rebecca_icon.png');
  private readonly httpBackend = inject(HttpBackend);

  /**
   * Returns localized persona name based on active language.
   */
  getPersonaName(lang: string): string {
    return lang === 'en' ? this.personaEnglishName() : this.personaDisplayName();
  }

  /**
   * Asynchronously fetches the runtime configuration before the Angular application bootstraps.
   * Uses HttpBackend directly to bypass interceptors during the initialization phase.
   */
  async loadAppConfig(): Promise<void> {
    const http = new HttpClient(this.httpBackend);
    try {
      const data = await firstValueFrom(http.get<RuntimeConfig>('/api/v1/config'));
      if (data) {
        this.config = data;
        if (data.appTimezone) {
          this.appTimezone.set(data.appTimezone);
        }
        if (data.publicSiteUrl) {
          this.publicSiteUrl.set(data.publicSiteUrl);
        }
        if (data.version) {
          this.version.set(data.version);
        }
        if (data.persona) {
          this.brandName.set(data.persona.brandName);
          this.adminTitle.set(data.persona.adminTitle);
          this.personaDisplayName.set(data.persona.displayName);
          this.personaEnglishName.set(data.persona.englishName);
          this.personaName.set(data.persona.displayName);
          this.avatarUrl.set(data.persona.avatarUrl);
        }
      }
    } catch {
      this.config = {
        firebase: environment.firebase,
        apiUrl: environment.apiUrl,
        publicSiteUrl: 'https://rebecca-ai.net',
        production: environment.production,
        useEmulators: ((environment as Record<string, unknown>)['useEmulators'] as boolean | undefined) ?? false,
      };
      this.publicSiteUrl.set('https://rebecca-ai.net');
    }
  }

  get runtimeConfig(): RuntimeConfig | null {
    return this.config;
  }

  get firebaseConfig() {
    return this.config?.firebase ?? environment.firebase;
  }

  get apiUrl(): string {
    return this.config?.apiUrl ?? environment.apiUrl;
  }

  get isEmulator(): boolean {
    if (this.config?.production === true) {
      return false;
    }
    return this.config?.useEmulators === true;
  }
}
