import type { Firestore } from 'firebase-admin/firestore';
import {
  PURGE_BATCH_LIMIT,
  purgeDeletedImageAssetReferences,
} from '../../../src/usecases/purgeDeletedImageAsset.usecase';

const DELETE_FIELD_SENTINEL = { _methodName: 'FieldValue.delete' };

jest.mock('firebase-admin/firestore', () => ({
  FieldValue: {
    delete: jest.fn(() => DELETE_FIELD_SENTINEL),
  },
}));

interface FakeDoc {
  id: string;
  data: Record<string, unknown>;
}

/**
 * Lightweight in-memory Firestore fake supporting collection().where().limit().get()
 * and atomic WriteBatch delete / update(FieldValue.delete()) operations.
 */
class InMemoryFirestoreFake {
  public readonly collections: Record<string, Map<string, Record<string, unknown>>> = {
    lounge_gallery: new Map(),
    lounge_messages: new Map(),
  };

  public commitCallCount = 0;
  public failOnCommitAttempt: number | null = null;

  public seed(collectionName: 'lounge_gallery' | 'lounge_messages', docs: FakeDoc[]): void {
    const store = this.collections[collectionName];
    for (const d of docs) {
      store.set(d.id, { ...d.data });
    }
  }

  public asFirestore(): Firestore {
    const dbLike = {
      collection: (name: string) => {
        const store = this.collections[name];
        if (!store) {
          throw new Error(`Unexpected collection: ${name}`);
        }
        return {
          where: (field: string, op: string, value: unknown) => {
            if (op !== '==') {
              throw new Error(`Unsupported operator: ${op}`);
            }
            return {
              limit: (limitCount: number) => ({
                get: async () => {
                  const matched: Array<{
                    id: string;
                    ref: { collection: string; id: string };
                    data: () => Record<string, unknown>;
                  }> = [];
                  for (const [id, data] of store.entries()) {
                    if (data[field] === value) {
                      matched.push({
                        id,
                        ref: { collection: name, id },
                        data: () => ({ ...data }),
                      });
                      if (matched.length >= limitCount) {
                        break;
                      }
                    }
                  }
                  return {
                    empty: matched.length === 0,
                    size: matched.length,
                    docs: matched,
                  };
                },
              }),
            };
          },
        };
      },
      batch: () => {
        const ops: Array<() => void> = [];
        return {
          delete: (ref: { collection: string; id: string }) => {
            ops.push(() => {
              this.collections[ref.collection].delete(ref.id);
            });
          },
          update: (ref: { collection: string; id: string }, fields: Record<string, unknown>) => {
            ops.push(() => {
              const current = this.collections[ref.collection].get(ref.id);
              if (!current) {
                throw new Error(`Document not found: ${ref.collection}/${ref.id}`);
              }
              const deletedKeys = new Set(
                Object.entries(fields)
                  .filter(([, val]) => val === DELETE_FIELD_SENTINEL)
                  .map(([key]) => key)
              );
              const next: Record<string, unknown> = Object.fromEntries(
                Object.entries(current).filter(([key]) => !deletedKeys.has(key))
              );
              for (const [key, val] of Object.entries(fields)) {
                if (val !== DELETE_FIELD_SENTINEL) {
                  next[key] = val;
                }
              }
              this.collections[ref.collection].set(ref.id, next);
            });
          },
          commit: async () => {
            this.commitCallCount += 1;
            if (this.failOnCommitAttempt !== null && this.commitCallCount === this.failOnCommitAttempt) {
              throw new Error('Simulated Firestore DEADLINE_EXCEEDED');
            }
            for (const op of ops) {
              op();
            }
          },
        };
      },
    };

    return dbLike as unknown as Firestore;
  }
}

