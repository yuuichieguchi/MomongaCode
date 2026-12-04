import { describe, expect, it } from 'vitest';
import { KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { frame as runFrame } from '../tui-harness.tsx';
import { account } from '../fake-plan-gateway.tsx';
import type { FakePlanOptions } from '../fake-plan-gateway.tsx';
import { terminalLocation } from '../fake-terminal-pane.ts';
import type { FakeTerminalAttachment } from '../fake-terminal-pane.ts';
import { inputLineOf, shows, startAtRealTiming } from './keys-shown-screen.tsx';
import type { AtRealTiming, Shown, StartGiven } from './keys-shown-screen.tsx';
import { HOME_SUGGESTIONS } from '../../src/tui/screen/home.tsx';
import { runView } from '../fake-backend.ts';
import { freshPlace } from './settings-harness.tsx';
import { CTRL_X, ESC, TOGGLE, borderRowOf, childCell, click, focusPane, inputsOf, shownPane, startWithLivePane, takes } from './terminal-pane-harness.ts';

const DA1_REPLY = `${ESC}[?1;2c`;
const ALLOW = { optionId: 'o1', name: 'Allow once', kind: 'allow_once' };
const REJECT = { optionId: 'o3', name: 'Reject once', kind: 'reject_once' };
const QWEN = 'ollama/qwen3.8:27b';
const OPTIONS: FakePlanOptions = { session: { model: QWEN }, models: [QWEN], billing: { [QWEN]: 'local' }, accounts: [account()], dismissed: { 'invite:chatgpt': 'x' } };

type Raised = { readonly started: AtRealTiming; readonly attachment: FakeTerminalAttachment };

type LayerUser = {
  readonly name: string;
  readonly options?: () => FakePlanOptions;
  readonly extra?: StartGiven['extra'];
  readonly rows?: number;
  readonly childInputs?: number;
  readonly hiddenWhileFocused?: true;
  readonly releasedOnReturn?: true;
  readonly raise: (raised: Raised) => Promise<void>;
  readonly raiseFocused?: (raised: Raised) => Promise<void>;
  readonly shown: Shown;
  readonly ownKey: string;
  readonly acted: (raised: Raised) => boolean;
};

const line = (raised: Raised): string => inputLineOf(raised.started.frameNow(), 140);

const askApproval = (started: AtRealTiming): void => {
  started.backend.emit(runFrame({ type: 'tool.call', callId: 'c1', providerCallId: 'c1', name: 'Write', kind: 'edit', title: 'Write out.txt', rawInput: { file_path: 'out.txt', content: 'x' } }));
  started.backend.emit(runFrame({ type: 'tool.permission.requested', approvalId: 'ap1', callId: 'c1', subjectDigest: 'd', reason: 'edits require approval', options: [ALLOW, REJECT], shown: { title: 'approval', input: {} } }));
};

const withToolRow = async (started: AtRealTiming): Promise<void> => {
  await started.submit('long task');
  await started.until(() => started.backend.started.length === 1, 'the run started');
  started.backend.emit(runFrame({ type: 'tool.call', callId: 'c9', providerCallId: 'c9', name: 'Bash', kind: 'execute', title: 'Bash printf toolrowzq', rawInput: { command: 'printf toolrowzq' } }));
  started.backend.emit(runFrame({ type: 'tool.completed', callId: 'c9', status: 'completed', output: Array.from({ length: 30 }, (_, index) => `toolout ${index}`).join('\n') }));
  await started.untilShown('toolout 29');
  await started.settled();
};

const clickOn = async (started: AtRealTiming, text: string): Promise<void> => {
  const rows = started.frameNow().split('\n');
  const row = rows.findIndex((each) => each.includes(text));
  const col = (rows[row] ?? '').indexOf(text);
  started.oneWrite(click({ col: col + 2, row: row + 1 }));
  await started.settled();
};

const EXPAND_ROW = '… +';
const LIST_CHOSEN = 'up or down: move · enter: open';

const TOOL_VIEW_SHOWN = (frame: string): boolean => frame.includes('toolout 0') && !frame.includes('· Bash printf toolrowzq');

const settingsOptions = (): FakePlanOptions => {
  const place = freshPlace();
  return { ...OPTIONS, settingsPlace: { home: place.home, projectDir: place.project } };
};

const USERS: readonly LayerUser[] = [
  {
    name: '15 the editor (draft)',
    raise: async ({ started }) => void (await started.step('draftzq', 'draftzq')),
    shown: 'draftzq',
    ownKey: 'x',
    acted: (raised) => line(raised).includes('draftzqx'),
  },
  {
    name: '12 the ! shell draft',
    raise: async ({ started }) => {
      await started.step('!', (frame) => inputLineOf(frame, 140).includes('!') || frame.includes('shell'));
      await started.step('lsq', 'lsq');
    },
    shown: 'lsq',
    ownKey: 'x',
    acted: (raised) => line(raised).includes('lsqx'),
  },
  {
    name: '13 the slash menu',
    raise: async ({ started }) => void (await started.step('/mod', '/model')),
    shown: '/mod',
    ownKey: KEYS.tab,
    acted: (raised) => line(raised).startsWith('/mode'),
  },
  {
    name: '10 the sidebar (focused rows; typing returns to the input)',
    raise: async ({ started }) => {
      started.app.stdin.write(`${CTRL_X}s`);
      await started.settled();
    },
    shown: 'Settings',
    ownKey: 'x',
    acted: (raised) => line(raised).includes('x'),
  },
  {
    name: '5 a pick list (/mode)',
    raise: async ({ started }) => {
      await started.submit('/mode');
      await started.untilShown('Permission mode');
      await started.settled();
    },
    shown: 'Permission mode',
    ownKey: KEYS.escape,
    acted: (raised) => !raised.started.frameNow().includes('Permission mode'),
  },
  {
    name: '7 the agent inspector',
    raise: async ({ started }) => {
      await started.submit('/inspect');
      await started.untilShown('AGENT INSPECTOR');
      await started.settled();
    },
    shown: 'AGENT INSPECTOR',
    ownKey: KEYS.escape,
    acted: (raised) => !raised.started.frameNow().includes('AGENT INSPECTOR'),
  },
  {
    name: '9 the tool approval (prompt panel)',
    raise: async ({ started }) => {
      await started.submit('long task');
      await started.until(() => started.backend.started.length === 1, 'the run started');
      askApproval(started);
      await started.untilShown('Permission requested: Write out.txt');
      await started.settled();
    },
    shown: 'Permission requested: Write out.txt',
    ownKey: '1',
    acted: (raised) => raised.started.backend.calls.some((call) => call.startsWith('approve:ap1')),
  },
  {
    name: '6 the /config settings screen',
    options: settingsOptions,
    raise: async ({ started }) => {
      await started.submit('/config');
      await started.untilShown('Settings   General   Advanced');
      await started.settled();
    },
    raiseFocused: async ({ started, attachment }) => {
      await focusPane(started, attachment);
      await clickOn(started, 'Settings');
      await started.untilShown('Settings   General   Advanced');
      await started.settled();
    },
    shown: 'Settings   General   Advanced',
    ownKey: KEYS.escape,
    acted: (raised) => !raised.started.frameNow().includes('Settings   General   Advanced'),
  },
  {
    name: '4 the tool-output viewer',
    raise: async ({ started }) => {
      await withToolRow(started);
      started.app.stdin.write(KEYS.ctrlO);
      await started.untilShown(TOOL_VIEW_SHOWN);
      await started.settled();
    },
    raiseFocused: async ({ started, attachment }) => {
      await withToolRow(started);
      await focusPane(started, attachment);
      await clickOn(started, EXPAND_ROW);
      await started.untilShown(TOOL_VIEW_SHOWN);
      await started.settled();
    },
    shown: TOOL_VIEW_SHOWN,
    ownKey: KEYS.escape,
    acted: (raised) => !TOOL_VIEW_SHOWN(raised.started.frameNow()),
  },
  {
    name: '11 the list of views (agents)',
    raise: async ({ started }) => {
      await started.submit('long task');
      await started.until(() => started.backend.started.length === 1, 'the run started');
      started.backend.following().onChildStarted('reviewer', 'child-1', 0, 'scripted/scripted-model', undefined);
      started.app.stdin.write(`${CTRL_X}b`);
      await started.untilShown('reviewer · starting');
      await started.settled();
      started.app.stdin.write(KEYS.down);
      await started.untilShown(LIST_CHOSEN);
      await started.settled();
    },
    shown: LIST_CHOSEN,
    releasedOnReturn: true,
    ownKey: `${KEYS.down}${KEYS.enter}`,
    childInputs: 2,
    acted: (raised) => raised.started.frameNow().includes('Subagent reviewer'),
  },
  {
    name: '16 the home cards of the empty conversation',
    options: () => ({}),
    extra: { startup: { version: '0.5.0', home: '/tmp' } },
    rows: 70,
    raise: async ({ started }) => void (await started.untilShown('What shall we build')),
    shown: 'What shall we build',
    ownKey: `${KEYS.tab}${KEYS.enter}`,
    childInputs: 2,
    acted: (raised) => line(raised).includes(HOME_SUGGESTIONS[0]?.label ?? 'no label'),
  },
  {
    name: '14 the prompt suggestion ghost',
    options: () => ({ ...OPTIONS, suggest: async () => 'run the tests' }),
    raise: async ({ started }) => {
      await started.submit('fix the test');
      await started.until(() => started.backend.started.length === 1, 'the run started');
      started.backend.emit(runFrame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: 'Fixed it.' }));
      started.backend.emit(runFrame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
      started.backend.finish(runView({ id: 'run-1', ordinal: 1 }));
      await started.untilShown('right or tab accept suggestion');
      await started.settled();
    },
    shown: 'right or tab accept suggestion',
    hiddenWhileFocused: true,
    ownKey: KEYS.tab,
    acted: (raised) => line(raised) === 'run the tests',
  },
];

