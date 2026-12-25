import type { Transaction } from '@google-cloud/firestore';
import type {
  LoungeCreditLotDoc,
  LoungeQuotaLedgerDoc,
  LoungeSubscriptionDoc,
} from '@rebecca/types';
import type { LoungeBillingCollections } from './loungeBillingRepository.types';

/**
 * Stages a subscription transition, expired credit lots, and quota ledger entries
 * inside an active Firestore transaction.
 */
export function commitSubscriptionTransition(
  collections: LoungeBillingCollections,
  tx: Transaction,
  uid: string,
  transitioned: {
    readonly subscription: LoungeSubscriptionDoc;
    readonly expiredLots: ReadonlyArray<LoungeCreditLotDoc>;
    readonly ledgerEntries: ReadonlyArray<LoungeQuotaLedgerDoc>;
  },
): void {
  tx.set(collections.loungeSubscriptions.doc(uid), transitioned.subscription);
  for (const exp of transitioned.expiredLots) {
    tx.set(collections.loungeCreditLots.doc(exp.id), exp);
  }
  for (const entry of transitioned.ledgerEntries) {
    tx.set(collections.loungeQuotaLedger.doc(entry.id), entry);
  }
}
