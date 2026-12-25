import { Router } from 'express';
import { GoogleGenAI } from '@google/genai';
import { ProactiveNewsController } from './controller';
import { ProactiveNewsUseCase } from './usecase';
import { SoliloquyUseCase } from '../soliloquy';
import { AppDependencies } from '../../types';
import { createProactiveNewsRouter } from './routes';
import { GeminiSearchNewsProvider } from './providers/geminiSearch';
import { CampaignGuard } from '../campaign';

export * from './types';
export * from './usecase';
export * from './controller';
export * from './routes';
export * from './providers/geminiSearch';

/** Runtime settings injected into the Proactive News module. */
export interface ProactiveNewsModuleConfig {
  readonly geminiApiKey?: string;
  readonly searchModel: string;
  readonly dedupLookbackDays: number;
  readonly dedupSimilarityThreshold: number;
  readonly timezone: string;
}

/**
 * Creates and configures the router module for the Proactive News feature.
 */
export const createProactiveNewsModule = (
  deps: AppDependencies,
  moduleConfig: ProactiveNewsModuleConfig,
): Router => {
  const newsProvider = new GeminiSearchNewsProvider(
    // `@google/genai` v3 defaults to `v1`; pin `v1beta` to preserve v2 `generateContent` parity.
    new GoogleGenAI({ apiKey: moduleConfig.geminiApiKey, apiVersion: 'v1beta' }),
    moduleConfig.searchModel,
  );
  const useCase = new ProactiveNewsUseCase(deps, newsProvider, {
    dedupLookbackDays: moduleConfig.dedupLookbackDays,
    dedupSimilarityThreshold: moduleConfig.dedupSimilarityThreshold,
  });
  const soliloquyUseCase = new SoliloquyUseCase(deps, { timezone: moduleConfig.timezone });
  const campaignGuard = new CampaignGuard(deps.socialRepo);
  const controller = new ProactiveNewsController(useCase, soliloquyUseCase, campaignGuard);
  return createProactiveNewsRouter(controller);
};