const suspended = async (started: AtRealTiming): Promise<void> => {
  started.oneWrite(DA1_REPLY);
  started.app.stdin.write('\u001a');
  await started.until(() => started.terminal.kills.length === 1, 'the stop');
};

const viewerShown = (started: AtRealTiming, user: LayerUser): boolean => shows(user.shown)(started.frameNow());

describe('section 5: every user of the shared key layer with a live pane', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  for (const user of USERS) {
    it(`${user.name}: with the pane shown unfocused its own key acts as before and Ctrl+Z still suspends; nothing reaches the child`, async () => {
      const started = await startWithLivePane({ options: user.options?.() ?? OPTIONS, ...(user.extra === undefined ? {} : { extra: user.extra }), ...(user.rows === undefined ? {} : { rows: user.rows }) });
      const attachment = await shownPane(started);
      const raised = { started, attachment };
      await user.raise(raised);
      expect(viewerShown(started, user)).toBe(true);
      started.app.stdin.write(user.ownKey);
      await started.until(() => user.acted(raised), 'the screen acted');
      await suspended(started);
      expect(inputsOf(attachment)).toEqual([]);
      expect(takes(attachment)).toBe(0);
      started.app.unmount();
    });

    it(`${user.name}: with the pane focused and the screen raised, the screen is drawn and takes no key (its own key, Ctrl+C and Ctrl+Z reach the child); after ctrl+x t the screen takes it`, async () => {
      const started = await startWithLivePane({ options: user.options?.() ?? OPTIONS, ...(user.extra === undefined ? {} : { extra: user.extra }), ...(user.rows === undefined ? {} : { rows: user.rows }) });
      const attachment = await shownPane(started);
      const raised = { started, attachment };
      const keyInputs = user.childInputs ?? 1;
      if (user.raiseFocused === undefined) {
        await user.raise(raised);
        expect(viewerShown(started, user)).toBe(true);
        started.oneWrite(click(childCell(started.frameNow(), 4, 4)));
        await started.until(() => takes(attachment) === 1, 'focused by a press');
        await started.settled();
      } else await user.raiseFocused(raised);
      expect(viewerShown(started, user)).toBe(user.hiddenWhileFocused === undefined);
      expect(borderRowOf(started.frameNow())).toBeGreaterThan(0);
      started.app.stdin.write(user.ownKey);
      await started.until(() => inputsOf(attachment).length === keyInputs, 'the key reached the child');
      await started.settled();
      expect(user.acted(raised)).toBe(false);
      expect(viewerShown(started, user)).toBe(user.hiddenWhileFocused === undefined);
      started.app.stdin.write('\u0003');
      started.app.stdin.write('\u001a');
      await started.until(() => inputsOf(attachment).length === keyInputs + 2, 'Ctrl+C and Ctrl+Z reached the child');
      expect(inputsOf(attachment).slice(-2)).toEqual(['\u0003', '\u001a']);
      expect(started.terminal.kills).toEqual([]);
      expect(viewerShown(started, user)).toBe(user.hiddenWhileFocused === undefined);
      started.app.stdin.write(TOGGLE);
      await started.settled();
      if (user.releasedOnReturn !== undefined) {
        expect(viewerShown(started, user)).toBe(false);
        await started.step('returnedzq', 'returnedzq');
        expect(inputsOf(attachment)).toHaveLength(keyInputs + 2);
        started.app.unmount();
        return;
      }
      expect(viewerShown(started, user)).toBe(true);
      started.app.stdin.write(user.ownKey);
      await started.until(() => user.acted(raised), 'the screen acted after ctrl+x t');
      expect(inputsOf(attachment)).toHaveLength(keyInputs + 2);
      started.app.unmount();
    });
  }
});

