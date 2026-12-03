import { describe, expect, it } from 'vitest';
import type { FakeRoute, FakeScriptedReply, RecordedRequest } from '@momonga/testkit';
import { formatTokens } from '../packages/cli/src/format-tokens.ts';
import { startAcpClient } from './support/acp.ts';
import { titleOf } from './support/cases.ts';
import { runCli } from './support/cli.ts';
import { createE2eHome } from './support/home.ts';
import type { E2eHome } from './support/home.ts';
import { answerTrust, spawnPty } from './support/pty.ts';
import type { PtySession } from './support/pty.ts';
import { baseSettings, sandboxChoiceOf, startUpstream, withUpstreamConnection, writeSettingsFile } from './support/stack.ts';
import { cacheReadUnreportedUsage, chatCompletions, messagesOf, reportedTokensOfRequest } from './support/upstream.ts';
import type { ChatMessage } from './support/upstream.ts';
import { E2E_RUN_COMPLETED_BOUND_MS, E2E_TEST_TIMEOUT_MS, until } from './support/wait.ts';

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

const SUGGESTION = 'run the tests';
const HINT = 'accept suggestion';

const contentText = (content: unknown): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part: unknown) => (typeof part === 'object' && part !== null && 'text' in part ? String(part.text) : '')).join('');
};

const isSuggestionBody = (body: unknown): boolean => {
  const messages = (body as { messages?: ChatMessage[] }).messages ?? [];
  const last = messages.at(-1);
  return messages[0]?.role === 'system' && contentText(messages[0].content) === INSTRUCTION && last?.role === 'user' && contentText(last.content).startsWith('Transcript:\n\n');
};

const suggestionRequests = (requests: readonly RecordedRequest[]): RecordedRequest[] => requests.filter((request) => isSuggestionBody(request.body));
const runRequests = (requests: readonly RecordedRequest[]): RecordedRequest[] => requests.filter((request) => !isSuggestionBody(request.body));

const CACHED_USAGE = (body: unknown) => ({ ...cacheReadUnreportedUsage(body), prompt_tokens_details: { cached_tokens: 64 } });

const cachedText = (text: string): FakeScriptedReply => ({ kind: 'stream', chunks: [{ delta: { role: 'assistant', content: text } }, { delta: {}, finishReason: 'stop' }], usage: CACHED_USAGE });
const uncachedText = (text: string): FakeScriptedReply => ({ kind: 'stream', chunks: [{ delta: { role: 'assistant', content: text } }, { delta: {}, finishReason: 'stop' }], usage: cacheReadUnreportedUsage });

const suggestionRoute = (reply: FakeScriptedReply): FakeRoute => ({ match: isSuggestionBody, reply });

type Prepared = { home: E2eHome; fake: Awaited<ReturnType<typeof startUpstream>> };

const prepare = async (options: { script: FakeScriptedReply[]; routes?: FakeRoute[]; connection?: Readonly<Record<string, unknown>> }): Promise<Prepared> => {
  const home = await createE2eHome();
  const fake = await startUpstream(home, { home, script: options.script, ...(options.routes === undefined ? {} : { routes: options.routes }) });
  const base = baseSettings(home, sandboxChoiceOf({ home }).kind);
  writeSettingsFile(home, { ...withUpstreamConnection(base, (connection) => ({ ...connection, billing: 'local', ...options.connection })), tui: { promptSuggestions: true } });
  return { home, fake };
};

const openTui = async (home: E2eHome): Promise<PtySession> => {
  const pty = await spawnPty(home, [], {}, { fakes: true });
  await answerTrust(pty, 'trust');
  await pty.waitFor({ shows: '◇ manual', in: 'input' });
  return pty;
};

const turn = async (pty: PtySession, text: string, answer: string): Promise<void> => {
  await pty.type(text);
  await pty.key('enter', { until: [{ shows: answer, in: 'transcript' }, { lacks: /esc to cancel/ }] });
};

const leave = async (pty: PtySession): Promise<void> => {
  await pty.key('ctrlD', { until: 'Press ctrl+d again to exit' });
  await pty.key('ctrlD', { until: 'exit' });
};

const untilRequests = (prepared: Prepared, count: number, description: string): Promise<RecordedRequest[]> =>
  until(() => {
    const requests = chatCompletions(prepared.fake);
    return requests.length >= count ? requests : undefined;
  }, { deadlineMs: E2E_RUN_COMPLETED_BOUND_MS, description });

