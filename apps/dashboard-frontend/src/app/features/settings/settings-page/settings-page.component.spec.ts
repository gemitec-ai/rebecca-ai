import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpClientTestingModule } from '@angular/common/http/testing';
import { SettingsPageComponent } from './settings-page.component';
import { SettingsService } from '../../../core/services/settings.service';

describe('SettingsPageComponent', () => {
  let component: SettingsPageComponent;
  let fixture: ComponentFixture<SettingsPageComponent>;
  let settingsService: SettingsService;

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [SettingsPageComponent, HttpClientTestingModule],
      providers: [SettingsService],
    }).compileComponents();

    fixture = TestBed.createComponent(SettingsPageComponent);
    component = fixture.componentInstance;
    settingsService = TestBed.inject(SettingsService);
    fixture.detectChanges();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('should expose typed value/label language and timezone options', () => {
    expect(component.langOptions.length).toBe(2);
    expect(component.langOptions.map((opt) => opt.value)).toEqual(['ja', 'en']);
    expect(component.tzOptions.length).toBeGreaterThan(20);
  });

  it('should update language for valid values and ignore unknown values', () => {
    component.onLanguageChange('en');
    expect(settingsService.selectedLang()).toBe('en');
    expect(component.selectedLang()).toBe('en');

    component.onLanguageChange('unknown-lang');
    expect(settingsService.selectedLang()).toBe('en');
  });

  it('should update timezone for valid values and ignore unknown values', () => {
    component.onTimezoneChange('UTC');
    expect(settingsService.selectedTz()).toBe('UTC');
    expect(component.selectedTz()).toBe('UTC');

    component.onTimezoneChange('Unknown/Zone');
    expect(settingsService.selectedTz()).toBe('UTC');
  });
});
