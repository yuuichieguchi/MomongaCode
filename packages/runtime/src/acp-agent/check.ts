import path from 'node:path';
import type { Implementation } from '@agentclientprotocol/sdk';
import { agentChecksStepBoundMs, findProgramOnPath, isRecord, limitEndOf, limitEndText, operationLimit, settledOrAborted, settledWithin } from '@momonga/foundation';
import type { FileSystem, LeaderExit, LimitTiming, Timing } from '@momonga/foundation';
import { agentProgramLink, openAgentConnection } from './connection.ts';
import type { AgentAnswer, AgentCallStart, AgentConnectionEnd, AgentEvent, AgentRefusal } from './connection.ts';
import { startAgentProgram } from './process.ts';
import type { AgentProgram, AgentProgramHost } from './process.ts';

export const SIGNED_OUT_CODE = -32_000;

export const AGENT_CLIENT_NAME = 'MomongaCode';

const METHOD_NOT_FOUND: AgentRefusal = { code: -32_601, message: 'Method not found' };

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

const exitText = (command: string, exit: LeaderExit): string => (exit.code === null ? `${command} was ended by signal ${exit.signal}` : `${command} exited with code ${exit.code}`);

const choiceOf = (value: unknown, idKey: string): AgentChoice[] => {
  if (!isRecord(value) || typeof value[idKey] !== 'string' || typeof value['name'] !== 'string') return [];
  return [{ id: value[idKey], name: value['name'] }];
};

const selectOptionsOf = (options: unknown): AgentChoice[] =>
  Array.isArray(options) ? options.flatMap((option: unknown) => (isRecord(option) && Array.isArray(option['options']) ? selectOptionsOf(option['options']) : choiceOf(option, 'value'))) : [];

const modelsOf = (configOptions: unknown): AgentChoice[] =>
  Array.isArray(configOptions) ? configOptions.flatMap((option: unknown) => (isRecord(option) && option['category'] === 'model' && option['type'] === 'select' ? selectOptionsOf(option['options']) : [])) : [];

const failureText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const malformedSession = (value: unknown): AgentCheck => ({ state: 'failed', message: `the session/new answer of the agent holds a sessionId that is not one: ${JSON.stringify(value)}` });

type Acquired<T> = { readonly value: T; release(): Promise<void> };

type CheckScope = {
  within<T>(work: () => Promise<T>): Promise<T>;
  acquire<T>(what: string, work: () => Promise<T>, release: (acquired: T) => Promise<void>): Promise<Acquired<T>>;
  isEnd(error: unknown): boolean;
};

type CheckOutcome = { readonly kind: 'checked'; readonly check: AgentCheck } | { readonly kind: 'failed'; readonly error: unknown };

const RELEASE_FAILURE_TEXT = 'releasing what an agent check acquired failed';

const openCheckScope = (bound: AbortSignal, timing: Timing, onWarning: (message: string) => void) => {
  const releases: { readonly what: string; release: () => Promise<void> }[] = [];
  const failures: unknown[] = [];
  let waiting = true;
  const releaseFailed = (what: string, failure: unknown): void => {
    if (waiting) failures.push(failure);
    else onWarning(`releasing the ${what} of an agent check failed after its release bound: ${failureText(failure)}`);
  };
  const isEnd = (error: unknown): boolean => bound.aborted && error === bound.reason;
  const within = <T>(work: () => Promise<T>): Promise<T> => (bound.aborted ? Promise.reject(bound.reason) : settledOrAborted(work(), bound));
  const scope: CheckScope = {
    within,
    acquire: async (what, work, release) => {
      if (bound.aborted) throw bound.reason;
      const pending = work();
      try {
        const acquired = await settledOrAborted(pending, bound);
        const entry = { what, release: () => release(acquired) };
        releases.push(entry);
        return {
          value: acquired,
          release: () => {
            const released = entry.release().then(
              () => undefined,
              (failure: unknown) => releaseFailed(what, failure),
            );
            entry.release = () => released;
            return released;
          },
        };
      } catch (error) {
        if (isEnd(error)) {
          releases.push({
            what,
            release: () =>
              pending.then(release, (failure: unknown) => {
                onWarning(`the ${what} of an agent check failed after its bound ended: ${failureText(failure)}`);
              }),
          });
        }
        throw error;
      }
    },
    isEnd,
  };
  const close = async (outcome: CheckOutcome): Promise<AgentCheck> => {
    const left = new Set<string>(releases.map((entry) => entry.what));
    const released = (async () => {
      for (const entry of releases.reverse()) {
        await entry.release().then(
          () => undefined,
          (failure: unknown) => releaseFailed(entry.what, failure),
        );
        left.delete(entry.what);
      }
    })();
    await settledWithin(released, agentChecksStepBoundMs(), timing);
    waiting = false;
    if (left.size > 0) onWarning(`an agent check was not released within ${agentChecksStepBoundMs()} ms: ${[...left].join(', ')} still held; it is released when it ends`);
    if (outcome.kind === 'failed') throw failures.length === 0 ? outcome.error : new AggregateError([outcome.error, ...failures], RELEASE_FAILURE_TEXT);
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, RELEASE_FAILURE_TEXT);
    return outcome.check;
  };
  return { scope, close };
};

