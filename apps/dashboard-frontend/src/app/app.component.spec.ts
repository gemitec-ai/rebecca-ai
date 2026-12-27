import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { AppComponent } from './app.component';
import { NavigationEnd, Router, provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { AuthService } from './core/services/auth.service';
import { CopilotService } from './core/services/copilot.service';
import { Subject, of } from 'rxjs';

describe('AppComponent', () => {
  let mockAuthService: jasmine.SpyObj<AuthService>;

  beforeEach(async () => {
    mockAuthService = jasmine.createSpyObj('AuthService', ['waitForInit'], {
      currentUser$: of({ uid: 'user_1' } as any),
      currentUserSignal: signal({ uid: 'user_1' } as any),
      currentUser: { uid: 'user_1' } as any
    });
    mockAuthService.waitForInit.and.returnValue(Promise.resolve());

    const copilotServiceStub: Pick<
      CopilotService,
      'messages' | 'isLoading' | 'sendMessage' | 'clearSession' | 'approveAction' | 'cancelAction'
    > = {
      messages: signal([]),
      isLoading: signal(false),
      sendMessage: async () => undefined,
      clearSession: () => undefined,
      approveAction: async () => undefined,
      cancelAction: () => undefined,
    };

    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: AuthService, useValue: mockAuthService },
        { provide: CopilotService, useValue: copilotServiceStub },
      ]
    }).compileComponents();
  });

  it('should create the app, keep top-nav outside main-scroll-viewport, and reset scrollTop on NavigationEnd', () => {
    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    fixture.detectChanges();

    expect(app).toBeTruthy();
    expect(app.isLoggedIn()).toBeTrue();

    const hostEl = fixture.nativeElement as HTMLElement;
    const viewport = hostEl.querySelector('main.main-scroll-viewport') as HTMLElement;
    const topNav = hostEl.querySelector('app-top-nav');
    expect(viewport).toBeTruthy();
    expect(topNav).toBeTruthy();
    expect(viewport.contains(topNav)).toBeFalse();

    Object.defineProperty(viewport, 'scrollTop', { value: 250, writable: true, configurable: true });
    expect(viewport.scrollTop).toBe(250);

    const router = TestBed.inject(Router);
    (router.events as unknown as Subject<NavigationEnd>).next(
      new NavigationEnd(1, '/dashboard', '/posts'),
    );
    expect(viewport.scrollTop).toBe(0);
  });
});
