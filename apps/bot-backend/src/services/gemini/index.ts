/**
 * @fileoverview Factory and exports for ISP-segregated Gemini domain services.
 */

import type { GoogleGenAI } from '@google/genai';
import { GeminiCoreClient, type GeminiServiceConfig } from './geminiCore.client';
import { GeminiDialogueService } from './geminiDialogue.service';
import { GeminiEmbeddingService } from './geminiEmbedding.service';
import { GeminiMemoryService } from './geminiMemory.service';

export { GeminiCoreClient, type GeminiServiceConfig };
export { GeminiDialogueService };
export { GeminiEmbeddingService };
export { GeminiMemoryService };

/** Aggregated ISP-segregated Gemini service bundle sharing a single {@link GeminiCoreClient}. */
export interface BotGeminiServices {
  readonly geminiDialogue: GeminiDialogueService;
  readonly geminiMemory: GeminiMemoryService;
  readonly geminiEmbedding: GeminiEmbeddingService;
}

/** Instantiates all three Gemini domain services sharing a single underlying GenAI client. */
export function createGeminiServices(
  config: GeminiServiceConfig,
  client?: GoogleGenAI,
): BotGeminiServices {
  const geminiCore = new GeminiCoreClient(config, client);
  return {
    geminiDialogue: new GeminiDialogueService(geminiCore),
    geminiMemory: new GeminiMemoryService(geminiCore),
    geminiEmbedding: new GeminiEmbeddingService(geminiCore),
  };
}
