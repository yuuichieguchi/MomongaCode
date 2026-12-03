import path from 'node:path';
import type { Implementation } from '@agentclientprotocol/sdk';
import { findProgramOnPath, isRecord, limitEndOf, limitEndText, operationLimit, settledOrAborted } from '@momonga/foundation';
import type { FileSystem, LimitTiming, Timing } from '@momonga/foundation';
import type { AgentStateView } from '@momonga/protocol';
import { agentProgramLink, openAgentConnection } from './connection.ts';
import { reportedStateOf } from './facts.ts';
import type { AgentAnswer, AgentCallStart, AgentEvent } from './connection.ts';
import { SIGNED_OUT_CODE, METHOD_NOT_FOUND, bodyEndOf, createAnswerBook, endText } from './calls.ts';
import type { BodyEnd } from './calls.ts';
import { startAgentProgram } from './process.ts';
import { failureText, openAgentScope } from './scope.ts';
import type { Acquired, AgentScope, ScopeOutcome } from './scope.ts';
import type { AgentProgram, AgentProgramHost } from './process.ts';

export const AGENT_CLIENT_NAME = 'MomongaCode';

export type AgentCheckProgram = { readonly command: string; readonly args: readonly string[] };

export type AgentChoice = { readonly id: string; readonly name: string };

export type AgentCheck =
  | { readonly state: 'signedIn'; readonly models: readonly AgentChoice[]; readonly reported: readonly unknown[] }
  | { readonly state: 'missing' }
  | { readonly state: 'signedOut' }
  | { readonly state: 'failed'; readonly message: string };

export type AgentCheckHost = {
  readonly program: AgentProgramHost;
  readonly searchPath: string | undefined;
  readonly files: Pick<FileSystem, 'stat' | 'access' | 'mkdtemp' | 'rm'>;
  readonly tempRoot: string;
  readonly clientInfo: Implementation;
  readonly timing: Timing & LimitTiming;
  readonly limit: { readonly limitMs: number; readonly label: string };
};

type Step<T> = { readonly kind: 'read'; readonly value: T } | { readonly kind: 'ended'; readonly check: AgentCheck };

const choiceOf = (value: unknown, idKey: string): AgentChoice[] => {
  if (!isRecord(value) || typeof value[idKey] !== 'string' || typeof value['name'] !== 'string') return [];
  return [{ id: value[idKey], name: value['name'] }];
};

const selectOptionsOf = (options: unknown): AgentChoice[] =>
  Array.isArray(options) ? options.flatMap((option: unknown) => (isRecord(option) && Array.isArray(option['options']) ? selectOptionsOf(option['options']) : choiceOf(option, 'value'))) : [];

const modelsOf = (configOptions: unknown): AgentChoice[] =>
  Array.isArray(configOptions) ? configOptions.flatMap((option: unknown) => (isRecord(option) && option['category'] === 'model' && option['type'] === 'select' ? selectOptionsOf(option['options']) : [])) : [];

const malformedSession = (value: unknown): AgentCheck => ({ state: 'failed', message: `the session/new answer of the agent holds a sessionId that is not one: ${JSON.stringify(value)}` });

export const checkAgentProgram = async (host: AgentCheckHost, program: AgentCheckProgram, signal: AbortSignal): Promise<AgentCheck> => {
  const bound = operationLimit(signal, host.limit.limitMs, host.limit.label, host.timing);
  const { scope, close } = openAgentScope('agent check', bound.signal, host.timing, host.program.markers.onWarning);
  const outcome = await checkWithin(host, program, scope).then(
    (check): ScopeOutcome<AgentCheck> => ({ kind: 'done', value: check }),
    (error: unknown): ScopeOutcome<AgentCheck> => {
      const limited = scope.isEnd(error) ? limitEndOf(error) : undefined;
      return limited === undefined ? { kind: 'failed', error } : { kind: 'done', value: { state: 'failed', message: limitEndText(limited, program.command) } };
    },
  );
  try {
    return await close(outcome);
  } finally {
    bound.dispose();
  }
};

const checkWithin = async (host: AgentCheckHost, program: AgentCheckProgram, scope: AgentScope): Promise<AgentCheck> => {
  const file = host.searchPath === undefined ? undefined : await scope.within(() => findProgramOnPath(program.command, { PATH: host.searchPath }, host.files));
  if (file === undefined) return { state: 'missing' };
  const { value: folder } = await scope.acquire('folder', () => host.files.mkdtemp(path.join(host.tempRoot, 'momonga-agent-check-')), (made) => host.files.rm(made, { recursive: true }));
  const started = await scope.acquire('program', () => startAgentProgram(host.program, { file, args: program.args, cwd: folder }), (running) => running.stop()).then(
    (running: Acquired<AgentProgram>) => ({ kind: 'started', running }) as const,
    (error: unknown) => {
      if (scope.isEnd(error)) throw error;
      return { kind: 'refused', check: { state: 'failed', message: failureText(error) } } as const;
    },
  );
  if (started.kind === 'refused') return started.check;
  return converse(host, program, folder, started.running, scope);
};

