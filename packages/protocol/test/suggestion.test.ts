import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { HEADER_ROLES, RUN_API_SCHEMAS, SUGGESTION_INSTRUCTION, bannedVariantsIn, suggestionLineOf } from '@momonga/protocol';
import { forEachSeed, seedsFrom } from '@momonga/testkit';

const INSTRUCTION = [
  'The text below is an exchange between a person and their coding agent. The agent spoke last.',
  'Guess the message the person will send next, and answer with only that message, or with NONE.',
  '',
  'Guess what this person would really send, not what you would advise.',
  'Answer NONE rather than risk a wrong guess.',
  'Answer NONE when the next message would be long, would change the subject, or is unclear.',
  'Answer NONE when the agent just reported an error or misunderstood the person.',
  '',
  'Do not repeat a message the person already sent.',
  'Do not answer with small talk, a question, or words the agent would say.',
  'Do not bring in anything the person has not asked about.',
  '',
  "Write it in the person's own way of writing.",
].join('\n');

const answered = (text: string) => [{ type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }];

const functionCall = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'Read', arguments: '{"file_path":"a.txt"}', status: 'completed' };

describe('the suggestion instruction', () => {
  it('is the text of the plan, word for word', () => {
    expect(SUGGESTION_INSTRUCTION).toBe(INSTRUCTION);
  });

  it('holds no banned variant of the vocabulary table', () => {
    expect(bannedVariantsIn(SUGGESTION_INSTRUCTION)).toEqual([]);
  });
});

describe('the suggestion role', () => {
  it('is a header role', () => {
    expect(HEADER_ROLES).toContain('suggestion');
  });
});

describe('the schemas of POST /v1/sessions/:id/suggestion', () => {
  const ajv = new Ajv2020.default({ strict: true, allErrors: true });
  const schemas = RUN_API_SCHEMAS as unknown as Record<string, Record<string, unknown>>;
  const accepts = (name: string, value: unknown): boolean => {
    const schema = schemas[name];
    if (schema === undefined) throw new Error(`RUN_API_SCHEMAS has no ${name}`);
    return ajv.validate(schema, value) === true;
  };

  it('accept a request that names the ended run and nothing else', () => {
    expect(accepts('SuggestionRequest', { runId: 'run-1' })).toBe(true);
    expect(accepts('SuggestionRequest', {})).toBe(false);
    expect(accepts('SuggestionRequest', { runId: '' })).toBe(false);
    expect(accepts('SuggestionRequest', { runId: 7 })).toBe(false);
    expect(accepts('SuggestionRequest', { runId: 'run-1', text: 'x' })).toBe(false);
  });

  it('accept a reply that carries one line or null', () => {
    expect(accepts('SuggestionResponse', { suggestion: 'run the tests' })).toBe(true);
    expect(accepts('SuggestionResponse', { suggestion: null })).toBe(true);
    expect(accepts('SuggestionResponse', {})).toBe(false);
    expect(accepts('SuggestionResponse', { suggestion: 3 })).toBe(false);
    expect(accepts('SuggestionResponse', { suggestion: null, extra: true })).toBe(false);
  });
});

