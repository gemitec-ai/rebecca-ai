/**
 * @fileoverview Shared synthetic image buffers and in-memory Firestore helpers for attachment unit tests.
 */

import { Timestamp, type Firestore } from '@google-cloud/firestore';
import { PhotonImage } from '@silvia-odwyer/photon-node';
import type { LoungeUserDisclaimerConsent } from '@rebecca/types';

type DocMap = Map<string, Map<string, Record<string, unknown>>>;

function cloneFirestoreValue(val: unknown): unknown {
  if (val === null || typeof val !== 'object') {
    return val;
  }
  if (val instanceof Timestamp || val instanceof Date) {
    return val;
  }
  if (typeof (val as { toArray?: unknown }).toArray === 'function') {
    return val;
  }
  if (Array.isArray(val)) {
    return val.map(cloneFirestoreValue);
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    out[k] = cloneFirestoreValue(v);
  }
  return out;
}

/**
 * Creates a minimal in-memory Firestore double tailored for attachment metadata persistence
 * and batch deletion unit tests.
 */
export function createAttachmentInMemoryFirestore(): { firestore: Firestore; collectionsMap: DocMap } {
  const collectionsMap: DocMap = new Map();
  const getCollectionStore = (name: string): Map<string, Record<string, unknown>> => {
    let col = collectionsMap.get(name);
    if (!col) {
      col = new Map();
      collectionsMap.set(name, col);
    }
    return col;
  };

  const applyConverterToFirestore = (
    converter: { toFirestore?: (data: unknown) => Record<string, unknown> } | undefined,
    data: Record<string, unknown>,
  ): Record<string, unknown> => {
    const raw = converter?.toFirestore ? converter.toFirestore(data) : { ...data };
    return cloneFirestoreValue(raw) as Record<string, unknown>;
  };

  const fromStoredDoc = (
    id: string,
    stored: Record<string, unknown>,
    converter?: { fromFirestore?: (snap: unknown) => unknown },
  ): unknown => {
    const cloned = cloneFirestoreValue(stored);
    return converter?.fromFirestore
      ? converter.fromFirestore({ id, data: () => cloned })
      : { id, ...(cloned as Record<string, unknown>) };
  };

  const makeCollectionRef = (
    name: string,
    converter?: {
      toFirestore?: (data: unknown) => Record<string, unknown>;
      fromFirestore?: (snap: unknown) => unknown;
    },
    filters: Array<{ field: string; op: string; value: unknown }> = [],
    orders: Array<{ field: string; dir: 'asc' | 'desc' }> = [],
    limitCount?: number,
  ): Record<string, unknown> => {
    const execQuery = async () => {
      const store = getCollectionStore(name);
      let rows = Array.from(store.entries()).map(([id, raw]) => ({
        id,
        raw,
        ref: makeDocRef(name, id, converter),
      }));
      for (const f of filters) {
        rows = rows.filter((row) => {
          const val = row.raw[f.field];
          if (f.op === '==') return val === f.value;
          return true;
        });
      }
      for (const o of orders) {
        rows.sort((a, b) => {
          const va = String(a.raw[o.field] ?? '');
          const vb = String(b.raw[o.field] ?? '');
          return o.dir === 'desc' ? vb.localeCompare(va) : va.localeCompare(vb);
        });
      }
      if (typeof limitCount === 'number') {
        rows = rows.slice(0, limitCount);
      }
      return {
        empty: rows.length === 0,
        size: rows.length,
        docs: rows.map((r) => ({
          id: r.id,
          exists: true,
          ref: r.ref,
          data: () => fromStoredDoc(r.id, r.raw, converter),
        })),
      };
    };

    return {
      withConverter: (nextConverter: typeof converter) =>
        makeCollectionRef(name, nextConverter, filters, orders, limitCount),
      doc: (id: string) => makeDocRef(name, id, converter),
      where: (field: string, op: string, value: unknown) =>
        makeCollectionRef(name, converter, [...filters, { field, op, value }], orders, limitCount),
      orderBy: (field: string, dir: 'asc' | 'desc' = 'asc') =>
        makeCollectionRef(name, converter, filters, [...orders, { field, dir }], limitCount),
      limit: (n: number) => makeCollectionRef(name, converter, filters, orders, n),
      count: () => ({
        get: async () => {
          const res = await execQuery();
          return { data: () => ({ count: res.size }) };
        },
      }),
      findNearest: () => ({
        get: async () => ({ docs: [] }),
      }),
      get: execQuery,
    };
  };

  const makeDocRef = (
    name: string,
    id: string,
    converter?: {
      toFirestore?: (data: unknown) => Record<string, unknown>;
      fromFirestore?: (snap: unknown) => unknown;
    },
  ): Record<string, unknown> => ({
    id,
    collectionName: name,
    get: async () => {
      const store = getCollectionStore(name);
      const raw = store.get(id);
      if (!raw) {
        return {
          id,
          exists: false,
          ref: makeDocRef(name, id, converter),
          data: () => undefined,
        };
      }
      return {
        id,
        exists: true,
        ref: makeDocRef(name, id, converter),
        data: () => fromStoredDoc(id, raw, converter),
      };
    },
    set: async (data: Record<string, unknown>, opts?: { merge?: boolean }) => {
      const store = getCollectionStore(name);
      const next = applyConverterToFirestore(converter, data);
      if (opts?.merge) {
        const prev = store.get(id) ?? {};
        store.set(id, { ...prev, ...next });
      } else {
        store.set(id, next);
      }
    },
    update: async (patch: Record<string, unknown>) => {
      const store = getCollectionStore(name);
      const prev = store.get(id) ?? {};
      store.set(id, { ...prev, ...(cloneFirestoreValue(patch) as Record<string, unknown>) });
    },
    delete: async () => {
      getCollectionStore(name).delete(id);
    },
  });

  const firestore = {
    collection: (name: string) => makeCollectionRef(name),
    runTransaction: async <T>(fn: (tx: Record<string, unknown>) => Promise<T>): Promise<T> => {
      const tx = {
        get: async (target: { get?: () => Promise<unknown> }) => target.get?.(),
        set: (
          docRef: { set: (d: Record<string, unknown>, o?: { merge?: boolean }) => Promise<void> },
          data: Record<string, unknown>,
          opts?: { merge?: boolean },
        ) => docRef.set(data, opts),
        update: (
          docRef: { update: (p: Record<string, unknown>) => Promise<void> },
          patch: Record<string, unknown>,
        ) => docRef.update(patch),
        delete: (docRef: { delete: () => Promise<void> }) => docRef.delete(),
      };
      return fn(tx);
    },
    batch: () => {
      const ops: Array<() => Promise<void>> = [];
      return {
        delete: (docRef: { delete: () => Promise<void> }) => {
          ops.push(() => docRef.delete());
        },
        set: (
          docRef: { set: (d: Record<string, unknown>) => Promise<void> },
          data: Record<string, unknown>,
        ) => {
          ops.push(() => docRef.set(data));
        },
        commit: async () => {
          for (const op of ops) {
            await op();
          }
        },
      };
    },
    getAll: async (...docRefs: Array<{ get: () => Promise<unknown> }>) =>
      Promise.all(docRefs.map((ref) => ref.get())),
  } as unknown as Firestore;

  return { firestore, collectionsMap };
}

