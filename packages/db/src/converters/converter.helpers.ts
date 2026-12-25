/**
 * @fileoverview Shared Firestore converter primitives for Timestamp/ISO translation,
 * pass-through adapters, enum/scalar runtime validation, and vector parsing.
 */

import { Timestamp, type DocumentData, type FirestoreDataConverter, type QueryDocumentSnapshot } from '@google-cloud/firestore';

// ---------------------------------------------------------------------------
// Helper: safe Timestamp → ISO string conversion
// ---------------------------------------------------------------------------

/**
 * Converts a Firestore Timestamp, JavaScript Date, ISO string, or null/undefined
 * to a standardized ISO 8601 string.
 *
 * This utility isolates the `@rebecca/types` package from `@google-cloud/firestore` dependencies
 * by ensuring that Firestore Timestamps are serialized into portable strings before leaving the
 * database layer.
 *
 * @param value - The temporal value to convert. Can be a Firestore Timestamp, Date object, string, or nullish.
 * @returns An ISO 8601 string representation of the date, or `null` if the input is nullish.
 */
export function toIsoString(value: Timestamp | Date | string | null | undefined): string | null {
  if (value == null) return null;
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return value; // already a string
}

/**
 * Creates a generic, pass-through FirestoreDataConverter for documents that do not require
 * specific serialization logic.
 *
 * This is useful for simple counter or flag documents (e.g., rate_limits, system_stats) where
 * the data is read and written as raw `DocumentData` and contains dynamic fields like
 * `FieldValue.increment` or `FieldValue.serverTimestamp`.
 *
 * @template T - The generic type representing the shape of the document data.
 * @returns A FirestoreDataConverter typed for `T` that performs no translation.
 */
export function makePassThroughConverter<T extends DocumentData>(): FirestoreDataConverter<T> {
  return {
    toFirestore: (data: T) => data,
    fromFirestore: (snapshot: QueryDocumentSnapshot) => snapshot.data() as T,
  };
}

/**
 * Parses a required ISO 8601 datetime string into a Firestore Timestamp.
 *
 * @throws Error When the string cannot be parsed as a valid date.
 */
