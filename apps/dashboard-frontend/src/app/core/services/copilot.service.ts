import { Injectable, inject, signal, effect, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { COPILOT_REPOSITORY } from '../ports/copilot.repository';
import { USERS_REPOSITORY } from '../ports/users.repository';
import { DASHBOARD_REPOSITORY } from '../ports/dashboard.repository';
import { MEMORY_REPOSITORY } from '../ports/memory.repository';
import { ASSETS_REPOSITORY } from '../ports/assets.repository';
import { CopilotContextService } from './copilot-context.service';
import { ToastService } from '../../shared/services/toast.service';
import { SettingsService } from './settings.service';
import { TranslationService } from './translation.service';
import { FrontendLoggerService } from './frontend-logger.service';
import { CopilotChatMessage, CopilotAction, UserStatus } from '@rebecca/types';

/**
 * Service managing Rebecca Copilot chat state, message history persistence,
 * real-time LLM interaction, and two-phase Human-In-The-Loop action execution.
 */
@Injectable({
  providedIn: 'root'
})
export class CopilotService {
  private copilotRepo = inject(COPILOT_REPOSITORY);
  private contextService = inject(CopilotContextService);
  private toastService = inject(ToastService);
  private settingsService = inject(SettingsService);
  private translationService = inject(TranslationService);
  private readonly logger = inject(FrontendLoggerService);
  private router = inject(Router);

  private usersRepo = inject(USERS_REPOSITORY);
  private dashboardRepo = inject(DASHBOARD_REPOSITORY);
  private memoryRepo = inject(MEMORY_REPOSITORY);
  private assetsRepo = inject(ASSETS_REPOSITORY);

  private readonly STORAGE_KEY = 'rebecca_copilot_session_history';

  /** Reactive list of chat messages */
  messages = signal<CopilotChatMessage[]>([]);

  /** AI thinking / loading state signal */
  isLoading = signal<boolean>(false);

  constructor() {
    this.hydrateSession();

    // Persist messages whenever signal updates
    effect(() => {
      const current = this.messages();
      if (typeof window !== 'undefined' && window.sessionStorage) {
        sessionStorage.setItem(this.STORAGE_KEY, JSON.stringify(current));
      }
    });

    // Clean effect: track ONLY currentLang and read messages untracked to prevent infinite reactive loop
    effect(() => {
      this.translationService.currentLang();
      const current = untracked(() => this.messages());
      if (current.length === 1 && current[0].id === 'initial-greeting') {
        const localizedGreeting = this.translationService.t('copilot.greeting');
        if (current[0].text !== localizedGreeting) {
          this.messages.set([
            {
              id: 'initial-greeting',
              role: 'model',
              text: localizedGreeting,
              time: new Date().toISOString(),
              actionStatus: 'pending'
            }
          ]);
        }
      }
    });
  }

  private hydrateSession(): void {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const saved = sessionStorage.getItem(this.STORAGE_KEY);
      if (saved) {
        try {
          const parsed = JSON.parse(saved);
          if (Array.isArray(parsed) && parsed.length > 0) {
            this.messages.set(parsed);
            return;
          }
        } catch (e) {
          this.logger.warn('CopilotService', 'Could not restore copilot session', e);
        }
      }
    }

    // Default welcoming message
    this.messages.set([
      {
        id: 'initial-greeting',
        role: 'model',
        text: this.translationService.t('copilot.greeting'),
        time: new Date().toISOString(),
        actionStatus: 'pending'
      }
    ]);
  }

  /**
   * Sends a user message to Rebecca Copilot and streams the structured response.
   */
  sendMessage(text: string): void {
    const trimmed = text.trim();
    if (!trimmed || this.isLoading()) return;

    const userMsg: CopilotChatMessage = {
      id: `msg-${Date.now()}-user`,
      role: 'user',
      text: trimmed,
      time: new Date().toISOString()
    };

    // Append user message immediately
    this.messages.update(prev => [...prev, userMsg]);
    this.isLoading.set(true);

    const historyPayload = this.messages().slice(0, -1).map(m => ({
      role: m.role,
      text: m.text,
      ...(m.thought ? { thought: m.thought } : {}),
      time: m.time
    }));

    const lang = (this.settingsService.selectedLang() === 'en' ? 'en' : 'ja') as 'ja' | 'en';
    const timezone = this.settingsService.selectedTz();

    this.copilotRepo.chat({
      message: trimmed,
      currentContext: this.contextService.fullContextDescription(),
      history: historyPayload,
      language: lang,
      timezone
    }).subscribe({
      next: (res) => {
        const modelMsg: CopilotChatMessage = {
          id: `msg-${Date.now()}-model`,
          role: 'model',
          text: res.reply,
          ...(res.thought ? { thought: res.thought } : {}),
          time: new Date().toISOString(),
          actionRequired: res.actionRequired ?? undefined,
          suggestionChips: res.suggestionChips ?? [],
          actionStatus: res.actionRequired ? 'pending' : undefined,
          attachments: res.attachments ?? []
        };

        this.messages.update(prev => [...prev, modelMsg]);
        this.isLoading.set(false);
      },
      error: (err) => {
        this.logger.error('CopilotService', 'Copilot request failed', err);
        const isEn = this.translationService.currentLang() === 'en';
        const errorMsg: CopilotChatMessage = {
          id: `msg-${Date.now()}-error`,
          role: 'model',
          text: isEn 
            ? 'A communication error occurred and no response was received from the server or AI model. Please try again.'
            : '通信エラーが発生しました。サーバーまたはAIモデルから応答がありません。もう一度お試しください。',
          time: new Date().toISOString()
        };
        this.messages.update(prev => [...prev, errorMsg]);
        this.isLoading.set(false);
      }
    });
  }

  /**
   * Approves and executes a proposed system action (Human-In-The-Loop approval).
   */
  approveAction(msgIndex: number, action: CopilotAction): void {
    this.messages.update(prev => {
      const updated = [...prev];
      if (updated[msgIndex]) {
        updated[msgIndex] = { ...updated[msgIndex], actionStatus: 'executed' };
      }
      return updated;
    });

    const payload = action.payload || {};
    const isEn = this.translationService.currentLang() === 'en';

    switch (action.type) {
      case 'BLOCK_USER': {
        const focused = this.contextService.focusedEntity();
        let targetId = typeof payload['userId'] === 'string' ? payload['userId'].trim() : '';
        if (!targetId && focused?.type === 'user') {
          targetId = focused.id;
        }
        const cleanId = targetId.replace(/^@/, '').trim();
        const handle = typeof payload['handle'] === 'string' ? payload['handle'].trim() : '';
        const name = typeof payload['name'] === 'string' ? payload['name'].trim() : '';
        const displayLabel = handle || (name ? `@${name}` : (cleanId ? `@${cleanId}` : ''));
        if (cleanId) {
          this.usersRepo.bulkUpdateStatus([cleanId], UserStatus.BLOCKED).subscribe({
            next: () => {
              const currentFocus = this.contextService.focusedEntity();
              if (currentFocus && currentFocus.type === 'user') {
                this.contextService.setFocusedEntity({
                  ...currentFocus,
                  details: { ...(currentFocus.details || {}), status: UserStatus.BLOCKED }
                });
              }
              const label = displayLabel || `@${cleanId}`;
              this.toastService.show(isEn ? `Blocked user ${label}` : `ユーザー ${label} を正常にブロックしました`, 'success');
              this.appendSystemAck(isEn ? `Blocked user ${label}.` : `ユーザー ${label} をブロックしました。`);
            },
            error: () => this.toastService.show(isEn ? `Failed to block user` : `ブロック操作に失敗しました`, 'error')
          });
        } else {
          this.toastService.show(isEn ? `No target user specified to block` : `ブロック対象のユーザーが指定されていません`, 'error');
        }
        break;
      }

      case 'UNBLOCK_USER': {
        const focused = this.contextService.focusedEntity();
        let targetId = typeof payload['userId'] === 'string' ? payload['userId'].trim() : '';
        if (!targetId && focused?.type === 'user') {
          targetId = focused.id;
        }
        const cleanId = targetId.replace(/^@/, '').trim();
        const handle = typeof payload['handle'] === 'string' ? payload['handle'].trim() : '';
        const name = typeof payload['name'] === 'string' ? payload['name'].trim() : '';
        const displayLabel = handle || (name ? `@${name}` : (cleanId ? `@${cleanId}` : ''));
        if (cleanId) {
          this.usersRepo.bulkUpdateStatus([cleanId], UserStatus.ACTIVE).subscribe({
            next: () => {
              const currentFocus = this.contextService.focusedEntity();
              if (currentFocus && currentFocus.type === 'user') {
                this.contextService.setFocusedEntity({
                  ...currentFocus,
                  details: { ...(currentFocus.details || {}), status: UserStatus.ACTIVE }
                });
              }
              const label = displayLabel || `@${cleanId}`;
              this.toastService.show(isEn ? `Unblocked user ${label}` : `ユーザー ${label} のブロックを解除しました`, 'success');
              this.appendSystemAck(isEn ? `Unblocked user ${label}.` : `ユーザー ${label} のブロックを解除しました。`);
            },
            error: () => this.toastService.show(isEn ? `Failed to unblock user` : `ブロック解除に失敗しました`, 'error')
          });
        } else {
          this.toastService.show(isEn ? `No target user specified to block` : `ブロック対象のユーザーが指定されていません`, 'error');
        }
        break;
      }

      case 'DELETE_POST': {
        const focused = this.contextService.focusedEntity();
        let targetId = typeof payload['postId'] === 'string' ? payload['postId'].trim() : '';
        if (!targetId && focused?.type === 'post') {
          targetId = focused.id;
        }
        const cleanPostId = targetId.replace(/^#/, '').trim();
        if (cleanPostId) {
          this.dashboardRepo.deletePosts([cleanPostId]).subscribe({
            next: () => {
              this.toastService.show(isEn ? `Deleted post #${cleanPostId}` : `投稿 #${cleanPostId} を正常に削除しました`, 'success');
              this.appendSystemAck(isEn ? `Deleted post #${cleanPostId} from the system and X.` : `投稿 #${cleanPostId} をシステムおよびXから削除しました。`);
            },
            error: () => this.toastService.show(isEn ? `Failed to delete post` : `投稿削除に失敗しました`, 'error')
          });
        } else {
          this.toastService.show(isEn ? `No post specified to delete` : `削除対象の投稿が指定されていません`, 'error');
        }
        break;
      }

      case 'FORCE_DREAMING': {
        this.memoryRepo.triggerDreaming().subscribe({
            next: () => {
              this.toastService.show(isEn ? `Force Dreaming completed` : `システムドリーミングを開始しました`, 'success');
              this.appendSystemAck(isEn ? `Memory consolidation (Dreaming) triggered successfully.` : `記憶統合（ドリーミング）を実行しました。`);
            },
            error: () => this.toastService.show(isEn ? `Force Dreaming failed` : `ドリーミング実行に失敗しました`, 'error')
        });
        break;
      }

      case 'REGENERATE_CAPTIONS': {
        this.assetsRepo.regenerateCaptions([]).subscribe({
          next: () => {
            this.toastService.show(isEn ? `Triggered caption regeneration` : `キャプション再生成ジョブを開始しました`, 'success');
            this.appendSystemAck(isEn ? `Started background job to regenerate failed captions.` : `失敗したアセットのキャプション再生成ジョブをバックグラウンドで開始しました。`);
          },
          error: () => this.toastService.show(isEn ? `Failed to regenerate captions` : `キャプション再生成に失敗しました`, 'error')
        });
        break;
      }

      case 'SYNC_POSTS': {
        this.dashboardRepo.syncPosts().subscribe({
          next: () => {
            this.toastService.show(isEn ? 'Timeline post synchronization completed' : 'タイムラインのポスト同期が完了しました。', 'success');
            this.appendSystemAck(isEn ? 'Timeline post synchronization completed.' : 'タイムラインのポスト同期が完了しました。');
          },
          error: () => this.toastService.show(isEn ? 'Failed to synchronize timeline posts' : 'ポスト同期に失敗しました。', 'error')
        });
        break;
      }

      case 'TRIGGER_REPLY': {
        this.dashboardRepo.triggerReply().subscribe({
          next: () => {
            this.toastService.show(isEn ? 'Reply batch execution triggered' : 'リプライ処理の実行を開始しました。', 'success');
            this.appendSystemAck(isEn ? 'Started mentions polling and reply batch execution.' : 'メンション取得とリプライ処理バッチを開始しました。');
          },
          error: () => this.toastService.show(isEn ? 'Failed to trigger reply execution' : 'リプライ実行に失敗しました。', 'error')
        });
        break;
      }


      default:
        this.logger.warn('CopilotService', 'Unknown action type', action.type);
    }
  }

  /**
   * Cancels a proposed system action.
   */
  cancelAction(msgIndex: number): void {
    this.messages.update(prev => {
      const updated = [...prev];
      if (updated[msgIndex]) {
        updated[msgIndex] = { ...updated[msgIndex], actionStatus: 'cancelled' };
      }
      return updated;
    });
    const isEn = this.translationService.currentLang() === 'en';
    this.toastService.show(isEn ? 'Action execution cancelled' : 'アクションの実行をキャンセルしました', 'info');
  }

  private appendSystemAck(text: string): void {
    this.messages.update(prev => [
      ...prev,
      {
        id: `msg-${Date.now()}-ack`,
        role: 'model',
        text,
        time: new Date().toISOString()
      }
    ]);
  }

  /**
   * Clears entire session history.
   */
  clearHistory(): void {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      sessionStorage.removeItem(this.STORAGE_KEY);
    }
    this.hydrateSession();
  }
}
