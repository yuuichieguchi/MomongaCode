import { describe, expect, it } from 'vitest';
import { LOWEST_REASONING_EFFORT, OUTPUT_BOUNDS, PERMISSION_MODES, RUN_STATUSES, SAMPLING_FIELDS, outputTokensFor } from '@momonga/protocol';
import { SUGGESTION_INSTRUCTION } from '@momonga/protocol';
import type { AdapterSampling, Capabilities, ReasoningCapability, RunEventPayload } from '@momonga/protocol';
import type { AdmittedStep } from '../../src/worker/budget.ts';
import { spokenTurnsOf, suggestionBodyOf, suggestionOutputTokensOf, suggestionSkipOf, suggestionTranscriptOf } from '../../src/suggestion/request.ts';
import type { SpokenTurn, SuggestionSkipFacts } from '../../src/suggestion/request.ts';

const SENDING: SuggestionSkipFacts = {
  runStatus: 'COMPLETED',
  compaction: false,
  mode: 'manual',
  queued: 0,
  activeRun: false,
  rootSession: true,
  conversation: false,
};

describe('suggestionSkipOf', () => {
  it('sends after a root run that completed', () => {
    expect(suggestionSkipOf(SENDING)).toBeUndefined();
  });

  it.each(RUN_STATUSES.filter((status) => status !== 'COMPLETED'))('skips when the run is %s', (runStatus) => {
    expect(suggestionSkipOf({ ...SENDING, runStatus })).toBeDefined();
  });

  it.each<[string, Partial<SuggestionSkipFacts>]>([
    ['the run was a compaction', { compaction: true }],
    ['the mode is plan', { mode: 'plan' }],
    ['a message is queued', { queued: 1 }],
    ['a run of the session is active', { activeRun: true }],
    ['the session is a subagent session', { rootSession: false }],
    ['the run was a conversation an agent program ran', { conversation: true }],
  ])('skips when %s', (_case, change) => {
    expect(suggestionSkipOf({ ...SENDING, ...change })).toBeDefined();
  });

  it('sends exactly when every fact allows it, over the whole table', () => {
    for (const runStatus of RUN_STATUSES)
      for (const compaction of [true, false])
        for (const mode of PERMISSION_MODES)
          for (const queued of [0, 1])
            for (const activeRun of [true, false])
              for (const rootSession of [true, false])
                for (const conversation of [true, false]) {
                  const facts: SuggestionSkipFacts = { runStatus, compaction, mode, queued, activeRun, rootSession, conversation };
                  const sends = runStatus === 'COMPLETED' && !compaction && mode !== 'plan' && queued === 0 && !activeRun && rootSession && !conversation;
                  expect(suggestionSkipOf(facts) === undefined, JSON.stringify(facts)).toBe(sends);
                }
  });
});

const person = (text: string): SpokenTurn => ({ speaker: 'person', text });
const agent = (text: string): SpokenTurn => ({ speaker: 'agent', text });

const MARK = '\n…';
const EMOJI = '😀';