const converse = async (host: AgentCheckHost, program: AgentCheckProgram, folder: string, owned: Acquired<AgentProgram>, scope: AgentScope): Promise<AgentCheck> => {
  const started = owned.value;
  const link = agentProgramLink(started);
  const book = createAnswerBook();
  const reported: unknown[] = [];
  let reading = true;
  let lastMethod: 'session/new' | 'session/close' = 'session/close';
  const { value: connection } = await scope.acquire(
    'connection',
    async () =>
      openAgentConnection(link, {
        clientInfo: host.clientInfo,
        timing: host.timing,
        receive: (event: AgentEvent) => {
          if (event.kind === 'update' && reading) reported.push(event.params);
          if (event.kind === 'answer' && event.method === 'initialize' && event.answer.kind === 'answered') lastMethod = event.answer.result.sessionCapabilities.includes('close') ? 'session/close' : 'session/new';
          if (event.kind === 'answer' && event.method === 'session/new' && event.answer.kind === 'answered') reported.push(event.answer.result);
          if (event.kind === 'answer' && event.method === lastMethod) reading = false;
          if (event.kind === 'answer') book.settle(event.call, event.answer);
          if (event.kind === 'permission' || event.kind === 'elicitation') event.refuse(METHOD_NOT_FOUND);
        },
      }),
    async (opened) => opened.close(),
  );
  const endedCheck = async (end: BodyEnd): Promise<AgentCheck> => {
    await scope.within(() => owned.release());
    return { state: 'failed', message: endText(program.command, end, link, started) };
  };
  const answered = async <T>(start: AgentCallStart, read: (result: unknown) => Step<T>): Promise<Step<T>> => {
    const answer = await book.answered(connection, scope, start);
    if (answer.kind === 'ended') return { kind: 'ended', check: await endedCheck(bodyEndOf(answer.end)) };
    if (answer.kind === 'refused') return { kind: 'ended', check: answer.error.code === SIGNED_OUT_CODE ? { state: 'signedOut' } : { state: 'failed', message: answer.error.message } };
    return read(answer.result);
  };
  const initialized = await answered(connection.initialize(), () => ({ kind: 'read', value: undefined }));
  if (initialized.kind === 'ended') return initialized.check;
  const opened = await answered(connection.newSession({ cwd: folder }), (result): Step<{ sessionId: string; models: AgentChoice[] }> => {
    const sessionId = isRecord(result) ? result['sessionId'] : undefined;
    if (typeof sessionId !== 'string') return { kind: 'ended', check: malformedSession(sessionId) };
    return { kind: 'read', value: { sessionId, models: modelsOf(isRecord(result) ? result['configOptions'] : undefined) } };
  });
  if (opened.kind === 'ended') return opened.check;
  const signedIn = (): AgentCheck => ({ state: 'signedIn', models: opened.value.models, reported: [...reported] });
  const closing = connection.closeSession(opened.value.sessionId);
  if (closing.kind === 'notOffered') return signedIn();
  const closed = await answered(closing, () => ({ kind: 'read', value: undefined }));
  return closed.kind === 'ended' ? closed.check : signedIn();
};

export type AgentChecks = { check(profile: string, program: AgentCheckProgram, signal: AbortSignal): Promise<AgentCheck>; stateOf(profile: string): AgentStateView | undefined; ended(): Promise<void> };

export const createAgentChecks = (host: AgentCheckHost, lifetime: AbortSignal): AgentChecks => {
  const running = new Map<string, Promise<AgentCheck>>();
  const kept = new Map<string, AgentStateView>();
  return {
    stateOf: (profile) => kept.get(profile),
    check: (profile, program, signal) => {
      let shared = running.get(profile);
      if (shared === undefined) {
        const started = checkAgentProgram(host, program, lifetime).then((checked) => {
          if (checked.state === 'signedIn') kept.set(profile, reportedStateOf(checked.reported));
          return checked;
        });
        shared = started.finally(() => running.delete(profile));
        running.set(profile, shared);
      }
      return settledOrAborted(shared, signal);
    },
    ended: async () => {
      const settled = await Promise.allSettled(running.values());
      const failures = settled.flatMap((result) => (result.status === 'rejected' && result.reason !== lifetime.reason ? [result.reason] : []));
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, 'agent checks failed');
    },
  };
};
