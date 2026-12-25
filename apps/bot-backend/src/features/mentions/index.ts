import { Router } from 'express';
import { MentionsController } from './controller';
import { PollMentionsUseCase, type PollMentionsConfig } from './usecase';
import { AppDependencies } from '../../types';
import { createMentionsRouter } from './routes';

/**
 * Bootstraps and configures the Mentions feature module.
 */
export const createMentionsModule = (
  deps: AppDependencies,
  moduleConfig: PollMentionsConfig,
): Router => {
  const useCase = new PollMentionsUseCase(deps, moduleConfig);
  const controller = new MentionsController(useCase);
  return createMentionsRouter(controller);
};
