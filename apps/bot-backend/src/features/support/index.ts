/**
 * @fileoverview Composition root for the support appreciation feature.
 * Exports domain interfaces, sanitizer utilities, use case, controller, and route factory.
 */

import { Router } from 'express';
import { AppDependencies } from '../../types';
import { SupportTaskUseCase } from './usecase';
import { SupportTaskController } from './controller';
import { createSupportTaskRouter } from './routes';
import { SupportConfig } from './types';

export * from './types';
export * from './sanitizer';
export * from './usecase';
export * from './controller';

/**
 * Creates and configures the support task worker router with injected dependencies and config.
 */
export const createSupportTaskModule = (
  deps: AppDependencies,
  supportConfig: SupportConfig,
): Router => {
  const useCase = new SupportTaskUseCase(deps, supportConfig);
  const controller = new SupportTaskController(useCase);
  return createSupportTaskRouter(controller);
};
