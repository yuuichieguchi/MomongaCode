import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { createUnsandboxed } from '@momonga/sandbox';
import { fixedSandboxBindings } from '@momonga/runtime';
import { TEST_CHILD_UNPROTECTED, createFakeClock, createTempDir } from '@momonga/testkit';
import { createHookCommands } from '../../src/process/hook-commands.ts';
import { withSessionCommands } from '../../src/worker/hook-step.ts';
import { harness, newSession } from '../../../store/test/helpers.ts';
import { START_MS } from './helpers.ts';

const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const SKILL_DIRECTORIES = ['/skills/review', '/skills/release'];

const RULES = [{ effect: 'allow', tool: 'Bash', pattern: 'git status' }];

const ENV = { PATH: '/usr/bin:/bin' };

const setUp = () => {
  const project = createTempDir();
  made.push(project);
  const { store } = harness({ generation: 1 });
  const session = newSession(store, project);
  const clock = createFakeClock(START_MS);
  const asked: Record<string, unknown>[] = [];
  const policyFor = async (_session: unknown, options: Record<string, unknown>) => {
    const { signal: _signal, ...rest } = options;
    asked.push(rest);
    return { sandboxPolicy: { kind: 'test-policy' } };
  };
  const sandboxes = fixedSandboxBindings(createUnsandboxed({ protection: TEST_CHILD_UNPROTECTED, platform: process.platform, killGraceMs: 200 }));
  const settings = { rules: async () => RULES, sandboxNetwork: async () => 'deny' };
  const skills = { load: async () => ({ readDirectories: SKILL_DIRECTORIES }) };
  return { project, store, session, clock, asked, policyFor, sandboxes, settings, skills };
};

describe('the sandbox policy of a hook command', () => {
  it('is asked with the same options from the host as from the claim for the same session', async () => {
    const { project, store, session, clock, asked, policyFor, sandboxes, settings, skills } = setUp();
    const signal = new AbortController().signal;
    const commands = createHookCommands({
      store,
      tools: { envFor: async () => ENV, policyFor, recoveryContextFor: () => undefined, sandboxes, sessionState: () => undefined } as never,
      settings: settings as never,
      skills: skills as never,
      home: project,
      markerDir: project,
      shellHost: {} as never,
      clock,
      inspector: {} as never,
      owners: {} as never,
      drainIdleMs: () => 0,
      outboundNetwork: (() => undefined) as never,
      signal,
    });
    await commands.toolEnvironmentOf(session.id);
    const claim = {
      options: { tools: { sandboxes, policyFor }, store, settings, clock, home: project },
      env: ENV,
      control: { signal },
      run: { sessionId: session.id },
      skills: { readDirectories: SKILL_DIRECTORIES },
    };
    await withSessionCommands(claim as never, async () => undefined);
    const [fromHost, fromClaim] = asked;
    expect(asked).toHaveLength(2);
    expect(fromHost).toEqual(fromClaim);
    expect(fromHost).toMatchObject({ env: ENV, rules: RULES, readableDirectories: SKILL_DIRECTORIES, discoverGitConfig: true });
    expect(fromHost?.['ruleEnforcement']).toBeDefined();
  });
});