describe('section 5: Ctrl+C keeps its meaning beside an unfocused pane', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  it('Ctrl+C clears the draft as before and nothing reaches the child; focused, it is sent as \\x03 and the draft stays', async () => {
    const started = await startWithLivePane({ options: OPTIONS });
    const attachment = await shownPane(started);
    await started.step('clearzq', 'clearzq');
    started.app.stdin.write(KEYS.ctrlC);
    await started.untilShown((frame) => !inputLineOf(frame, 140).includes('clearzq'));
    await started.step('keepzq', 'keepzq');
    started.oneWrite(click(childCell(started.frameNow(), 4, 4)));
    await started.until(() => takes(attachment) === 1, 'focused');
    await started.settled();
    started.app.stdin.write(KEYS.ctrlC);
    await started.until(() => inputsOf(attachment).length === 1, 'sent');
    await started.settled();
    expect(inputsOf(attachment)).toEqual(['\u0003']);
    expect(inputLineOf(started.frameNow(), 140)).toContain('keepzq');
    started.app.unmount();
  });
});

describe('section 5: users that have no pane (no session yet), each with the pane answered live for its session', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  it('3 the folder trust question: takes its keys, no terminal is looked up while it is shown, Ctrl+Z suspends', async () => {
    const started = await startAtRealTiming({ options: { ...OPTIONS, trust: { path: '/work/project', decision: null } }, ready: 'Do you trust the files in /work/project?', prepare: (backend) => backend.terminal.answerLookup('session-1', { kind: 'live', location: terminalLocation('t1') }) });
    expect(started.backend.terminal.lookups).toEqual([]);
    started.app.stdin.write(`2${KEYS.enter}`);
    await started.until(() => started.backend.calls.some((call) => call.startsWith('trust:')), 'trust answered');
    await suspended(started);
    started.app.unmount();
  });

  it('8 the welcome list: no terminal is looked up, ctrl+x t does nothing there, Ctrl+Z suspends', async () => {
    const started = await startAtRealTiming({ options: { models: [], accounts: [], callbackArrives: false }, ready: 'Continue with ChatGPT' });
    started.app.stdin.write(TOGGLE);
    await started.settled();
    expect(started.backend.terminal.lookups).toEqual([]);
    expect(started.backend.terminal.opens).toEqual([]);
    expect(started.frameNow()).toContain('Continue with ChatGPT');
    await suspended(started);
    started.app.unmount();
  });

  it('17 the pre-render typing buffer: text typed before the first frame reaches the draft, not a pane; Ctrl+Z suspends', async () => {
    const started = await startAtRealTiming({ options: OPTIONS, early: 'earlyzq', prepare: (backend) => backend.terminal.answerLookup('session-1', { kind: 'live', location: terminalLocation('t1') }) });
    await started.untilShown('earlyzq');
    expect(inputLineOf(started.frameNow(), 160)).toContain('earlyzq');
    await suspended(started);
    started.app.unmount();
  });
});

