import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SAMPLING_FIELDS, SUGGESTION_INSTRUCTION } from '@momonga/protocol';
import type { Capabilities, InputItem, ReasoningCapability } from '@momonga/protocol';
import { createAgentsPort, createChildRuns } from '@momonga/runtime';
import { createNodeSkillFileSystem } from '@momonga/skills';
import { usageOf } from '@momonga/testkit';
import { GatewayRequestError } from '../../src/gateway-client.ts';
import { suggestionOutputTokensOf } from '../../src/suggestion/request.ts';

const noTerminal = (): Promise<never> => Promise.reject(new Error('no terminal is opened in this test'));
import { EXACT_MODEL } from '../../src/worker/exact-model.ts';
import { PRIMARY_TARGET, createFakeGateway, fakeViewsOf } from '../worker/fake-gateway.ts';
import type { FakeGateway, ScriptStep } from '../worker/fake-gateway.ts';
import { capabilitiesFor } from '../worker/harness.ts';
import { callsStep, failedStep, gated, textStep } from '../worker/scripts.ts';
import { MODEL_ID, PERSON_CAPABILITY_TEST_HEADER, attachWorkerKit, personCapabilityFileOf, pollFor, startService } from './helpers.ts';
import type { JsonResponse, ServiceEnv, WorkerKit } from './helpers.ts';

const BOUND_MS = 5000;
const CACHED_USAGE = { ...usageOf(400, 10), input_tokens_details: { cached_tokens: 300 } };

type World = { env: ServiceEnv; kit: WorkerKit; gateway: FakeGateway };

const worldOf = async (): Promise<World> => {
  const gateway = createFakeGateway(capabilitiesFor(100_000));
  const env = await startService({ gateway });
  const kit = attachWorkerKit(env, gateway);
  return { env, kit, gateway };
};

const endedRun = async (world: World, sessionBody: Record<string, unknown> = {}, step: ScriptStep = textStep('Fixed the test.', { usage: CACHED_USAGE })) => {
  const session = await world.env.createSession(sessionBody);
  world.gateway.script.push(step);
  const run = await world.env.createRun(session.id, { input: 'fix the failing test' });
  await world.kit.runOnce(world.kit.worker());
  return { session, run: await world.env.getRun(run.id) };
};

const ask = (world: World, sessionId: string, runId: string): Promise<JsonResponse> => world.env.http('POST', `/v1/sessions/${sessionId}/suggestion`, { body: { runId } });

const suggestionStreams = (gateway: FakeGateway) => gateway.streams.filter((stream) => stream.role === 'suggestion');

const chargesOf = (world: World, runId: string, purpose: string) => world.env.ofType(runId, 'usage.charged').filter((event) => event.purpose === purpose);

const untilSent = (held: { gate: { reached: { promise: Promise<void> } } }, pending: Promise<unknown>): Promise<void> =>
  Promise.race([
    held.gate.reached.promise,
    pending.then((answer) => {
      throw new Error(`the suggestion request was answered before any call reached the gateway: ${JSON.stringify(answer instanceof Error ? answer.message : (answer as { status?: number })?.status ?? answer)}`);
    }),
  ]);

const handlersEnded = (world: World): Promise<void> => world.env.service.suggestions.ended();

const sentBodyOf = (world: World): Record<string, unknown> => {
  const [sent] = suggestionStreams(world.gateway);
  if (sent === undefined) throw new Error('no suggestion call reached the gateway');
  return sent.body as unknown as Record<string, unknown>;
};

const transcriptTextOf = (body: Record<string, unknown>): string => {
  const input = body['input'] as { type?: string; role?: string; content?: unknown }[];
  expect(input).toHaveLength(1);
  const [only] = input;
  expect(only).toMatchObject({ type: 'message', role: 'user' });
  const content = only?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content) && content.length === 1 && content[0]?.type === 'input_text') return String(content[0].text);
  throw new Error(`the suggestion input is not one text message: ${JSON.stringify(input)}`);
};

const expectTranscriptShape = (body: Record<string, unknown>, transcript: string): void => {
  expect(body['model']).toBe(MODEL_ID);
  expect(body['instructions']).toBe(SUGGESTION_INSTRUCTION);
  expect(transcriptTextOf(body)).toBe(`Transcript:\n\n${transcript}`);
  expect(body['tool_choice']).toBe('none');
  expect(body['reasoning']).toEqual({ effort: 'none' });
  expect(body['store']).toBe(false);
  expect(body['stream']).toBe(true);
  expect((body['metadata'] as { purpose?: unknown } | undefined)?.purpose).toBe('suggestion');
  expect(body['momonga']).toMatchObject({ exact_model: true });
  for (const field of ['temperature', 'top_p', 'tools', 'parallel_tool_calls', 'prompt_cache_key']) expect(body, field).not.toHaveProperty(field);
  expect((body['momonga'] as { cache?: unknown } | undefined)?.cache).toBeUndefined();
};

