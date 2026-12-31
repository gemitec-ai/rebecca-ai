import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TopNavComponent } from './top-nav.component';
import { AuthService } from '../../core/services/auth.service';
import { DrawerService } from '../../core/services/drawer.service';
import { TranslationService } from '../../core/services/translation.service';
import { SettingsService } from '../../core/services/settings.service';
import { Router } from '@angular/router';
import { of } from 'rxjs';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';

import { signal, WritableSignal } from '@angular/core';

describe('TopNavComponent', () => {
  let component: TopNavComponent;
  let fixture: ComponentFixture<TopNavComponent>;
  let mockAuthService: jasmine.SpyObj<AuthService>;
  let mockRouter: jasmine.SpyObj<Router>;
  let userSignal: WritableSignal<any>;
  let drawerService: DrawerService;

  beforeEach(async () => {
    userSignal = signal({ displayName: 'Test User', email: 'test@example.com', photoURL: null });
    mockAuthService = jasmine.createSpyObj('AuthService', ['logout'], {
      currentUserSignal: userSignal,
      currentUser$: of({ displayName: 'Test User', email: 'test@example.com' })
    });
    mockAuthService.logout.and.returnValue(Promise.resolve());
    mockRouter = jasmine.createSpyObj('Router', ['navigate'], { url: '/dashboard' });

    await TestBed.configureTestingModule({
      imports: [TopNavComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        DrawerService,
        TranslationService,
        SettingsService,
        { provide: AuthService, useValue: mockAuthService },
        { provide: Router, useValue: mockRouter }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(TopNavComponent);
    component = fixture.componentInstance;
    drawerService = TestBed.inject(DrawerService);
    fixture.detectChanges();
  });

  it('should calculate pageTitle properly based on router url', () => {
    expect(component.pageTitle).toBeDefined();

    Object.defineProperty(mockRouter, 'url', { value: '/posts', configurable: true });
    expect(component.pageTitle).toBe('ポスト');

    Object.defineProperty(mockRouter, 'url', { value: '/campaigns', configurable: true });
    expect(component.pageTitle).toBe('キャンペーン');

    Object.defineProperty(mockRouter, 'url', { value: '/memory', configurable: true });
    expect(component.pageTitle).toBeDefined();

    Object.defineProperty(mockRouter, 'url', { value: '/assets', configurable: true });
    expect(component.pageTitle).toBeDefined();

    Object.defineProperty(mockRouter, 'url', { value: '/users', configurable: true });
    expect(component.pageTitle).toBeDefined();

    Object.defineProperty(mockRouter, 'url', { value: '/supporters', configurable: true });
    expect(component.pageTitle).toBeDefined();

    Object.defineProperty(mockRouter, 'url', { value: '/settings', configurable: true });
    expect(component.pageTitle).toBeDefined();

    Object.defineProperty(mockRouter, 'url', { value: '', configurable: true });
    expect(component.pageTitle).toBeDefined();
  });

  it('should calculate dynamic userInitial from displayName or email', () => {
    // Default fallback
    userSignal.set(null);
    expect(component.userInitial).toBe('A');

    // From displayName
    userSignal.set({ displayName: 'Rebecca Master', email: 'master@example.com' });
    expect(component.userInitial).toBe('R');

    // From email when displayName is missing
    userSignal.set({ displayName: null, email: 'alice@example.com' });
    expect(component.userInitial).toBe('A');

    // Handle whitespace/empty gracefully
    userSignal.set({ displayName: '   ', email: '' });
    expect(component.userInitial).toBe('A');
  });

  it('should provide photoURL when available, or generated SVG with initial', () => {
    userSignal.set({ photoURL: 'https://example.com/avatar.jpg' });
    expect(component.userAvatarUrl).toBe('https://example.com/avatar.jpg');

    userSignal.set({ displayName: 'Taro', photoURL: null });
    expect(component.userAvatarUrl).toContain('data:image/svg+xml;utf8');
    expect(component.userAvatarUrl).toContain('T');
  });

  it('should toggle AI copilot drawer and emit openDrawer', () => {
    spyOn(component.openDrawer, 'emit');
    spyOn(drawerService, 'toggle');

    component.toggleDrawer();

    expect(drawerService.toggle).toHaveBeenCalled();
    expect(component.openDrawer.emit).toHaveBeenCalled();
  });

  it('should toggle user dropdown menu and handle clickout', () => {
    const mockEvent = { stopPropagation: jasmine.createSpy('stopPropagation') } as any;

    component.toggleUserDropdown(mockEvent);
    expect(component.isUserDropdownOpen).toBeTrue();

    const outsideClickEvent = { target: document.createElement('div') } as any;
    component.clickout(outsideClickEvent);
    expect(component.isUserDropdownOpen).toBeFalse();
  });

  it('should navigate to /login on logout', async () => {
    await component.logout();
    expect(mockAuthService.logout).toHaveBeenCalled();
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/login']);
  });

  it('should navigate to /settings and close dropdown on navigateToSettings', () => {
    component.isUserDropdownOpen = true;
    component.navigateToSettings();
    expect(component.isUserDropdownOpen).toBeFalse();
    expect(mockRouter.navigate).toHaveBeenCalledWith(['/settings']);
  });

  it('should resolve localized personaName according to active language', () => {
    const settingsService = TestBed.inject(SettingsService);
    settingsService.setLanguage('ja');
    expect(component.personaName).toBe('レベッカ');

    settingsService.setLanguage('en');
    expect(component.personaName).toBe('Rebecca');
  });

  it('should render semantic header.topbar landmark', () => {
    const header = (fixture.nativeElement as HTMLElement).querySelector('header.topbar');
    expect(header).toBeTruthy();
  });

  it('should omit dropdown version when empty and normalize single v prefix', () => {
    const el = fixture.nativeElement as HTMLElement;
    const toggleContainer = el.querySelector('.user-menu > div:last-child') as HTMLElement;
    toggleContainer.click();
    fixture.detectChanges();

    component.configService.version.set('');
    fixture.detectChanges();
    expect(el.querySelector('.user-dropdown-version')).toBeNull();

    component.configService.version.set('1.59.0');
    fixture.detectChanges();
    expect(el.querySelector('.user-dropdown-version')?.textContent?.trim()).toBe('v1.59.0');

    component.configService.version.set('v1.59.0');
    fixture.detectChanges();
    expect(el.querySelector('.user-dropdown-version')?.textContent?.trim()).toBe('v1.59.0');
  });
});