describe('suggestionTranscriptOf', () => {
  it('labels what the person typed and the reply text, newest last, joined by a blank line', () => {
    expect(suggestionTranscriptOf([person('fix the test'), agent('Fixed it.')])).toBe('User: fix the test\n\nAgent: Fixed it.');
  });

  it('trims each text and skips texts that are empty after trimming', () => {
    const turns = [person('  fix it \n'), person('   '), agent('\n Done. \n'), agent('  ')];
    expect(suggestionTranscriptOf(turns)).toBe('User: fix it\n\nAgent: Done.');
  });

  it.each<[string, SpokenTurn[]]>([
    ['no turns', []],
    ['only person messages', [person('fix the test')]],
    ['only whitespace replies', [person('fix the test'), agent('   \n')]],
  ])('gives no transcript for %s', (_case, turns) => {
    expect(suggestionTranscriptOf(turns)).toBeUndefined();
  });

  it('keeps a person message of exactly 1,500 bytes whole', () => {
    const text = 'a'.repeat(1500);
    expect(suggestionTranscriptOf([person(text), agent('ok')])).toBe(`User: ${text}\n\nAgent: ok`);
  });

  it('cuts a person message of 1,501 bytes without whitespace to 1,496 bytes and the marker', () => {
    expect(suggestionTranscriptOf([person('a'.repeat(1501)), agent('ok')])).toBe(`User: ${'a'.repeat(1496)}${MARK}\n\nAgent: ok`);
  });

  it('counts UTF-8 bytes, not characters: 500 three-byte characters stay whole, 600 are cut on a character boundary', () => {
    expect(suggestionTranscriptOf([person('あ'.repeat(500)), agent('ok')])).toBe(`User: ${'あ'.repeat(500)}\n\nAgent: ok`);
    expect(suggestionTranscriptOf([person('あ'.repeat(600)), agent('ok')])).toBe(`User: ${'あ'.repeat(498)}${MARK}\n\nAgent: ok`);
  });

  it('keeps 375 four-byte emoji, exactly 1,500 bytes, whole', () => {
    expect(suggestionTranscriptOf([person(EMOJI.repeat(375)), agent('ok')])).toBe(`User: ${EMOJI.repeat(375)}\n\nAgent: ok`);
  });

  it('cuts 376 four-byte emoji on a whole emoji: 374 emoji, 1,496 bytes, and the marker', () => {
    expect(suggestionTranscriptOf([person(EMOJI.repeat(376)), agent('ok')])).toBe(`User: ${EMOJI.repeat(374)}${MARK}\n\nAgent: ok`);
  });

  it('cuts a 1,501-byte text of one letter and emoji without splitting a surrogate pair: 1,493 bytes and the marker', () => {
    const text = `a${EMOJI.repeat(375)}`;
    expect(suggestionTranscriptOf([person(text), agent('ok')])).toBe(`User: a${EMOJI.repeat(373)}${MARK}\n\nAgent: ok`);
  });

  it('cuts at a newline after emoji that sits exactly at half of the kept prefix', () => {
    const text = `${EMOJI.repeat(187)}\n${'b'.repeat(800)}`;
    expect(suggestionTranscriptOf([person(text), agent('ok')])).toBe(`User: ${EMOJI.repeat(187)}${MARK}\n\nAgent: ok`);
  });

  it('does not cut at a newline after emoji that sits one byte before half of the kept prefix', () => {
    const text = `aaa${EMOJI.repeat(186)}\n${'b'.repeat(800)}`;
    expect(suggestionTranscriptOf([person(text), agent('ok')])).toBe(`User: aaa${EMOJI.repeat(186)}\n${'b'.repeat(748)}${MARK}\n\nAgent: ok`);
  });

  it('cuts at the last newline when it lies in the second half of the kept prefix', () => {
    const text = `${'a'.repeat(1000)}\n${'b'.repeat(600)}`;
    expect(suggestionTranscriptOf([person(text), agent('ok')])).toBe(`User: ${'a'.repeat(1000)}${MARK}\n\nAgent: ok`);
  });

  it('cuts at the last whitespace when the last newline lies in the first half', () => {
    const text = `${'a'.repeat(100)}\n${'b'.repeat(800)} ${'c'.repeat(700)}`;
    expect(suggestionTranscriptOf([person(text), agent('ok')])).toBe(`User: ${'a'.repeat(100)}\n${'b'.repeat(800)}${MARK}\n\nAgent: ok`);
  });

  it('trims the end of the cut text before the marker', () => {
    const text = `${'a'.repeat(800)}  \n${'b'.repeat(800)}`;
    expect(suggestionTranscriptOf([person(text), agent('ok')])).toBe(`User: ${'a'.repeat(800)}${MARK}\n\nAgent: ok`);
  });

  it('caps an older reply at 1,500 bytes but keeps a long newest reply whole', () => {
    const turns = [person('q1'), agent('x'.repeat(2000)), person('q2'), agent('y'.repeat(5000))];
    expect(suggestionTranscriptOf(turns)).toBe(`User: q1\n\nAgent: ${'x'.repeat(1496)}${MARK}\n\nUser: q2\n\nAgent: ${'y'.repeat(5000)}`);
  });

  it('caps the newest reply at what is left of the 24,000-byte budget and then keeps no older line', () => {
    expect(suggestionTranscriptOf([person('q'), agent('y'.repeat(30000))])).toBe(`Agent: ${'y'.repeat(23989)}${MARK}`);
  });

  it('gives the newest reply the budget left after the newer person messages', () => {
    expect(suggestionTranscriptOf([person('q'), agent('y'.repeat(30000)), person('next')])).toBe(`Agent: ${'y'.repeat(23979)}${MARK}\n\nUser: next`);
  });

  it('stops at the first older line that would pass the 24,000-byte budget, even when an older one is short', () => {
    const asked = 'a'.repeat(1500);
    const answered = 'b'.repeat(1500);
    const pairs = Array.from({ length: 10 }, () => [person(asked), agent(answered)]).flat();
    const turns = [person('first'), ...pairs, person('last q'), agent('done')];
    const kept = [`Agent: ${answered}`, ...Array.from({ length: 7 }, () => [`User: ${asked}`, `Agent: ${answered}`]).flat(), 'User: last q', 'Agent: done'];
    expect(suggestionTranscriptOf(turns)).toBe(kept.join('\n\n'));
  });

  it('never changes the turns it was given', () => {
    const turns = [person('fix the test'), agent('y'.repeat(30000))];
    const copy = structuredClone(turns);
    suggestionTranscriptOf(turns);
    expect(turns).toEqual(copy);
  });
});

