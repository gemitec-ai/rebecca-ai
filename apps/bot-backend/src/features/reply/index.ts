import { Router } from 'express';
import { ReplyTaskController } from './controller';
import { ReplyTaskUseCase, type ReplyTaskUseCaseConfig } from './usecase';
import { AppDependencies } from '../../types';
import { createReplyTaskRouter } from './routes';

/** Runtime settings injected into the Reply Task module. */
export interface ReplyTaskModuleConfig extends ReplyTaskUseCaseConfig {
  readonly allowedImageDomains: readonly string[];
}

/**
 * Creates and configures the reply task module router.
 */
export const createReplyTaskModule = (
  deps: AppDependencies,
  moduleConfig: ReplyTaskModuleConfig,
): Router => {
  const useCase = new ReplyTaskUseCase(deps, { rateLimits: moduleConfig.rateLimits });
  const controller = new ReplyTaskController(useCase, moduleConfig.allowedImageDomains);
  return createReplyTaskRouter(controller);
};
