import { describe, expect, it } from 'vitest';
import { hostPaths } from '@momonga/foundation';
import { ASK_USER_QUESTION_TOOL_NAME, USER_QUESTION_SERVER, userQuestionOfSchema } from '@momonga/protocol';
import { createToolRegistry } from '@momonga/tools';
import type { DisplayContext } from '@momonga/tools';
import { createBuiltinTools } from '../../src/builtins/index.ts';
import { TEST_BUILTIN_TOOL_OFFER } from '@momonga/testkit';
import { call } from '../harness.ts';
import { makeBuiltins } from './fixtures.ts';

const SAMPLE = {
  questions: [
    {
      header: 'Approach',
      question: 'Which approach do you prefer?',
      options: [
        { label: 'Option A', description: 'Fast path' },
        { label: 'Option B', description: 'Safe path' },
      ],
    },
  ],
};

describe('AskUserQuestion tool', () => {
  it('is read_only, offers under all modes, and has valid conciseDescriptions', async () => {
    const tool = createBuiltinTools(TEST_BUILTIN_TOOL_OFFER).find((item) => item.name === ASK_USER_QUESTION_TOOL_NAME);
    expect(tool).toBeDefined();
    expect(tool?.sideEffect).toBe('read_only');

    const registry = createToolRegistry();
    for (const candidate of createBuiltinTools(TEST_BUILTIN_TOOL_OFFER)) registry.register(candidate);
    const toolSet = await registry.snapshot();
    for (const mode of ['manual', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'] as const) {
      expect(toolSet.forModel({ mode, rules: [] }).map((item) => item.name)).toContain(ASK_USER_QUESTION_TOOL_NAME);
    }
    expect(toolSet.forModel({ mode: 'manual', rules: [], conciseDescriptions: true }).map((item) => item.name)).toContain(ASK_USER_QUESTION_TOOL_NAME);
  });

  it('rejects duplicate option labels and invalid fields', async () => {
    const tools = await makeBuiltins();
    const outcome = await tools.run(ASK_USER_QUESTION_TOOL_NAME, {
      questions: [
        {
          header: 'Dup',
          question: 'Pick one',
          options: [{ label: 'Alpha' }, { label: ' alpha ' }],
        },
      ],
    });
    expect(outcome).toMatchObject({ kind: 'result', result: { status: 'failed' } });
    expect((outcome as { result: { output: string } }).result.output).toContain('duplicate');
  });

  it('returns immediate non-interactive refusal when interactive is false', async () => {
    const tools = await makeBuiltins();
    const outcome = await tools.run(ASK_USER_QUESTION_TOOL_NAME, SAMPLE, { interactive: false });
    expect(outcome).toMatchObject({
      kind: 'result',
      result: { status: 'failed' },
    });
    expect((outcome as { result: { output: string } }).result.output).toContain('non-interactive');
  });

  it('returns needs_input with USER_QUESTION_SERVER and formats resumed answers across single, multi, Other, and cancel', async () => {
    const tools = await makeBuiltins();
    const twoQuestions = {
      questions: [
        ...SAMPLE.questions,
        {
          header: 'Extras',
          question: 'Select extras',
          options: [{ label: 'Tests' }, { label: 'Docs' }],
          multiSelect: true,
        },
      ],
    };

    const first = await tools.run(ASK_USER_QUESTION_TOOL_NAME, twoQuestions, {}, undefined, 'c1');
    expect(first).toMatchObject({ kind: 'needs_input', server: USER_QUESTION_SERVER });
    const reqs = (first as Extract<NonNullable<typeof first>, { kind: 'needs_input' }>).requests;
    expect(reqs).toHaveLength(2);
    const req0 = reqs[0]!;
    const req1 = reqs[1]!;
    if (req0.mode !== 'form' || req1.mode !== 'form') throw new Error('expected form requests');
    expect(userQuestionOfSchema(req0.requestedSchema)?.multiSelect).toBe(false);
    expect(userQuestionOfSchema(req1.requestedSchema)?.multiSelect).toBe(true);

    const [resumed] = await tools.executor.runBatch(
      await tools.input(
        tools.toolSet,
        [
          {
            ...call('c1', ASK_USER_QUESTION_TOOL_NAME, twoQuestions),
            inputResponses: {
              q0: { action: 'accept', content: { answer: 'Custom approach' } },
              q1: { action: 'accept', content: { answer: ['Tests', 'Docs'] } },
            },
          },
        ],
        { sandboxPolicy: tools.sandboxPolicy, tmpDir: tools.tmpDir },
      ),
    );
    expect(resumed).toMatchObject({ kind: 'result', result: { status: 'completed' } });
    const out = (resumed as { result: { output: string } }).result.output;
    expect(out).toContain('Approach: "Which approach do you prefer?" -> Custom approach');
    expect(out).toContain('Extras: "Select extras" -> Tests, Docs');

    const cancelledFirst = await tools.run(ASK_USER_QUESTION_TOOL_NAME, SAMPLE, {}, undefined, 'c2');
    expect(cancelledFirst).toMatchObject({ kind: 'needs_input', server: USER_QUESTION_SERVER });
    const [cancelled] = await tools.executor.runBatch(
      await tools.input(
        tools.toolSet,
        [
          {
            ...call('c2', ASK_USER_QUESTION_TOOL_NAME, SAMPLE),
            inputResponses: { q0: { action: 'cancel' } },
          },
        ],
        { sandboxPolicy: tools.sandboxPolicy, tmpDir: tools.tmpDir },
      ),
    );
    expect(cancelled).toMatchObject({ kind: 'result', result: { status: 'completed' } });
    expect((cancelled as { result: { output: string } }).result.output).toContain('cancelled');
  });

  it('produces clean titles safely', async () => {
    const tools = await makeBuiltins();
    const tool = createBuiltinTools(TEST_BUILTIN_TOOL_OFFER).find((item) => item.name === ASK_USER_QUESTION_TOOL_NAME)!;
    const display: DisplayContext = { cwd: tools.layout.project, workingDirectory: tools.layout.project, paths: hostPaths(new AbortController().signal) };
    expect(await tool.title(SAMPLE, display)).toBe('Question: Approach');
    expect(await tool.title({ questions: [SAMPLE.questions[0], SAMPLE.questions[0]] }, display)).toBe('Questions (2)');
    expect(await tool.title({}, display)).toBe('Question');
  });
});