describe('prompt suggestions end to end', () => {
  it(titleOf('suggestion-hidden-body'), { timeout: 2 * E2E_TEST_TIMEOUT_MS }, async () => {
    const prepared = await prepare({ script: [cachedText('first answer')], routes: [suggestionRoute(cachedText(SUGGESTION))] });
    const pty = await openTui(prepared.home);
    await turn(pty, 'fix the failing test', 'first answer');
    const requests = await untilRequests(prepared, 2, 'the suggestion request after the turn');
    const [, suggestion] = requests as [RecordedRequest, RecordedRequest];
    expect(isSuggestionBody(suggestion.body)).toBe(true);
    expect(messagesOf(suggestion).map((message) => [message.role, contentText(message.content)])).toEqual([
      ['system', INSTRUCTION],
      ['user', 'Transcript:\n\nUser: fix the failing test\n\nAgent: first answer'],
    ]);
    const suggestionBody = suggestion.body as Record<string, unknown>;
    expect(suggestionBody).not.toHaveProperty('tools');
    expect(suggestionBody).not.toHaveProperty('tool_choice');
    expect(suggestionBody['temperature']).toBe(0.2);
    expect(suggestionBody['stream']).toBe(true);
    const hinted = await pty.waitFor({ shows: HINT, in: 'footer' });
    const transcript = hinted.region('transcript').join('\n');
    expect(transcript).not.toContain(SUGGESTION);
    expect(transcript).not.toContain(INSTRUCTION.split('\n')[0]);
    await leave(pty);
    const cost = await runCli(prepared.home, ['cost', '--all', '--breakdown', '--json']);
    expect(cost.code).toBe(0);
    expect((JSON.parse(cost.stdout) as { roles: Record<string, { calls: number }> }).roles['suggestion']?.calls).toBe(1);
  });

  it(titleOf('suggestion-cost'), { timeout: 2 * E2E_TEST_TIMEOUT_MS }, async () => {
    const prepared = await prepare({ script: [cachedText('first answer')], routes: [suggestionRoute(cachedText(SUGGESTION))] });
    const pty = await openTui(prepared.home);
    await turn(pty, 'fix the failing test', 'first answer');
    const shown = await pty.waitFor({ shows: HINT, in: 'footer' });
    const [run] = await untilRequests(prepared, 2, 'the suggestion request after the turn');
    const footer = shown.region('footer').join(' ');
    expect(footer).toContain(`tokens: ${formatTokens(reportedTokensOfRequest(run?.body) + 5)}`);
    await leave(pty);
    const cost = await runCli(prepared.home, ['cost', '--all', '--breakdown', '--json']);
    expect(cost.code).toBe(0);
    const breakdown = JSON.parse(cost.stdout) as { roles: Record<string, { calls: number }> };
    expect(breakdown.roles['suggestion']?.calls).toBe(1);
    expect(breakdown.roles['run']?.calls).toBe(1);
  });

  it(titleOf('suggestion-single-slot'), { timeout: 2 * E2E_TEST_TIMEOUT_MS }, async () => {
    const prepared = await prepare({ script: [cachedText('first answer'), cachedText('second answer')], routes: [suggestionRoute({ kind: 'hang' })], connection: { maxConcurrency: 1 } });
    const pty = await openTui(prepared.home);
    await turn(pty, 'fix the failing test', 'first answer');
    await untilRequests(prepared, 2, 'the held suggestion request at the upstream');
    const disconnectsBefore = prepared.fake.disconnects();
    await turn(pty, 'and commit it', 'second answer');
    const requests = chatCompletions(prepared.fake);
    expect(runRequests(requests)).toHaveLength(2);
    expect(contentText(messagesOf(runRequests(requests)[1]).at(-1)?.content)).toBe('and commit it');
    await until(() => prepared.fake.disconnects() > disconnectsBefore, { deadlineMs: E2E_RUN_COMPLETED_BOUND_MS, description: 'the held suggestion call closed at the upstream' });
    await leave(pty);
  });

  it(titleOf('suggestion-headless'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const prepared = await prepare({ script: [cachedText('first answer')], routes: [suggestionRoute(cachedText(SUGGESTION))] });
    const ran = await runCli(prepared.home, ['-p', 'fix the failing test', '--output-format', 'json', '--dangerously-skip-permissions']);
    expect(ran.code).toBe(0);
    expect(chatCompletions(prepared.fake)).toHaveLength(1);
    expect(suggestionRequests(chatCompletions(prepared.fake))).toEqual([]);
  });

  it(titleOf('suggestion-acp'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const prepared = await prepare({ script: [cachedText('first answer')], routes: [suggestionRoute(cachedText(SUGGESTION))] });
    const acp = startAcpClient(prepared.home);
    await acp.initialize();
    const created = await acp.agent.request('session/new', { cwd: prepared.home.project, mcpServers: [] });
    const result = await acp.agent.request('session/prompt', { sessionId: created.sessionId, prompt: [{ type: 'text', text: 'fix the failing test' }] });
    expect(result.stopReason).toBe('end_turn');
    expect(await acp.finish()).toEqual({ code: 0, signal: null });
    expect(chatCompletions(prepared.fake)).toHaveLength(1);
    expect(suggestionRequests(chatCompletions(prepared.fake))).toEqual([]);
  });

  it(titleOf('suggestion-pty-accept'), { timeout: 2 * E2E_TEST_TIMEOUT_MS }, async () => {
    const prepared = await prepare({ script: [cachedText('first answer'), cachedText('second answer')], routes: [suggestionRoute(cachedText(SUGGESTION))] });
    const pty = await openTui(prepared.home);
    await turn(pty, 'fix the failing test', 'first answer');
    await pty.waitFor([{ shows: HINT, in: 'footer' }, { shows: SUGGESTION, in: 'input' }]);
    await pty.key('tab', { until: [{ lacks: HINT, in: 'footer' }, { shows: SUGGESTION, in: 'input' }] });
    await pty.key('enter', { until: { shows: 'second answer', in: 'transcript' } });
    const runs = runRequests(chatCompletions(prepared.fake));
    expect(runs).toHaveLength(2);
    expect(contentText(messagesOf(runs[1]).at(-1)?.content)).toBe(SUGGESTION);
    expect(messagesOf(runs[1]).map((message) => contentText(message.content))).not.toContain(INSTRUCTION);
    await leave(pty);
  });

  it(titleOf('suggestion-pty-none'), { timeout: 2 * E2E_TEST_TIMEOUT_MS }, async () => {
    const prepared = await prepare({ script: [cachedText('first answer')], routes: [suggestionRoute(cachedText('NONE'))] });
    const pty = await openTui(prepared.home);
    await turn(pty, 'fix the failing test', 'first answer');
    await untilRequests(prepared, 2, 'the suggestion request after the turn');
    await until(async () => {
      const cost = await runCli(prepared.home, ['cost', '--all', '--breakdown', '--json']);
      if (cost.code !== 0) return false;
      return (JSON.parse(cost.stdout) as { roles: Record<string, { calls: number }> }).roles['suggestion']?.calls === 1;
    }, { deadlineMs: E2E_RUN_COMPLETED_BOUND_MS, description: 'the suggestion call charged on the ended run' });
    await pty.type('x');
    const frame = await pty.key('ctrlC', { until: { lacks: 'x', in: 'input' } });
    expect(frame.region('footer').join(' ')).not.toContain(HINT);
    expect(frame.region('input').join(' ')).not.toContain('NONE');
    await leave(pty);
  });

  it(titleOf('suggestion-billing-guard'), { timeout: 3 * E2E_TEST_TIMEOUT_MS }, async () => {
    const uncached = await prepare({ script: [uncachedText('first answer'), uncachedText('second answer')], routes: [suggestionRoute(cachedText(SUGGESTION))], connection: { billing: 'metered' } });
    const first = await openTui(uncached.home);
    await turn(first, 'fix the failing test', 'first answer');
    await untilRequests(uncached, 2, 'the suggestion request after the first turn on a metered server');
    await first.waitFor({ shows: HINT, in: 'footer' });
    await turn(first, 'and commit it', 'second answer');
    await untilRequests(uncached, 4, 'the suggestion requests on a metered server that reported no cache read');
    await leave(first);
    expect(runRequests(chatCompletions(uncached.fake))).toHaveLength(2);
    expect(suggestionRequests(chatCompletions(uncached.fake))).toHaveLength(2);

    const cached = await prepare({ script: [cachedText('first answer')], routes: [suggestionRoute(cachedText(SUGGESTION))], connection: { billing: 'metered' } });
    const second = await openTui(cached.home);
    await turn(second, 'fix the failing test', 'first answer');
    await untilRequests(cached, 2, 'the suggestion request on a metered server that reported a cache read');
    expect(suggestionRequests(chatCompletions(cached.fake))).toHaveLength(1);
    await leave(second);
  });
});

