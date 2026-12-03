import { describe, expect, it } from 'vitest';
import { USER_QUESTION_SERVER, userQuestionSchemaOf } from '@momonga/protocol';
import type { ElicitationRequestView } from '@momonga/protocol';
import {
  cancelQuestionFlow,
  chooseQuestionRow,
  confirmMultiSelect,
  leaveOtherMode,
  moveQuestionCursor,
  parseUserQuestions,
  startQuestionFlow,
  submitOtherText,
} from '../../src/tui/question-flow.ts';
import { questionPanelRows, questionRowAt } from '../../src/tui/screen/question-panel.tsx';
import { emptyEditor } from '../../src/tui/editor.ts';
import { DEFAULT_KEY_TABLE } from '../../src/tui/keys/table.ts';

const REQUESTS: ElicitationRequestView[] = [
  {
    key: 'q0',
    mode: 'form',
    message: 'Pick database?',
    requestedSchema: userQuestionSchemaOf({
      header: 'Database',
      question: 'Pick database?',
      options: [
        { label: 'Postgres', description: 'Relational DB' },
        { label: 'SQLite', description: 'Embedded DB' },
      ],
      multiSelect: false,
    }),
  },
  {
    key: 'q1',
    mode: 'form',
    message: 'Pick extras?',
    requestedSchema: userQuestionSchemaOf({
      header: 'Extras',
      question: 'Pick extras?',
      options: [{ label: 'Auth' }, { label: 'Cache' }],
      multiSelect: true,
    }),
  },
];

describe('question-flow state machine', () => {
  it('parses only USER_QUESTION_SERVER requests with valid schema', () => {
    expect(parseUserQuestions('remote', REQUESTS)).toBeUndefined();
    expect(parseUserQuestions(USER_QUESTION_SERVER, [])).toBeUndefined();
    const parsed = parseUserQuestions(USER_QUESTION_SERVER, REQUESTS);
    expect(parsed).toHaveLength(2);
    expect(parsed?.[0]?.meta.header).toBe('Database');
    expect(parsed?.[1]?.meta.multiSelect).toBe(true);
  });

  it('handles single-select -> Other -> multi-select Space+Enter -> completion', () => {
    const parsed = parseUserQuestions(USER_QUESTION_SERVER, REQUESTS)!;
    let flow = startQuestionFlow(parsed);

    flow = moveQuestionCursor(flow, 'down');
    expect(flow.cursor).toBe(1);
    flow = moveQuestionCursor(flow, 'down');
    expect(flow.cursor).toBe(2); // Other row

    // Single-select Other opens editor mode
    flow = chooseQuestionRow(flow, 2);
    expect(flow.mode).toBe('other');
    expect(submitOtherText(flow, '   ').error).toBeDefined();

    // Returning from Other keeps us on q0
    flow = leaveOtherMode(flow);
    expect(flow.mode).toBe('choose');

    // Submit custom Other text -> advances to q1 (multiSelect)
    flow = chooseQuestionRow(flow, 2);
    flow = submitOtherText(flow, 'DuckDB');
    expect(flow.index).toBe(1);
    expect(flow.complete).toBe(false);
    expect(flow.answers['q0']).toEqual({ action: 'accept', content: { answer: 'DuckDB' } });

    // Confirming with nothing selected shows validation error
    const emptyErr = confirmMultiSelect(flow);
    expect(emptyErr.complete).toBe(false);
    expect(emptyErr.error).toContain('Select at least one option');

    // Toggle Auth + add custom Other
    flow = chooseQuestionRow(flow, 0);
    expect(flow.checked).toEqual([0]);
    flow = chooseQuestionRow(flow, 2); // enters Other mode
    expect(flow.mode).toBe('other');
    flow = submitOtherText(flow, 'Telemetry');
    expect(flow.mode).toBe('choose');
    expect(flow.checked).toEqual([0, 2]);
    expect(flow.otherText).toBe('Telemetry');

    // Confirm multi-select -> completes both answers
    flow = confirmMultiSelect(flow);
    expect(flow.complete).toBe(true);
    expect(flow.answers).toEqual({
      q0: { action: 'accept', content: { answer: 'DuckDB' } },
      q1: { action: 'accept', content: { answer: ['Auth', 'Telemetry'] } },
    });
  });

  it('fills remaining questions with cancel on Esc', () => {
    const parsed = parseUserQuestions(USER_QUESTION_SERVER, REQUESTS)!;
    let flow = startQuestionFlow(parsed);
    flow = chooseQuestionRow(flow, 0); // accept Postgres for q0, now on q1
    flow = cancelQuestionFlow(flow);
    expect(flow.complete).toBe(true);
    expect(flow.answers).toEqual({
      q0: { action: 'accept', content: { answer: 'Postgres' } },
      q1: { action: 'cancel' },
    });
  });

  it('computes consistent panel row heights and mouse hit-test coordinates', () => {
    const parsed = parseUserQuestions(USER_QUESTION_SERVER, REQUESTS)!;
    const flow = startQuestionFlow(parsed);
    const editor = emptyEditor();
    const rows = questionPanelRows({
      state: flow,
      editor,
      columns: 80,
      waiting: 1,
      keys: DEFAULT_KEY_TABLE,
      submitted: false,
      screenReader: false,
    });
    expect(rows).toBeGreaterThan(5);
    const seen = new Set<number>();
    for (let r = 0; r < rows; r += 1) {
      const hit = questionRowAt({
        state: flow,
        columns: 80,
        waiting: 1,
        keys: DEFAULT_KEY_TABLE,
        submitted: false,
        row: r,
        screenReader: false,
      });
      if (hit !== undefined) seen.add(hit);
    }
    expect([...seen].sort()).toEqual([0, 1, 2]);
  });
});
