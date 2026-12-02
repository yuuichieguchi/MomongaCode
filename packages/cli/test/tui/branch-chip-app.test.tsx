import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SCRIPTED_MODEL, createTempDir } from '@momonga/testkit';
import type { PublicRunEvent } from '@momonga/protocol';
import type { RunEventFrame } from '../../src/client/runtime-client.ts';
import { HANDOVER_FORMAT } from '../../src/handover/record.ts';
import type { TuiRecord } from '../../src/handover/record.ts';
import { startRecorded } from '../client/client-fixtures.ts';
import { SESSION, runView } from '../fake-backend.ts';
import type { FakeConversation } from '../fake-backend.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS, untilFrame } from '../ink-helpers.ts';
import type { Instance } from '../ink-helpers.ts';
import { frame } from '../tui-harness.tsx';
import { startSurfaces } from './surface-harness.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const projectOn = (branch: string) => {
  const root = createTempDir();
  roots.push(root);
  const cwd = path.join(root, 'chip-project');
  fs.mkdirSync(path.join(cwd, '.git'), { recursive: true });
  const checkout = (next: string): void => fs.writeFileSync(path.join(cwd, '.git', 'HEAD'), `ref: refs/heads/${next}\n`);
  checkout(branch);
  return { cwd, checkout };
};

const chipOf = (app: Instance, branch: string): Promise<string> => untilFrame(app, `⑂ ${branch}`);

const typed = async (app: Instance, text: string): Promise<void> => {
  app.stdin.write(text);
  await untilFrame(app, text);
};

const NOW = 10_000_000_000;

const conversationIn = (cwd: string): FakeConversation => {
  const id = 'aaaaaaaa11111111';
  const frames: RunEventFrame[] = [
    { type: 'user.message', text: 'fix the login bug' },
    { type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: 'It is fixed.' },
    { type: 'run.status', from: 'RUNNING', to: 'COMPLETED' },
  ].map((event, index) => ({ id: index + 1, event: event.type, data: { runId: `${id}-run`, sessionId: id, step: 1, createdAt: 1000, id: index + 1, seq: index + 1, ...event } as PublicRunEvent }));
  return { session: { id, createdAt: NOW - 1000, model: SESSION.model, cwd }, firstPrompt: 'fix the login bug', runs: [{ id: `${id}-run`, frames }] };
};

const adopted = (sessionId: string): TuiRecord =>
  ({
    format: HANDOVER_FORMAT,
    fromVersion: '1.2.3',
    toVersion: '1.2.4',
    session: sessionId,
    lastSeq: {},
    kind: 'tui',
    neg: 'kitty',
    hint: 'shift+enter',
    size: { columns: 120, rows: 40 },
    input: { text: '', cursor: 0, historyIndex: null },
    attachments: [],
    notes: [],
  }) as TuiRecord;

