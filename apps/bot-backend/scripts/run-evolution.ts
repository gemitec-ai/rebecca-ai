import 'dotenv/config';
import { createDefaultDependencies } from '../src/index';
import { GlobalEvolutionUseCase } from '../src/features/evolution/usecase';
import config from '../src/config';

(async () => {
  try {
    console.log('=========================================');
    console.log(' Evolution Batch (Manual Dry Run)');
    console.log('=========================================\n');
    const deps = createDefaultDependencies(config);
    deps.userRepo.getRecentConversationLogs = async () => {
      console.log('[MOCK DB] Fetching past dummy logs...');
      return [
        {
          userId: 'user_001',
          userText: 'Worked late again tonight...',
          aiText: 'You deserve a real break tonight.',
          timestamp: new Date().toISOString(),
          expireAt: new Date(Date.now() + 86400_000).toISOString(),
        },
      ];
    };
    deps.timelineRepo.saveExtendedPrompt = async (prompt: string) => {
      console.log('\n[MOCK DB] Saved extended prompt:\n', prompt);
    };

    const useCase = new GlobalEvolutionUseCase(deps, {
      lookbackDays: config.evolution.lookbackDays,
    });
    const result = await useCase.execute();
    console.log('\n[Result]:', result);
    process.exit(0);
  } catch (e) {
    console.error('Error:', e);
    process.exit(1);
  }
})();