export const checkAgentProgram = async (host: AgentCheckHost, program: AgentCheckProgram, signal: AbortSignal): Promise<AgentCheck> => {
  const bound = operationLimit(signal, host.limit.limitMs, host.limit.label, host.timing);
  const { scope, close } = openCheckScope(bound.signal, host.timing, host.program.markers.onWarning);
  const outcome = await checkWithin(host, program, scope).then(
    (check): CheckOutcome => ({ kind: 'checked', check }),
    (error: unknown): CheckOutcome => {
      const limited = scope.isEnd(error) ? limitEndOf(error) : undefined;
      return limited === undefined ? { kind: 'failed', error } : { kind: 'checked', check: { state: 'failed', message: limitEndText(limited, program.command) } };
    },
  );
  try {
    return await close(outcome);
  } finally {
    bound.dispose();
  }
};

const checkWithin = async (host: AgentCheckHost, program: AgentCheckProgram, scope: CheckScope): Promise<AgentCheck> => {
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

type BodyEnd = Exclude<AgentConnectionEnd, { readonly kind: 'closed' }>;

const bodyEndOf = (end: AgentConnectionEnd): BodyEnd => {
  if (end.kind === 'closed') throw new Error('the connection of an agent check was closed while the check still used it; only the release of the check closes it, after the check ends');
  return end;
};

const converse = async (host: AgentCheckHost, program: AgentCheckProgram, folder: string, owned: Acquired<AgentProgram>, scope: CheckScope): Promise<AgentCheck> => {
  const started = owned.value;
  const link = agentProgramLink(started);
  const answers = new Map<number, (answer: AgentAnswer<unknown>) => void>();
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
          if (event.kind === 'answer') answers.get(event.call)?.(event.answer);
          if (event.kind === 'permission' || event.kind === 'elicitation') event.refuse(METHOD_NOT_FOUND);
        },
      }),
    async (opened) => opened.close(),
  );
  const endedCheck = async (end: BodyEnd): Promise<AgentCheck> => {
    await scope.within(() => owned.release());
    if (end.kind === 'failed') return { state: 'failed', message: failureText(end.error) };
    const written = link.stderr().trim();
    const told = written === '' ? exitText(program.command, end.exit) : written;
    const unread = started.stderrFailure();
    return { state: 'failed', message: unread === undefined ? told : `${told} (its error output could not be read: ${unread.message})` };
  };
  const answered = async <T>(start: AgentCallStart, read: (result: unknown) => Step<T>): Promise<Step<T>> => {
    if (start.kind === 'ended') return { kind: 'ended', check: await endedCheck(bodyEndOf(await scope.within(() => connection.ended))) };
    const answer = await scope.within(
      () =>
        new Promise<AgentAnswer<unknown>>((resolve) => {
          answers.set(start.call, resolve);
          void connection.ended.then((end) => resolve({ kind: 'ended', end }));
        }),
    );
    answers.delete(start.call);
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

export type AgentChecks = { check(profile: string, program: AgentCheckProgram, signal: AbortSignal): Promise<AgentCheck>; ended(): Promise<void> };

export const createAgentChecks = (host: AgentCheckHost, lifetime: AbortSignal): AgentChecks => {
  const running = new Map<string, Promise<AgentCheck>>();
  return {
    check: (profile, program, signal) => {
      let shared = running.get(profile);
      if (shared === undefined) {
        const started = checkAgentProgram(host, program, lifetime);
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
