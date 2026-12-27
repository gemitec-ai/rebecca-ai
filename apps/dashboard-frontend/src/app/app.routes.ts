import { Routes } from '@angular/router';
import { DashboardPageComponent } from './features/dashboard/dashboard-page/dashboard-page.component';
import { PostsPageComponent } from './features/posts/posts-page/posts-page.component';
import { MemoryPageComponent } from './features/memory/memory-page/memory-page.component';
import { AssetsPageComponent } from './features/assets/assets-page/assets-page.component';
import { UsersPageComponent } from './features/users/users-page/users-page.component';
import { SettingsPageComponent } from './features/settings/settings-page/settings-page.component';
import { SupportersPageComponent } from './features/supporters/supporters-page/supporters-page.component';
import { LoungePageComponent } from './features/lounge/lounge-page/lounge-page.component';
import { LoginPageComponent } from './features/auth/login-page/login-page.component';
import { CampaignListComponent } from './features/campaigns/campaign-list/campaign-list.component';
import { CampaignEditorComponent } from './features/campaigns/campaign-editor/campaign-editor.component';
import { authGuard } from './core/guards/auth.guard';

export const routes: Routes = [
  { path: '', redirectTo: 'dashboard', pathMatch: 'full' },
  { path: 'login', component: LoginPageComponent },
  { path: 'dashboard', component: DashboardPageComponent, canActivate: [authGuard] },
  { path: 'posts', component: PostsPageComponent, canActivate: [authGuard] },
  { path: 'memory', component: MemoryPageComponent, canActivate: [authGuard] },
  { path: 'assets', component: AssetsPageComponent, canActivate: [authGuard] },
  { path: 'users', component: UsersPageComponent, canActivate: [authGuard] },
  { path: 'campaigns', component: CampaignListComponent, canActivate: [authGuard] },
  { path: 'campaigns/new', component: CampaignEditorComponent, canActivate: [authGuard] },
  { path: 'campaigns/:id', component: CampaignEditorComponent, canActivate: [authGuard] },
  { path: 'supporters', component: SupportersPageComponent, canActivate: [authGuard] },
  { path: 'lounge', component: LoungePageComponent, canActivate: [authGuard] },
  { path: 'settings', component: SettingsPageComponent, canActivate: [authGuard] }
];

