import {
  LOUNGE_ERROR_CODE_ACCOUNT_DELETION_HELD,
  LOUNGE_ERROR_CODE_ACCOUNT_SUSPENDED,
  type LoungeAccountSummaryDto,
  type LoungeDeleteAccountRequestDto,
  type LoungePersonaBranding,
  type LoungeUpdateDisclaimerConsentRequestDto,
  type LoungeUpdatePreferencesRequestDto,
  type LoungeUser,
} from '@rebecca/types';
import { requireRegisteredNonDeletingGeoEligibleUser } from '../../../domain/loungeAccessPolicy';
import {
  isUserDeletionHeld,
  isUserDisputeSuspension,
  toPublicLoungeUser,
} from '../../../domain/loungeUser.domain';
import type {
  LoungeGeoCompliancePolicy,
  ResolvedClientGeo,
} from '../../../utils/clientGeo';
import {
  LoungeAuthError,
  LoungeHttpError,
  LoungeNotFoundError,
} from '../../../utils/errors';
import { loungeLogger } from '../../../utils/logger';
import type { ILoungeAuthRepository } from '../../auth/repositories/loungeAuth.repository';
import type { ILoungeAttachmentUseCase } from '../../attachments/usecases/loungeAttachment.usecase';
import type { ILoungeGalleryRepository } from '../../gallery/repositories/loungeGallery.repository';
import type { ILoungeSessionRepository } from '../../sessions/repositories/loungeSession.repository';
import type { IStripeCustomerWithdrawalCleanupPort } from '../ports/stripeCustomerCleanup.port';
import type { ILoungeAccountRepository } from '../repositories/loungeAccount.repository';
import {
  parseAndValidateDeleteAccountRequest,
  parseAndValidatePreferencesRequest,
  parseAndValidateReconsentRequest,
} from '../validators/loungeAccount.validator';

/**
 * Use case contract for assembling account summary, updating preferences, and irreversible withdrawal.
 */
export interface ILoungeAccountUseCase {
  /** Retrieves sidebar account profile, subscription summary, and unlocked gallery totals. */
  getAccountSummary(
    uid: string,
    clientGeo?: ResolvedClientGeo,
  ): Promise<LoungeAccountSummaryDto>;
  /** Updates user locale and onboarding status. */
  updatePreferences(
    uid: string,
    request: LoungeUpdatePreferencesRequestDto,
    traceHeader?: string,
    clientGeo?: ResolvedClientGeo,
  ): Promise<LoungeUser>;
  /** Records scroll-verified acceptance of the required disclaimer version. */
  updateDisclaimerConsent(
    uid: string,
    request: LoungeUpdateDisclaimerConsentRequestDto,
    traceHeader?: string,
    clientGeo?: ResolvedClientGeo,
  ): Promise<LoungeUser>;
  /** Cancels external Stripe billing fail-closed and permanently wipes Private Lounge data. */
  deleteAccount(
    uid: string,
    request: LoungeDeleteAccountRequestDto,
    traceHeader?: string,
  ): Promise<void>;
}

/**
 * Aggregates profile, subscription tier, remaining chat turns, gallery count, locale preferences,
 * disclaimer re-consent updates, and cascading irreversible account withdrawal across `lounge_*` stores.
 */
export class LoungeAccountUseCase implements ILoungeAccountUseCase {
  constructor(
    private readonly authRepository: ILoungeAuthRepository,
    private readonly accountRepository: ILoungeAccountRepository,
    private readonly galleryRepository: ILoungeGalleryRepository,
    private readonly sessionRepository: ILoungeSessionRepository,
    private readonly appVersion: string,
    private readonly stripeWithdrawalCleanup: IStripeCustomerWithdrawalCleanupPort,
    private readonly personaBranding: LoungePersonaBranding,
    private readonly disclaimerVersion: number,
    private readonly phase2EeaEnabled: boolean,
    private readonly geoPolicy: LoungeGeoCompliancePolicy,
    private readonly attachmentCleaner?: Pick<
      ILoungeAttachmentUseCase,
      'deleteAllUserAttachments'
    >,
    private readonly announcementReadCleaner?: {
      deleteAllUserAnnouncementReads(uid: string): Promise<void>;
    },
  ) {}