describe('purgeDeletedImageAssetReferences', () => {
  it('deletes matching lounge_gallery docs and scrubs only image fields on lounge_messages while preserving unrelated docs and message text', async () => {
    const fake = new InMemoryFirestoreFake();
    fake.seed('lounge_gallery', [
      { id: 'u1_asset_target', data: { uid: 'u1', assetId: 'asset_target', imageUrl: 'https://cdn.example.com/a.jpg', unlocked: true } },
      { id: 'u2_asset_target', data: { uid: 'u2', assetId: 'asset_target', imageUrl: 'https://cdn.example.com/a.jpg', unlocked: true } },
      { id: 'u1_asset_keep', data: { uid: 'u1', assetId: 'asset_keep', imageUrl: 'https://cdn.example.com/b.jpg', unlocked: true } },
    ]);
    fake.seed('lounge_messages', [
      {
        id: 'msg_1',
        data: {
          uid: 'u1',
          sessionId: 'sess_1',
          role: 'assistant',
          content: 'Today is a great day!',
          emotion: 'joy',
          imageAssetId: 'asset_target',
          imageUrl: 'https://cdn.example.com/a.jpg',
        },
      },
      {
        id: 'msg_2',
        data: {
          uid: 'u2',
          sessionId: 'sess_2',
          role: 'assistant',
          content: 'Keep this other image',
          emotion: 'happy',
          imageAssetId: 'asset_keep',
          imageUrl: 'https://cdn.example.com/b.jpg',
        },
      },
    ]);

    const result = await purgeDeletedImageAssetReferences(fake.asFirestore(), '  asset_target  ');

    expect(result).toEqual({
      assetId: 'asset_target',
      deletedGalleryCount: 2,
      scrubbedMessageCount: 1,
      galleryBatchesCommitted: 1,
      messageBatchesCommitted: 1,
    });

    // Gallery: target docs physically removed; other asset preserved
    expect(fake.collections.lounge_gallery.has('u1_asset_target')).toBe(false);
    expect(fake.collections.lounge_gallery.has('u2_asset_target')).toBe(false);
    expect(fake.collections.lounge_gallery.has('u1_asset_keep')).toBe(true);

    // Messages: target message preserved with imageAssetId & imageUrl deleted
    const scrubbedMsg = fake.collections.lounge_messages.get('msg_1');
    expect(scrubbedMsg).toEqual({
      uid: 'u1',
      sessionId: 'sess_1',
      role: 'assistant',
      content: 'Today is a great day!',
      emotion: 'joy',
    });
    expect('imageAssetId' in (scrubbedMsg ?? {})).toBe(false);
    expect('imageUrl' in (scrubbedMsg ?? {})).toBe(false);

    // Unrelated message untouched
    expect(fake.collections.lounge_messages.get('msg_2')).toEqual({
      uid: 'u2',
      sessionId: 'sess_2',
      role: 'assistant',
      content: 'Keep this other image',
      emotion: 'happy',
      imageAssetId: 'asset_keep',
      imageUrl: 'https://cdn.example.com/b.jpg',
    });
  });

  it('returns zero counts and commits zero batches when no references exist (idempotent replay)', async () => {
    const fake = new InMemoryFirestoreFake();
    const result = await purgeDeletedImageAssetReferences(fake.asFirestore(), 'asset_none');

    expect(result).toEqual({
      assetId: 'asset_none',
      deletedGalleryCount: 0,
      scrubbedMessageCount: 0,
      galleryBatchesCommitted: 0,
      messageBatchesCommitted: 0,
    });
    expect(fake.commitCallCount).toBe(0);
  });

  it('chunks deletions and updates cleanly across batchLimit boundaries (N, N+1) and self-heals on retry after partial failure', async () => {
    const fake = new InMemoryFirestoreFake();
    fake.seed('lounge_gallery', [
      { id: 'g1', data: { assetId: 'asset_chunk' } },
      { id: 'g2', data: { assetId: 'asset_chunk' } },
      { id: 'g3', data: { assetId: 'asset_chunk' } },
    ]);
    fake.seed('lounge_messages', [
      { id: 'm1', data: { content: 'A', imageAssetId: 'asset_chunk', imageUrl: 'https://cdn.example.com/1.jpg' } },
      { id: 'm2', data: { content: 'B', imageAssetId: 'asset_chunk', imageUrl: 'https://cdn.example.com/1.jpg' } },
    ]);

    // Fail on the 2nd batch commit (after deleting g1 & g2 in batch 1)
    fake.failOnCommitAttempt = 2;

    await expect(
      purgeDeletedImageAssetReferences(fake.asFirestore(), 'asset_chunk', 2)
    ).rejects.toThrow('Simulated Firestore DEADLINE_EXCEEDED');

    // Batch 1 succeeded (2 deleted, 1 remaining); messages still intact
    expect(fake.collections.lounge_gallery.size).toBe(1);
    expect(fake.collections.lounge_messages.get('m1')?.imageAssetId).toBe('asset_chunk');

    // Eventarc retry: succeeds and self-heals remaining 1 gallery doc + 2 messages
    fake.failOnCommitAttempt = null;
    const retryResult = await purgeDeletedImageAssetReferences(fake.asFirestore(), 'asset_chunk', 2);

    expect(retryResult).toEqual({
      assetId: 'asset_chunk',
      deletedGalleryCount: 1,
      scrubbedMessageCount: 2,
      galleryBatchesCommitted: 1,
      messageBatchesCommitted: 1,
    });
    expect(fake.collections.lounge_gallery.size).toBe(0);
    expect(fake.collections.lounge_messages.get('m1')).toEqual({ content: 'A' });
    expect(fake.collections.lounge_messages.get('m2')).toEqual({ content: 'B' });

    // Third idempotent execution is a no-op
    const thirdResult = await purgeDeletedImageAssetReferences(fake.asFirestore(), 'asset_chunk', 2);
    expect(thirdResult.deletedGalleryCount).toBe(0);
    expect(thirdResult.scrubbedMessageCount).toBe(0);
  });

  it('rejects blank assetId and out-of-range batchLimit values', async () => {
    const fake = new InMemoryFirestoreFake();
    const db = fake.asFirestore();

    expect(PURGE_BATCH_LIMIT).toBe(400);
    await expect(purgeDeletedImageAssetReferences(db, '   ')).rejects.toThrow(
      'assetId must be a non-empty string'
    );
    await expect(purgeDeletedImageAssetReferences(db, 'asset_1', 0)).rejects.toThrow(
      'batchLimit must be an integer between 1 and 500'
    );
    await expect(purgeDeletedImageAssetReferences(db, 'asset_1', 501)).rejects.toThrow(
      'batchLimit must be an integer between 1 and 500'
    );
    await expect(purgeDeletedImageAssetReferences(db, 'asset_1', 1.5)).rejects.toThrow(
      'batchLimit must be an integer between 1 and 500'
    );
  });
});
