import { describe, expect, it, vi } from 'vitest';
import { defaultTuiSettings } from '@momonga/config';
import { pollUntil } from '@momonga/testkit';
import type { ActiveSessionView, PeerMessageView } from '@momonga/protocol';
import {
  formatActiveSessions,
  formatPeerMessages,
  formatSendSessionMessageResult,
  parseInboundSetting,
  parseSessionNameInput,
} from '../src/commands/sessions.ts';
import { UsageError } from '../src/usage-error.ts';
import { createTranscriptStore } from '../src/tui/screen/store.ts';
import { DEFAULT_KEY_TABLE } from '../src/tui/keys/table.ts';
import { NO_A11Y } from '../src/tui/screen/a11y.ts';
import { rowsOfEntry } from '../src/tui/screen/entry-rows.ts';
import { foldLiveEvent, foldReplayedEvent, promptDisplayText } from '../src/tui/transcript.ts';
import { TUI_TEST_TIMEOUT_MS, untilFrame } from './ink-helpers.ts';
import { SESSION, runView } from './fake-backend.ts';
import { frame, runStarted, start } from './tui-harness.tsx';
import { contextOf, runSlash } from './tui/slash-context.ts';
import { plainOf } from './tui/screen-fakes.ts';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const ACTIVE: ActiveSessionView[] = [
  {
    id: 'sess-a',
    name: 'worker-a',
    summary: 'fix bug',
    cwd: '/work/a',
    state: 'running',
    relation: 'peer',
    inbound: 'auto',
    permissionMode: 'manual',
    createdAt: 100,
    updatedAt: 200,
  },
  {
    id: 'sess-r',
    name: null,
    summary: 'private session',
    cwd: '/work/b',
    state: 'idle',
    relation: 'peer',
    inbound: 'refuse',
    permissionMode: 'plan',
    createdAt: 100,
    updatedAt: 150,
  },
];

const HELD_MSG: PeerMessageView = {
  id: 'pm-1',
  fromSessionId: 'sess-x',
  fromName: 'alice',
  fromCwd: '/work/other',
  fromRunId: 'run-x',
  toSessionId: SESSION.id,
  delivery: 'steer',
  text: 'sync schema changes',
  state: 'held',
  tainted: false,
  trusted: true,
  reason: 'sender folder differs',
  createdAt: 100,
  settledAt: null,
};

describe('sessions formatters & validators', () => {
  it('formats active sessions including inbound=refuse and peer messages', () => {
    expect(formatActiveSessions([])).toBe('no live sessions');
    const rendered = formatActiveSessions(ACTIVE);
    expect(rendered).toContain('sess-a');
    expect(rendered).toContain('worker-a');
    expect(rendered).toContain('inbound=refuse');

    expect(formatPeerMessages([])).toBe('no session messages');
    expect(formatPeerMessages([HELD_MSG])).toContain('pm-1');
    expect(formatPeerMessages([HELD_MSG])).toContain('sync schema changes');

    expect(formatSendSessionMessageResult({ id: 'm1', outcome: 'delivered', toSessionId: 'sess-a', toName: 'worker-a' })).toContain('delivered message m1');
    expect(formatSendSessionMessageResult({ id: 'm2', outcome: 'held', toSessionId: 'sess-a', toName: null, reason: 'policy' })).toContain('held message m2');
  });

  it('validates inbound settings and session names', () => {
    expect(parseInboundSetting('auto')).toBe('auto');
    expect(parseInboundSetting('refuse')).toBe('refuse');
    expect(parseInboundSetting('default')).toBeNull();
    expect(() => parseInboundSetting('bad')).toThrow(UsageError);

    expect(parseSessionNameInput('  my-label ', false)).toBe('my-label');
    expect(parseSessionNameInput('', true)).toBeNull();
    expect(() => parseSessionNameInput('', false)).toThrow(UsageError);
    expect(() => parseSessionNameInput('x', true)).toThrow(UsageError);
  });
});

describe('/sessions & /rename slash commands', () => {
  it('lists, sends, inspects messages, sets inbound, renames, and approves held messages', async () => {
    const { context, recorded, backend } = contextOf({}, { activeSessions: ACTIVE, peerMessages: [HELD_MSG] });

    await runSlash('sessions', '', context);
    expect(recorded.infos.at(-1)).toContain('worker-a');
    expect(recorded.infos.at(-1)).toContain('inbound=refuse');

    await runSlash('sessions', 'send --delivery queue worker-a please check tests', context);
    expect(backend.calls).toContain('session-send:worker-a:queue:please check tests');
    expect(recorded.infos.at(-1)).toContain('queued message');

    await runSlash('sessions', 'inbound hold', context);
    expect(backend.calls).toContain('session-inbound:hold');

    await runSlash('sessions', 'messages held', context);
    expect(recorded.infos.at(-1)).toContain('pm-1');

    await runSlash('sessions', 'approve pm-1', context);
    expect(backend.calls).toContain('peer-resolve:pm-1:accept');
    expect(recorded.infos.at(-1)).toContain('approved message pm-1');

    await runSlash('rename', 'main-agent', context);
    expect(backend.calls).toContain('session-rename:main-agent');
    expect(recorded.infos.at(-1)).toContain('session named main-agent');

    await runSlash('rename', '--clear', context);
    expect(backend.calls).toContain('session-rename:clear');
    expect(recorded.infos.at(-1)).toContain('cleared session name');
  });
});

