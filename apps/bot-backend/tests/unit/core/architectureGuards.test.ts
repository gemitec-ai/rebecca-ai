import fs from 'node:fs';
import path from 'node:path';

const BOT_SRC_ROOT = path.resolve(__dirname, '../../../src');
const BOT_FEATURES_ROOT = path.join(BOT_SRC_ROOT, 'features');

const collectTsFiles = (dir: string): string[] => {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectTsFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
};

const findFeatureUseCases = (dir: string): string[] =>
  collectTsFiles(dir).filter((filePath) => path.basename(filePath) === 'usecase.ts');

describe('Bot Architecture Guards', () => {
  it('ensures every persona-speaking feature usecase uses the single unified buildSystemPrompt pipeline without bypasses', () => {
    const useCaseFiles = findFeatureUseCases(BOT_FEATURES_ROOT);
    expect(useCaseFiles.length).toBeGreaterThanOrEqual(8);

    const generationMethodPattern =
      /geminiDialogue\.(?:generateStructuredReply|generateStructuredTimelinePost|generateStructuredTimelinePostWithIllustration|generateStructuredNewsPost|generateStructuredPollPost|generateStructuredSupportPost)\s*\(/;

    for (const filePath of useCaseFiles) {
      const source = fs.readFileSync(filePath, 'utf8');
      const relative = path.relative(BOT_FEATURES_ROOT, filePath);

      if (generationMethodPattern.test(source)) {
        expect({
          file: relative,
          usesUnifiedBotPromptPipeline: /\bbuildSystemPrompt\s*\(/.test(source),
        }).toEqual({
          file: relative,
          usesUnifiedBotPromptPipeline: true,
        });
      }

      expect({
        file: relative,
        hasForbiddenBypassOrSplitPipeline:
          /(?:persona\.(?:composePrompt|getBasePrompt)|buildBotChannelBasePrompt|resolveSituationalPersonaAnchors|composeAnchoredChannelPrompt|composeGroundedSystemPrompt|composeSystemPrompt)\s*\(/.test(
            source,
          ),
      }).toEqual({
        file: relative,
        hasForbiddenBypassOrSplitPipeline: false,
      });
    }
  });

  it('keeps redundant wrapper modules removed from core/ and services/', () => {
    expect(fs.existsSync(path.join(BOT_SRC_ROOT, 'core/personaAnchoring.ts'))).toBe(false);
    expect(fs.existsSync(path.join(BOT_SRC_ROOT, 'core/personaEmbeddingCache.ts'))).toBe(false);
    expect(fs.existsSync(path.join(BOT_SRC_ROOT, 'utils/time.ts'))).toBe(false);
    expect(fs.existsSync(path.join(BOT_SRC_ROOT, 'features/support/repository.ts'))).toBe(false);
    expect(fs.existsSync(path.join(BOT_SRC_ROOT, 'services/gemini.ts'))).toBe(false);
    expect(fs.existsSync(path.join(BOT_SRC_ROOT, 'services/firestore.ts'))).toBe(false);
    expect(
      fs.existsSync(path.join(BOT_SRC_ROOT, 'services/firestore/firestoreClient.helpers.ts')),
    ).toBe(false);
    const channelPromptsSrc = fs.readFileSync(
      path.join(BOT_SRC_ROOT, 'core/channelPrompts.ts'),
      'utf8',
    );
    expect(channelPromptsSrc).not.toContain('buildBotChannelBasePrompt');
    expect(channelPromptsSrc).not.toContain('buildGroundedBotChannelPrompt');
  });

  it('enforces unified Honne & Tatemae structured response schemas across services/gemini/** without hand-rolled duplicates', () => {
    const geminiFiles = collectTsFiles(path.join(BOT_SRC_ROOT, 'services/gemini'));
    expect(geminiFiles.length).toBeGreaterThanOrEqual(4);
    const combinedGeminiSrc = geminiFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    const geminiSchemasSrc = fs.readFileSync(
      path.join(BOT_SRC_ROOT, 'services/geminiSchemas.ts'),
      'utf8',
    );
    expect(combinedGeminiSrc).toContain('PERSONA_RESPONSE_SCHEMA');
    expect(geminiSchemasSrc).toContain('createStructuredPersonaSchema(');
    expect(combinedGeminiSrc).not.toMatch(/required:\s*\[\s*['"](?:selectedTitle|thought)['"]/);
  });

  it('enforces strict configuration isolation (zero value config imports outside index.ts/config/ and zero process.env reads outside config/)', () => {
    const esValueConfigImportPattern =
      /^import\s+(?!type\b)[^;]*?\bfrom\s+['"](?:[^'"]*\/)?config(?:\/index)?['"]/m;
    const dynamicOrRequireConfigPattern =
      /\b(?:require|import)\s*\(\s*['"](?:[^'"]*\/)?config(?:\/index)?['"]\s*\)/;
    const processEnvPattern = /\bprocess\.env\b/;

    for (const filePath of collectTsFiles(BOT_SRC_ROOT)) {
      const relative = path.relative(BOT_SRC_ROOT, filePath).replace(/\\/g, '/');
      const content = fs.readFileSync(filePath, 'utf8');
      const isConfigDir = relative.startsWith('config/');
      const isCompositionRoot = relative === 'index.ts';

      if (!isConfigDir && !isCompositionRoot) {
        expect({
          file: relative,
          hasForbiddenConfigImport:
            esValueConfigImportPattern.test(content) ||
            dynamicOrRequireConfigPattern.test(content),
        }).toEqual({
          file: relative,
          hasForbiddenConfigImport: false,
        });
      }

      if (!isConfigDir) {
        expect({
          file: relative,
          hasForbiddenProcessEnvRead: processEnvPattern.test(content),
        }).toEqual({
          file: relative,
          hasForbiddenProcessEnvRead: false,
        });
      }
    }
  });

  it('prevents hardcoded Rebecca character literals from leaking into apps/bot-backend/src', () => {
    const forbiddenPersonaPattern =
      /レベッカ|マスター|@rebecca_ai_gal|@[mM]aster|ギャル|ツンデレ|Gyaru|全肯定|包容力|大人の余裕|高嶺の花|キャッシュ切れ|教えて♡|よ、バカ|わけないでしょ|！♡|ね♡/;
    for (const filePath of collectTsFiles(BOT_SRC_ROOT)) {
      const content = fs.readFileSync(filePath, 'utf8');
      expect({
        file: path.relative(BOT_SRC_ROOT, filePath),
        leakedCharacterLiteral: forbiddenPersonaPattern.test(content),
      }).toEqual({
        file: path.relative(BOT_SRC_ROOT, filePath),
        leakedCharacterLiteral: false,
      });
    }
  });
});
