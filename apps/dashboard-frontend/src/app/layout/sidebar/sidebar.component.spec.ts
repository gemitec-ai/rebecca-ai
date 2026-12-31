import { ComponentFixture, TestBed } from '@angular/core/testing';
import { RouterTestingModule } from '@angular/router/testing';
import { HttpClientTestingModule } from '@angular/common/http/testing';
import { SidebarComponent } from './sidebar.component';
import { ConfigService } from '../../core/services/config.service';

describe('SidebarComponent', () => {
  let component: SidebarComponent;
  let fixture: ComponentFixture<SidebarComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SidebarComponent, RouterTestingModule, HttpClientTestingModule],
      providers: [ConfigService]
    }).compileComponents();

    fixture = TestBed.createComponent(SidebarComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create sidebar component with brandName and version', () => {
    expect(component).toBeTruthy();
    expect(component.brandName()).toBe('Rebecca AI');
    expect(component.publicSiteUrl()).toBeDefined();
    expect(component.version()).toBeDefined();
  });

  it('should omit sidebar version when empty and normalize single v prefix', () => {
    const configService = TestBed.inject(ConfigService);
    const el = fixture.nativeElement as HTMLElement;

    configService.version.set('');
    fixture.detectChanges();
    expect(el.querySelector('.sidebar-version')).toBeNull();

    configService.version.set('1.59.0');
    fixture.detectChanges();
    expect(el.querySelector('.sidebar-version')?.textContent?.trim()).toBe('v1.59.0');

    configService.version.set('v1.59.0');
    fixture.detectChanges();
    expect(el.querySelector('.sidebar-version')?.textContent?.trim()).toBe('v1.59.0');
  });
});
