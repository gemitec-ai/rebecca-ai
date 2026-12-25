/**
 * @fileoverview Shared in-memory Firestore, consent fixture, and signed Stripe webhook helpers
 * for `lounge-backend` unit tests.
 */

import crypto from 'node:crypto';
import { Timestamp, type Firestore } from '@google-cloud/firestore';
import type { LoungeUserDisclaimerConsent } from '@rebecca/types';
import { computeCosineSimilarity } from '../../src/features/sessions/repositories/loungeSession.repository';

interface FakeConverter<T> {
  toFirestore(data: T): Record<string, unknown>;
  fromFirestore(snap: { id: string; data(): Record<string, unknown> }): T;
}

interface FakeFilter {
  readonly field: string;
  readonly op: string;
  readonly value: unknown;
}

interface FakeOrderBy {
  readonly field: string;
  readonly direction: 'asc' | 'desc';
}

function cloneFirestoreValue<V>(val: V): V {
  if (val instanceof Timestamp) {
    return new Timestamp(val.seconds, val.nanoseconds) as unknown as V;
  }
  if (val instanceof Date) {
    return new Date(val.getTime()) as unknown as V;
  }
  if (
    typeof val === 'object' &&
    val !== null &&
    'toArray' in val &&
    typeof (val as { toArray?: unknown }).toArray === 'function'
  ) {
    const arr = [...(val as { toArray(): number[] }).toArray()];
    return { toArray: () => [...arr] } as unknown as V;
  }
  if (Array.isArray(val)) {
    return val.map((item) => cloneFirestoreValue(item)) as unknown as V;
  }
  if (typeof val === 'object' && val !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) {
        out[k] = cloneFirestoreValue(v);
      }
    }
    return out as V;
  }
  return val;
}

/**
 * Creates a lightweight in-memory Firestore double supporting converters, filters,
 * ordering, cursor/offset pagination, `count()`, `getAll()`, batches, transactions,
 * `toArray()` vector cloning, and cosine-similarity `findNearest()` queries.
 */