export function toRequiredFirestoreTimestamp(iso: string, fieldName: string): Timestamp {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid ISO 8601 datetime string for Lounge field "${fieldName}"`);
  }
  return Timestamp.fromDate(parsed);
}

/**
 * Converts a required Firestore datetime value into a validated ISO 8601 string.
 *
 * @throws Error When the value is missing or cannot be parsed as a valid datetime.
 */
export function toRequiredLoungeIso(
  value: Timestamp | Date | string | null | undefined,
  collectionName: string,
  docId: string,
  fieldName: string,
): string {
  const iso = toIsoString(value);
  if (typeof iso !== 'string' || !iso || Number.isNaN(Date.parse(iso))) {
    throw new Error(
      `Invalid or missing datetime field "${fieldName}" in ${collectionName} doc "${docId}"`,
    );
  }
  return iso;
}

/**
 * Converts an optional Firestore datetime value into an ISO 8601 string, or `undefined` if nullish.
 *
 * @throws Error When a present value cannot be parsed as a valid datetime.
 */
export function toOptionalLoungeIso(
  value: Timestamp | Date | string | null | undefined,
  collectionName: string,
  docId: string,
  fieldName: string,
): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  return toRequiredLoungeIso(value, collectionName, docId, fieldName);
}

/**
 * Validates that a Firestore field is a non-empty string.
 *
 * @throws Error When the value is missing, empty, or not a string.
 */
export function toRequiredString(
  value: unknown,
  collectionName: string,
  docId: string,
  fieldName: string,
): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(
      `Invalid or missing string field "${fieldName}" in ${collectionName} doc "${docId}"`,
    );
  }
  return value;
}

/**
 * Validates that a Firestore field is a string while permitting empty strings.
 *
 * @throws Error When the value is not a string.
 */
export function toValidatedString(
  value: unknown,
  collectionName: string,
  docId: string,
  fieldName: string,
): string {
  if (typeof value !== 'string') {
    throw new Error(
      `Invalid non-string field "${fieldName}" in ${collectionName} doc "${docId}"`,
    );
  }
  return value;
}

/**
 * Validates that a Firestore field is a boolean.
 *
 * @throws Error When the value is missing or not a boolean.
 */
export function toRequiredBoolean(
  value: unknown,
  collectionName: string,
  docId: string,
  fieldName: string,
): boolean {
  if (typeof value !== 'boolean') {
    throw new Error(
      `Invalid or missing boolean field "${fieldName}" in ${collectionName} doc "${docId}"`,
    );
  }
  return value;
}

/**
 * Validates that a Firestore field matches one of the allowed string enum literals.
 *
 * @throws Error When the value is missing, non-string, or not present in `allowed`.
 */
export function toRequiredEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  collectionName: string,
  docId: string,
  fieldName: string,
): T {
  const raw = toRequiredString(value, collectionName, docId, fieldName);
  const matched = allowed.find((item) => item === raw);
  if (!matched) {
    throw new Error(
      `Invalid enum value "${raw}" for "${fieldName}" in ${collectionName} doc "${docId}"`,
    );
  }
  return matched;
}

/**
 * Validates that a Firestore field is a finite number.
 *
 * @throws Error When the value is missing, non-numeric, NaN, or infinite.
 */
export function toRequiredNumber(
  value: unknown,
  collectionName: string,
  docId: string,
  fieldName: string,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(
      `Invalid or missing numeric field "${fieldName}" in ${collectionName} doc "${docId}"`,
    );
  }
  return value;
}

/**
 * Validates that a Firestore field is an integer greater than or equal to 1.
 *
 * @throws Error When the value is not a positive integer.
 */
export function toPositiveInteger(
  value: unknown,
  collectionName: string,
  docId: string,
  fieldName: string,
): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new Error(
      `Invalid positive integer field "${fieldName}" in ${collectionName} doc "${docId}"`,
    );
  }
  return value;
}

/**
 * Validates an optional Firestore string field, returning `undefined` when nullish.
 *
 * @throws Error When a present value is not a string.
 */
export function toOptionalString(
  value: unknown,
  collectionName: string,
  docId: string,
  fieldName: string,
): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new Error(
      `Invalid non-string optional field "${fieldName}" in ${collectionName} doc "${docId}"`,
    );
  }
  return value;
}

/**
 * Validates an optional Firestore boolean field, returning `undefined` when nullish.
 *
 * @throws Error When a present value is not a boolean.
 */
export function toOptionalBoolean(
  value: unknown,
  collectionName: string,
  docId: string,
  fieldName: string,
): boolean | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  return toRequiredBoolean(value, collectionName, docId, fieldName);
}

/**
 * Validates an optional Firestore finite numeric field, returning `undefined` when nullish.
 *
 * @throws Error When a present value is not a finite number.
 */
export function toOptionalNumber(
  value: unknown,
  collectionName: string,
  docId: string,
  fieldName: string,
): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  return toRequiredNumber(value, collectionName, docId, fieldName);
}

/**
 * Validates that a Firestore field is an integer greater than or equal to 0.
 *
 * @throws Error When the value is not a non-negative integer.
 */
export function toNonNegativeInteger(
  value: unknown,
  collectionName: string,
  docId: string,
  fieldName: string,
): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(
      `Invalid non-negative integer field "${fieldName}" in ${collectionName} doc "${docId}"`,
    );
  }
  return value;
}

/**
 * Validates an optional Firestore enum field, returning `undefined` when nullish.
 *
 * @throws Error When a present value is not in `allowed`.
 */
export function toOptionalEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  collectionName: string,
  docId: string,
  fieldName: string,
): T | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  return toRequiredEnum(value, allowed, collectionName, docId, fieldName);
}

/**
 * Converts a nullable Firestore datetime value into an ISO 8601 string, or `null` when nullish.
 *
 * @throws Error When a present value cannot be parsed as a valid datetime.
 */
export function toNullableLoungeIso(
  value: Timestamp | Date | string | null | undefined,
  collectionName: string,
  docId: string,
  fieldName: string,
): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  return toRequiredLoungeIso(value, collectionName, docId, fieldName);
}

/**
 * Extracts and validates a numeric embedding vector from a raw Firestore array or `VectorValue`.
 * Returns an empty array when the field is nullish.
 *
 * @throws Error When a present value is not an array or contains non-finite numeric elements.
 */
export function parseEmbeddingVector(raw: unknown, collectionName: string, docId: string): number[] {
  if (raw === undefined || raw === null) {
    return [];
  }
  let candidate: unknown = raw;
  if (
    typeof raw === 'object' &&
    'toArray' in raw &&
    typeof (raw as { toArray?: unknown }).toArray === 'function'
  ) {
    candidate = (raw as { toArray(): unknown[] }).toArray();
  }
  if (!Array.isArray(candidate)) {
    throw new Error(`Invalid non-array field "embedding" in ${collectionName} doc "${docId}"`);
  }
  return candidate.map((val, idx) => {
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new Error(
        `Invalid non-numeric embedding element at index ${idx} in ${collectionName} doc "${docId}"`,
      );
    }
    return val;
  });
}
