import { acceptedReasoningEfforts, clampReasoningEffort, compactionSummaryMessage, outputTokensFor } from '@momonga/protocol';
import type { AdapterInputItem, AdapterRequest, ContentPart, FunctionTool, ReasoningCapability, ReasoningOrigin, ToolChoice } from '@momonga/protocol';
import type { RenderLedger } from '../../dialect/ledger.ts';
import type { ResolvedDialect } from '../../dialect/render.ts';
import { renderToolParameters } from '../../dialect/tool-render.ts';
import { callArgumentsObject, readableHistoryItemOf } from '../shared/call-arguments.ts';
import { UnsupportedInputError } from '../shared/failures.ts';
import { imageSourceOf } from '../shared/image-part.ts';
import { fenceOf, textOfContent } from '../shared/input-text.ts';
import { isJsonOnlyEnforced, jsonReplyFormatOf } from '../shared/json-reply.ts';
import type { JsonReplyPlan } from '../shared/json-reply.ts';
import { ownReasoning } from '../shared/reasoning-origin.ts';
import { SYSTEM_PART_SEPARATOR, systemTextOf } from '../shared/system-text.ts';

export type GeminiFunctionCall = { id: string; name: string; args: Record<string, unknown> };
export type GeminiFunctionResponse = { id: string; name: string; response: { output: string | GeminiPart[] } };

export type GeminiPart =
  | { text: string; thoughtSignature?: string }
  | { inlineData: { mimeType: string; data: string }; thoughtSignature?: string }
  | { functionCall: GeminiFunctionCall; thoughtSignature?: string }
  | { functionResponse: GeminiFunctionResponse; thoughtSignature?: string };

export type GeminiContent = { role: 'user' | 'model'; parts: GeminiPart[] };

export type GeminiFunctionDeclaration = { name: string; description?: string; parametersJsonSchema?: unknown };

export type GeminiFunctionCallingConfig = { mode: 'AUTO' | 'NONE' | 'ANY'; allowedFunctionNames?: string[] };

export type GeminiThinkingLevel = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export type GeminiGenerationConfig = {
  maxOutputTokens: number;
  temperature?: number;
  topP?: number;
  presencePenalty?: number;
  frequencyPenalty?: number;
  responseMimeType?: 'application/json';
  responseJsonSchema?: unknown;
  thinkingConfig?: { thinkingLevel: GeminiThinkingLevel; includeThoughts: true };
};

export type GeminiRequestBody = {
  systemInstruction?: { parts: [{ text: string }] };
  contents: GeminiContent[];
  tools?: [{ functionDeclarations: GeminiFunctionDeclaration[] }];
  toolConfig?: { functionCallingConfig: GeminiFunctionCallingConfig };
  generationConfig: GeminiGenerationConfig;
};

export type GeminiBodyOptions = {
  maxOutputTokens: number;
  reasoning: ReasoningCapability | undefined;
  dialect: ResolvedDialect;
  ledger?: RenderLedger;
  jsonReply?: JsonReplyPlan | undefined;
};

export const UNSIGNED_FUNCTION_CALL = 'unsigned_function_call';

const GEMINI_THINKING_LEVELS: ReadonlySet<string> = new Set<GeminiThinkingLevel>(['minimal', 'low', 'medium', 'high', 'xhigh']);

type Piece = { role: GeminiContent['role']; parts: GeminiPart[]; signature?: string; responses?: true };

const textParts = (text: string): GeminiPart[] => (text === '' ? [] : [{ text }]);

const imagePartOf = (part: Extract<ContentPart, { type: 'input_image' }>): GeminiPart => {
  const source = imageSourceOf(part);
  if (source.kind === 'url') {
    throw new UnsupportedInputError('invalid_image', 'the Gemini API takes an image only as inline data; send the image as a base64 data: URL', 'input');
  }
  return { inlineData: { mimeType: source.mediaType, data: source.data } };
};

const contentParts = (content: string | readonly ContentPart[]): GeminiPart[] => {
  if (typeof content === 'string') return textParts(content);
  return content.flatMap((part) => (part.type === 'input_image' ? [imagePartOf(part)] : textParts(textOfContent([part]))));
};

