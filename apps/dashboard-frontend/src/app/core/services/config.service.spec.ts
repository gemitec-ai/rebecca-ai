import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { ConfigService } from './config.service';

describe('ConfigService', () => {
  let service: ConfigService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule],
      providers: [ConfigService]
    });
    service = TestBed.inject(ConfigService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('should initialize with default site URL', () => {
    expect(service.publicSiteUrl()).toBe('https://rebecca-ai.net');
    expect(service.runtimeConfig).toBeNull();
  });

  it('should successfully load runtime config from /api/v1/config', async () => {
    const mockConfig = {
      firebase: {
        apiKey: 'test-api-key',
        authDomain: 'test.firebaseapp.com',
        projectId: 'test-project',
        storageBucket: 'test.appspot.com',
        messagingSenderId: '12345',
        appId: '1:12345:web:test'
      },
      apiUrl: 'https://admin.rebecca-ai.net/api/v1',
      version: '1.7.0',
      publicSiteUrl: 'https://rebecca-ai.net',
      production: true,
      useEmulators: false
    };

    const loadPromise = service.loadAppConfig();

    const req = httpMock.expectOne('/api/v1/config');
    expect(req.request.method).toBe('GET');
    req.flush(mockConfig);
    await loadPromise;

    expect(service.runtimeConfig).toEqual(mockConfig);
    expect(service.firebaseConfig.apiKey).toBe('test-api-key');
    expect(service.apiUrl).toBe('https://admin.rebecca-ai.net/api/v1');
    expect(service.version()).toBe('1.7.0');
    expect(service.isEmulator).toBeFalse();

    mockConfig.production = false;
    mockConfig.useEmulators = true;
    const loadPromise2 = service.loadAppConfig();
    const req2 = httpMock.expectOne('/api/v1/config');
    req2.flush(mockConfig);
    await loadPromise2;
    expect(service.isEmulator).toBeTrue();
  });

  it('should handle config when optional fields like version or publicSiteUrl are missing', async () => {
    const mockMinimalConfig = {
      firebase: {
        apiKey: 'key',
        authDomain: 'domain',
        projectId: 'pid',
        storageBucket: 'bucket',
        messagingSenderId: 'mid',
        appId: 'aid'
      },
      apiUrl: '/api',
      publicSiteUrl: '',
      production: false,
      useEmulators: false
    };

    const loadPromise = service.loadAppConfig();
    const req = httpMock.expectOne('/api/v1/config');
    req.flush(mockMinimalConfig);
    await loadPromise;

    expect(service.runtimeConfig).toEqual(mockMinimalConfig);
    expect(service.version()).toBe('');
  });

  it('should fall back gracefully to environment defaults when /api/v1/config fails', async () => {
    const loadPromise = service.loadAppConfig();
    const req = httpMock.expectOne('/api/v1/config');
    req.flush('Network error', { status: 500, statusText: 'Server Error' });
    await loadPromise;

    expect(service.runtimeConfig).not.toBeNull();
    expect(service.publicSiteUrl()).toBe('https://rebecca-ai.net');
    expect(service.version()).toBe('');
    expect(service.apiUrl).toBeDefined();
    expect(service.firebaseConfig).toBeDefined();
  });

  it('should return environment fallbacks when config is null', () => {
    (service as any).config = null;
    expect(service.firebaseConfig).toBeDefined();
    expect(service.apiUrl).toBeDefined();
    expect(service.isEmulator).toBeFalse();
  });

  it('should return isEmulator false when config.production is true', () => {
    (service as any).config = { production: true, useEmulators: true };
    expect(service.isEmulator).toBeFalse();
  });

  it('should return isEmulator true when config.production is false and useEmulators is true', () => {
    (service as any).config = { production: false, useEmulators: true };
    expect(service.isEmulator).toBeTrue();
  });

  it('should support localized persona names with getPersonaName', async () => {
    expect(service.personaDisplayName()).toBe('レベッカ');
    expect(service.personaEnglishName()).toBe('Rebecca');
    expect(service.getPersonaName('ja')).toBe('レベッカ');
    expect(service.getPersonaName('en')).toBe('Rebecca');

    const mockConfigWithPersona = {
      firebase: { apiKey: 'k', authDomain: 'd', projectId: 'p', storageBucket: 'b', messagingSenderId: 'm', appId: 'a' },
      apiUrl: '/api',
      publicSiteUrl: 'https://rebecca-ai.net',
      production: true,
      useEmulators: false,
      persona: {
        id: 'rebecca',
        displayName: 'レベッカ (カスタム)',
        englishName: 'Rebecca (Custom)',
        adminTitle: 'Custom Admin',
        brandName: 'Custom Brand',
        avatarUrl: 'custom.png'
      }
    };

    const loadPromise = service.loadAppConfig();
    const req = httpMock.expectOne('/api/v1/config');
    req.flush(mockConfigWithPersona);
    await loadPromise;

    expect(service.personaDisplayName()).toBe('レベッカ (カスタム)');
    expect(service.personaEnglishName()).toBe('Rebecca (Custom)');
    expect(service.getPersonaName('ja')).toBe('レベッカ (カスタム)');
    expect(service.getPersonaName('en')).toBe('Rebecca (Custom)');
  });

  it('should normalize formattedVersion with a single lowercase v prefix', () => {
    service.version.set('');
    expect(service.formattedVersion()).toBe('');

    service.version.set('   ');
    expect(service.formattedVersion()).toBe('');

    service.version.set('1.59.0');
    expect(service.formattedVersion()).toBe('v1.59.0');

    service.version.set('v1.59.0');
    expect(service.formattedVersion()).toBe('v1.59.0');

    service.version.set('V1.59.0');
    expect(service.formattedVersion()).toBe('v1.59.0');

    service.version.set('  v1.59.0  ');
    expect(service.formattedVersion()).toBe('v1.59.0');
  });
});