const typed = (text: string, extra: Partial<Extract<RunEventPayload, { type: 'user.message' }>> = {}): RunEventPayload => ({ type: 'user.message', text, ...extra });
const responded = (output: unknown[]): RunEventPayload => ({ type: 'model.responded', step: 1, attempt: 1, response: { id: 'resp_1', output, usage: null } } as unknown as RunEventPayload);
const replyItem = (text: string): unknown => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] });
const reasoningItem = { type: 'reasoning', id: 'rs_1', summary: [{ type: 'summary_text', text: 'thinking about the test' }] };
const callItem = { type: 'function_call', call_id: 'call_1', name: 'Read', arguments: '{"file_path":"a.txt"}' };
const PEER = { sessionId: 's-1', name: 'alice', cwd: '/work/a', tainted: false, trusted: true };
const SHELL_OUTPUT = 'x'.repeat(3000);

describe('spokenTurnsOf', () => {
  it('keeps the typed text of each person message and the reply text of each response, in order', () => {
    const events = [typed('fix the test'), responded([reasoningItem, callItem]), { type: 'tool.completed', callId: 'call_1', output: 'alpha' } as unknown as RunEventPayload, responded([replyItem('Fixed it.')]), typed('commit it'), responded([replyItem('Committed.')])];
    expect(spokenTurnsOf(events)).toEqual([person('fix the test'), agent('Fixed it.'), person('commit it'), agent('Committed.')]);
  });

  it('joins the reply texts of one response with a newline', () => {
    expect(spokenTurnsOf([typed('q'), responded([replyItem('first'), callItem, replyItem('second')])])).toEqual([person('q'), agent('first\nsecond')]);
  });

  it('leaves out a message from another session', () => {
    expect(spokenTurnsOf([typed('fix it'), responded([replyItem('Fixed.')]), typed('ping from alice', { peerSender: PEER }), responded([replyItem('Answered alice.')])])).toEqual([
      person('fix it'),
      agent('Fixed.'),
      agent('Answered alice.'),
    ]);
  });

  it.each(['completion_feedback', 'stop_hook', 'hook_context', 'command_prompt'])('leaves out a message the runtime wrote as %s and keeps the unmarked ones around it', (synthetic) => {
    const marked = { type: 'user.message', text: 'written by the runtime', synthetic } as unknown as RunEventPayload;
    expect(spokenTurnsOf([typed('fix it'), responded([replyItem('Fixed.')]), marked, responded([replyItem('Fixed again.')]), typed('commit it')])).toEqual([
      person('fix it'),
      agent('Fixed.'),
      agent('Fixed again.'),
      person('commit it'),
    ]);
  });

  it('keeps only the typed text of a message that carried included shell output', () => {
    const events = [typed('why does it fail', { shell: [{ command: 'make test', exitCode: 1, output: SHELL_OUTPUT, include: true }] }), responded([replyItem('Because.')])];
    expect(spokenTurnsOf(events)).toEqual([person('why does it fail'), agent('Because.')]);
  });

  it('keeps only the typed text of a message that carried attachments', () => {
    const events = [
      typed('explain @src/app.tsx', { attachments: [{ type: 'attached_file', path: 'src/app.tsx', content: '     1\tfirst', truncated: false }] } as Partial<Extract<RunEventPayload, { type: 'user.message' }>>),
      responded([replyItem('Read.')]),
    ];
    expect(spokenTurnsOf(events)).toEqual([person('explain @src/app.tsx'), agent('Read.')]);
  });

  it('gives a transcript whose User line is the typed text even after 3 KB of included shell output', () => {
    const events = [typed('why does it fail', { shell: [{ command: 'make test', exitCode: 1, output: SHELL_OUTPUT, include: true }] }), responded([replyItem('Because.')])];
    expect(suggestionTranscriptOf(spokenTurnsOf(events))).toBe('User: why does it fail\n\nAgent: Because.');
  });
});

