/**
 * @fileoverview Domain service implementing {@link IGeminiMemoryService} for Layer 1/2/3 memory
 * consolidation, evolution prompt synthesis/audit, profile extraction, and timeline summarization.
 */

import { DEFAULT_SELF_REFLECTION_SYSTEM_INSTRUCTION } from '@rebecca/memory';
import { parsePersonaJsonObject } from '@rebecca/persona';
import { parseUpstreamApiError } from '@rebecca/types';
import type { ConversationLogEntry, IGeminiMemoryService, UserCoreProfile } from '../../types';
import { rethrowUpstreamApiError } from '../../utils/httpError';
import { logger } from '../../utils/logger';
import type { GeminiCoreClient } from './geminiCore.client';

const EMPTY_USER_PROFILE: UserCoreProfile = {};

/**
 * Handles background memory consolidation, evolution prompt lifecycle, and timeline summarization.
 */
export class GeminiMemoryService implements IGeminiMemoryService {
  constructor(private readonly core: GeminiCoreClient) {}

  /**
   * Generates an updated core profile by assimilating recent episodic memories.
   *
   * @throws Error When the client is uninitialized, output is empty/non-object, or upstream API fails.
   */
  public async generateDreaming(
    systemPrompt: string,
    episodicBuffer: ConversationLogEntry[],
    coreProfile: UserCoreProfile,
  ): Promise<UserCoreProfile> {
    const aiClient = this.core.requireClient();
    try {
      const prompt = `
        【過去のCore Profile】
        ${JSON.stringify(coreProfile, null, 2)}
        
        【今日の未統合ログ】
        ${JSON.stringify(episodicBuffer, null, 2)}
        `;

      const response = await aiClient.models.generateContent({
        model: this.core.config.backgroundModel,
        contents: prompt,
        config: {
          systemInstruction: systemPrompt,
          responseMimeType: 'application/json',
          safetySettings: [],
        },
      });

      const rawText = response.text?.trim();
      if (!rawText) {
        throw new Error('Gemini API returned empty Dreaming consolidation response');
      }
      const parsed: unknown = JSON.parse(rawText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Gemini API returned non-object Dreaming consolidation response');
      }
      return parsed as UserCoreProfile;
    } catch (error) {
      return rethrowUpstreamApiError(error, 'Error in Dreaming generation');
    }
  }

  /**
   * Analyzes conversation logs to extract user trends and issues, outputting an evolution prompt for the AI persona.
   *
   * @throws Error When upstream API fails with HTTP errors or network failure.
   */
  public async generateEvolutionPrompt(prompt: string): Promise<string> {
    if (!this.core.ai) return '';

    try {
      const response = await this.core.ai.models.generateContent({
        model: this.core.config.model,
        contents: prompt,
        config: {
          safetySettings: [],
        },
      });
      return response.text?.trim() ?? '';
    } catch (e) {
      return rethrowUpstreamApiError(e, 'Error in Evolution generation');
    }
  }

  /** Audits a generated evolution prompt to ensure it adheres to safety and persona guidelines. */
  public async auditEvolutionPrompt(
    _candidatePrompt: string,
    auditInstruction: string,
  ): Promise<{ pass: boolean; reason?: string }> {
    if (!this.core.ai) {
      return { pass: false, reason: 'Gemini API client not initialized' };
    }

    try {
      const response = await this.core.ai.models.generateContent({
        model: this.core.config.judgeModel ?? this.core.config.model,
        contents: auditInstruction,
        config: {
          responseMimeType: 'application/json',
        },
      });
      const parsed = response.text ? parsePersonaJsonObject(response.text) : null;
      if (!parsed || typeof parsed['pass'] !== 'boolean') {
        return { pass: false, reason: 'Invalid audit JSON response' };
      }
      return {
        pass: parsed['pass'],
        ...(typeof parsed['reason'] === 'string' ? { reason: parsed['reason'] } : {}),
      };
    } catch (e) {
      const upstream = parseUpstreamApiError(e);
      if (upstream && upstream.statusCode < 500) {
        logger.warn(`Evolution audit upstream warning (${upstream.statusCode}): ${upstream.message}`);
      } else {
        logger.error('Error in Evolution audit', e);
      }
      return { pass: false, reason: 'Audit API Error' };
    }
  }

  /**
   * Analyzes a user's social media profile description to extract attributes and preferences.
   *
   * @remarks Fault-Isolation Contract: Best-effort onboarding helper; failures log severity by
   *   upstream status and return an empty profile so user replies proceed without interruption.
   */
  public async analyzeUserProfile(prompt: string): Promise<UserCoreProfile> {
    if (!this.core.ai || !prompt) return EMPTY_USER_PROFILE;
    try {
      const response = await this.core.ai.models.generateContent({
        model: this.core.config.backgroundModel,
        contents: prompt,
        config: { responseMimeType: 'application/json' },
      });
      const rawText = response.text?.trim();
      if (!rawText) {
        throw new Error('Gemini API returned empty user profile analysis response');
      }
      const parsed: unknown = JSON.parse(rawText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Gemini API returned non-object user profile analysis response');
      }
      return parsed as UserCoreProfile;
    } catch (e) {
      const upstream = parseUpstreamApiError(e);
      if (upstream && upstream.statusCode < 500) {
        logger.warn(`User profile analysis upstream warning (${upstream.statusCode}): ${upstream.message}`);
      } else {
        logger.error('Error analyzing user profile', e);
      }
      return EMPTY_USER_PROFILE;
    }
  }

  /**
   * Summarizes the latest timeline events and integrates them with a previous summary context.
   *
   * @throws Error When client is uninitialized, prompt is empty, summary is blank, or upstream API fails.
   */
  public async generateTimelineSummary(
    prompt: string | string[],
    systemInstruction: string = DEFAULT_SELF_REFLECTION_SYSTEM_INSTRUCTION,
  ): Promise<string> {
    const aiClient = this.core.requireClient();
    const contentStr = Array.isArray(prompt) ? prompt.join('\n') : prompt;
    if (!contentStr || contentStr.trim().length === 0) {
      throw new Error('[GeminiMemoryService] Prompt for timeline summary cannot be empty.');
    }

    try {
      const response = await aiClient.models.generateContent({
        model: this.core.config.backgroundModel,
        contents: contentStr,
        config: {
          systemInstruction,
          maxOutputTokens: 400,
        },
      });
      const summary = response.text?.trim();
      if (!summary) {
        throw new Error('[GeminiMemoryService] Gemini returned empty response for timeline summary.');
      }
      return summary;
    } catch (e) {
      return rethrowUpstreamApiError(e, '[GeminiMemoryService] Failed to generate timeline summary');
    }
  }
}
