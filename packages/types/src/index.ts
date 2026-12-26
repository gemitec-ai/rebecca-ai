/**
 * @rebecca/types
 *
 * Shared data model type definitions for the Rebecca AI monorepo.
 * These types are framework-agnostic and safe to use across all workspace applications
 * (`bot-backend`, `dashboard-backend`, `dashboard-frontend`, `lounge-backend`, `lounge-frontend`,
 * `portal-web`, and `functions`).
 *
 * DESIGN NOTE: Firestore-specific types (e.g., Timestamp) are intentionally
 * excluded here. Backend code that needs Timestamp should cast to/from
 * the serializable string/number representations defined in the domain modules below.
 */

export * from './bot.types';
export * from './admin.types';
export * from './portal.types';
export * from './errors.utils';
export * from './lounge.types';
export * from './imageAssets.utils';
export * from './runtimeEnv.utils';
export * from './supportSecurity.utils';