  /**
   * Builds the authenticated user's Sidebar/Account summary payload.
   *
   * @throws LoungeAuthError When the user profile does not exist or is suspended.
   * @throws LoungeForbiddenError When Phase 1 Geo-IP blocks EEA/UK/CH or Geo-IP is unavailable.
   * @throws LoungeNotFoundError When the subscription record is missing.
   */
  public async getAccountSummary(
    uid: string,
    clientGeo?: ResolvedClientGeo,
  ): Promise<LoungeAccountSummaryDto> {
    const user = await requireRegisteredNonDeletingGeoEligibleUser(
      this.authRepository,
      uid,
      clientGeo,
      this.geoPolicy,
    );

    const subscription = await this.accountRepository.getSubscriptionByUid(uid);
    if (!subscription) {
      throw new LoungeNotFoundError('Lounge subscription record not found');
    }

    const galleryPage = await this.galleryRepository.listGalleryByUid(uid, { page: 1, limit: 1 });
    return {
      user: toPublicLoungeUser(user),
      subscription,
      persona: this.personaBranding,
      unlockedGalleryCount: galleryPage.summary.unlockedCount,
      totalGalleryCount: galleryPage.summary.totalCount,
      appVersion: this.appVersion,
    };
  }

  /**
   * Updates language, IANA timezone, and/or onboarding completion preferences
   * for an active Private Lounge user.
   *
   * @throws LoungeAuthError When user profile does not exist (`401`) or is suspended (`403`).
   * @throws LoungeValidationError When preference validation fails (`400`).
   */
  public async updatePreferences(
    uid: string,
    request: LoungeUpdatePreferencesRequestDto,
    traceHeader?: string,
    clientGeo?: ResolvedClientGeo,
  ): Promise<LoungeUser> {
    const sanitized = parseAndValidatePreferencesRequest(request);
    const user = await requireRegisteredNonDeletingGeoEligibleUser(
      this.authRepository,
      uid,
      clientGeo,
      this.geoPolicy,
    );
    if (
      user.status === 'SUSPENDED' &&
      (sanitized.timezone !== undefined || sanitized.completeOnboarding !== undefined)
    ) {
      throw new LoungeAuthError(
        403,
        'Only language preference updates are allowed while the account is suspended',
        { code: LOUNGE_ERROR_CODE_ACCOUNT_SUSPENDED },
      );
    }

    const updated = await this.authRepository.updateUserPreferences(
      uid,
      sanitized.language,
      sanitized.timezone,
      sanitized.completeOnboarding,
    );
    loungeLogger.info('Updated Private Lounge user preferences', { uid }, traceHeader);
    return toPublicLoungeUser(updated);
  }

  /**
   * Records scroll-verified acceptance of the latest legal/privacy disclaimer version for a
   * registered non-deleting user (`ACTIVE` or `SUSPENDED` so suspended users are never trapped
   * inside a non-dismissible re-consent modal). Enforces non-EEA/UK/Switzerland eligibility
   * confirmation while Phase 2 EEA is disabled.
   *
   * @throws LoungeAuthError When user profile does not exist (`401`) or is deleting (`403`).
   * @throws LoungeForbiddenError When Phase 1 Geo-IP blocks EEA/UK/CH or Geo-IP is unavailable.
   * @throws LoungeValidationError When consent payload or version does not match `this.disclaimerVersion`.
   */
  public async updateDisclaimerConsent(
    uid: string,
    request: LoungeUpdateDisclaimerConsentRequestDto,
    traceHeader?: string,
    clientGeo?: ResolvedClientGeo,
  ): Promise<LoungeUser> {
    const parsed = parseAndValidateReconsentRequest(request, this.disclaimerVersion, {
      requireNonEeaEligibility: !this.phase2EeaEnabled,
    });
    await requireRegisteredNonDeletingGeoEligibleUser(
      this.authRepository,
      uid,
      clientGeo,
      this.geoPolicy,
    );
    const updated = await this.authRepository.updateUserDisclaimerConsent(
      uid,
      parsed.disclaimerConsent,
    );
    loungeLogger.info(
      'Updated Private Lounge disclaimer re-consent',
      { uid, disclaimerVersion: parsed.disclaimerConsent.disclaimerVersion },
      traceHeader,
    );
    return toPublicLoungeUser(updated);
  }