export function createInMemoryFirestore(options: { failFindNearest?: boolean } = {}): {
  firestore: Firestore;
  store: Map<string, Map<string, Record<string, unknown>>>;
} {
  const store = new Map<string, Map<string, Record<string, unknown>>>();

  const ensureCollectionMap = (name: string): Map<string, Record<string, unknown>> => {
    let map = store.get(name);
    if (!map) {
      map = new Map<string, Record<string, unknown>>();
      store.set(name, map);
    }
    return map;
  };

  const readField = (raw: Record<string, unknown>, id: string, field: string): unknown => {
    if (field === '__name__') {
      return id;
    }
    return raw[field];
  };

  const compareValues = (a: unknown, b: unknown): number => {
    if (a === b) return 0;
    if (typeof a === 'boolean' && typeof b === 'boolean') return (a ? 1 : 0) - (b ? 1 : 0);
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return String(a ?? '').localeCompare(String(b ?? ''));
  };

  const makeDocRef = <T>(
    collectionName: string,
    id: string,
    converter?: FakeConverter<T>,
  ) => {
    const colMap = ensureCollectionMap(collectionName);
    const refObj = {
      id,
      path: `${collectionName}/${id}`,
      collectionName,
      get: async () => {
        const raw = colMap.get(id);
        if (!raw) {
          return { id, ref: refObj, exists: false, data: () => undefined };
        }
        const clone = cloneFirestoreValue(raw);
        const data = converter
          ? converter.fromFirestore({ id, data: () => clone })
          : (clone as unknown as T);
        return { id, ref: refObj, exists: true, data: () => data };
      },
      set: async (data: T) => {
        const serialized = converter
          ? converter.toFirestore(data)
          : (cloneFirestoreValue(data) as unknown as Record<string, unknown>);
        colMap.set(id, cloneFirestoreValue(serialized));
      },
      delete: async () => {
        colMap.delete(id);
      },
    };
    return refObj;
  };

  const makeQuery = <T>(
    collectionName: string,
    converter: FakeConverter<T> | undefined,
    filters: FakeFilter[] = [],
    orders: FakeOrderBy[] = [],
    limitCount?: number,
    offsetCount?: number,
    afterId?: string,
  ) => {
    const evaluateRows = () => {
      const colMap = ensureCollectionMap(collectionName);
      let entries = Array.from(colMap.entries()).map(([id, raw]) => {
        const clone = cloneFirestoreValue(raw);
        const data = converter
          ? converter.fromFirestore({ id, data: () => clone })
          : (clone as unknown as T);
        return { id, raw: clone, data };
      });

      for (const f of filters) {
        entries = entries.filter(({ id, raw, data }) => {
          const obj = data as unknown as Record<string, unknown>;
          const candidate =
            obj[f.field] !== undefined ? obj[f.field] : readField(raw, id, f.field);
          if (f.op === '==') {
            return candidate === f.value;
          }
          if (f.op === 'in' && Array.isArray(f.value)) {
            return f.value.includes(candidate);
          }
          return false;
        });
      }

      if (orders.length > 0) {
        entries.sort((a, b) => {
          for (const o of orders) {
            const left = readField(a.data as unknown as Record<string, unknown>, a.id, o.field);
            const right = readField(b.data as unknown as Record<string, unknown>, b.id, o.field);
            const cmp = compareValues(left, right);
            if (cmp !== 0) {
              return o.direction === 'desc' ? -cmp : cmp;
            }
          }
          return 0;
        });
      }

      if (afterId) {
        const idx = entries.findIndex((e) => e.id === afterId);
        if (idx !== -1) {
          entries = entries.slice(idx + 1);
        }
      }
      if (offsetCount && offsetCount > 0) {
        entries = entries.slice(offsetCount);
      }
      if (limitCount !== undefined) {
        entries = entries.slice(0, limitCount);
      }
      return entries;
    };

    return {
      where(field: string, op: string, value: unknown) {
        return makeQuery(
          collectionName,
          converter,
          [...filters, { field, op, value }],
          orders,
          limitCount,
          offsetCount,
          afterId,
        );
      },
      orderBy(field: string, direction: 'asc' | 'desc' = 'asc') {
        return makeQuery(
          collectionName,
          converter,
          filters,
          [...orders, { field, direction }],
          limitCount,
          offsetCount,
          afterId,
        );
      },
      startAfter(cursorSnap: { id: string }) {
        return makeQuery(
          collectionName,
          converter,
          filters,
          orders,
          limitCount,
          offsetCount,
          cursorSnap.id,
        );
      },
      offset(n: number) {
        return makeQuery(collectionName, converter, filters, orders, limitCount, n, afterId);
      },
      limit(n: number) {
        return makeQuery(collectionName, converter, filters, orders, n, offsetCount, afterId);
      },
      count() {
        return {
          get: async () => ({
            data: () => ({ count: evaluateRows().length }),
          }),
        };
      },
      findNearest(nearestOpts: {
        readonly vectorField: string;
        readonly queryVector: { toArray?: () => number[] };
        readonly limit: number;
        readonly distanceResultField?: string;
      }) {
        return {
          get: async () => {
            if (options.failFindNearest) {
              throw new Error('Vector index unavailable');
            }
            const vecObj = nearestOpts.queryVector as unknown as {
              readonly _values?: number[];
              toArray?: () => number[];
            };
            const qVec = vecObj.toArray?.() ?? vecObj._values ?? [];
            const rows = evaluateRows()
              .map((row) => {
                const rawRecord = row.data as unknown as Record<string, unknown>;
                const targetVec = Array.isArray(rawRecord[nearestOpts.vectorField])
                  ? (rawRecord[nearestOpts.vectorField] as number[])
                  : [];
                const sim = computeCosineSimilarity(qVec, targetVec);
                const distance = 1 - sim;
                const withDistance = nearestOpts.distanceResultField
                  ? { ...rawRecord, [nearestOpts.distanceResultField]: distance }
                  : rawRecord;
                return { row, withDistance, distance };
              })
              .sort((a, b) => a.distance - b.distance)
              .slice(0, nearestOpts.limit);

            const docs = rows.map(({ row, withDistance }) => ({
              id: row.id,
              exists: true,
              ref: makeDocRef(collectionName, row.id, converter),
              data: () => withDistance,
            }));
            return { docs, empty: docs.length === 0, size: docs.length };
          },
        };
      },
      get: async () => {
        const rows = evaluateRows();
        const docs = rows.map((row) => ({
          id: row.id,
          exists: true,
          ref: makeDocRef(collectionName, row.id, converter),
          data: () => row.data,
        }));
        return { docs, empty: docs.length === 0, size: docs.length };
      },
    };
  };

  const makeCollection = <T>(collectionName: string, converter?: FakeConverter<T>) => {
    const baseQuery = makeQuery<T>(collectionName, converter);
    return {
      ...baseQuery,
      withConverter<U>(nextConverter: FakeConverter<U>) {
        return makeCollection<U>(collectionName, nextConverter);
      },
      doc(id?: string) {
        return makeDocRef(collectionName, id ?? `auto_${crypto.randomUUID().slice(0, 8)}`, converter);
      },
    };
  };

  const firestoreInstance = {
    collection: (name: string) => makeCollection(name),
    getAll: async (...refs: Array<{ get: () => Promise<unknown> }>) =>
      Promise.all(refs.map((r) => r.get())),
    batch: () => {
      const ops: Array<() => Promise<void>> = [];
      return {
        delete: (ref: { delete: () => Promise<void> }) => {
          ops.push(() => ref.delete());
        },
        set: <T>(ref: { set: (data: T) => Promise<void> }, data: T) => {
          ops.push(() => ref.set(data));
        },
        commit: async () => {
          for (const op of ops) {
            await op();
          }
        },
      };
    },
    runTransaction: async <R>(fn: (tx: unknown) => Promise<R>): Promise<R> => {
      const stagedWrites: Array<() => Promise<void>> = [];
      const tx = {
        get: async (target: { get: () => Promise<unknown> }) => target.get(),
        set: <T>(ref: { set: (data: T) => Promise<void> }, data: T) => {
          stagedWrites.push(() => ref.set(data));
        },
        delete: (ref: { delete: () => Promise<void> }) => {
          stagedWrites.push(() => ref.delete());
        },
      };
      const result = await fn(tx);
      for (const write of stagedWrites) {
        await write();
      }
      return result;
    },
  };

  return {
    firestore: firestoreInstance as unknown as Firestore,
    store,
  };
}

