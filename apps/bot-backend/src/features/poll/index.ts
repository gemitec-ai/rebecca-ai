/**
 * @fileoverview Module entry point and factory for the X Poll & Result Reaction feature.
 */

import { Router } from 'express';
import { PollController } from './controller';
import { PollUseCase } from './usecase';
import { AppDependencies } from '../../types';
import { createPollRouter } from './routes';
import { CampaignGuard } from '../campaign';
import type { PollUseCaseConfig } from './types';

export { PollUseCase } from './usecase';
export * from './types';

/**
 * Creates and configures the router module for the X Poll & Result Reaction feature.
 */
export const createPollModule = (
  deps: AppDependencies,
  moduleConfig: PollUseCaseConfig,
): Router => {
  const useCase = new PollUseCase(deps, moduleConfig);
  const campaignGuard = new CampaignGuard(deps.socialRepo);
  const controller = new PollController(useCase, campaignGuard);
  return createPollRouter(controller);
};
