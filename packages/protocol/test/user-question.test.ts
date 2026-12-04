import { describe, expect, it } from 'vitest';
import {
  ASK_USER_QUESTION_TOOL_NAME,
  BUILTIN_TOOL_NAMES,
  USER_QUESTION_SCHEMA_KEY,
  USER_QUESTION_SERVER,
  hookNotificationOf,
  isUserQuestionServer,
  userQuestionOfSchema,
  userQuestionSchemaOf,
} from '@momonga/protocol';

describe('AskUserQuestion protocol helpers', () => {
  it('registers AskUserQuestion in BUILTIN_TOOL_NAMES', () => {
    expect(ASK_USER_QUESTION_TOOL_NAME).toBe('AskUserQuestion');
    expect(BUILTIN_TOOL_NAMES).toContain('AskUserQuestion');
  });

  it('recognizes USER_QUESTION_SERVER', () => {
    expect(isUserQuestionServer(USER_QUESTION_SERVER)).toBe(true);
    expect(isUserQuestionServer('remote')).toBe(false);
    expect(isUserQuestionServer('')).toBe(false);
  });

  it('builds and parses single-select and multi-select JSON schemas', () => {
    const single = userQuestionSchemaOf({
      header: 'Framework',
      question: 'Which framework should we use?',
      options: [
        { label: 'React', description: 'Component UI' },
        { label: 'Vue' },
      ],
      multiSelect: false,
    });
    expect(single['properties']).toEqual({
      answer: { type: 'string', minLength: 1, title: 'Framework', description: 'Which framework should we use?' },
    });
    expect(userQuestionOfSchema(single)).toEqual({
      header: 'Framework',
      multiSelect: false,
      options: [
        { label: 'React', description: 'Component UI' },
        { label: 'Vue' },
      ],
    });

    const multi = userQuestionSchemaOf({
      header: 'Features',
      question: 'Which features do you want?',
      options: [{ label: 'Auth' }, { label: 'Search' }],
      multiSelect: true,
    });
    expect(multi['properties']).toEqual({
      answer: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1, title: 'Features', description: 'Which features do you want?' },
    });
    expect(userQuestionOfSchema(multi)).toEqual({
      header: 'Features',
      multiSelect: true,
      options: [{ label: 'Auth' }, { label: 'Search' }],
    });
  });

  it('returns undefined when schema metadata is missing or invalid', () => {
    expect(userQuestionOfSchema({ type: 'object' })).toBeUndefined();
    expect(userQuestionOfSchema({ [USER_QUESTION_SCHEMA_KEY]: { header: '', multiSelect: false, options: [{ label: 'A' }, { label: 'B' }] } })).toBeUndefined();
    expect(userQuestionOfSchema({ [USER_QUESTION_SCHEMA_KEY]: { header: 'H', multiSelect: false, options: [{ label: 'OnlyOne' }] } })).toBeUndefined();
    expect(userQuestionOfSchema({ [USER_QUESTION_SCHEMA_KEY]: { header: 'H', multiSelect: 'no', options: [{ label: 'A' }, { label: 'B' }] } })).toBeUndefined();
    expect(userQuestionOfSchema({ [USER_QUESTION_SCHEMA_KEY]: { header: 'H', multiSelect: false, options: [{ label: 'A' }, { label: 'B' }], otherLabel: '' } })).toBeUndefined();
    expect(userQuestionOfSchema({ [USER_QUESTION_SCHEMA_KEY]: { header: 'H', multiSelect: false, options: [{ label: 'A' }, { label: 'B' }], otherLabel: 123 } })).toBeUndefined();
  });

  it('round-trips optional otherLabel and omits empty/unset otherLabel', () => {
    const withCustomOther = userQuestionSchemaOf({
      header: 'Approve plan',
      question: 'Review the plan',
      options: [{ label: 'Approve (manual mode)' }, { label: 'Approve and auto-accept edits' }],
      multiSelect: false,
      otherLabel: '  Request changes  ',
    });
    expect(userQuestionOfSchema(withCustomOther)).toEqual({
      header: 'Approve plan',
      multiSelect: false,
      options: [{ label: 'Approve (manual mode)' }, { label: 'Approve and auto-accept edits' }],
      otherLabel: 'Request changes',
    });

    const withBlankOther = userQuestionSchemaOf({
      header: 'H',
      question: 'Q',
      options: [{ label: 'A' }, { label: 'B' }],
      otherLabel: '   ',
    });
    expect(userQuestionOfSchema(withBlankOther)?.otherLabel).toBeUndefined();
  });

  it('formats hookNotificationOf without mentioning an MCP server for AskUserQuestion', () => {
    expect(hookNotificationOf({ kind: 'elicitation', server: USER_QUESTION_SERVER, url: false })).toEqual({
      notification_type: 'elicitation_dialog',
      message: 'MomongaCode is waiting for your answer',
    });
    expect(hookNotificationOf({ kind: 'elicitation', server: 'github', url: false })).toEqual({
      notification_type: 'elicitation_dialog',
      message: 'MomongaCode is waiting for your input for github',
    });
  });
});