/**
 * Builds a valid Private Lounge disclaimer consent fixture.
 * Set `includeNonEeaEligibility: false` to omit the Phase 1 eligibility checkbox field.
 */
export function createValidLoungeConsent(
  version = 1,
  options: { includeNonEeaEligibility?: boolean } = {},
): LoungeUserDisclaimerConsent {
  const includeNonEeaEligibility = options.includeNonEeaEligibility ?? true;
  return {
    disclaimerVersion: version,
    agreedToGeminiTrainingUsage: true,
    agreedToZeroPiiProhibition: true,
    agreedToOneWayMemoryIsolation: true,
    ...(includeNonEeaEligibility ? { agreedToNonEeaEligibility: true } : {}),
    scrolledToBottomAt: '2026-11-22T12:00:00.000Z',
    consentedAt: '2026-11-22T12:00:05.000Z',
  };
}

/**
 * Signs a synthetic Stripe webhook payload using HMAC-SHA256 matching Stripe's `t=...,v1=...` header format.
 */
export function createSignedStripeWebhookArgs(
  payload: Record<string, unknown>,
  secret = 'whsec_test_secret',
): {
  rawBody: Buffer;
  rawText: string;
  signature: string;
  secret: string;
} {
  const rawText = JSON.stringify(payload);
  const rawBody = Buffer.from(rawText, 'utf8');
  const timestamp = Math.floor(Date.now() / 1000);
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawText}`, 'utf8')
    .digest('hex');
  return {
    rawBody,
    rawText,
    signature: `t=${timestamp},v1=${sig}`,
    secret,
  };
}
