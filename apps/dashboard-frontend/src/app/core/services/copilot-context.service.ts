import { Injectable, inject, signal, computed } from '@angular/core';
import { Router, NavigationEnd } from '@angular/router';
import { filter } from 'rxjs/operators';
import { TranslationService } from './translation.service';

export interface FocusedEntity {
  type: 'post' | 'user' | 'asset' | 'memory' | 'general' | 'supporter' | 'lounge_user';
  id: string;
  label: string;
  details?: Record<string, unknown>;
}

/**
 * Service tracking current route and active entity to dynamically supply
 * rich UI context and suggestion chips to Rebecca Copilot.
 */
@Injectable({
  providedIn: 'root'
})
export class CopilotContextService {
  private router = inject(Router);
  private translationService = inject(TranslationService);

  /** Active URL path signal */
  currentRoute = signal<string>(typeof window !== 'undefined' ? window.location.pathname : '/dashboard');

  /** Currently focused entity (e.g. opened in right drawer) */
  focusedEntity = signal<FocusedEntity | null>(null);

  constructor() {
    // Also sync on construct if window available
    if (typeof window !== 'undefined' && window.location.pathname) {
      this.currentRoute.set(window.location.pathname);
    }

    if (this.router?.events) {
      this.router.events
        .pipe(filter((event): event is NavigationEnd => event instanceof NavigationEnd))
        .subscribe(event => {
          this.currentRoute.set(event.urlAfterRedirects || event.url || (typeof window !== 'undefined' ? window.location.pathname : '/dashboard'));
          // Clear drawer focus when moving between main pages
          this.focusedEntity.set(null);
        });
    }
  }

  /**
   * Sets the currently inspected entity context (e.g. from an opened drawer or clicked item).
   */
  setFocusedEntity(entity: FocusedEntity | null): void {
    this.focusedEntity.set(entity);
  }

  /**
   * Clears the currently focused entity context.
   */
  clearFocusedEntity(): void {
    this.focusedEntity.set(null);
  }

  /**
   * Computed concise context badge text displayed at top of AI drawer.
   */
  contextBadge = computed<string>(() => {
    const focused = this.focusedEntity();
    if (focused) {
      if (focused.type === 'post') return `Post #${focused.id.slice(0, 8)}`;
      if (focused.type === 'user') return `User ${focused.label}`;
      if (focused.type === 'asset') return `Asset ${focused.label}`;
      if (focused.type === 'supporter') return `Supporter ${focused.label}`;
      if (focused.type === 'lounge_user') return `Lounge ${focused.label}`;
      return `${focused.type}: ${focused.label}`;
    }

    const route = this.currentRoute();
    if (route.includes('/posts')) return this.translationService.t('nav.posts');
    if (route.includes('/supporters')) return this.translationService.t('nav.supporters');
    if (route.includes('/lounge')) return this.translationService.t('nav.lounge');
    if (route.includes('/campaigns')) return this.translationService.t('nav.campaigns');
    if (route.includes('/assets')) return this.translationService.t('nav.assets');
    if (route.includes('/users')) return this.translationService.t('nav.users');
    if (route.includes('/memory')) return this.translationService.t('nav.memory');
    if (route.includes('/settings')) return this.translationService.t('nav.settings');
    return this.translationService.t('dashboard.overview');
  });

  /**
   * Computed full context description sent to LLM for grounding.
   */
  fullContextDescription = computed<string>(() => {
    const focused = this.focusedEntity();
    if (focused) {
      return `Currently inspecting ${focused.type} details: ID=${focused.id}, Label="${focused.label}", Details=${JSON.stringify(focused.details || {})}`;
    }

    const route = this.currentRoute();
    if (route.includes('/posts')) return 'Page: Posts Management (Timeline Post History, search, bulk delete from X, manual post synchronization, and manual reply execution)';
    if (route.includes('/supporters')) return 'Page: Supporters & Tipping (Managing sponsor donations, Hall of Fame credits, digital reward distribution, and appreciation posts)';
    if (route.includes('/lounge')) return 'Page: Private Lounge Management (Managing Private Lounge accounts, quotas, credit lots, suspensions, and in-app announcements)';
    if (route.includes('/campaigns')) return 'Page: Campaign Narrative (Managing multi-day event campaigns, itinerary slots, AI storytelling prompts, and scheduled posts)';
    if (route.includes('/assets')) return 'Page: Assets Library (Managing image assets, caption embeddings, and bulk retries)';
    if (route.includes('/users')) return 'Page: User Relations (Managing followers, interaction metrics, RAG memory status, and blocklist)';
    if (route.includes('/memory')) return 'Page: Memory Management (Managing Persona Core Prompt, Extended Tuning, and Global Timeline Summary)';
    if (route.includes('/settings')) return 'Page: System Settings (Global Timezones and Language Preferences)';
    return 'Page: Performance Dashboard (KPI Overview and Leaderboards)';
  });

