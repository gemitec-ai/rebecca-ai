import { Router } from 'express';
import { GlobalEvolutionController } from './controller';
import { GlobalEvolutionUseCase, type EvolutionUseCaseConfig } from './usecase';
import { AppDependencies } from '../../types';
import { createGlobalEvolutionRouter } from './routes';

/**
 * Bootstraps the global evolution module by assembling its use case, controller, and router.
 */
export const createGlobalEvolutionModule = (
  deps: AppDependencies,
  moduleConfig: EvolutionUseCaseConfig,
): Router => {
  const useCase = new GlobalEvolutionUseCase(deps, moduleConfig);
  const controller = new GlobalEvolutionController(useCase);
  return createGlobalEvolutionRouter(controller);
};
