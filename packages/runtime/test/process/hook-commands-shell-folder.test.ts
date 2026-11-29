import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EMPTY_FILE_RULES, EMPTY_PROTECTED_SET } from '@momonga/foundation';
import { createUnsandboxed } from '@momonga/sandbox';
import { createMarkerOwners, nodeShellHost } from '@momonga/tools';
import { fixedSandboxBindings } from '@momonga/runtime';
import { TEST_CHILD_UNPROTECTED, createFakeClock, createTempDir, testProcessInspector } from '@momonga/testkit';
import { row } from '../../../store/test/client-fixtures.ts';
import { createHookCommands } from '../../src/process/hook-commands.ts';
import { createSessionStates } from '../../src/process/session-states.ts';
import { harness, newSession } from '../../../store/test/helpers.ts';
import { START_MS } from './helpers.ts';

const unused = (name: string) => () => {
  throw new Error(`${name} is not used by shellFolderOf`);
};

const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const setUp = () => {
  const project = createTempDir();
  made.push(project);
  fs.mkdirSync(path.join(project, 'sub'));
  const { store } = harness({ generation: 1 });
  const clock = createFakeClock(START_MS);
  const states = createSessionStates({ clock, store: { sessionActivity: () => undefined } as never, logger: { debug: () => undefined } as never, releaseScratch: () => undefined });
  const commands = createHookCommands({
    store,
    tools: { envFor: unused('envFor'), policyFor: unused('policyFor'), recoveryContextFor: unused('recoveryContextFor'), sandboxes: {} as never, sessionState: (session: { id: string; cwd: string }) => states.get(session) } as never,
    settings: { rules: unused('rules'), sandboxNetwork: unused('sandboxNetwork') } as never,
    skills: {} as never,
    home: project,
    markerDir: project,
    shellHost: {} as never,
    clock,
    inspector: {} as never,
    owners: {} as never,
    drainIdleMs: () => 0,
    outboundNetwork: unused('outboundNetwork') as never,
    signal: new AbortController().signal,
  }) as Record<string, unknown>;
  const shellFolderOf = commands['shellFolderOf'];
  if (typeof shellFolderOf !== 'function') throw new Error('createHookCommands gives no shellFolderOf');
  return { project, store, states, shellFolderOf: shellFolderOf as (sessionId: string) => string };
};

describe('§6.5 shellFolderOf of the hook commands of the process', () => {
  it('is the shell folder of the session after a Bash cd into a subfolder', () => {
    const { project, store, states, shellFolderOf } = setUp();
    const session = newSession(store, project);
    states.get(session).cwd = path.join(project, 'sub');
    expect(shellFolderOf(session.id)).toBe(path.join(project, 'sub'));
  });

  it('is the session folder for a session with no tool state yet', () => {
    const { project, store, states, shellFolderOf } = setUp();
    const session = newSession(store, project);
    expect(states.has(session.id)).toBe(false);
    expect(shellFolderOf(session.id)).toBe(project);
  });

  it('tells two sessions apart', () => {
    const { project, store, states, shellFolderOf } = setUp();
    const one = newSession(store, project);
    const two = newSession(store, project);
    states.get(one).cwd = path.join(project, 'sub');
    expect([shellFolderOf(one.id), shellFolderOf(two.id)]).toEqual([path.join(project, 'sub'), project]);
  });
});

describe('§6.5 the real runner for a row whose folder is gone', () => {
  it('ends as a spawn error that names the missing folder', async () => {
    const project = createTempDir();
    made.push(project);
    fs.mkdirSync(path.join(project, 'markers'));
    const { store } = harness({ generation: 1 });
    const session = newSession(store, project);
    const gone = path.join(project, 'gone');
    const [written] = store.hookHost.write(session.id, [row({ kind: 'queue', command: 'true', cwd: gone })]).written;
    const commands = createHookCommands({
      store,
      tools: { envFor: unused('envFor'), policyFor: unused('policyFor'), recoveryContextFor: async () => ({ tmpDir: project }), sandboxes: fixedSandboxBindings(createUnsandboxed({ protection: TEST_CHILD_UNPROTECTED, platform: process.platform, killGraceMs: 200 })), sessionState: unused('sessionState') } as never,
      settings: { rules: unused('rules'), sandboxNetwork: unused('sandboxNetwork') } as never,
      skills: {} as never,
      home: project,
      markerDir: path.join(project, 'markers'),
      shellHost: nodeShellHost(),
      clock: createFakeClock(START_MS),
      inspector: testProcessInspector(),
      owners: createMarkerOwners(),
      drainIdleMs: () => 50,
      outboundNetwork: unused('outboundNetwork') as never,
      signal: new AbortController().signal,
    });
    const ending = await commands.runCommand({
      rowId: written!.id,
      command: 'true',
      stdin: '{}',
      env: { PATH: '/usr/bin:/bin' },
      cwd: gone,
      sandboxPolicy: { writableRoots: [project], writeDenied: [], writeDeniedLiterals: [], readDenied: [], network: 'deny', fileRules: EMPTY_FILE_RULES, protectedSet: EMPTY_PROTECTED_SET },
      timeoutMs: 10_000,
      signal: new AbortController().signal,
      network: { kind: 'denied' },
    });
    expect(ending.kind).toBe('spawn_error');
    const message = ending.kind === 'spawn_error' ? ending.message : '';
    expect(message.startsWith('failed to spawn ')).toBe(true);
    expect(message.endsWith(` in ${gone}`)).toBe(true);
  });
});
