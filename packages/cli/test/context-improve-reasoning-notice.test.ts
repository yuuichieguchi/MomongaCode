import { PLAN_PROFILES } from '@momonga/config';
import fs from 'node:fs';
import path from 'node:path';
import { loadUserModels } from '@momonga/config';
import { ensureMomongaDirs, momongaLayout, momongaPaths } from '@momonga/foundation';
import type { MomongaPaths } from '@momonga/foundation';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { contextImprove } from '../src/commands/context.ts';
import type { DaemonEntries } from '../src/daemon/entries.ts';
import { nodeFiles } from '../src/node-ports.ts';
import type { CliPorts } from '../src/ports.ts';
import { createShellPort } from '../src/program.ts';
import type { UpdatePorts } from '../src/update/ports.ts';
import { GITHUB_ENDPOINTS } from '../src/update/source.ts';
import { capabilitiesOf } from './fake-backend.ts';
import { freshHome } from './fresh-home.ts';
import { NO_HELPER } from './no-helper.ts';

const events: string[] = [];

vi.mock('../src/daemon/ensure-daemon.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/daemon/ensure-daemon.ts')>()),
  ensureCurrentDaemon: async () => undefined,
}));

vi.mock('../src/run/open-session.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/run/open-session.ts')>()),
  connectRuntime: () => ({ guidelines: async () => ({ current: null, guidelines: [] }), recordContextCharge: async () => undefined, close: async () => undefined }),
}));

vi.mock('../src/client/gateway-client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/client/gateway-client.ts')>()),
  createGatewayClient: () => ({ capabilitiesOf: async () => capabilitiesOf(), close: async () => undefined }),
}));

vi.mock('../src/eval/context-effects.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/eval/context-effects.ts')>()),
  nodeContextEffects: () => {
    events.push('bench started');
    throw new Error('stopped where the bench starts its first model request');
  },
}));

const UNDECLARED_REASONING = 'capabilities.reasoning is not declared, so no thinking form is known and the model is sent no thinking request';

const anthropicModel = (id: string, declared: boolean): Record<string, unknown> => ({
  id,
  capabilities: { contextWindow: 200_000, maxOutputTokens: 8192, ...(declared ? { reasoning: { control: 'thinking', form: 'adaptive', efforts: ['low', 'high'] } } : {}) },
});

const homeWith = async (models: readonly Record<string, unknown>[], roles?: Record<string, string>): Promise<MomongaPaths> => {
  const home = freshHome();
  const { settingsFile } = momongaLayout(home, process.platform, {});
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    settingsFile,
    JSON.stringify({ models: { connections: [{ adapter: 'anthropic', provider: 'anthropic', baseUrl: 'https://api.anthropic.com', apiKeySecret: 'anthropic-main', models }], ...(roles === undefined ? {} : { roles }) } }),
    { mode: 0o600 },
  );
  const paths = momongaPaths(home, process.platform, {});
  await ensureMomongaDirs(paths);
  return paths;
};

const noticeOf = async (home: string, own: string): Promise<string> => {
  const { resolved } = await loadUserModels({ planProfiles: PLAN_PROFILES, home, signal: new AbortController().signal });
  const model = [...resolved.models.values()].find((candidate) => candidate.ownName === own || candidate.canon.endsWith(own));
  const notice = model?.reasoningNotice;
  if (notice === undefined) throw new Error(`the fixture model ${own} carries no reasoning notice`);
  expect(notice).toContain(UNDECLARED_REASONING);
  return notice;
};

const portsOf = (home: string): CliPorts =>
  ({
    version: '9.9.9',
    home,
    cwd: home,
    platform: process.platform,
    env: {},
    terminal: undefined,
    clock: { now: () => Date.UTC(2026, 11, 2, 6, 30, 0), sleep: async () => undefined },
    uuid: () => 'abcdef12-0000-0000-0000-000000000000',
    stdout: { write: (text: string) => void events.push(`stdout:${text}`) },
    stderr: { write: (text: string) => void events.push(`stderr:${text}`) },
    files: nodeFiles,
    interrupt: new AbortController().signal,
  }) as unknown as CliPorts;

const improveAlone = async (paths: MomongaPaths): Promise<void> => {
  await contextImprove(portsOf(paths.home), paths, { seed: 0, yes: true, interrupt: new AbortController().signal }).then(
    () => undefined,
    (error: unknown) => void events.push(`failed:${error instanceof Error ? error.stack : String(error)}`),
  );
};

const warningLine = (notice: string): string => `stderr:momonga: warning: ${notice}\n`;

const beforeBench = (): string[] => events.slice(0, Math.max(0, events.indexOf('bench started')));

beforeEach(() => {
  events.length = 0;
});