describe('suggestionLineOf', () => {
  it.each([
    ['run the tests', 'run the tests'],
    ['run the tests\nand then commit', 'run the tests'],
    ['"run the tests"', 'run the tests'],
    ["'run the tests'", 'run the tests'],
    ['`run the tests`', 'run the tests'],
    ['“run the tests”', 'run the tests'],
    ['‘run the tests’', 'run the tests'],
    ['commit', 'commit'],
    ['  run the tests  ', 'run the tests'],
    ['\n\n  run the tests\n', 'run the tests'],
    ['  "run the tests"  ', 'run the tests'],
    ['run the tests \t\nsecond line', 'run the tests'],
    ['テストを実行して', 'テストを実行して'],
    ['コミットしてプッシュして\n二行目', 'コミットしてプッシュして'],
  ])('keeps the first line of %j as %j', (text, line) => {
    expect(suggestionLineOf(answered(text))).toBe(line);
  });

  it.each(['', 'none', 'NONE', 'None.', 'n/a', 'N/A.', 'no suggestion', 'No suggestion.', 'nothing', 'Nothing.', '(silence)', 'silence', 'SILENCE.', 'null', 'NULL.', '"NONE"', 'NONE\nrun the tests', '   ', '  none  ', '\n  NONE.\n'])(
    'gives nothing for %j',
    (text) => {
      expect(suggestionLineOf(answered(text))).toBeUndefined();
    },
  );

  it('gives nothing for an output with no message', () => {
    expect(suggestionLineOf([])).toBeUndefined();
  });

  it('gives nothing when the output holds a function call, with or without text', () => {
    expect(suggestionLineOf([functionCall])).toBeUndefined();
    expect(suggestionLineOf([...answered('run the tests'), functionCall])).toBeUndefined();
    expect(suggestionLineOf([functionCall, ...answered('run the tests')])).toBeUndefined();
  });

  it.each(['<signal type="empty" />', '_(no suggestion)_', '*none*', '(none)', '[no suggestion]', '_nothing._', '<none/>', '  <signal type="empty" />  \nrun the tests'])('gives nothing for the marked empty reply %j', (text) => {
    expect(suggestionLineOf(answered(text))).toBeUndefined();
  });

  it.each(['use <div> here', '(run the tests)', '*run* the tests', '[draft] the release notes', '<b>run tests</b>', '<a><b>'])('keeps %j exactly as written', (text) => {
    expect(suggestionLineOf(answered(text))).toBe(text);
  });

  it.each([
    ['run the tests\rthen commit', 'run the tests'],
    ['run the tests\r\nthen commit', 'run the tests'],
    ['" run the tests "', 'run the tests'],
    ['run "npm test"', 'run "npm test"'],
    ['"run the tests', '"run the tests'],
    ['run the tests"', 'run the tests"'],
    ['run the tests<|eos|>', 'run the tests'],
    ['"run the tests"<|eos|>', 'run the tests'],
    ['run<|eos|> the tests<|eos|>', 'run the tests'],
    ['""run the tests""', 'run the tests'],
    ['"\'run the tests\'"', 'run the tests'],
  ])('shows %j as the line %j', (text, line) => {
    expect(suggestionLineOf(answered(text))).toBe(line);
  });

  it.each(['" "', 'None. Nothing obvious to suggest.', 'None..', '(silence).', '(none).', '_none_.', '_"none"_', '.none', '**none'])('shows nothing for the empty reply %j', (text) => {
    expect(suggestionLineOf(answered(text))).toBeUndefined();
  });

  it.each([
    ['"commit this"', 'commit this'],
    ['`push it`', 'push it'],
    ['“run the tests”', 'run the tests'],
    ['run the tests\nthen commit', 'run the tests'],
    ['none of the tests should be skipped', 'none of the tests should be skipped'],
    ['None, the task is done', 'None, the task is done'],
    ['None - nothing obvious', 'None - nothing obvious'],
  ])('still shows %j as the line %j', (text, line) => {
    expect(suggestionLineOf(answered(text))).toBe(line);
  });

  it.each(['NONE', 'none.', '*none*', '_(no suggestion)_', '<signal type="empty" />', ''])('still shows nothing for %j', (text) => {
    expect(suggestionLineOf(answered(text))).toBeUndefined();
  });

  it('still shows nothing for a reply that calls a tool', () => {
    expect(suggestionLineOf([...answered('run the tests'), functionCall])).toBeUndefined();
  });

  it('never returns a line break, never returns an empty line, and returns a line that the output text starts with after its quotes', async () => {
    const pieces = ['run', ' ', 'tests', '\n', '"', '“', '”', 'テスト', 'none', '.', '\n\n', 'x'];
    await forEachSeed('suggestion line shape', seedsFrom(1, 200), (generator) => {
      const text = Array.from({ length: generator.below(8) }, () => generator.pick(pieces)).join('');
      const line = suggestionLineOf(answered(text));
      if (line === undefined) return;
      expect(line).not.toContain('\n');
      expect(line).not.toBe('');
      expect(text.trim().split('\n')[0]).toContain(line);
    });
  });
});