  /**
   * Fail-closed irreversible withdrawal:
   * 1. Rejects actively held `SUSPENDED` accounts (`403 ACCOUNT_DELETION_HELD`) so dispute/compliance evidence stays intact.
   *    Expired holds and `TOS_VIOLATION` suspensions proceed after recording a non-PII HMAC block marker (`DISPUTE_BLOCKED` or `SUSPENDED_BLOCKED`).
   * 2. Marks `lounge_users/{uid}.status = 'DELETING'` so interrupted retries remain authorized.
   * 3. Sequentially cancels/releases/deletes Stripe customer & subs (`502` fail-closed before wiping DB).
   * 4. Deletes all `lounge_*` user data (preserving non-PII `lounge_trial_grants`) and revokes/deletes Auth.
   *
   * @throws LoungeValidationError When confirmation flags are incomplete (`400`).
   * @throws LoungeAuthError When user profile does not exist (`401`) or has an active deletion hold (`403 ACCOUNT_DELETION_HELD`).
   * @throws LoungeHttpError With `statusCode: 502` and `code: 'STRIPE_CANCELLATION_FAILED'` on Stripe outage.
   */
  public async deleteAccount(
    uid: string,
    request: LoungeDeleteAccountRequestDto,
    traceHeader?: string,
  ): Promise<void> {
    parseAndValidateDeleteAccountRequest(request);
    const user = await this.authRepository.findUserByUid(uid);
    if (!user) {
      throw new LoungeAuthError(401, 'Private Lounge user profile not found');
    }
    const now = new Date();
    if (user.status === 'SUSPENDED' && isUserDeletionHeld(user, now)) {
      throw new LoungeAuthError(
        403,
        'Account deletion is temporarily held during an active payment dispute or compliance investigation',
        { code: LOUNGE_ERROR_CODE_ACCOUNT_DELETION_HELD },
      );
    }

    if (user.status === 'SUSPENDED') {
      const riskStatus = isUserDisputeSuspension(user) ? 'DISPUTE_BLOCKED' : 'SUSPENDED_BLOCKED';
      await this.authRepository.recordSuspendedBlockedTrialGrant(user.xUserId, now, riskStatus);
      loungeLogger.warn(
        `Recorded ${riskStatus} HMAC marker prior to suspended user withdrawal`,
        { uid, riskStatus },
        traceHeader,
      );
    }

    await this.authRepository.updateUserStatus(uid, 'DELETING');
    loungeLogger.info('Initiated Private Lounge irreversible account deletion', { uid }, traceHeader);

    const fullSub = await this.accountRepository.getSubscriptionDocByUid(uid);
    if (fullSub?.stripeCustomerId) {
      try {
        await this.stripeWithdrawalCleanup.cancelAndDeleteCustomer(fullSub.stripeCustomerId);
      } catch (err) {
        throw new LoungeHttpError(502, 'Failed to cancel active Stripe customer subscriptions', {
          code: 'STRIPE_CANCELLATION_FAILED',
          cause: err,
        });
      }
    }

    await Promise.all([
      this.sessionRepository.deleteAllUserSessionData(uid),
      this.galleryRepository.deleteAllUserGalleryItems(uid),
      this.accountRepository.deleteSubscription(uid),
      ...(this.attachmentCleaner
        ? [this.attachmentCleaner.deleteAllUserAttachments(uid)]
        : []),
      ...(this.announcementReadCleaner
        ? [this.announcementReadCleaner.deleteAllUserAnnouncementReads(uid)]
        : []),
    ]);
    await this.authRepository.revokeSession(uid);
    await this.authRepository.deleteUser(uid);
    loungeLogger.info('Completed Private Lounge irreversible account deletion', { uid }, traceHeader);
  }
}