  /**
   * Dynamically suggested follow-up chips based on active route, entity, and language.
   */
  suggestionChips = computed<string[]>(() => {
    const isEn = this.translationService.currentLang() === 'en';
    const focused = this.focusedEntity();

    if (focused) {
      if (focused.type === 'post') {
        return isEn 
          ? ['Analyze tone and engagement', 'Should I delete this post?', 'Find similar past posts']
          : ['トーンと反響を分析', 'この投稿を削除すべき？', '類似の過去投稿を検索'];
      }
      if (focused.type === 'user') {
        return isEn 
          ? ['Past interactions with user', 'Should we block them?', 'Check RAG memories']
          : ['このユーザーの過去の対話は？', 'ブロックすべき？', '重要記憶（RAG）を確認'];
      }
      if (focused.type === 'supporter') {
        return isEn 
          ? ['Check donation details', 'Why did appreciation post fail?', 'Review credit visibility']
          : ['支援詳細を確認', 'お礼ポスト失敗の原因は？', 'クレジット掲載設定を確認'];
      }
      if (focused.type === 'lounge_user') {
        return isEn
          ? ['Summarize account & quota status', 'Review suspension audit & lots', 'Check risk before taking action']
          : ['アカウント・残回数状況を要約', '停止監査・チケットロットを確認', '措置前のリスクを確認'];
      }
      if (focused.type === 'asset') {
        return isEn 
          ? ['Evaluate caption quality', 'Regenerate caption', 'Check image usage']
          : ['キャプションの品質を評価', 'キャプションを再生成', 'この画像の使用状況'];
      }
    }

    const route = this.currentRoute();
    if (route.includes('/posts')) {
      return isEn
        ? ['Show top 5 viral posts', 'Trigger Post Sync', 'Execute Replies']
        : ['直近で伸びた投稿TOP5は？', 'ポスト同期を実行', 'リプライ処理を実行'];
    }
    if (route.includes('/supporters')) {
      return isEn 
        ? ['Supporter revenue overview', 'Check failed appreciation posts', 'Manage reward illustration pool']
        : ['サポーター支援の概要は？', '失敗したお礼ポストを確認', '特典イラストプール管理'];
    }
    if (route.includes('/lounge')) {
      return isEn
        ? ['Review Lounge management workflow', 'When should an account be suspended?', 'Announcement writing checklist']
        : ['Lounge管理の運用ポイントを確認', 'アカウント停止の判断基準は？', 'お知らせ作成時のチェックポイント'];
    }
    if (route.includes('/campaigns')) {
      return isEn 
        ? ['Active campaign status', 'How to schedule narrative slots?', 'Advice for campaign prompts']
        : ['進行中キャンペーンの状況は？', '旅程スロットの設定方法は？', '演出プロンプトのアドバイス'];
    }
    if (route.includes('/assets')) {
      return isEn 
        ? ['Check failed captions', 'Find unused assets', 'Bulk regenerate captions']
        : ['失敗したキャプションを確認', '未利用アセットを検索', 'キャプションの一括再生成'];
    }
    if (route.includes('/users')) {
      return isEn 
        ? ['Top active users', 'Check blocked users', 'RAG memory generation status']
        : ['アクティブユーザー上位は？', 'ブロック中ユーザーを確認', 'RAG記憶の生成状況'];
    }
    if (route.includes('/memory')) {
      return isEn 
        ? ['Explain memory layers', 'Trigger Force Dreaming', 'Layer 1 tuning advice']
        : ['ペルソナの各層を解説して', '強制ドリーミングを実行', 'Layer 1 の調整アドバイス'];
    }
    if (route.includes('/settings')) {
      return isEn 
        ? ['Review timezone settings', 'Cloud sync status', 'System diagnostics']
        : ['タイムゾーン設定の確認', 'クラウド同期ステータス', 'システム診断'];
    }
    return isEn 
      ? ['Summarize KPI trends', 'Why did engagement drop?', 'Check system alerts']
      : ['KPI推移を要約して', 'エンゲージメント低下の原因は？', 'システムアラートを確認'];
  });
}
