/**
 * Result of stripping leaked internal conversation framing markers from a model reply.
 */
export interface SanitizedLoungeReply {
  readonly text: string;
  readonly stripped: boolean;
}

const THOUGHT_MARKER_RE = /(?:【思考・本音】|\[Inner Thought\])/i;
const SPOKEN_MARKER_GLOBAL_RE = /(?:【発話】|\[Spoken Reply\])/gi;
const LEADING_SPOKEN_MARKER_RE = /^(?:【発話】|\[Spoken Reply\])(?:[ \t\u3000]*[:：])?/i;
const ILLUSTRATION_MARKER_RE = /(?:【表示したイラスト】|\[Displayed Illustration\])/i;
const LEADING_SEPARATOR_RE = /^[ \t\u3000]*(?:[:：][ \t\u3000]*)?/;

/**
 * Removes leaked internal conversation history framing markers (`【表示したイラスト】`,
 * `[Displayed Illustration]`, `【思考・本音】`, `[Inner Thought]`, `【発話】`, `[Spoken Reply]`)
 * from assistant reply text.
 *
 * Uses strictly linear-time regular expressions (`matchAll` without mutable `lastIndex` state)
 * and index slicing to avoid catastrophic backtracking:
 * 1. If one or more spoken-reply markers appear in a framing context (leading marker, multiple
 *    spoken markers, an inner-thought marker present, or an illustration marker preceding the final
 *    spoken marker), keeps only the segment following the final spoken-reply marker.
 * 2. Truncates from any remaining inner-thought marker onward (yielding empty `text` when the
 *    reply starts with the marker).
 * 3. Truncates from any remaining displayed-illustration marker onward to strip leaked captions.
 */
export function stripLeakedInternalReplyMetadata(rawReply: string): SanitizedLoungeReply {
  let working = rawReply.trim();
  let stripped = false;

  const spokenMatches = Array.from(working.matchAll(SPOKEN_MARKER_GLOBAL_RE));
  const lastSpokenMatch = spokenMatches.at(-1);
  if (lastSpokenMatch !== undefined && lastSpokenMatch.index !== undefined) {
    const initialIllustrationMatch = ILLUSTRATION_MARKER_RE.exec(working);
    const hasIllustrationBeforeLastSpoken =
      initialIllustrationMatch !== null &&
      initialIllustrationMatch.index < lastSpokenMatch.index;
    const isFramedReply =
      THOUGHT_MARKER_RE.test(working) ||
      hasIllustrationBeforeLastSpoken ||
      spokenMatches.length > 1 ||
      LEADING_SPOKEN_MARKER_RE.test(working);
    if (isFramedReply) {
      working = working
        .slice(lastSpokenMatch.index + lastSpokenMatch[0].length)
        .replace(LEADING_SEPARATOR_RE, '')
        .trim();
      stripped = true;
    }
  }

  const thoughtMatch = THOUGHT_MARKER_RE.exec(working);
  if (thoughtMatch !== null) {
    working = working.slice(0, thoughtMatch.index).trim();
    stripped = true;
  }

  const illustrationMatch = ILLUSTRATION_MARKER_RE.exec(working);
  if (illustrationMatch !== null) {
    working = working.slice(0, illustrationMatch.index).trim();
    stripped = true;
  }

  return { text: working, stripped };
}