/**
 * Generates a solid-color raster image buffer encoded as PNG, JPEG, or WebP via Photon WASM.
 */
export function makeSolidImageBuffer(
  width: number,
  height: number,
  format: 'png' | 'jpeg' | 'webp',
): Buffer {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 120;
    rgba[i + 1] = 180;
    rgba[i + 2] = 240;
    rgba[i + 3] = 255;
  }
  const img = new PhotonImage(rgba, width, height);
  try {
    if (format === 'png') {
      return Buffer.from(img.get_bytes());
    }
    if (format === 'jpeg') {
      return Buffer.from(img.get_bytes_jpeg(85));
    }
    return Buffer.from(img.get_bytes_webp());
  } finally {
    img.free();
  }
}

/**
 * Builds a minimal PNG IHDR header buffer declaring the given pixel dimensions for parser tests.
 */
export function makeFakePngHeader(width: number, height: number): Buffer {
  const buf = Buffer.alloc(28);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

/**
 * Builds a minimal WebP VP8X header buffer declaring the given pixel dimensions for parser tests.
 */
export function makeFakeWebpVp8xHeader(width: number, height: number): Buffer {
  const buf = Buffer.alloc(32);
  buf.write('RIFF', 0, 'ascii');
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  const w = width - 1;
  const h = height - 1;
  buf[24] = w & 0xff;
  buf[25] = (w >> 8) & 0xff;
  buf[26] = (w >> 16) & 0xff;
  buf[27] = h & 0xff;
  buf[28] = (h >> 8) & 0xff;
  buf[29] = (h >> 16) & 0xff;
  return buf;
}

/**
 * Builds a minimal JPEG SOF0 header buffer declaring the given pixel dimensions for parser tests.
 */
export function makeFakeJpegSofHeader(width: number, height: number): Buffer {
  return Buffer.from([
    0xff,
    0xd8, // SOI
    0xff,
    0xe0,
    0x00,
    0x06,
    0x00,
    0x00,
    0x00,
    0x00, // APP0 segment (length 6)
    0xff,
    0xc0, // SOF0
    0x00,
    0x0b, // length 11
    0x08, // precision
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x03, // components
    0x01,
    0x11,
    0x00,
  ]);
}

/**
 * Builds a synthetic valid v1 Private Lounge disclaimer consent fixture for attachment tests.
 */
export function makeValidConsent(): LoungeUserDisclaimerConsent {
  return {
    disclaimerVersion: 1,
    agreedToGeminiTrainingUsage: true,
    agreedToZeroPiiProhibition: true,
    agreedToOneWayMemoryIsolation: true,
    agreedToNonEeaEligibility: true,
    scrolledToBottomAt: '2026-12-01T00:00:00.000Z',
    consentedAt: '2026-12-01T00:00:00.000Z',
  };
}
