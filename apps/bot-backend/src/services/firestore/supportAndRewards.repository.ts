/**
 * @fileoverview Constructor-DI Firestore repository for supporter Stripe transactions,
 * reward image catalog, and public supporter credits.
 */

import { FieldValue } from '@google-cloud/firestore';
import type { DbCollections } from '@rebecca/db';
import { sanitizeTransactionIdForLog } from '@rebecca/types';
import type {
  ISupportAndRewardsRepository,
  PublicSupporterCredit,
  PublicSupporterCreditsResponse,
  RewardImageDoc,
  SupportTier,
  SupportTransactionDoc,
} from '../../types';

/**
 * Manages supporter Stripe transaction idempotency, reward image catalog, and public credits.
 */
export class SupportAndRewardsRepository implements ISupportAndRewardsRepository {
  constructor(
    private readonly db: Pick<DbCollections, 'supportTransactions' | 'rewardImages'>,
  ) {}

  /** Retrieves a support transaction document by its unique ID. */
  public async getSupportTransactionById(
    transactionId: string,
  ): Promise<SupportTransactionDoc | null> {
    const snap = await this.db.supportTransactions.doc(transactionId).get();
    if (!snap.exists) {
      return null;
    }
    const data = snap.data();
    return data ? { ...data, id: snap.id } : null;
  }

  /**
   * Atomically creates a new support transaction document using Firestore `create()`.
   *
   * @returns `true` if newly created, or `false` if it already existed.
   * @throws Error When Firestore fails for reasons other than `ALREADY_EXISTS`.
   */
  public async createSupportTransaction(doc: SupportTransactionDoc): Promise<boolean> {
    const docRef = this.db.supportTransactions.doc(doc.id);
    try {
      await docRef.create(doc);
      return true;
    } catch (err: unknown) {
      const code = (err as { code?: number | string })?.code;
      if (
        code === 6 ||
        code === 'ALREADY_EXISTS' ||
        String((err as Error)?.message ?? '').includes('ALREADY_EXISTS')
      ) {
        return false;
      }
      throw new Error(
        `Failed to create support transaction ${sanitizeTransactionIdForLog(doc.id)}`,
        { cause: err },
      );
    }
  }

  /** Retrieves a support transaction document by its Stripe Checkout Session ID. */
  public async getSupportTransactionBySessionId(
    stripeSessionId: string,
  ): Promise<SupportTransactionDoc | null> {
    const snap = await this.db.supportTransactions
      .where('stripeSessionId', '==', stripeSessionId)
      .limit(1)
      .get();
    if (snap.empty) {
      return null;
    }
    const doc = snap.docs[0];
    const data = doc.data();
    return data ? { ...data, id: doc.id } : null;
  }

  /** Retrieves a randomly selected active reward image from the distribution pool. */
  public async getActiveRewardImage(): Promise<RewardImageDoc | null> {
    const snap = await this.db.rewardImages.where('isActive', '==', true).get();
    if (snap.empty) {
      return null;
    }
    const randomIndex = Math.floor(Math.random() * snap.docs.length);
    const doc = snap.docs[randomIndex];
    const data = doc.data();
    return data ? { ...data, id: doc.id } : null;
  }

  /** Retrieves a specific reward image by its ID. */
  public async getRewardImageById(rewardImageId: string): Promise<RewardImageDoc | null> {
    if (!rewardImageId || rewardImageId === 'none') {
      return null;
    }
    const doc = await this.db.rewardImages.doc(rewardImageId).get();
    if (!doc.exists) {
      return null;
    }
    const data = doc.data();
    return data ? { ...data, id: doc.id } : null;
  }

  /** Atomically increments the distributed download count for a reward image asset. */
  public async incrementRewardImageDistributedCount(rewardImageId: string): Promise<void> {
    await this.db.rewardImages.doc(rewardImageId).set(
      {
        distributedCount: FieldValue.increment(1),
        updatedAt: new Date().toISOString(),
      },
      { merge: true },
    );
  }

  /**
   * Retrieves public credits for supporters who granted visibility permission with server-side pagination.
   * Sorted by prestige tier weight descending, then creation date descending.
   */
  public async getPublicSupporters(
    page = 1,
    limitCount = 120,
  ): Promise<PublicSupporterCreditsResponse> {
    const safePage = Math.max(1, page);
    const safeLimit = Math.max(1, Math.min(200, limitCount));

    const baseQuery = this.db.supportTransactions
      .where('creditVisibility', '==', 'show')
      .where('isBanned', '==', false)
      .where('status', 'in', ['completed', 'manual']);

    const countSnap = await baseQuery.count().get();
    const total = countSnap.data().count;
    const totalPages = Math.max(1, Math.ceil(total / safeLimit));

    if (total === 0 || safePage > totalPages) {
      return {
        credits: [],
        total,
        page: safePage,
        limit: safeLimit,
        totalPages,
      };
    }

    const projQuery =
      typeof (baseQuery as unknown as { select?: (...fields: string[]) => typeof baseQuery })
        .select === 'function'
        ? (baseQuery as unknown as { select: (...fields: string[]) => typeof baseQuery }).select(
            'safeName',
            'tier',
            'itemLabel',
            'createdAt',
            'tweetId',
          )
        : baseQuery;
    const boundedQuery =
      typeof (projQuery as unknown as { limit?: (n: number) => typeof baseQuery }).limit ===
      'function'
        ? projQuery.limit(1000)
        : projQuery;
    const snap = await boundedQuery.get();
    const allSupporters: PublicSupporterCredit[] = snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        safeName: data.safeName,
        tier: data.tier,
        itemLabel: data.itemLabel,
        createdAt: data.createdAt,
        tweetId: data.tweetId,
      };
    });

    const tierWeight: Record<SupportTier, number> = {
      vip: 4,
      gold: 3,
      silver: 2,
      bronze: 1,
    };

    allSupporters.sort((a, b) => {
      const diff = (tierWeight[b.tier] || 0) - (tierWeight[a.tier] || 0);
      if (diff !== 0) return diff;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });

    const startIndex = (safePage - 1) * safeLimit;
    const paginatedCredits = allSupporters.slice(startIndex, startIndex + safeLimit);

    return {
      credits: paginatedCredits,
      total,
      page: safePage,
      limit: safeLimit,
      totalPages,
    };
  }

  /** Updates an existing support transaction document. */
  public async updateSupportTransaction(
    transactionId: string,
    data: Partial<SupportTransactionDoc>,
  ): Promise<void> {
    const updateData: Record<string, unknown> = {
      ...data,
      updatedAt: new Date().toISOString(),
    };
    await this.db.supportTransactions.doc(transactionId).set(updateData, { merge: true });
  }
}
