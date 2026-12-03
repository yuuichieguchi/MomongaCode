import { LOWEST_REASONING_EFFORT, SUGGESTION_INSTRUCTION, outputTokensFor, samplingRefusalOf } from '@momonga/protocol';
import { ceilingOf } from '../worker/admitted-request.ts';
import type { AdmittedStep } from '../worker/budget.ts';
import { EXACT_MODEL } from '../worker/exact-model.ts';
import { outputBoundOf } from '../worker/output-bound.ts';
import type { AdapterSampling, Capabilities, CreateResponseBody, OutputTokenCapabilities, PermissionMode, RunEventPayload, RunStatus, Stored } from '@momonga/protocol';

export type SuggestionSkipFacts = {
  runStatus: Stored<RunStatus>;
  compaction: boolean;
  mode: Stored<PermissionMode>;
  queued: number;
  activeRun: boolean;
  rootSession: boolean;
  conversation: boolean;
};

export type SuggestionSkip = 'run_not_completed' | 'compaction_run' | 'plan_mode' | 'message_queued' | 'run_active' | 'child_session' | 'conversation_run';

export const suggestionSkipOf = (facts: SuggestionSkipFacts): SuggestionSkip | undefined => {
  if (facts.runStatus !== 'COMPLETED') return 'run_not_completed';
  if (facts.compaction) return 'compaction_run';
  if (facts.mode === 'plan') return 'plan_mode';
  if (facts.queued > 0) return 'message_queued';
  if (facts.activeRun) return 'run_active';
  if (!facts.rootSession) return 'child_session';
  if (facts.conversation) return 'conversation_run';
  return undefined;
};

const TRANSCRIPT_BUDGET_BYTES = 24_000;
const MESSAGE_CAP_BYTES = 1_500;
const TRUNCATION_MARKER = '\n…';
const USER_LABEL = 'User';
const AGENT_LABEL = 'Agent';
const SUGGESTION_VISIBLE_TOKENS = 64;
const SUGGESTION_TEMPERATURE = 0.2;

const encoder = new TextEncoder();

const byteLengthOf = (text: string): number => encoder.encode(text).length;

const codeUnitBytesOf = (unit: number): number => {
  if (unit < 0x80) return 1;
  if (unit < 0x800 || (unit >= 0xd800 && unit <= 0xdfff)) return 2;
  return 3;
};

const labelOf = (label: string): string => `${label}: `;

const prefixWithin = (text: string, maxBytes: number): string => {
  let bytes = 0;
  let end = 0;
  for (const char of text) {
    const size = byteLengthOf(char);
    if (bytes + size > maxBytes) break;
    bytes += size;
    end += char.length;
  }
  return text.slice(0, end);
};

const lastIndexAtOrAfter = (prefix: string, pattern: RegExp, floorBytes: number): number | undefined => {
  let offset = byteLengthOf(prefix);
  for (let index = prefix.length - 1; index >= 0; index -= 1) {
    offset -= codeUnitBytesOf(prefix.charCodeAt(index));
    if (offset < floorBytes) return undefined;
    if (pattern.test(prefix.charAt(index))) return index;
  }
  return undefined;
};

const truncateTo = (text: string, maxBytes: number): string => {
  if (byteLengthOf(text) <= maxBytes) return text;
  const markerBytes = byteLengthOf(TRUNCATION_MARKER);
  if (maxBytes <= markerBytes) return prefixWithin(text, maxBytes);
  const prefix = prefixWithin(text, maxBytes - markerBytes);
  const floor = Math.floor(byteLengthOf(prefix) / 2);
  const cut = lastIndexAtOrAfter(prefix, /\n/, floor) ?? lastIndexAtOrAfter(prefix, /\s/, floor) ?? prefix.length;
  return `${prefix.slice(0, cut).trimEnd()}${TRUNCATION_MARKER}`;
};

const transcriptLineOf = (label: string, text: string, cap: number): string | undefined => {
  const trimmed = text.trim();
  if (trimmed === '') return undefined;
  return `${labelOf(label)}${truncateTo(trimmed, cap)}`;
};