describe('when the branch chip reads .git/HEAD', () => {
  it('reads at start for a folder already trusted', async () => {
    const { cwd } = projectOn('main');
    const { app } = startSurfaces({ reply: undefined, backend: { session: { cwd } } });
    await chipOf(app, 'main');
    app.unmount();
  });

  it('reads at the start of a handover adoption', async () => {
    const { cwd } = projectOn('adopted-branch');
    const conversation = conversationIn(cwd);
    const started = startRecorded({ session: { cwd }, conversations: [conversation] }, { now: () => NOW, adoption: { record: adopted(conversation.session.id), attached: () => undefined } });
    await untilFrame(started.app, 'It is fixed.');
    await chipOf(started.app, 'adopted-branch');
    started.app.unmount();
  });

  it('reads again at the end of a root run', async () => {
    const { cwd, checkout } = projectOn('main');
    const started = startSurfaces({ reply: undefined, backend: { session: { cwd } } });
    await untilFrame(started.app, 'ctrl+j: new line');
    await chipOf(started.app, 'main');
    await started.backend.called(`memory-judgements:${cwd}`);
    await typed(started.app, 'go');
    started.app.stdin.write(KEYS.enter);
    await vi.waitFor(() => expect(started.backend.started.map((run) => run.text)).toEqual(['go']));
    await untilFrame(started.app, 'esc to cancel');
    checkout('after-run');
    started.backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    started.backend.finish(runView());
    await chipOf(started.app, 'after-run');
    started.app.unmount();
  });

  it('does not read at the end of a subagent run alone, and reads at the end of its root run', async () => {
    const { cwd, checkout } = projectOn('main');
    const started = startSurfaces({ reply: undefined, backend: { session: { cwd } } });
    await untilFrame(started.app, 'ctrl+j: new line');
    await chipOf(started.app, 'main');
    await started.backend.called(`memory-judgements:${cwd}`);
    await typed(started.app, 'go');
    started.app.stdin.write(KEYS.enter);
    await vi.waitFor(() => expect(started.backend.started.map((run) => run.text)).toEqual(['go']));
    await untilFrame(started.app, 'esc to cancel');
    const follow = started.backend.following();
    follow.onChildStarted?.('reviewer', 'child-1', 0, SCRIPTED_MODEL, undefined);
    await untilFrame(started.app, 'reviewer: starting');
    checkout('after-child');
    follow.onChildEnded?.('reviewer', 'child-1', { kind: 'finished', run: runView({ id: 'child-1', status: 'COMPLETED' }) });
    await untilFrame(started.app, (shown) => !shown.includes('reviewer: starting'));
    await typed(started.app, 'still');
    expect(started.app.lastFrame()).toContain('⑂ main');
    expect(started.app.frames.join('\n')).not.toContain('⑂ after-child');
    started.backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    started.backend.finish(runView());
    await chipOf(started.app, 'after-child');
    started.app.unmount();
  });

  it('reads again on a focus-in report', async () => {
    const { cwd, checkout } = projectOn('main');
    const { app, terminal } = startSurfaces({ reply: undefined, backend: { session: { cwd } } });
    await chipOf(app, 'main');
    checkout('focused');
    terminal.emit({ type: 'focus', direction: 'in' });
    await chipOf(app, 'focused');
    app.unmount();
  });

  it('reads again after /clear', async () => {
    const { cwd, checkout } = projectOn('main');
    const { app, backend } = startSurfaces({ reply: undefined, backend: { session: { cwd } } });
    await untilFrame(app, 'ctrl+j: new line');
    await chipOf(app, 'main');
    await backend.called(`memory-judgements:${cwd}`);
    checkout('cleared');
    await typed(app, '/clear');
    app.stdin.write(KEYS.enter);
    await chipOf(app, 'cleared');
    app.unmount();
  });

  it('reads again after /resume of a session of this folder', async () => {
    const { cwd, checkout } = projectOn('main');
    const { app, backend } = startSurfaces({ reply: undefined, backend: { session: { cwd }, conversations: [conversationIn(cwd)] } });
    await untilFrame(app, 'ctrl+j: new line');
    await chipOf(app, 'main');
    await backend.called(`memory-judgements:${cwd}`);
    checkout('resumed');
    await typed(app, '/resume aaaaaaaa');
    app.stdin.write(KEYS.enter);
    await untilFrame(app, 'It is fixed.');
    await chipOf(app, 'resumed');
    app.unmount();
  });

  it('reads nothing on a focus-in before the folder is trusted, and reads once it is', async () => {
    const { cwd, checkout } = projectOn('early');
    const { app, terminal } = startSurfaces({ reply: undefined, backend: { session: { cwd }, trust: { path: cwd, decision: null } } });
    await untilFrame(app, 'Do you trust the files in');
    terminal.emit({ type: 'focus', direction: 'in' });
    await untilFrame(app, 'Do you trust the files in');
    expect(app.frames.join('\n')).not.toContain('⑂');
    checkout('trusted');
    app.stdin.write(KEYS.enter);
    await chipOf(app, 'trusted');
    expect(app.frames.join('\n')).not.toContain('⑂ early');
    app.unmount();
  });
});