const suggestionInputOf = (transcript: string): InputItem[] => [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: `Transcript:\n\n${transcript}` }] }];

const instructionCount = (items: readonly unknown[]): number => items.filter((item) => JSON.stringify(item).includes('The text below is an exchange between a person and their coding agent. The agent spoke last.')).length;

describe('POST /v1/sessions/:id/suggestion', () => {
  it('answers the first line of a two-line model reply, sent once without an idempotency key, with role suggestion, from a transcript of the person message and the reply with no tools', async () => {
    const world = await worldOf();
    const { session, run } = await endedRun(world);
    expect(run.status).toBe('COMPLETED');
    world.gateway.script.push(textStep('run the tests\nthen commit', { usage: CACHED_USAGE }));

    const response = await ask(world, session.id, run.id);

    expect(response.status).toBe(200);
    expect(response.json).toEqual({ suggestion: 'run the tests' });
    const sent = suggestionStreams(world.gateway);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.idempotencyKey).toBeUndefined();
    const body = sentBodyOf(world);
    expectTranscriptShape(body, 'User: fix the failing test\n\nAgent: Fixed the test.');
    expect(body['metadata']).toEqual({ run_id: run.id, purpose: 'suggestion' });
    expect(body['momonga']).toEqual({ exact_model: true });
    expect(body['max_output_tokens']).toBe(64);
  });

  it('leaves the tool call and its output out of the transcript of a run with a tool call', async () => {
    const world = await worldOf();
    fs.writeFileSync(path.join(world.env.layout.projectReal, 'a.txt'), 'alpha\n');
    const session = await world.env.createSession();
    world.gateway.script.push(callsStep([{ callId: 'call_r', name: 'Read', args: { file_path: path.join(world.env.layout.projectReal, 'a.txt') } }], CACHED_USAGE));
    world.gateway.script.push(textStep('Read it.', { usage: CACHED_USAGE }));
    const created = await world.env.createRun(session.id, { input: 'read a.txt' });
    await world.kit.runOnce(world.kit.worker());
    expect((await world.env.getRun(created.id)).status).toBe('COMPLETED');
    expect(world.env.ofType(created.id, 'model.requested')).toHaveLength(2);
    world.gateway.script.push(textStep('run the tests', { usage: CACHED_USAGE }));

    expect((await ask(world, session.id, created.id)).json).toEqual({ suggestion: 'run the tests' });

    const body = sentBodyOf(world);
    expectTranscriptShape(body, 'User: read a.txt\n\nAgent: Read it.');
    expect(JSON.stringify(body)).not.toContain('alpha');
  });

  it('carries the earlier turns of the session in the transcript', async () => {
    const world = await worldOf();
    const { session } = await endedRun(world);
    world.gateway.script.push(textStep('Ran them.', { usage: CACHED_USAGE }));
    const second = await world.env.createRun(session.id, { input: 'run the tests' });
    await world.kit.runOnce(world.kit.worker());
    expect((await world.env.getRun(second.id)).status).toBe('COMPLETED');
    world.gateway.script.push(textStep('commit it', { usage: CACHED_USAGE }));

    expect((await ask(world, session.id, second.id)).json).toEqual({ suggestion: 'commit it' });

    expectTranscriptShape(sentBodyOf(world), 'User: fix the failing test\n\nAgent: Fixed the test.\n\nUser: run the tests\n\nAgent: Ran them.');
  });

  it('leaves a message from another session out of the transcript and keeps the reply to it', async () => {
    const world = await worldOf();
    const { session } = await endedRun(world);
    await world.env.store.inbox.add(session.id, {
      delivery: 'steer',
      text: 'ping from alice',
      peerSender: { sessionId: 's-1', name: 'alice', cwd: '/work/a', tainted: false, trusted: true },
      run: { timeoutMs: 60_000, limits: {}, pins: {} },
    });
    world.gateway.script.push(textStep('Answered alice.', { usage: CACHED_USAGE }));
    await world.kit.runOnce(world.kit.worker());
    world.gateway.script.push(textStep('Ran them.', { usage: CACHED_USAGE }));
    const last = await world.env.createRun(session.id, { input: 'run the tests' });
    await world.kit.runOnce(world.kit.worker());
    expect((await world.env.getRun(last.id)).status).toBe('COMPLETED');
    world.gateway.script.push(textStep('commit it', { usage: CACHED_USAGE }));

    expect((await ask(world, session.id, last.id)).json).toEqual({ suggestion: 'commit it' });

    const body = sentBodyOf(world);
    expectTranscriptShape(body, 'User: fix the failing test\n\nAgent: Fixed the test.\n\nAgent: Answered alice.\n\nUser: run the tests\n\nAgent: Ran them.');
    expect(JSON.stringify(body)).not.toContain('ping from alice');
  });

  it('puts only the typed text on the User line when included ! output of 3 KB came before it', async () => {
    const gateway = createFakeGateway(capabilitiesFor(100_000));
    const output = 'x'.repeat(3000);
    const env = await startService({
      gateway,
      userInput: {
        terminal: noTerminal,
        attach: () => Promise.reject(new Error('no file is attached in this test')),
        shell: async () => ({ kind: 'ran', exitCode: 1, output }),
      },
    });
    const world: World = { env, kit: attachWorkerKit(env, gateway), gateway };
    const session = await env.createSession();
    expect((await env.http('POST', `/v1/sessions/${session.id}/user-shell`, { body: { command: 'make test', include: true } })).status).toBe(200);
    gateway.script.push(textStep('Because.', { usage: CACHED_USAGE }));
    const run = await env.createRun(session.id, { input: 'why does it fail' });
    await world.kit.runOnce(world.kit.worker());
    expect((await env.getRun(run.id)).status).toBe('COMPLETED');
    expect(env.ofType(run.id, 'user.message')[0]?.shell).toHaveLength(1);
    gateway.script.push(textStep('fix it', { usage: CACHED_USAGE }));

    expect((await ask(world, session.id, run.id)).json).toEqual({ suggestion: 'fix it' });

    const body = sentBodyOf(world);
    expectTranscriptShape(body, 'User: why does it fail\n\nAgent: Because.');
    expect(JSON.stringify(body)).not.toContain('xxxx');
  });

  it('puts only the typed text on the User line of a message with attached files', async () => {
    const gateway = createFakeGateway(capabilitiesFor(100_000));
    const env = await startService({
      gateway,
      userInput: {
        terminal: noTerminal,
        shell: () => Promise.reject(new Error('no command runs in this test')),
        attach: async () => ({ attachments: [{ type: 'attached_file', path: 'src/app.tsx', content: '     1\tfirst line of the app', truncated: false }], images: [] }),
      },
    });
    const world: World = { env, kit: attachWorkerKit(env, gateway), gateway };
    const session = await env.createSession();
    gateway.script.push(textStep('Read.', { usage: CACHED_USAGE }));
    const run = await env.createRun(session.id, { input: 'explain @src/app.tsx', attachMentions: true });
    await world.kit.runOnce(world.kit.worker());
    expect((await env.getRun(run.id)).status).toBe('COMPLETED');
    expect(env.ofType(run.id, 'user.message')[0]?.attachments).toHaveLength(1);
    gateway.script.push(textStep('refactor it', { usage: CACHED_USAGE }));

    expect((await ask(world, session.id, run.id)).json).toEqual({ suggestion: 'refactor it' });

    const body = sentBodyOf(world);
    expectTranscriptShape(body, 'User: explain @src/app.tsx\n\nAgent: Read.');
    expect(JSON.stringify(body)).not.toContain('first line of the app');
  });

  it.each<[string, ReasoningCapability, number]>([
    ['accepts effort none', { control: 'reasoning_effort', lowest: 'none' }, 64],
    ['accepts low as its lowest effort', { control: 'reasoning_effort', lowest: 'low' }, 64],
    ['cannot turn thinking off and needs 2,000 tokens of headroom', { control: 'none', headroomTokens: 2000 }, 2064],
    ['thinks with budgets and cannot turn thinking off', { control: 'thinking', form: 'budget', budgets: { low: 1024, high: 8192 } }, 1088],
  ])('sends the lowest effort and admits the headroom output tokens for a model that %s', async (_case, reasoning, cap) => {
    const gateway = createFakeGateway(capabilitiesFor(100_000, { reasoning }));
    const env = await startService({ gateway });
    const world: World = { env, kit: attachWorkerKit(env, gateway), gateway };
    const { session, run } = await endedRun(world);
    world.gateway.script.push(textStep('run the tests', { usage: CACHED_USAGE }));

    expect((await ask(world, session.id, run.id)).json).toEqual({ suggestion: 'run the tests' });

    const body = sentBodyOf(world);
    expectTranscriptShape(body, 'User: fix the failing test\n\nAgent: Fixed the test.');
    expect(body['reasoning']).toEqual({ effort: 'none' });
    expect(body['max_output_tokens']).toBe(cap);
  });

  it('sends temperature 0.2 to a member whose adapter renders it and whose model samples freely, and no temperature to one whose model takes no sampling', async () => {
    const sentFor = async (sampling: NonNullable<Capabilities['sampling']>): Promise<Record<string, unknown>> => {
      const gateway = createFakeGateway(capabilitiesFor(100_000, { sampling }));
      gateway.memberFacts[PRIMARY_TARGET] = { adapter: 'ollama', upstream: MODEL_ID, answers: 'model', billing: 'local', sampling: { renders: SAMPLING_FIELDS } };
      const env = await startService({ gateway });
      const world: World = { env, kit: attachWorkerKit(env, gateway), gateway };
      const { session, run } = await endedRun(world);
      world.gateway.script.push(textStep('run the tests', { usage: CACHED_USAGE }));
      const response = await ask(world, session.id, run.id);
      expect(response.status).toBe(200);
      expect(response.json).toEqual({ suggestion: 'run the tests' });
      return sentBodyOf(world);
    };

    expect((await sentFor({ accepts: 'free' }))['temperature']).toBe(0.2);
    expect(await sentFor({ accepts: 'none' })).not.toHaveProperty('temperature');
  });

  it('admits the headroom output tokens of a target that cannot turn thinking off, so a budget that pays 64 tokens but not the headroom answers null', async () => {
    const capabilities = capabilitiesFor(100_000, { reasoning: { control: 'none', headroomTokens: 2000 } });
    const gateway = createFakeGateway(capabilities);
    const env = await startService({ gateway });
    const world: World = { env, kit: attachWorkerKit(env, gateway), gateway };
    expect(suggestionOutputTokensOf(capabilities)).toBe(2064);
    const counted = await world.gateway.countTokens({ model: MODEL_ID, input: suggestionInputOf('User: fix the failing test\n\nAgent: Fixed.'), instructions: SUGGESTION_INSTRUCTION, momonga: { ...EXACT_MODEL } }, { signal: new AbortController().signal });
    const replyOutput = 10;
    const runInput = 100_000 - replyOutput - (counted.input_tokens + counted.error_bound + 1000);
    world.gateway.script.push(textStep('Fixed.', { usage: { ...usageOf(runInput, replyOutput), input_tokens_details: { cached_tokens: runInput - 500 } } }));
    world.gateway.script.push(textStep('must not be asked for', { usage: CACHED_USAGE }));
    const session = await world.env.createSession();
    const created = await world.env.createRun(session.id, { input: 'fix the failing test', limits: { maxTotalTokens: 100_000 } });
    await world.kit.runOnce(world.kit.worker());
    expect((await world.env.getRun(created.id)).status).toBe('COMPLETED');

    expect((await ask(world, session.id, created.id)).json).toEqual({ suggestion: null });
    expect(suggestionStreams(world.gateway)).toEqual([]);
    expect(chargesOf(world, created.id, 'suggestion')).toEqual([]);
  });

  it('answers null and neither counts nor sends anything when the run left no reply text', async () => {
    const world = await worldOf();
    const { session, run } = await endedRun(world, {}, textStep('   ', { usage: CACHED_USAGE }));
    expect(run.status).toBe('COMPLETED');
    const counted = world.gateway.countCalls.length;
    world.gateway.script.push(textStep('must not be asked for', { usage: CACHED_USAGE }));

    const response = await ask(world, session.id, run.id);

    expect(response.status).toBe(200);
    expect(response.json).toEqual({ suggestion: null });
    expect(suggestionStreams(world.gateway)).toEqual([]);
    expect(world.gateway.countCalls).toHaveLength(counted);
    expect(world.gateway.script).toHaveLength(1);
    expect(world.env.errors).toEqual([]);
  });

  it('answers null and sends nothing for a child session', async () => {
    const world = await worldOf();
    const agents = createAgentsPort({
      home: world.env.layout.home,
      fileSystem: createNodeSkillFileSystem(),
      settings: { trusted: async () => true, approvedProjectAgents: async () => ({ has: () => true }) },
      runs: createChildRuns({ store: world.env.store, listing: async () => ({ models: [], views: fakeViewsOf([MODEL_ID]) }) }),
    });
    const session = await world.env.createSession();
    world.gateway.script.push(callsStep([{ callId: 'call_a', name: 'Agent', args: { description: 'gp', prompt: 'Do gp', subagent_type: 'general-purpose' } }], CACHED_USAGE));
    const parent = await world.env.createRun(session.id, { input: 'delegate' });
    await world.kit.runOnce(world.kit.worker('worker-parent', { agents }));
    const [child] = world.env.store.listChildRuns(parent.id);
    if (child === undefined) throw new Error('the parent run spawned no child run');
    world.gateway.script.push(textStep('Child done.', { usage: CACHED_USAGE }));
    await world.kit.runOnce(world.kit.worker('worker-child', { agents }));
    expect((await world.env.getRun(child.id)).status).toBe('COMPLETED');
    expect(world.env.ofType(child.id, 'model.requested')).toHaveLength(1);
    expect(world.env.ofType(child.id, 'model.responded')).toHaveLength(1);
    const before = world.gateway.streams.length;

    const response = await ask(world, child.sessionId, child.id);

    expect(response.status).toBe(200);
    expect(response.json).toEqual({ suggestion: null });
    expect(world.gateway.streams).toHaveLength(before);
  });

  it('answers null without reporting an error when the gateway refuses the call', async () => {
    const world = await worldOf();
    const { session, run } = await endedRun(world);
    world.gateway.script.push({ events: [], error: new GatewayRequestError({ status: 503, type: 'server_error', code: 'upstream_unavailable', message: 'the upstream is unavailable' }) });

    const response = await ask(world, session.id, run.id);

    expect(response.status).toBe(200);
    expect(response.json).toEqual({ suggestion: null });
    expect(suggestionStreams(world.gateway)).toHaveLength(1);
    expect(world.env.errors).toEqual([]);
    expect(world.env.service.suggestions.inFlight()).toBe(0);
  });

  it('sends the suggestion body as a streamed request', async () => {
    const world = await worldOf();
    const { session, run } = await endedRun(world);
    world.gateway.script.push(textStep('run the tests', { usage: CACHED_USAGE }));

    expect((await ask(world, session.id, run.id)).json).toEqual({ suggestion: 'run the tests' });

    expect(sentBodyOf(world)['stream']).toBe(true);
  });

  it.each([
    ['gateway_unavailable', 'the gateway socket is unavailable'],
    ['stream_interrupted', 'the gateway stream was interrupted'],
    ['deadline_exceeded', 'the gateway call timed out'],
  ])('answers null without reporting an error when the gateway call fails with the transport code %s', async (code, message) => {
    const world = await worldOf();
    const { session, run } = await endedRun(world);
    world.gateway.script.push({ events: [], error: new GatewayRequestError({ status: 0, type: 'transport', code, message }) });

    const response = await ask(world, session.id, run.id);

    expect(response.status).toBe(200);
    expect(response.json).toEqual({ suggestion: null });
    expect(world.env.errors).toEqual([]);
    expect(world.env.service.suggestions.inFlight()).toBe(0);
  });

  it.each([
    ['unexpected_content_type', 'expected text/event-stream but received "application/json"'],
    ['invalid_response', 'the gateway sent a malformed reply: a stream event has no string type'],
  ])('answers 500 and reports the error once when the gateway reply cannot be read (%s)', async (code, message) => {
    const world = await worldOf();
    const { session, run } = await endedRun(world);
    const unreadable = new GatewayRequestError({ status: 0, type: 'transport', code, message });
    world.gateway.script.push({ events: [], error: unreadable });

    const response = await ask(world, session.id, run.id);

    expect(response.status).toBe(500);
    expect(world.env.errors).toEqual([unreadable]);
    expect(suggestionStreams(world.gateway)).toHaveLength(1);
    expect(world.env.service.suggestions.inFlight()).toBe(0);
  });

  it('charges the ended run once with the purpose suggestion and appends nothing to the session history', async () => {
    const world = await worldOf();
    const { session, run } = await endedRun(world);
    const eventsBefore = world.env.runEvents(run.id).map((event) => event.type);
    world.gateway.script.push(textStep('run the tests', { usage: CACHED_USAGE }));

    expect((await ask(world, session.id, run.id)).json).toEqual({ suggestion: 'run the tests' });

    expect(chargesOf(world, run.id, 'suggestion')).toHaveLength(1);
    expect(world.env.runEvents(run.id).map((event) => event.type)).toEqual([...eventsBefore, 'usage.charged']);
    world.gateway.script.push(textStep('Ran them.', { usage: CACHED_USAGE }));
    await world.env.createRun(session.id, { input: 'run the tests' });
    await world.kit.runOnce(world.kit.worker());
    const next = world.gateway.streams.at(-1);
    expect(next?.role).not.toBe('suggestion');
    expect(instructionCount(next?.body.input as unknown[])).toBe(0);
  });

  it.each<[string, Record<string, unknown>, () => ScriptStep]>([
    ['the run failed', {}, () => failedStep('server_error')],
    ['the session is in plan mode', { permissionMode: 'plan' }, () => textStep('Planned.', { usage: CACHED_USAGE })],
  ])('answers null and sends nothing when %s', async (_case, sessionBody, step) => {
    const world = await worldOf();
    const { session, run } = await endedRun(world, sessionBody, step());
    const before = world.gateway.streams.length;

    const response = await ask(world, session.id, run.id);

    expect(response.status).toBe(200);
    expect(response.json).toEqual({ suggestion: null });
    expect(world.gateway.streams).toHaveLength(before);
  });

  it('answers null and sends nothing after a compaction run', async () => {
    const world = await worldOf();
    const session = await world.env.createSession();
    const compact = await world.env.http('POST', `/v1/sessions/${session.id}/compact`, { body: {} });
    expect(compact.status).toBe(202);
    await world.kit.runOnce(world.kit.worker());

    expect((await ask(world, session.id, compact.json.run.id)).json).toEqual({ suggestion: null });
    expect(suggestionStreams(world.gateway)).toEqual([]);
  });

  it('answers null and sends nothing while a message is queued for the session', async () => {
    const world = await worldOf();
    const { session, run } = await endedRun(world);
    const queued = await world.env.http('POST', `/v1/sessions/${session.id}/inbox`, { body: { delivery: 'queue', text: 'and commit it' } });
    expect(queued.status).toBe(201);

    expect((await ask(world, session.id, run.id)).json).toEqual({ suggestion: null });
    expect(suggestionStreams(world.gateway)).toEqual([]);
  });

  it('answers null and sends nothing while another run of the session is active', async () => {
    const world = await worldOf();
    const { session, run } = await endedRun(world);
    const held = gated(textStep('Working.', { usage: CACHED_USAGE }));
    world.gateway.script.push(held);
    await world.env.createRun(session.id, { input: 'and commit it' });
    const running = world.kit.runOnce(world.kit.worker('worker-2'));
    await held.gate.reached.promise;

    expect((await ask(world, session.id, run.id)).json).toEqual({ suggestion: null });
    expect(suggestionStreams(world.gateway)).toEqual([]);
    held.gate.release.resolve();
    await running;
  });

  it.each<[string, Record<string, unknown>]>([
    ['metered, the last response reporting no cache read', { billing: 'metered', usage: usageOf(400, 10) }],
    ['metered, the last response reporting a cache read of zero', { billing: 'metered', usage: { ...usageOf(400, 10), input_tokens_details: { cached_tokens: 0 } } }],
    ['plan, the last response reporting no cache read', { billing: 'plan', usage: usageOf(400, 10) }],
    ['plan, the last response reporting a cache read of zero', { billing: 'plan', usage: { ...usageOf(400, 10), input_tokens_details: { cached_tokens: 0 } } }],
  ])('calls the model and answers the suggestion on a %s', async (_case, { billing, usage }) => {
    const world = await worldOf();
    world.gateway.memberFacts[PRIMARY_TARGET] = { adapter: 'chat-completions', upstream: MODEL_ID, answers: 'model', billing: billing as string };
    const { session, run } = await endedRun(world, {}, textStep('Fixed.', { usage: usage as ReturnType<typeof usageOf> }));
    world.gateway.script.push(textStep('run the tests', { usage: usageOf(400, 4) }));

    expect((await ask(world, session.id, run.id)).json).toEqual({ suggestion: 'run the tests' });
    expect(suggestionStreams(world.gateway)).toHaveLength(1);
  });

  it('sends on a local server even when the last response reported no cache read', async () => {
    const world = await worldOf();
    world.gateway.memberFacts[PRIMARY_TARGET] = { adapter: 'chat-completions', upstream: MODEL_ID, answers: 'model', billing: 'local' };
    const { session, run } = await endedRun(world, {}, textStep('Fixed.', { usage: usageOf(400, 10) }));
    world.gateway.script.push(textStep('run the tests', { usage: usageOf(400, 4) }));

    expect((await ask(world, session.id, run.id)).json).toEqual({ suggestion: 'run the tests' });
    expect(suggestionStreams(world.gateway)).toHaveLength(1);
  });

  it('answers null without a second request and without a notice when the model replies with a tool call', async () => {
    const world = await worldOf();
    const { session, run } = await endedRun(world);
    world.gateway.script.push(callsStep([{ callId: 'call_s', name: 'Read', args: { file_path: 'a.txt' } }], CACHED_USAGE));
    world.gateway.script.push(textStep('must not be asked for', { usage: CACHED_USAGE }));

    expect((await ask(world, session.id, run.id)).json).toEqual({ suggestion: null });
    expect(suggestionStreams(world.gateway)).toHaveLength(1);
    expect(world.gateway.script).toHaveLength(1);
  });

  it('answers null and records no notice when the budget of the ended run cannot pay', async () => {
    const world = await worldOf();
    const counted = await world.gateway.countTokens({ model: MODEL_ID, input: suggestionInputOf('User: fix the failing test\n\nAgent: Fixed.'), instructions: SUGGESTION_INSTRUCTION, momonga: { ...EXACT_MODEL } }, { signal: new AbortController().signal });
    const suggestionNeeds = counted.input_tokens + counted.error_bound + 64;
    const replyOutput = 10;
    const runInput = 100_000 - replyOutput - suggestionNeeds + 1;
    world.gateway.script.push(textStep('Fixed.', { usage: { ...usageOf(runInput, replyOutput), input_tokens_details: { cached_tokens: runInput - 500 } } }));
    const session = await world.env.createSession();
    const created = await world.env.createRun(session.id, { input: 'fix the failing test', limits: { maxTotalTokens: 100_000 } });
    await world.kit.runOnce(world.kit.worker());
    expect((await world.env.getRun(created.id)).status).toBe('COMPLETED');
    const noticesBefore = world.env.ofType(created.id, 'notice').length;

    expect((await ask(world, session.id, created.id)).json).toEqual({ suggestion: null });
    expect(suggestionStreams(world.gateway)).toEqual([]);
    expect(world.env.ofType(created.id, 'notice')).toHaveLength(noticesBefore);
    expect(chargesOf(world, created.id, 'suggestion')).toEqual([]);
  });

  it('answers the suggestion with no output bound in the sent body when the target accepts no output bound', async () => {
    const gateway = createFakeGateway(capabilitiesFor(100_000, { outputBoundField: 'none' }));
    const env = await startService({ gateway });
    const world: World = { env, kit: attachWorkerKit(env, gateway), gateway };
    const { session, run } = await endedRun(world);
    expect(run.status).toBe('COMPLETED');
    world.gateway.script.push(textStep('run the tests', { usage: CACHED_USAGE }));

    const response = await ask(world, session.id, run.id);

    expect(response.status).toBe(200);
    expect(response.json).toEqual({ suggestion: 'run the tests' });
    const body = sentBodyOf(world);
    expectTranscriptShape(body, 'User: fix the failing test\n\nAgent: Fixed the test.');
    expect(body).not.toHaveProperty('max_output_tokens');
  });

  it('still sizes the admission with the suggestion output tokens when the target accepts no output bound, so a budget that cannot pay answers null', async () => {
    const gateway = createFakeGateway(capabilitiesFor(100_000, { outputBoundField: 'none' }));
    const env = await startService({ gateway });
    const world: World = { env, kit: attachWorkerKit(env, gateway), gateway };
    const counted = await world.gateway.countTokens({ model: MODEL_ID, input: suggestionInputOf('User: fix the failing test\n\nAgent: Fixed.'), instructions: SUGGESTION_INSTRUCTION, momonga: { ...EXACT_MODEL } }, { signal: new AbortController().signal });
    const suggestionNeeds = counted.input_tokens + counted.error_bound + 64;
    const replyOutput = 10;
    const runInput = 100_000 - replyOutput - suggestionNeeds + 1;
    world.gateway.script.push(textStep('Fixed.', { usage: { ...usageOf(runInput, replyOutput), input_tokens_details: { cached_tokens: runInput - 500 } } }));
    world.gateway.script.push(textStep('must not be asked for', { usage: CACHED_USAGE }));
    const session = await world.env.createSession();
    const created = await world.env.createRun(session.id, { input: 'fix the failing test', limits: { maxTotalTokens: 100_000 } });
    await world.kit.runOnce(world.kit.worker());
    expect((await world.env.getRun(created.id)).status).toBe('COMPLETED');

    expect((await ask(world, session.id, created.id)).json).toEqual({ suggestion: null });
    expect(suggestionStreams(world.gateway)).toEqual([]);
    expect(chargesOf(world, created.id, 'suggestion')).toEqual([]);
  });

  it('serves one request per session: a second request while the first runs gets nothing and sends nothing', async () => {
    const world = await worldOf();
    const { session, run } = await endedRun(world);
    const held = gated(textStep('run the tests', { usage: CACHED_USAGE }));
    world.gateway.script.push(held);
    const first = ask(world, session.id, run.id);
    await untilSent(held, first);

    const second = await ask(world, session.id, run.id);
    expect(second.status).toBe(200);
    expect(second.json).toEqual({ suggestion: null });
    expect(suggestionStreams(world.gateway)).toHaveLength(1);

    held.gate.release.resolve();
    expect((await first).json).toEqual({ suggestion: 'run the tests' });
  });

  it('does not send when a run of the session became active while the request was being prepared', async () => {
    const world = await worldOf();
    const { session, run } = await endedRun(world);
    let started = false;
    world.gateway.countHook = async () => {
      if (started) return;
      started = true;
      await world.env.createRun(session.id, { input: 'and commit it' });
    };
    world.gateway.script.push(textStep('run the tests', { usage: CACHED_USAGE }));

    expect((await ask(world, session.id, run.id)).json).toEqual({ suggestion: null });
    expect(started).toBe(true);
    expect(suggestionStreams(world.gateway)).toEqual([]);
  });

  it('aborts the gateway call when the client closes, and charges nothing when no answer had arrived', async () => {
    const world = await worldOf();
    const { session, run } = await endedRun(world);
    const held = gated(textStep('run the tests', { usage: CACHED_USAGE }), 0);
    world.gateway.script.push(held);
    const client = new AbortController();
    const pending = world.env.client.request({ method: 'POST', path: `/v1/sessions/${session.id}/suggestion`, headers: { 'content-type': 'application/json', [PERSON_CAPABILITY_TEST_HEADER]: fs.readFileSync(personCapabilityFileOf(world.env.layout.home), 'utf8') }, body: JSON.stringify({ runId: run.id }), signal: client.signal }).catch((error: unknown) => error);
    await untilSent(held, pending);
    const [sent] = suggestionStreams(world.gateway);

    client.abort();
    await pending;
    await pollFor(() => sent?.signal.aborted === true, BOUND_MS, 'the suggestion call aborted by the closed client');
    held.gate.release.resolve();
    await handlersEnded(world);
    expect(world.env.service.suggestions.inFlight()).toBe(0);
    expect(chargesOf(world, run.id, 'suggestion')).toEqual([]);
  });

  it('charges the ended run once when the client closes after the answer arrived', async () => {
    const world = await worldOf();
    const { session, run } = await endedRun(world);
    const step = textStep('run the tests', { usage: CACHED_USAGE });
    const held = gated(step, step.events.length);
    world.gateway.script.push(held);
    const client = new AbortController();
    const pending = world.env.client.request({ method: 'POST', path: `/v1/sessions/${session.id}/suggestion`, headers: { 'content-type': 'application/json', [PERSON_CAPABILITY_TEST_HEADER]: fs.readFileSync(personCapabilityFileOf(world.env.layout.home), 'utf8') }, body: JSON.stringify({ runId: run.id }), signal: client.signal }).catch((error: unknown) => error);
    await untilSent(held, pending);

    client.abort();
    await pending;
    held.gate.release.resolve();
    await handlersEnded(world);
    expect(world.env.service.suggestions.inFlight()).toBe(0);
    expect(chargesOf(world, run.id, 'suggestion')).toHaveLength(1);
  });

  it('aborts the gateway call when a run of the session becomes active, and answers null', async () => {
    const world = await worldOf();
    const { session, run } = await endedRun(world);
    const held = gated(textStep('run the tests', { usage: CACHED_USAGE }), 0);
    world.gateway.script.push(held);
    const pending = ask(world, session.id, run.id);
    await untilSent(held, pending);
    const [sent] = suggestionStreams(world.gateway);

    await world.env.createRun(session.id, { input: 'and commit it' });
    await pollFor(() => sent?.signal.aborted === true, BOUND_MS, 'the suggestion call aborted by the new run');
    held.gate.release.resolve();
    expect((await pending).json).toEqual({ suggestion: null });
  });

  it('aborts the gateway call when the daemon closes', async () => {
    const world = await worldOf();
    const { session, run } = await endedRun(world);
    const held = gated(textStep('run the tests', { usage: CACHED_USAGE }), 0);
    world.gateway.script.push(held);
    const pending = ask(world, session.id, run.id).catch((error: unknown) => error);
    await untilSent(held, pending);
    const [sent] = suggestionStreams(world.gateway);

    const closing = world.env.closeService();
    await pollFor(() => sent?.signal.aborted === true, BOUND_MS, 'the suggestion call aborted by the closing daemon');
    held.gate.release.resolve();
    await handlersEnded(world);
    await closing;
    const answer = await pending;
    expect(answer).toBeInstanceOf(Error);
    expect(world.env.service.suggestions.inFlight()).toBe(0);
    expect(chargesOf(world, run.id, 'suggestion')).toEqual([]);
    expect(world.env.errors).toEqual([]);
  });

  it('answers null without a charge or an error when the daemon shutdown aborts the in-flight call', async () => {
    const world = await worldOf();
    const { session, run } = await endedRun(world);
    const held = gated(textStep('run the tests', { usage: CACHED_USAGE }), 0);
    world.gateway.script.push(held);
    const pending = ask(world, session.id, run.id);
    await untilSent(held, pending);
    const [sent] = suggestionStreams(world.gateway);

    const aborted = world.env.service.suggestions.abortAll('shutdown');
    await pollFor(() => sent?.signal.aborted === true, BOUND_MS, 'the suggestion call aborted by the shutdown');
    held.gate.release.resolve();
    await aborted;

    const response = await pending;
    expect(response.status).toBe(200);
    expect(response.json).toEqual({ suggestion: null });
    expect(world.env.service.suggestions.inFlight()).toBe(0);
    expect(chargesOf(world, run.id, 'suggestion')).toEqual([]);
    expect(world.env.errors).toEqual([]);
  });

  it('skips suggestion generation cleanly without calling the gateway when the run pinned a conversation model (OQ3)', async () => {
    const world = await worldOf();
    const session = await world.env.createSession();
    const run = await world.env.createRun(session.id);
    const claim = world.env.claimRun(run.id);
    world.env.append(claim, [{ type: 'run.started', attempt: claim.attempt, now: 0, pins: { model: MODEL_ID, outputKind: 'conversation', profile: 'antigravity' } }]);
    await world.env.store.transition(claim, ['RUNNING'], 'COMPLETED');
    const response = await ask(world, session.id, run.id);
    expect(response.status).toBe(200);
    expect(response.json).toEqual({ suggestion: null });
    expect(suggestionStreams(world.gateway)).toEqual([]);
  });
});