const partTextsOf = (content: readonly unknown[], type: string): string =>
  content
    .flatMap((part) => (typeof part === 'object' && part !== null && (part as { type?: unknown }).type === type && typeof (part as { text?: unknown }).text === 'string' ? [(part as { text: string }).text] : []))
    .join('\n');

export type SpokenTurn = { speaker: 'person' | 'agent'; text: string };

const replyTextOf = (output: readonly unknown[]): string =>
  output
    .flatMap((item) => {
      if (typeof item !== 'object' || item === null) return [];
      const { type, role, content } = item as { type?: unknown; role?: unknown; content?: unknown };
      if (type !== 'message' || role !== 'assistant' || !Array.isArray(content)) return [];
      return [partTextsOf(content, 'output_text')];
    })
    .join('\n');

export const spokenTurnsOf = (events: readonly RunEventPayload[]): SpokenTurn[] =>
  events.flatMap((event): SpokenTurn[] => {
    if (event.type === 'user.message') return event.peerSender === undefined && event.synthetic === undefined ? [{ speaker: 'person', text: event.text }] : [];
    if (event.type !== 'model.responded') return [];
    const reply = replyTextOf(event.response.output);
    return reply === '' ? [] : [{ speaker: 'agent', text: reply }];
  });

const labelOfSpeaker = (speaker: SpokenTurn['speaker']): string => (speaker === 'person' ? USER_LABEL : AGENT_LABEL);

export const suggestionTranscriptOf = (turns: readonly SpokenTurn[]): string | undefined => {
  const lines: string[] = [];
  let used = 0;
  let sawAgent = false;
  for (const spoken of [...turns].reverse()) {
    const label = labelOfSpeaker(spoken.speaker);
    const newestAgent = spoken.speaker === 'agent' && !sawAgent;
    const cap = newestAgent ? Math.max(0, TRANSCRIPT_BUDGET_BYTES - (used + byteLengthOf(labelOf(AGENT_LABEL)))) : MESSAGE_CAP_BYTES;
    const line = transcriptLineOf(label, spoken.text, cap);
    if (line === undefined) continue;
    if (spoken.speaker === 'agent') sawAgent = true;
    const size = byteLengthOf(line);
    if (used + size > TRANSCRIPT_BUDGET_BYTES && lines.length > 0) break;
    used += size;
    lines.push(line);
  }
  if (!sawAgent) return undefined;
  return lines.reverse().join('\n\n');
};

export const suggestionOutputTokensOf = (capabilities: OutputTokenCapabilities): number => outputTokensFor(capabilities, LOWEST_REASONING_EFFORT, SUGGESTION_VISIBLE_TOKENS);

export type SuggestionBodyInput = { model: string; runId: string; transcript: string; capabilities: Pick<Capabilities, 'outputBoundField' | 'sampling' | 'reasoning'>; sampling: AdapterSampling; admitted: AdmittedStep };

export const suggestionInputOf = (transcript: string): NonNullable<CreateResponseBody['input']> => [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: `Transcript:\n\n${transcript}` }] }];

const SUGGESTION_REASONING = { effort: LOWEST_REASONING_EFFORT } as const;

const temperatureOf = (model: string, sampling: AdapterSampling, capabilities: SuggestionBodyInput['capabilities']): { temperature?: number } =>
  samplingRefusalOf({ temperature: SUGGESTION_TEMPERATURE, reasoning: SUGGESTION_REASONING }, { name: model, kind: 'suggestion' }, sampling, capabilities) === undefined ? { temperature: SUGGESTION_TEMPERATURE } : {};

export const suggestionBodyOf = ({ model, runId, transcript, capabilities, sampling, admitted }: SuggestionBodyInput): CreateResponseBody => ({
  model,
  instructions: SUGGESTION_INSTRUCTION,
  input: suggestionInputOf(transcript),
  tool_choice: 'none',
  reasoning: SUGGESTION_REASONING,
  ...temperatureOf(model, sampling, capabilities),
  ...outputBoundOf(capabilities, admitted.maxOutputTokens),
  store: false,
  stream: true,
  metadata: { run_id: runId, purpose: 'suggestion' },
  momonga: { ...EXACT_MODEL, ...ceilingOf(admitted) },
});
