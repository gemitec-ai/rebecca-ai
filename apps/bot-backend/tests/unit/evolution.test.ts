import { GlobalEvolutionUseCase } from '../../src/features/evolution/usecase';
import { createMockDeps } from './core/testUtils';
import { logger } from '../../src/utils/logger';

describe('evolution.ts', () => {
    let deps: any;

    beforeEach(() => {
        jest.clearAllMocks();
        deps = createMockDeps();
    });

    describe('runGlobalEvolutionBatch', () => {
        it('should skip if no recent logs found', async () => {
            deps.userRepo.getRecentConversationLogs.mockResolvedValueOnce([]);
            
            const result = await new GlobalEvolutionUseCase(deps, { lookbackDays: 7 }).execute();
            
            expect(result.status).toBe('skipped');
            expect(result.reason).toBe('No logs found');
            expect(deps.geminiMemory.generateEvolutionPrompt).not.toHaveBeenCalled();
        });

        it('should return failed if prompt generation fails', async () => {
            deps.userRepo.getRecentConversationLogs.mockResolvedValueOnce([{ userText: 'hi', aiText: 'hello' }]);
            deps.geminiMemory.generateEvolutionPrompt.mockResolvedValueOnce(null);
            
            const result = await new GlobalEvolutionUseCase(deps, { lookbackDays: 7 }).execute();
            
            expect(result.status).toBe('failed');
            expect(result.reason).toBe('Generation failed');
            expect(deps.geminiMemory.auditEvolutionPrompt).not.toHaveBeenCalled();
        });

        it('should save new prompt if audit passes', async () => {
            deps.userRepo.getRecentConversationLogs.mockResolvedValueOnce([{ userText: 'hi', aiText: 'hello' }]);
            deps.geminiMemory.generateEvolutionPrompt.mockResolvedValueOnce('new rule');
            deps.geminiMemory.auditEvolutionPrompt.mockResolvedValueOnce({ pass: true });
            
            const result = await new GlobalEvolutionUseCase(deps, { lookbackDays: 7 }).execute();
            
            expect(result.status).toBe('success');
            expect(result.prompt).toBe('new rule');
            expect(deps.geminiMemory.generateEvolutionPrompt).toHaveBeenCalledWith(
                expect.stringContaining('400〜500文字程度'),
            );
            expect(deps.timelineRepo.saveExtendedPrompt).toHaveBeenCalledWith('new rule');
        });

        it('should reject and discard if audit fails', async () => {
            deps.userRepo.getRecentConversationLogs.mockResolvedValueOnce([{ userText: 'hi', aiText: 'hello' }]);
            deps.geminiMemory.generateEvolutionPrompt.mockResolvedValueOnce('bad rule');
            deps.geminiMemory.auditEvolutionPrompt.mockResolvedValueOnce({ pass: false, reason: 'harmful' });
            
            const result = await new GlobalEvolutionUseCase(deps, { lookbackDays: 7 }).execute();
            
            expect(result.status).toBe('rejected');
            expect(result.reason).toBe('harmful');
            expect(result.candidate).toBe('bad rule');
            expect(deps.timelineRepo.saveExtendedPrompt).not.toHaveBeenCalled();
        });

        it('should throw error if underlying db throws', async () => {
            const loggerSpy = jest.spyOn(logger, 'error').mockImplementation(() => {});
            deps.userRepo.getRecentConversationLogs.mockRejectedValueOnce(new Error('DB Error'));
            
            await expect(new GlobalEvolutionUseCase(deps, { lookbackDays: 7 }).execute()).rejects.toThrow('DB Error');
            
            expect(loggerSpy).toHaveBeenCalledWith(expect.stringContaining('[GlobalEvolutionUseCase]'), expect.any(Error));
            loggerSpy.mockRestore();
        });
    });
});
