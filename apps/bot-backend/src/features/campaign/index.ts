import { Router } from 'express';
import { AppDependencies } from '../../types';
import { CampaignPostUseCase, type CampaignPostUseCaseConfig } from './usecase';
import { CampaignPostController } from './controller';
import { createCampaignPostRouter } from './routes';

export * from './types';
export * from './guard';
export * from './usecase';
export * from './controller';
export * from './routes';

/**
 * Creates and configures the router module for the Narrative Event Campaign Post batch.
 */
export const createCampaignPostModule = (
  deps: AppDependencies,
  moduleConfig: CampaignPostUseCaseConfig,
): Router => {
  const useCase = new CampaignPostUseCase(deps, moduleConfig);
  const controller = new CampaignPostController(useCase);
  return createCampaignPostRouter(controller);
};