describe('momonga context improve outside the terminal UI is a screen of its own (warnings once, design 3.7)', () => {
  it('an undeclared analysis model: prints its notice once, as a CLI warning, before the first model request', async () => {
    const paths = await homeWith([anthropicModel('model-a', false)]);
    const notice = await noticeOf(paths.home, 'model-a');

    await improveAlone(paths);

    expect(events, JSON.stringify(events)).toContain('bench started');
    expect(beforeBench().filter((event) => event === warningLine(notice))).toHaveLength(1);
    expect(events.filter((event) => event.includes(notice))).toHaveLength(1);
  });

  it('the analysis model decides: an undeclared analysis role beside a declared pinned model prints the role notice; the reverse, and all declared, print none', async () => {
    const roleUndeclared = await homeWith([anthropicModel('model-a', true), anthropicModel('model-b', false)], { analysis: 'anthropic/model-b' });
    const notice = await noticeOf(roleUndeclared.home, 'model-b');
    await improveAlone(roleUndeclared);
    const printedForRole = events.splice(0);

    await improveAlone(await homeWith([anthropicModel('model-a', false), anthropicModel('model-b', true)], { analysis: 'anthropic/model-b' }));
    const printedForPinned = events.splice(0);

    await improveAlone(await homeWith([anthropicModel('model-a', true)]));
    const printedDeclared = events.splice(0);

    expect(printedForRole, JSON.stringify(printedForRole)).toContain('bench started');
    expect(printedForRole.filter((event) => event === warningLine(notice))).toHaveLength(1);
    expect(printedForPinned, JSON.stringify(printedForPinned)).toContain('bench started');
    expect(printedForPinned.filter((event) => event.includes('capabilities.reasoning'))).toEqual([]);
    expect(printedDeclared, JSON.stringify(printedDeclared)).toContain('bench started');
    expect(printedDeclared.filter((event) => event.includes('capabilities.reasoning'))).toEqual([]);
  });
});

const shellPortOf = (home: string) =>
  createShellPort({
    ports: portsOf(home),
    entries: {} as DaemonEntries,
    update: () => ({ ports: { self: { kind: 'script', execPath: '/node', script: '/main.js' } } as unknown as UpdatePorts, build: { repo: undefined, teamId: undefined, publicKey: undefined }, endpoints: GITHUB_ENDPOINTS }),
    interrupt: new AbortController().signal,
    helper: NO_HELPER,
    entryIo: (args) => ({ argv: [...args] }) as never,
    complete: () => undefined,
  });

type ShownIo = { write(text: string): void; signal: AbortSignal; markWarningsShown(messages: readonly string[]): Promise<readonly string[]> };

describe('/context improve inside the terminal UI prints only what the screen has not shown (warnings once, design 3.7)', () => {
  it('asks the screen with the notice and prints what it gives: the first run prints it, a second run on the same screen prints nothing', async () => {
    const paths = await homeWith([anthropicModel('model-a', false)]);
    const notice = await noticeOf(paths.home, 'model-a');
    const shownOnScreen = new Set<string>();
    const asked: (readonly string[])[] = [];
    const written: string[] = [];
    const io: ShownIo = {
      write: (text) => void written.push(text),
      signal: new AbortController().signal,
      markWarningsShown: async (messages) => {
        asked.push(messages);
        const fresh = messages.filter((message) => !shownOnScreen.has(message));
        fresh.forEach((message) => shownOnScreen.add(message));
        return fresh;
      },
    };
    const port = shellPortOf(paths.home);

    await port.run(['context', 'improve', '--yes'], io as never);
    const first = written.splice(0).join('');
    await port.run(['context', 'improve', '--yes'], io as never);
    const second = written.splice(0).join('');

    expect(events.filter((event) => event === 'bench started'), first + second).toHaveLength(2);
    expect(asked).toEqual([[notice], [notice]]);
    expect(first.split(`momonga: warning: ${notice}\n`)).toHaveLength(2);
    expect(second).not.toContain(notice);
  });

  it('prints nothing when the screen already showed the notice, as after a run that used the model', async () => {
    const paths = await homeWith([anthropicModel('model-a', false)]);
    const notice = await noticeOf(paths.home, 'model-a');
    const asked: (readonly string[])[] = [];
    const written: string[] = [];
    const io: ShownIo = {
      write: (text) => void written.push(text),
      signal: new AbortController().signal,
      markWarningsShown: async (messages) => {
        asked.push(messages);
        return [];
      },
    };

    await shellPortOf(paths.home).run(['context', 'improve', '--yes'], io as never);

    expect(events, written.join('')).toContain('bench started');
    expect(asked).toEqual([[notice]]);
    expect(written.join('')).not.toContain(notice);
  });
});
