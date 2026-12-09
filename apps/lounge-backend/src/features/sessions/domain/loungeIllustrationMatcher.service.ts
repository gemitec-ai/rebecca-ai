import type { LoungeTokenUsage } from '@rebecca/types';
import { LoungeUpstreamUnavailableError } from '../../../utils/errors';
import { loungeLogger, toSingleLineLog } from '../../../utils/logger';
import type {
  IBotImageAssetSearchPort,
  ILoungeImageRelevanceVerifierPort,
  MatchedBotImageAsset,
} from '../ports/loungeAi.port';

/**
 * Context required by `LoungeIllustrationMatcherService` to evaluate and select a turn illustration.
 */
export interface LoungeIllustrationMatchRequest {
  readonly imageQuery: string;
  readonly thought: string;
  readonly replyText: string;
  readonly recentMessages: ReadonlyArray<{ readonly imageAssetId?: string }>;
  readonly onTokenUsage?: (usage: LoungeTokenUsage) => void;
}

/**
 * Domain service orchestrating the 2-stage autonomous illustration matching pipeline
 * (vector top-1 `findCandidateImages` -> single LLM `verifyImageRelevance`).
 */
export interface ILoungeIllustrationMatcherService {
  /**
   * Resolves a verified matching illustration for the completed turn, or `null` when `imageQuery`
   * is empty, no top-1 vector candidate exceeds threshold, top-1 fails relevance verification,
   * or upstream AI verification encounters transient unavailability.
   */
  matchIllustration(request: LoungeIllustrationMatchRequest): Promise<MatchedBotImageAsset | null>;
}

/**
 * Encapsulates the 2-stage top-1 illustration selection pipeline while deduplicating against
 * illustrations already surfaced in the active recent history window and isolating transient AI errors.
 */
export class LoungeIllustrationMatcherService implements ILoungeIllustrationMatcherService {
  constructor(
    private readonly botImageSearchPort: IBotImageAssetSearchPort,
    private readonly imageVerifier: ILoungeImageRelevanceVerifierPort,
  ) {}

  /**
   * Executes Stage 1 (vector top-1 lookup excluding recent turns) and Stage 2 (single LLM relevance
   * verification). Isolates `LoungeUpstreamUnavailableError` (logging WARNING and skipping illustration)
   * while propagating malformed-output or contract violations fail-fast.
   */
  public async matchIllustration(
    request: LoungeIllustrationMatchRequest,
  ): Promise<MatchedBotImageAsset | null> {
    const trimmedQuery = request.imageQuery.trim();
    if (trimmedQuery.length === 0) {
      return null;
    }

    const recentAssetIds = new Set(
      request.recentMessages
        .map((m) => m.imageAssetId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    );

    try {
      const candidates = await this.botImageSearchPort.findCandidateImages(
        trimmedQuery,
        recentAssetIds,
        1,
      );
      if (candidates.length === 0) {
        return null;
      }

      const topCandidate = candidates[0];
      const isRelevant = await this.imageVerifier.verifyImageRelevance({
        candidateCaption: topCandidate.caption,
        replyText: request.replyText,
        thought: request.thought,
        onTokenUsage: request.onTokenUsage,
      });
      if (!isRelevant) {
        return null;
      }
      return topCandidate;
    } catch (err) {
      if (err instanceof LoungeUpstreamUnavailableError) {
        loungeLogger.warn('Illustration matching skipped after upstream AI unavailability', {
          upstreamStatus: err.upstreamStatus,
          reason: toSingleLineLog(err.message),
        });
        return null;
      }
      throw err;
    }
  }
}