const outputOf = (output: string | readonly ContentPart[]): string | GeminiPart[] =>
  typeof output === 'string' || output.every((part) => part.type !== 'input_image') ? textOfContent(output) : contentParts(output);

const callNameOf = (callNames: ReadonlyMap<string, string>, callId: string): string => {
  const name = callNames.get(callId);
  if (name === undefined) {
    throw new UnsupportedInputError('unknown_call_id', `function_call_output "${callId}" has no matching function_call`, 'input');
  }
  return name;
};

const pieceOf = (item: AdapterInputItem, origin: ReasoningOrigin, fence: string | undefined, callNames: ReadonlyMap<string, string>): Piece | undefined => {
  switch (item.type) {
    case 'reasoning': {
      const own = ownReasoning(item, origin);
      return own?.signature === undefined || own.signature === null ? undefined : { role: 'model', parts: [], signature: own.signature };
    }
    case 'compaction_summary':
      return { role: 'user', parts: textParts(textOfContent(compactionSummaryMessage(item.summary, 'model', fenceOf(fence)).content)) };
    case 'function_call':
      return { role: 'model', parts: [{ functionCall: { id: item.call_id, name: item.name, args: callArgumentsObject(item.arguments) } }] };
    case 'function_call_output':
      return {
        role: 'user',
        responses: true,
        parts: [{ functionResponse: { id: item.call_id, name: callNameOf(callNames, item.call_id), response: { output: outputOf(item.output) } } }],
      };
    case 'message':
      if (item.role === 'system' || item.role === 'developer') return undefined;
      return { role: item.role === 'assistant' ? 'model' : 'user', parts: contentParts(item.content) };
  }
};

type Building = { role: GeminiContent['role']; parts: GeminiPart[]; signatures: string[]; responsesOnly: boolean };

const isCall = (part: GeminiPart): part is Extract<GeminiPart, { functionCall: GeminiFunctionCall }> => 'functionCall' in part;

const signed = (content: Building): GeminiContent => {
  const [signature] = content.signatures;
  if (signature === undefined) return { role: content.role, parts: content.parts };
  const at = content.parts.findIndex(isCall);
  const target = at === -1 ? content.parts.length - 1 : at;
  return { role: content.role, parts: content.parts.map((part, index) => (index === target ? { ...part, thoughtSignature: signature } : part)) };
};

const lastUserTurnStart = (contents: readonly Building[]): number => contents.findLastIndex((content) => content.role === 'user' && !content.responsesOnly);

const refuseUnsignedCalls = (contents: readonly Building[], built: readonly GeminiContent[]): void => {
  for (let index = lastUserTurnStart(contents) + 1; index < built.length; index += 1) {
    const content = built[index] as GeminiContent;
    const firstCall = content.parts.find(isCall);
    if (content.role === 'model' && firstCall !== undefined && firstCall.thoughtSignature === undefined) {
      throw new UnsupportedInputError(
        UNSIGNED_FUNCTION_CALL,
        `the call ${firstCall.functionCall.name} of the current turn carries no thought signature this model gave, and the Gemini API refuses such a call`,
        'input',
      );
    }
  }
};

export const contentsOf = (input: readonly AdapterInputItem[], origin: ReasoningOrigin, fence: string | undefined): GeminiContent[] => {
  const readable = readableHistoryItemOf(input, fence);
  const callNames = new Map(input.flatMap((item) => (item.type === 'function_call' ? [[item.call_id, item.name] as const] : [])));
  const contents: Building[] = [];
  for (const item of input) {
    const kept = readable(item);
    const piece = kept === undefined ? undefined : pieceOf(kept, origin, fence, callNames);
    if (piece === undefined) continue;
    const previous = contents.at(-1);
    const responses = piece.responses === true;
    const startsOwn = previous !== undefined && previous.role === 'user' && previous.responsesOnly && !responses && piece.role === 'user';
    if (previous !== undefined && previous.role === piece.role && !startsOwn) {
      previous.parts.push(...piece.parts);
      if (piece.signature !== undefined) previous.signatures.push(piece.signature);
      previous.responsesOnly = previous.responsesOnly && responses;
      continue;
    }
    contents.push({ role: piece.role, parts: [...piece.parts], signatures: piece.signature === undefined ? [] : [piece.signature], responsesOnly: responses });
  }
  const kept = contents.filter((content) => content.parts.length > 0);
  const built = kept.map(signed);
  refuseUnsignedCalls(kept, built);
  return built;
};

