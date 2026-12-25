import { Router } from 'express';
import { SoliloquyController } from './controller';
import { SoliloquyUseCase, type SoliloquyUseCaseConfig } from './usecase';
import { AppDependencies } from '../../types';
import { createSoliloquyRouter } from './routes';
import { CampaignGuard } from '../campaign';

export { SoliloquyUseCase, SoliloquyResult } from './usecase';

/**
 * Creates and configures the router module for the Autonomous Soliloquy feature.
 */
export const createSoliloquyModule = (
  deps: AppDependencies,
  moduleConfig: SoliloquyUseCaseConfig,
): Router => {
  const useCase = new SoliloquyUseCase(deps, moduleConfig);
  const campaignGuard = new CampaignGuard(deps.socialRepo);
  const controller = new SoliloquyController(useCase, campaignGuard);
  return createSoliloquyRouter(controller);
};
