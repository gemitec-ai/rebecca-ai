import { Router } from 'express';
import { RandomEngagementController } from './controller';
import { RandomEngagementUseCase, type RandomEngagementConfig } from './usecase';
import { AppDependencies } from '../../types';
import { createRandomEngagementRouter } from './routes';
import { CampaignGuard } from '../campaign';

/**
 * Initializes and configures the random engagement module.
 */
export const createRandomEngagementModule = (
  deps: AppDependencies,
  moduleConfig: RandomEngagementConfig,
): Router => {
  const useCase = new RandomEngagementUseCase(deps, moduleConfig);
  const campaignGuard = new CampaignGuard(deps.socialRepo);
  const controller = new RandomEngagementController(useCase, campaignGuard);
  return createRandomEngagementRouter(controller);
};