const declarationOf = (tool: FunctionTool, dialect: ResolvedDialect, ledger: RenderLedger | undefined): GeminiFunctionDeclaration => {
  const schema = renderToolParameters(tool, dialect, ledger).schema;
  return {
    name: tool.name,
    ...(tool.description === undefined || tool.description === null ? {} : { description: tool.description }),
    ...(schema === undefined ? {} : { parametersJsonSchema: schema }),
  };
};

const functionCallingConfigOf = (choice: ToolChoice | undefined): GeminiFunctionCallingConfig | undefined => {
  if (choice === undefined) return undefined;
  if (choice === 'auto') return { mode: 'AUTO' };
  if (choice === 'none') return { mode: 'NONE' };
  if (choice === 'required') return { mode: 'ANY' };
  if (choice.type === 'allowed_tools') throw new Error('an allowed_tools tool_choice must be resolved before the Gemini body is built');
  return { mode: 'ANY', allowedFunctionNames: [choice.name] };
};

const thinkingLevelOf = (effort: AdapterRequest['reasoning_effort'], reasoning: ReasoningCapability | undefined): GeminiThinkingLevel | undefined => {
  if (effort === undefined || reasoning?.control !== 'reasoning_effort') return undefined;
  const level = clampReasoningEffort(effort, acceptedReasoningEfforts(reasoning));
  if (!GEMINI_THINKING_LEVELS.has(level)) throw new Error(`the declared reasoning effort ${level} is not a Gemini thinking level`);
  return level as GeminiThinkingLevel;
};

const jsonReplyOf = (options: GeminiBodyOptions): Pick<GeminiGenerationConfig, 'responseMimeType' | 'responseJsonSchema'> => {
  if (isJsonOnlyEnforced(options.jsonReply)) return { responseMimeType: 'application/json' };
  const format = jsonReplyFormatOf(options.jsonReply, options.dialect);
  return format === undefined ? {} : { responseMimeType: 'application/json', responseJsonSchema: format.schema };
};

const samplingOf = (request: AdapterRequest): Pick<GeminiGenerationConfig, 'temperature' | 'topP' | 'presencePenalty' | 'frequencyPenalty'> => ({
  ...(request.temperature === undefined || request.temperature === null ? {} : { temperature: request.temperature }),
  ...(request.top_p === undefined || request.top_p === null ? {} : { topP: request.top_p }),
  ...(request.presence_penalty === undefined || request.presence_penalty === null ? {} : { presencePenalty: request.presence_penalty }),
  ...(request.frequency_penalty === undefined || request.frequency_penalty === null ? {} : { frequencyPenalty: request.frequency_penalty }),
});

export const buildGeminiBody = (request: AdapterRequest, options: GeminiBodyOptions, origin: ReasoningOrigin): GeminiRequestBody => {
  const system = systemTextOf(request.instructions, request.input).join(SYSTEM_PART_SEPARATOR);
  const declarations = (request.tools ?? []).map((tool) => declarationOf(tool, options.dialect, options.ledger));
  const callingConfig = declarations.length === 0 ? undefined : functionCallingConfigOf(request.tool_choice);
  const thinkingLevel = thinkingLevelOf(request.reasoning_effort, options.reasoning);
  return {
    ...(system === '' ? {} : { systemInstruction: { parts: [{ text: system }] } }),
    contents: contentsOf(request.input, origin, request.fence),
    ...(declarations.length === 0 ? {} : { tools: [{ functionDeclarations: declarations }] }),
    ...(callingConfig === undefined ? {} : { toolConfig: { functionCallingConfig: callingConfig } }),
    generationConfig: {
      maxOutputTokens: outputTokensFor({ maxOutputTokens: options.maxOutputTokens, reasoning: options.reasoning }, request.reasoning_effort, request.max_output_tokens ?? undefined),
      ...samplingOf(request),
      ...jsonReplyOf(options),
      ...(thinkingLevel === undefined ? {} : { thinkingConfig: { thinkingLevel, includeThoughts: true } }),
    },
  };
};
