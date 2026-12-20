/**
 * @fileoverview Type definitions and abstract interface contracts for News Providers.
 */

import type { ImageDocWithId } from '@rebecca/types';
import type { StructuredPersonaResponse } from '@rebecca/persona';
import type { ProactiveBatchResult } from '../../types';

/**
 * Canonical news categories supported by the proactive news feature.
 */
export const NEWS_CATEGORIES = [
  '最新テクノロジー・IT',
  'エンタメ・カルチャー',
  '新商品・トレンド',
  'ライフスタイル・お出かけ・気象',
  'グルメ・スイーツ',
] as const;

/**
 * Union type of canonical news categories supported by the proactive news feature.
 */
export type NewsCategory = (typeof NEWS_CATEGORIES)[number];

/**
 * Interface representing a structured news item.
 */
export interface NewsItem {
  /** The headline title. */
  title: string;
  /** Brief summary or background of the news. */
  summary: string;
  /** Category/genre of the news. */
  category: NewsCategory;
}

/**
 * Strategy callback selecting the target news category for an execution run.
 */
export type CategorySelector = () => NewsCategory;

/**
 * Abstract provider interface for retrieving real-time news items.
 * Adheres to the Dependency Inversion Principle (DIP).
 */
export interface INewsProvider {
  /**
   * Fetches latest structured news items for the specified news category.
   *
   * @param category The target news category to fetch.
   * @returns Array of NewsItem objects belonging to the target category.
   */
  getNews(category: NewsCategory): Promise<NewsItem[]>;
}

/**
 * Enriched candidate news item with semantic embedding vector and original NewsItem metadata.
 */
export interface CandidateNewsItem {
  /** Normalized headline title used as enum constraint and persistence identifier. */
  headline: string;
  /** 768-dimensional semantic embedding vector of the headline. */
  embedding: number[];
  /** Original structured news item returned by the provider. */
  item: NewsItem;
}

/**
 * Configuration required for proactive news usecase execution.
 */
export interface NewsUseCaseConfig {
  /** Lookback horizon in days for vector-based duplicate exclusion. */
  dedupLookbackDays: number;
  /** Minimum cosine similarity threshold above which a headline is considered duplicate. */
  dedupSimilarityThreshold: number;
  /** Canonical IANA time zone identifier for logging and prompt context. */
  timezone: string;
}

/**
 * Interface representing the result of a proactive news execution.
 * Extends the canonical ProactiveBatchResult.
 */
export interface NewsResult extends ProactiveBatchResult {}

/**
 * Structured output representation produced by Gemini for news posts,
 * containing the exact headline title selected from candidates constrained by enum.
 * Extends the canonical StructuredPersonaResponse (thought + reply).
 */
export interface StructuredNewsPostResponse extends StructuredPersonaResponse {
  /** The exact headline title selected from candidates, constrained by enum. */
  readonly selectedTitle: string;
  /** Verified illustration selected strictly from server-provided opaque keys returned by `find_illustration`. */
  readonly matchedIllustration?: ImageDocWithId;
}
