import { HISTORY_OUTPUT_HEAD_CHARS, HISTORY_OUTPUT_TAIL_CHARS, keepingHeadAndTail } from '@momonga/foundation';
import type { Redactor } from '@momonga/foundation';
import { TERMINAL_STATUSES, assistantTextOf, toolRowOf } from '@momonga/protocol';
import type { RunEventPayload, SessionEventPayload, ToolRowView } from '@momonga/protocol';
import { isRecord } from './rows.ts';

export type SearchDocument = {
  level: 'run' | 'step';
  step: number | null;
  seqFrom: number;
  seqTo: number;
  body: string;
  paths: string[];
};

const OUTCOME_LABEL_CHARS = Math.max(...TERMINAL_STATUSES.map((status) => status.length));

export const DRAFT_PART_KINDS = ['text', 'call', 'output'] as const;

export type DraftPartKind = (typeof DRAFT_PART_KINDS)[number];

export type DraftPart = { kind: DraftPartKind; body: string; paths: string[] };

export type EventDraft = { task?: string; finalText?: string; part?: DraftPart };

export type RunDraft = { task: string; finalText: string; paths: string[]; seqFrom: number; seqTo: number };

export type StepDraft = { step: number; seqFrom: number; seqTo: number; parts: DraftPart[] };

const headAndTail = (text: string): string => keepingHeadAndTail(text, HISTORY_OUTPUT_HEAD_CHARS, HISTORY_OUTPUT_TAIL_CHARS);

const responseTextOf = (response: unknown): string =>
  isRecord(response) && Array.isArray(response['output']) ? assistantTextOf(response['output']) : '';

const stepPart = (step: number, part: DraftPart): { part?: DraftPart } => (step === 0 ? {} : { part });

const toolDraftOf = (step: number, row: ToolRowView | undefined): EventDraft => {
  switch (row?.stage) {
    case 'call': {
      const { title, paths } = row;
      return stepPart(step, { kind: 'call', body: [row.name ?? '', title, ...paths.filter((path) => !title.includes(path))].join(' '), paths: [...paths] });
    }
    case 'completed':
      return stepPart(step, { kind: 'output', body: row.output, paths: [] });
    case 'started':
    case 'updated':
    case undefined:
      return {};
  }
};

export const eventDraftOf = (step: number, payload: RunEventPayload | SessionEventPayload): EventDraft => {
  switch (payload.type) {
    case 'user.message':
      return step === 0 ? { task: payload.text } : { part: { kind: 'text', body: payload.text, paths: [] } };
    case 'model.responded': {
      const text = responseTextOf(payload.response);
      return { ...(text === '' ? {} : { finalText: text }), ...stepPart(step, { kind: 'text', body: text, paths: [] }) };
    }
    default:
      return toolDraftOf(step, toolRowOf(payload));
  }
};

const bodyOf = (redactor: Redactor, groups: readonly (readonly string[])[]): string =>
  groups
    .map((group) => headAndTail(redactor.whole(group.join('\n'))))
    .filter((part) => part !== '')
    .join('\n');

export const runDocumentOf = (draft: RunDraft, outcome: string, redactor: Redactor): SearchDocument => ({
  level: 'run',
  step: null,
  seqFrom: draft.seqFrom,
  seqTo: draft.seqTo,
  body: bodyOf(redactor, [[draft.task], [draft.finalText], draft.paths, [outcome.padEnd(OUTCOME_LABEL_CHARS)]]),
  paths: draft.paths,
});

export const stepDocumentOf = (draft: StepDraft, redactor: Redactor): SearchDocument | undefined => {
  const bodiesOf = (kind: DraftPartKind): string[] => draft.parts.filter((part) => part.kind === kind).map((part) => part.body);
  const body = bodyOf(redactor, DRAFT_PART_KINDS.map(bodiesOf));
  if (body === '') return undefined;
  return { level: 'step', step: draft.step, seqFrom: draft.seqFrom, seqTo: draft.seqTo, body, paths: [...new Set(draft.parts.flatMap((part) => part.paths))] };
};

const A_STEP_OF_A_TURN = 1;

export const isIndexedPayload = (payload: RunEventPayload | SessionEventPayload): boolean => eventDraftOf(A_STEP_OF_A_TURN, payload).part !== undefined;
