import { Router } from 'express';
import { StealthOnboardingController } from './controller';
import { StealthOnboardingUseCase, type StealthOnboardingConfig } from './usecase';
import { AppDependencies } from '../../types';
import { createStealthOnboardingRouter } from './routes';

/**
 * Creates and configures the stealth onboarding module router.
 */
export const createStealthOnboardingModule = (
  deps: AppDependencies,
  moduleConfig: StealthOnboardingConfig,
): Router => {
  const useCase = new StealthOnboardingUseCase(deps, moduleConfig);
  const controller = new StealthOnboardingController(useCase);
  return createStealthOnboardingRouter(controller);
};