const ADMITTED: AdmittedStep = { kind: 'admitted', maxOutputTokens: 64, inputUpper: 900, reservedTokens: 964, reservedNano: 0, costLimited: false };
const COST_ADMITTED: AdmittedStep = { kind: 'admitted', maxOutputTokens: 2064, inputUpper: 900, reservedTokens: 2964, reservedNano: 7000, costLimited: true };

describe('suggestionBodyOf', () => {
  const TRANSCRIPT = 'User: fix the test\n\nAgent: Fixed it.';
  const NO_WIRE_FIELD: AdapterSampling = { renders: [] };
  const EVERY_FIELD: AdapterSampling = { renders: SAMPLING_FIELDS };
  const bodyOf = (capabilities: Pick<Capabilities, 'outputBoundField' | 'sampling' | 'reasoning'>, admitted: AdmittedStep = ADMITTED, sampling: AdapterSampling = NO_WIRE_FIELD): Record<string, unknown> =>
    suggestionBodyOf({ model: 'fake/system', runId: 'run_1', transcript: TRANSCRIPT, capabilities, sampling, admitted }) as unknown as Record<string, unknown>;

  it('builds the body of a background call of an ended run for an adapter with no sampling wire field: streamed, not stored, no tools, lowest effort, the admitted output bound, the run and purpose, the exact model', () => {
    expect(bodyOf({}, ADMITTED, NO_WIRE_FIELD)).toEqual({
      model: 'fake/system',
      instructions: SUGGESTION_INSTRUCTION,
      input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: `Transcript:\n\n${TRANSCRIPT}` }] }],
      tool_choice: 'none',
      reasoning: { effort: 'none' },
      max_output_tokens: 64,
      store: false,
      stream: true,
      metadata: { run_id: 'run_1', purpose: 'suggestion' },
      momonga: { exact_model: true },
    });
  });

  it('asks for a streamed reply, the only kind the gateway client reads', () => {
    expect(bodyOf({})).toHaveProperty('stream', true);
    expect(bodyOf({ outputBoundField: 'none' })).toHaveProperty('stream', true);
  });

  it('sends temperature 0.2 and no other sampling field when the adapter renders a temperature and the model declares no sampling', () => {
    const body = bodyOf({}, ADMITTED, EVERY_FIELD);
    expect(body['temperature']).toBe(0.2);
    for (const field of ['top_p', 'frequency_penalty', 'presence_penalty', 'tools', 'parallel_tool_calls', 'prompt_cache_key']) expect(body, field).not.toHaveProperty(field);
    const { temperature: _temperature, ...rest } = body;
    expect(rest).toEqual(bodyOf({}));
  });

  it('sends temperature 0.2 to a model that samples freely', () => {
    expect(bodyOf({ sampling: { accepts: 'free' } }, ADMITTED, EVERY_FIELD)['temperature']).toBe(0.2);
  });

  it('sends no temperature key when the adapter declares no wire field for it, though the model would take one', () => {
    expect(bodyOf({ sampling: { accepts: 'free' } }, ADMITTED, EVERY_FIELD)['temperature']).toBe(0.2);
    const body = bodyOf({ sampling: { accepts: 'free' } }, ADMITTED, NO_WIRE_FIELD);
    expect(body).not.toHaveProperty('temperature');
    for (const field of ['top_p', 'frequency_penalty', 'presence_penalty']) expect(body, field).not.toHaveProperty(field);
  });

  it('sends no temperature key when the capabilities.sampling of the model accepts none', () => {
    expect(bodyOf({}, ADMITTED, EVERY_FIELD)['temperature']).toBe(0.2);
    expect(bodyOf({ sampling: { accepts: 'none' } }, ADMITTED, EVERY_FIELD)).not.toHaveProperty('temperature');
  });

  it('sends no temperature key when the bound of the adapter excludes temperature', () => {
    expect(bodyOf({}, ADMITTED, { renders: SAMPLING_FIELDS, bound: { label: 'API version 2023-06-01', accepts: SAMPLING_FIELDS } })['temperature']).toBe(0.2);
    expect(bodyOf({}, ADMITTED, { renders: SAMPLING_FIELDS, bound: { label: 'API version 2026-10-21', accepts: ['top_p'] } })).not.toHaveProperty('temperature');
  });

  it('decides by thinking at the lowest effort: a model that samples only without thinking gets 0.2 when that effort turns thinking off and no temperature when it cannot', () => {
    const withoutThinking = { accepts: 'without_thinking', topP: { min: 0.9, max: 1 } } as const;
    expect(bodyOf({ sampling: withoutThinking, reasoning: { control: 'reasoning_effort', lowest: 'none' } }, ADMITTED, EVERY_FIELD)['temperature']).toBe(0.2);
    expect(bodyOf({ sampling: withoutThinking, reasoning: { control: 'none' } }, ADMITTED, EVERY_FIELD)['temperature']).toBe(0.2);
    expect(bodyOf({ sampling: withoutThinking, reasoning: { control: 'reasoning_effort', lowest: 'low' } }, ADMITTED, EVERY_FIELD)).not.toHaveProperty('temperature');
  });

  it('bounds the output by the admitted output tokens, not by a number of its own', () => {
    expect(bodyOf({}, COST_ADMITTED)['max_output_tokens']).toBe(2064);
  });

  it('carries the cost ceiling of a cost-limited admission beside the exact model', () => {
    expect(bodyOf({}, COST_ADMITTED)['momonga']).toEqual({ exact_model: true, max_cost_nano: 7000, max_input_tokens: 900 });
  });

  it('sends no output bound and nothing else different when the target accepts no output bound', () => {
    const { max_output_tokens: _dropped, ...rest } = bodyOf({});
    expect(bodyOf({ outputBoundField: 'none' })).toEqual(rest);
  });

  it.each(OUTPUT_BOUNDS.filter((bound) => bound !== 'none'))('sends the admitted output bound when the target output bound is %s', (bound) => {
    expect(bodyOf({ outputBoundField: bound })['max_output_tokens']).toBe(64);
  });
});

