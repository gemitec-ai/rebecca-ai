import { Router } from 'express';
import { ProactiveAnniversaryController } from './controller';
import { ProactiveAnniversaryUseCase } from './usecase';
import { SoliloquyUseCase } from '../soliloquy';
import { AppDependencies } from '../../types';
import { createProactiveAnniversaryRouter } from './routes';
import { WikipediaAnniversaryProvider } from './providers/wikipedia';
import { CampaignGuard } from '../campaign';

export * from './types';
export * from './usecase';
export * from './controller';
export * from './routes';
export * from './providers/wikipedia';

/** Runtime settings injected into the Proactive Anniversary module. */
export interface ProactiveAnniversaryModuleConfig {
  readonly timezone: string;
}

/**
 * Creates and configures the router module for the Proactive Anniversary feature.
 */
export const createProactiveAnniversaryModule = (
  deps: AppDependencies,
  moduleConfig: ProactiveAnniversaryModuleConfig,
): Router => {
  const anniversaryProvider = new WikipediaAnniversaryProvider(
    deps.persona.metadata.userAgent,
    moduleConfig.timezone,
  );
  const useCase = new ProactiveAnniversaryUseCase(deps, anniversaryProvider);
  const soliloquyUseCase = new SoliloquyUseCase(deps, { timezone: moduleConfig.timezone });
  const campaignGuard = new CampaignGuard(deps.socialRepo);
  const controller = new ProactiveAnniversaryController(useCase, soliloquyUseCase, campaignGuard);
  return createProactiveAnniversaryRouter(controller);
};
