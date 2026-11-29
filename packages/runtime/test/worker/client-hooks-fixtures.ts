import fs from 'node:fs';
import path from 'node:path';
import { TEST_CHILD_UNPROTECTED } from '@momonga/testkit';
import type { HooksSettings } from '@momonga/protocol';
import { createUnsandboxed } from '@momonga/sandbox';
import { fixedSandboxBindings } from '@momonga/runtime';
import type { Run, Session } from '@momonga/store';
import { DEADLINE_MS, createdRun } from './harness.ts';
import type { Env } from './harness.ts';

export const STARTED_AT = '2026-11-28T11:34:59.845Z';
export const CLIENT_PID = 4242;
export const MAX_CLAIMS = 6;

export type HookItem = { command: string; timeout?: number; keepEnv?: string[]; async?: true; asyncRewake?: true; hosts?: string[] };

export const workerWithProcesses = (env: Env) =>
  env.worker('worker-1', { tools: { sandboxes: fixedSandboxBindings(createUnsandboxed({ protection: TEST_CHILD_UNPROTECTED, platform: process.platform, killGraceMs: 200 })) } });

export const group = (items: readonly HookItem[], matcher?: string) => ({ ...(matcher === undefined ? {} : { matcher }), hooks: items.map((item) => ({ type: 'command' as const, ...item })) });

export const hooksOf = (entries: Record<string, readonly ReturnType<typeof group>[]>): HooksSettings => entries as HooksSettings;

const quoted = (file: string): string => `'${file.replaceAll("'", "'\\''")}'`;

export const captureFile = (env: Env, name: string): string => path.join(env.project, `${name}.captured`);

export const captureStdin = (env: Env, name: string): string => `{ cat; echo; } >> ${quoted(captureFile(env, name))}`;

export const captureEnv = (env: Env, name: string): string => `env > ${quoted(captureFile(env, name))}`;

export const touch = (env: Env, name: string): string => `touch ${quoted(captureFile(env, name))}`;

export const ran = (env: Env, name: string): boolean => fs.existsSync(captureFile(env, name));

export const stdinsOf = (env: Env, name: string): Record<string, unknown>[] => {
  const file = captureFile(env, name);
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
};

export const envOf = (env: Env, name: string): Record<string, string> => {
  const file = captureFile(env, name);
  if (!fs.existsSync(file)) throw new Error(`the hook ${name} did not run`);
  const entries: Record<string, string> = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const at = line.indexOf('=');
    if (at > 0) entries[line.slice(0, at)] = line.slice(at + 1);
  }
  return entries;
};

export type ClientOverrides = { kind?: 'tui' | 'print' | 'acp' | 'command'; source?: 'startup' | 'resume' | 'clear' | 'command'; follows?: boolean; values?: Record<string, string>; pid?: number; startedAt?: string };

export const attachClient = (env: Env, sessionId: string, overrides: ClientOverrides = {}, rows: Record<string, unknown> = {}) => {
  const result = env.store.clients.attach({ sessionId, kind: 'tui', source: 'startup', follows: true, values: {}, pid: CLIENT_PID, startedAt: STARTED_AT, ...overrides }, rows);
  if (result.kind !== 'attached') throw new Error(`expected the client to attach, got ${result.kind}`);
  return result;
};

export const sessionWithEnv = (env: Env, sessionEnv: Record<string, string>): Session =>
  env.store.createSession({ cwd: env.project, env: { PATH: '/usr/bin:/bin', LANG: 'C', ...sessionEnv }, permissionMode: 'manual', model: env.session.model });

export const startRun = async (env: Env, input: string, options: { sessionId?: string; clientId?: string; deadlineAt?: number; pins?: Record<string, unknown> } = {}): Promise<Run> =>
  createdRun(
    await env.store.createRunAndEnqueue(options.sessionId ?? env.session.id, {
      input,
      timeoutMs: (options.deadlineAt ?? DEADLINE_MS) - env.clock.now(),
      limits: {},
      pins: options.pins ?? {},
      ...(options.clientId === undefined ? {} : { clientId: options.clientId }),
    }),
  );

export const drive = async (env: Env, runId: string): Promise<void> => {
  for (let claim = 0; claim < MAX_CLAIMS && !['COMPLETED', 'FAILED', 'STOPPED', 'CANCELLED', 'WAITING_HUMAN'].includes(env.run(runId).status); claim += 1) {
    await env.runOnce(workerWithProcesses(env));
  }
};

export const hostRowsOf = (env: Env, sessionId: string, event: string) => env.store.hookHost.rowsOf(sessionId).filter((row: { event: string }) => row.event === event);

export const modelInputText = (env: Env, index = 0): string => JSON.stringify(env.gateway.streams[index]?.body.input ?? null);
