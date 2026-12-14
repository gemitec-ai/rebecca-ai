import { Content, Part, Schema, Tool, Type } from '@google/genai';
import type {
  StructuredPersonaObjectSchema,
  StructuredPersonaSchemaField,
} from '@rebecca/persona';
import type {
  JsonSchemaPrimitiveType,
  ToolDeclaration,
  ToolDialogueStepContext,
  ToolDialogueStepResult,
} from '@rebecca/tools';
import type { BotAttachedImage } from '../types';

const JSON_SCHEMA_TO_GEMINI_TYPE: Readonly<Record<JsonSchemaPrimitiveType, Type>> = {
  string: Type.STRING,
  number: Type.NUMBER,
  integer: Type.INTEGER,
  boolean: Type.BOOLEAN,
  array: Type.ARRAY,
  object: Type.OBJECT,
};

function toGeminiSchemaField(field: StructuredPersonaSchemaField): Schema {
  const properties: Record<string, Schema> = {};
  if (field.properties) {
    for (const [key, prop] of Object.entries(field.properties)) {
      properties[key] = toGeminiSchemaField(prop);
    }
  }
  return {
    type: JSON_SCHEMA_TO_GEMINI_TYPE[field.type],
    ...(field.description ? { description: field.description } : {}),
    ...(field.enum ? { enum: [...field.enum] } : {}),
    ...(field.items ? { items: toGeminiSchemaField(field.items) } : {}),
    ...(field.minItems !== undefined ? { minItems: String(field.minItems) } : {}),
    ...(field.maxItems !== undefined ? { maxItems: String(field.maxItems) } : {}),
    ...(field.properties ? { properties } : {}),
    ...(field.required ? { required: [...field.required] } : {}),
    ...(field.propertyOrdering && field.propertyOrdering.length > 0
      ? { propertyOrdering: [...field.propertyOrdering] }
      : {}),
  };
}

/**
 * Converts a `@rebecca/persona` object schema into a strict Gemini SDK `Schema`
 * including `propertyOrdering` hints.
 */
export const toGeminiObjectSchema = (schemaDef: StructuredPersonaObjectSchema): Schema => {
  const properties: Record<string, Schema> = {};
  for (const [key, prop] of Object.entries(schemaDef.properties)) {
    properties[key] = toGeminiSchemaField(prop);
  }
  return {
    type: Type.OBJECT,
    properties,
    required: [...schemaDef.required],
    ...(schemaDef.propertyOrdering && schemaDef.propertyOrdering.length > 0
      ? { propertyOrdering: [...schemaDef.propertyOrdering] }
      : {}),
  };
};

/**
 * Converts provider-neutral tool declarations from `@rebecca/tools` into Gemini SDK `Tool[]`.
 */
export const toGeminiTools = (declarations: ReadonlyArray<ToolDeclaration>): Tool[] => {
  if (declarations.length === 0) {
    return [];
  }

  return [
    {
      functionDeclarations: declarations.map((decl) => {
        const properties: Record<string, Schema> = {};
        for (const [key, prop] of Object.entries(decl.parameters.properties)) {
          properties[key] = {
            type: JSON_SCHEMA_TO_GEMINI_TYPE[prop.type],
            description: prop.description,
            ...(prop.enum ? { enum: [...prop.enum] } : {}),
          };
        }
        return {
          name: decl.name,
          description: decl.description,
          parameters: {
            type: Type.OBJECT,
            properties,
            required: [...decl.parameters.required],
          },
        };
      }),
    },
  ];
};

const isGeminiContent = (value: unknown): value is Content => {
  return typeof value === 'object' && value !== null && 'parts' in value;
};

/**
 * Converts a `@rebecca/tools` step context (prior dialogue turns + optional current-turn inline images +
 * executed tool rounds) into Gemini SDK `Content[]`, preserving thought-signature turns and function responses.
 *
 * @throws Error If `userInput` is blank without attached images, or if any tool round lacks a valid `opaqueProviderTurn`.
 */
export const toGeminiContents = (
  ctx: ToolDialogueStepContext,
  attachedImages?: readonly BotAttachedImage[],
): Content[] => {
  const contents: Content[] = ctx.initialTurns.map((turn) => ({
    role: turn.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: turn.text }],
  }));

  const hasImages = Boolean(attachedImages && attachedImages.length > 0);
  if (!hasImages && ctx.userInput.trim().length === 0) {
    throw new Error('Cannot serialize empty userInput when no images are attached.');
  }

  const currentTurnText =
    ctx.userInput.trim().length > 0
      ? ctx.userInput
      : '(User shared image attachment(s) without accompanying text. React naturally to the visual details.)';

  const currentParts: Part[] = [{ text: currentTurnText }];
  if (attachedImages && attachedImages.length > 0) {
    for (const img of attachedImages) {
      currentParts.push({
        inlineData: {
          data: img.base64,
          mimeType: img.mimeType,
        },
      });
    }
  }
  contents.push({ role: 'user', parts: currentParts });

  for (const round of ctx.rounds) {
    if (!isGeminiContent(round.opaqueProviderTurn)) {
      throw new Error(
        'Cannot serialize Gemini functionResponse round without a valid model Content turn (opaqueProviderTurn).',
      );
    }
    contents.push(round.opaqueProviderTurn);
    contents.push({
      role: 'user',
      parts: round.outcomes.map((outcome) => ({
        functionResponse: {
          name: outcome.name,
          response: outcome.result,
        },
      })),
    });
  }

  return contents;
};

/**
 * Extracts normalized `@rebecca/tools` step results from a raw Gemini `generateContent` response.
 */
export const mapGeminiDialogueStepResult = (response: {
  text?: string;
  candidates?: Array<{ content?: Content }>;
  functionCalls?: Array<{ name?: string; args?: Record<string, unknown> }>;
}): ToolDialogueStepResult => {
  const rawModelContent = response.candidates?.[0]?.content;
  const mappedCalls = (response.functionCalls ?? [])
    .filter((call): call is { name: string; args?: Record<string, unknown> } =>
      typeof call.name === 'string' && call.name.length > 0,
    )
    .map((call) => ({
      name: call.name,
      args: call.args,
    }));

  return {
    text: mappedCalls.length === 0 ? response.text : undefined,
    toolCalls: mappedCalls,
    opaqueProviderTurn: rawModelContent,
  };
};