describe('transcript peerSender formatting & TUI live notifications / idle auto-wake', () => {
  it('renders peerSender attribution prefix on incoming user.message', () => {
    const store = createTranscriptStore();
    const text = promptDisplayText({
      text: 'run the unit suite',
      peerSender: { sessionId: 'sess-sender-1234', name: 'alice', cwd: '/work/a', tainted: false, trusted: true },
    });
    expect(text).toBe('[from alice · /work/a] run the unit suite');

    foldLiveEvent(
      store,
      {
        id: 1,
        runId: 'run-1',
        sessionId: SESSION.id,
        seq: 1,
        step: 0,
        createdAt: 1,
        type: 'user.message',
        text: 'please check auth',
        peerSender: { sessionId: 'sess-sender', name: 'alice', cwd: '/work/a', tainted: false, trusted: true },
      },
      1,
    );
    expect(plainOf(store).entries).toContainEqual({ kind: 'user', text: '[from alice · /work/a] please check auth', peer: true });
  });

  it('marks steer and replayed peerSender messages as peer and renders them muted with ← prefix', () => {
    const store = createTranscriptStore();
    const peerSender = { sessionId: 'sess-sender', name: 'alice', cwd: '/work/a', tainted: false, trusted: true };
    foldLiveEvent(
      store,
      {
        id: 1,
        runId: 'run-1',
        sessionId: SESSION.id,
        seq: 1,
        step: 0,
        createdAt: 1,
        type: 'user.message',
        text: 'steer message',
        source: 'steer',
        peerSender,
      },
      1,
    );
    foldReplayedEvent(
      store,
      {
        id: 2,
        runId: 'run-2',
        sessionId: SESSION.id,
        seq: 1,
        step: 0,
        createdAt: 2,
        type: 'user.message',
        text: 'replayed message',
        peerSender,
      },
      1,
      () => {},
    );
    expect(plainOf(store).entries).toEqual([
      { kind: 'user', text: '[from alice · /work/a] steer message', peer: true },
      { kind: 'user', text: '[from alice · /work/a] replayed message', peer: true },
    ]);

    const directRows = rowsOfEntry({ kind: 'user', text: 'hello\nworld' }, 80, { keys: DEFAULT_KEY_TABLE, a11y: NO_A11Y });
    expect(directRows.map((row) => row.text)).toEqual(['> hello', '  world']);
    expect(directRows.map((row) => row.spans.map(([, , token]) => token))).toEqual([['user'], ['user']]);

    const peerRows = rowsOfEntry({ kind: 'user', text: '[from alice · /work/a] line1\nline2', peer: true }, 80, {
      keys: DEFAULT_KEY_TABLE,
      a11y: NO_A11Y,
    });
    expect(peerRows.map((row) => row.text)).toEqual(['← [from alice · /work/a] line1', '  line2']);
    expect(peerRows.map((row) => row.spans.map(([, , token]) => token))).toEqual([['notice'], ['notice']]);
  });

  it('displays held peer message notice with terminal bell and auto-follows woken run when idle', async () => {
    const { backend, app, terminal } = await start({}, {}, { columns: 200, rows: 60 });
    await runStarted(backend, app, 'initial prompt');
    backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    backend.finish(runView());
    await untilFrame(app, (now) => !now.includes('esc: stop') && /mode: \w+ \(shift\+tab\)/.test(now));
    await pollUntil(() => backend.calls.includes(`session-stream-open:${SESSION.id}`), { boundMs: 3000, description: 'session stream opened' });

    // Emit held peer message notice while TUI watches session stream.
    backend.emitPeerMessageHeld({
      type: 'peer.message.held',
      messageId: 'pm-99',
      fromSessionId: 'sess-other',
      fromName: 'bob',
      fromCwd: '/work/other',
      preview: 'review diff',
      reason: 'sender folder differs',
    });
    const shown = await untilFrame(app, 'pm-99');
    expect(shown).toContain('bob (sess-other)');
    expect(shown).toContain('/sessions approve pm-99');
    if (defaultTuiSettings().notify !== 'off') {
      expect(terminal.bells.length).toBeGreaterThan(0);
    }

    // Simulate idle receiver woken externally: external run added + inbox.changed emitted.
    backend.addExternalRun(runView({ id: 'run-woken', status: 'QUEUED' }));
    await pollUntil(() => backend.followed.includes('run-woken'), { boundMs: 3000, description: 'followed run-woken' });
    backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED', runId: 'run-woken' }));
    backend.finish(runView({ id: 'run-woken' }));
    app.unmount();
  });
});