describe('suggestionOutputTokensOf', () => {
  it.each<[string, ReasoningCapability | undefined, number, number]>([
    ['a model without reasoning control', undefined, 4096, 64],
    ['a model whose reasoning control is none and declares no headroom', { control: 'none' }, 4096, 64],
    ['a model that cannot turn thinking off and needs 2,000 tokens of headroom', { control: 'none', headroomTokens: 2000 }, 4096, 2064],
    ['a model that needs more headroom than its output limit', { control: 'none', headroomTokens: 10_000 }, 4096, 4096],
    ['a model that accepts effort none', { control: 'reasoning_effort', lowest: 'none' }, 4096, 64],
    ['a model whose lowest effort is low', { control: 'reasoning_effort', lowest: 'low' }, 4096, 64],
    ['a thinking model that can switch thinking off', { control: 'thinking', form: 'budget', budgets: { low: 1024, high: 8192 }, off: 'disabled' }, 4096, 64],
    ['a budget thinking model that cannot switch thinking off', { control: 'thinking', form: 'budget', budgets: { low: 1024, high: 8192 } }, 4096, 1088],
    ['an adaptive thinking model that cannot switch thinking off', { control: 'thinking', form: 'adaptive', efforts: ['low', 'medium', 'high'] }, 4096, 64],
    ['a model whose output limit is below the visible reply', undefined, 32, 64],
  ])('gives the output tokens of a 64-token visible reply for %s', (_case, reasoning, maxOutputTokens, tokens) => {
    expect(suggestionOutputTokensOf({ maxOutputTokens, reasoning })).toBe(tokens);
  });

  it('is the shared rule for a visible size at the lowest effort', () => {
    const capabilities = { maxOutputTokens: 4096, reasoning: { control: 'none', headroomTokens: 777 } as ReasoningCapability };
    expect(suggestionOutputTokensOf(capabilities)).toBe(outputTokensFor(capabilities, LOWEST_REASONING_EFFORT, 64));
  });
});