describe('section 5, 18: mouse claims above and below the pane', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  it('sidebar-pointer: a click on a sidebar row outside the pane opens it as before', async () => {
    const started = await startWithLivePane({ options: settingsOptions() });
    const attachment = await shownPane(started);
    await clickOn(started, 'Settings');
    await started.untilShown('Settings   General   Advanced');
    expect(takes(attachment)).toBe(0);
    started.app.unmount();
  });

  it('input-caret: a press on the input below the pane places the caret; a press inside the pane only focuses the pane', async () => {
    const started = await startWithLivePane({ options: OPTIONS });
    const attachment = await shownPane(started);
    await started.step('helloq', 'helloq');
    const rows = started.frameNow().split('\n');
    const row = rows.findIndex((each) => each.includes('helloq'));
    const col = (rows[row] ?? '').indexOf('helloq');
    started.oneWrite(click({ col: col + 1, row: row + 1 }));
    await started.settled();
    await started.step('X', 'Xhelloq');
    started.oneWrite(click(childCell(started.frameNow(), 4, 4)));
    await started.until(() => takes(attachment) === 1, 'focused');
    await started.settled();
    expect(line({ started, attachment })).toContain('Xhelloq');
    expect(inputsOf(attachment)).toEqual([]);
    started.app.unmount();
  });

  it('prompt-pointer: a click on the approval panel answers it; a click inside the pane only focuses the pane', async () => {
    const started = await startWithLivePane({ options: OPTIONS });
    const attachment = await shownPane(started);
    await started.submit('long task');
    await started.until(() => started.backend.started.length === 1, 'the run started');
    askApproval(started);
    await started.untilShown('Reject once');
    await started.settled();
    started.oneWrite(click(childCell(started.frameNow(), 4, 4)));
    await started.until(() => takes(attachment) === 1, 'focused');
    await started.settled();
    expect(started.backend.calls.filter((call) => call.startsWith('approve:'))).toEqual([]);
    await clickOn(started, 'Reject once');
    await started.until(() => started.backend.calls.some((call) => call.startsWith('approve:ap1')), 'answered by the click');
    started.app.unmount();
  });

  it('tool-view: a click on a tool row outside the pane opens the viewer as before; a click inside the pane does not', async () => {
    const started = await startWithLivePane({ options: OPTIONS });
    const attachment = await shownPane(started);
    await withToolRow(started);
    started.oneWrite(click(childCell(started.frameNow(), 4, 4)));
    await started.until(() => takes(attachment) === 1, 'focused');
    await started.settled();
    expect(TOOL_VIEW_SHOWN(started.frameNow())).toBe(false);
    await clickOn(started, EXPAND_ROW);
    await started.untilShown(TOOL_VIEW_SHOWN);
    started.app.unmount();
  });

  it('agent-list: a click on a row of the list of views opens it as before; a click inside the pane only focuses the pane', async () => {
    const started = await startWithLivePane({ options: OPTIONS });
    const attachment = await shownPane(started);
    await started.submit('long task');
    await started.until(() => started.backend.started.length === 1, 'the run started');
    started.backend.following().onChildStarted('reviewer', 'child-1', 0, 'scripted/scripted-model', undefined);
    started.app.stdin.write(`${CTRL_X}b`);
    await started.untilShown('reviewer · starting');
    await started.settled();
    started.oneWrite(click(childCell(started.frameNow(), 4, 4)));
    await started.until(() => takes(attachment) === 1, 'focused');
    await started.settled();
    expect(started.frameNow()).not.toContain('Subagent reviewer');
    await clickOn(started, 'reviewer · starting');
    await started.untilShown('Subagent reviewer');
    expect(inputsOf(attachment)).toEqual([]);
    started.app.unmount();
  });

  it('transcript: the wheel over the conversation scrolls it, the wheel over the pane scrolls only the pane', async () => {
    const started = await startWithLivePane({ options: OPTIONS });
    const attachment = await shownPane(started);
    await started.submit('long task');
    await started.until(() => started.backend.started.length === 1, 'the run started');
    started.backend.emit(runFrame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: Array.from({ length: 60 }, (_, index) => `transcript-row-${index}`).join('\n\n') } as never));
    await started.untilShown('transcript-row-59');
    await started.settled();
    const before = started.frameNow();
    started.oneWrite(`${ESC}[<64;${childCell(before, 4, 4).col};${childCell(before, 4, 4).row}M`);
    await started.settled();
    expect(started.frameNow().split('\n').slice(0, borderRowOf(before))).toEqual(before.split('\n').slice(0, borderRowOf(before)));
    started.oneWrite(`${ESC}[<64;${childCell(before, 4, 4).col};3M`);
    await started.untilShown((frame) => frame.split('\n').slice(0, borderRowOf(before)).join('\n') !== before.split('\n').slice(0, borderRowOf(before)).join('\n'));
    expect(inputsOf(attachment)).toEqual([]);
    started.app.unmount();
  });
});
