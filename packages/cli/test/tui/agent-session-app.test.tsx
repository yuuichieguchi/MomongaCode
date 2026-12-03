import { SHIPPED_PLAN_PROFILES } from '@momonga/config';
import { stripVTControlCharacters } from 'node:util';
import { modelJobRefusal, modelRequestRefusal } from '@momonga/protocol';
import type { AgentSessionView } from '@momonga/protocol';
import { describe, expect, it, vi } from 'vitest';
import { SCRIPTED_MODEL } from '@momonga/testkit';
import { KEYS, TUI_TEST_TIMEOUT_MS, untilFrame, untilOutput } from '../ink-helpers.ts';
import { start } from '../tui-harness.tsx';
import type { TerminalEvent } from '../../src/tui/terminal/events.ts';
import { ALSO_START_LABEL, AGENT_MODE_PICKER_TITLE } from '../../src/tui/slash.ts';
import { EFFORT_PICKER_TITLE, SESSION_ONLY_LABEL } from '../../src/tui/commands/effort.ts';
import { agentChoicesNotKnownText } from '../../src/tui/agent-session.ts';
import { freshPlace } from './settings-harness.tsx';
import { startOnModedTerminal } from './terminal-app.tsx';
import type { TerminalApp } from './terminal-app.tsx';
import { fakeBackend } from '../fake-backend.ts';
import type { FakeBackendOptions } from '../fake-backend.ts';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const SIZE = { columns: 110, rows: 30 };
const shows = (text: string) => (lines: string[]): boolean => lines.some((line) => line.includes(text));
const gone = (text: string) => (lines: string[]): boolean => !lines.some((line) => line.includes(text));

const AGENT_MODEL = 'test-agent/agy';

const AGENT: AgentSessionView = {
  mode: 'default',
  usage: { used: 250, size: 1000 },
  commands: [{ name: 'review', description: 'review the changes', input: { hint: 'path' } }, { name: 'mode', description: 'agent mode command' }],
  configOptions: [
    { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Default', description: 'asks first' }, { value: 'plan', name: 'Plan' }, { value: 'yolo', name: 'Yolo' }] },
    { id: 'effort', name: 'Thinking', category: 'thought_level', type: 'select', currentValue: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
  ],
};

const opened = async (options: FakeBackendOptions = {}): Promise<TerminalApp> => {
  const place = freshPlace();
  const app = await startOnModedTerminal({ ...SIZE, screen: 'scrollback' }, { settingsPlace: { home: place.home, projectDir: place.project }, models: [SCRIPTED_MODEL, AGENT_MODEL], conversationModels: [AGENT_MODEL], session: { model: AGENT_MODEL, agent: AGENT }, ...options }, options.session?.model === SCRIPTED_MODEL ? undefined : { ready: 'tokens:' });
  await app.type('go', shows('go'), 'the prompt is typed');
  await app.type(KEYS.enter, () => true, 'the prompt is sent');
  await app.backend.called('openSession');
  return app;
};

describe('an agent session in the terminal', () => {
  it('shows the mode agy reports as the pill and the percent of the window it reported in the footer', async () => {
    const app = await opened();
    const screen = await app.type('', shows('context: 25%'), 'the footer shows the percent');
    expect(screen.some((line) => line.includes('Default'))).toBe(true);
    expect(screen.join('\n')).not.toContain('◇ manual');
    app.close();
  });

  it('follows the mode agy reports during the session', async () => {
    const app = await opened();
    app.backend.emitAgentState({ fact: 'mode', mode: 'plan' });
    await app.type('', shows('Plan'), 'the pill follows agy');
    app.close();
  });

  it('cycles agy\'s modes in agy\'s order with Shift+Tab and sends the mode to agy', async () => {
    const app = await opened();
    await app.type(KEYS.shiftTab, () => true, 'the key is pressed');
    await app.backend.called('agentMode:plan');
    expect(app.backend.calls).toContain('agentMode:plan');
    app.close();
  });

  it('sets a mode typed with /mode by the id or name agy gave it, and lists what agy reported when it is not one of them', async () => {
    const app = await opened();
    await app.type('/mode yolo', shows('/mode yolo'), 'typed');
    await app.type(KEYS.enter, () => true, 'sent');
    await app.backend.called('agentMode:yolo');
    await app.type('/mode nope', shows('/mode nope'), 'typed');
    const screen = await app.type(KEYS.enter, shows('available: default, plan, yolo'), 'the unknown mode is answered');
    expect(screen.join('\n')).toContain('unknown mode nope for');
    app.close();
  });

  it('sets the thinking level of this session from the ids agy reported with /effort <id> --session', async () => {
    const app = await opened();
    await app.type('/effort high --session', shows('--session'), 'typed');
    await app.type(KEYS.enter, () => true, 'sent');
    await app.backend.called('effort:high');
    await app.type('/effort max --session', shows('max --session'), 'typed');
    const screen = await app.type(KEYS.enter, shows('available: low, high'), 'an id agy did not report is answered');
    expect(screen.join('\n')).toContain('unknown effort max for');
    app.close();
  });

  it('lists the commands agy reported in the slash menu and leaves out one whose name an own command has', async () => {
    const app = await opened();
    const screen = await app.type('/rev', shows('review the changes'), 'agy\'s command is listed');
    expect(screen.join('\n')).toContain('review');
    await app.type(KEYS.ctrlU ?? '', () => true, 'cleared');
    app.close();
  });

  it('refuses /delegate with the sentence of a model MomongaCode does not run, and runs nothing', async () => {
    const app = await opened();
    await app.type('/delegate reviewer check it', shows('/delegate reviewer'), 'typed');
    const screen = await app.type(KEYS.enter, shows('sends it no model request'), 'refused');
    expect(screen.join('\n')).toContain(modelRequestRefusal('agy', { outputKind: 'conversation' }));
    expect(app.backend.calls.filter((call) => call.startsWith('createRun') || call.startsWith('run:')).length).toBeLessThanOrEqual(1);
    app.close();
  });

  it('shows the agent mode in the fullscreen header row instead of own permission mode (T1) and completes /mode with agent modes (T3)', async () => {
    const place = freshPlace();
    const full = await startOnModedTerminal({ ...SIZE, screen: 'fullscreen' }, { settingsPlace: { home: place.home, projectDir: place.project }, models: [SCRIPTED_MODEL, AGENT_MODEL], conversationModels: [AGENT_MODEL], session: { model: AGENT_MODEL, agent: AGENT } }, { ready: 'tokens:' });
    await full.type('go', shows('go'), 'typed');
    await full.type(KEYS.enter, () => true, 'sent');
    await full.backend.called('openSession');
    const header = await full.type('', shows('mode: Default'), 'fullscreen header shows agent mode');
    expect(header.join('\n')).not.toContain('mode: manual');
    const modeMenu = await full.type('/mode ', shows('/mode yolo'), 'agent mode completion is listed');
    expect(modeMenu.join('\n')).not.toContain('acceptEdits');
    full.close();
  });

  it('shows effort item id in the effort drop-up toast and shows agent effort on /model switch (T2) and re-announces shadowed commands after /clear (T4)', async () => {
    const fsNode = await import('node:fs');
    const pathNode = await import('node:path');
    const place = freshPlace();
    fsNode.mkdirSync(pathNode.dirname(place.userFile), { recursive: true });
    fsNode.writeFileSync(place.userFile, JSON.stringify({ models: { connections: [{ adapter: 'acp-agent', plan: { profile: 'antigravity' }, models: [{ id: 'agy' }] }] } }));
    const { app, terminal } = await start(
      {
        settingsPlace: { home: place.home, projectDir: place.project },
        planProfiles: SHIPPED_PLAN_PROFILES,
        models: [SCRIPTED_MODEL, 'antigravity/agy'],
        conversationModels: ['antigravity/agy'],
        session: { model: 'antigravity/agy', agent: AGENT, effort: 'low' },
      },
      {},
      { columns: 110, rows: 30 },
    );
    try {
      await untilFrame(app, (shown) => shown.includes('agy  low'));
      const plain = stripVTControlCharacters(app.lastFrame() ?? '').split('\n');
      const effortRow = plain.findLastIndex((line) => line.includes('agy  low'));
      const line = plain[effortRow] ?? '';
      const effortCol = line.indexOf('low') + 2;
      const mouse = (kind: 'press' | 'release', row: number, col: number): TerminalEvent => ({ type: 'mouse', kind, button: 'left', row, col, ctrl: false, alt: false, shift: false });
      terminal.emit(mouse('press', effortRow + 1, effortCol));
      terminal.emit(mouse('release', effortRow + 1, effortCol));
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('High'));
      const openedPlain = stripVTControlCharacters(app.lastFrame() ?? '').split('\n');
      const highRow = openedPlain.findLastIndex((row) => row.includes('High'));
      const highCol = (openedPlain[highRow] ?? '').indexOf('High') + 2;
      terminal.emit(mouse('press', highRow + 1, highCol));
      terminal.emit(mouse('release', highRow + 1, highCol));
      await untilOutput(app, 'effort: high for agy; saved');
      expect(stripVTControlCharacters(app.lastFrame() ?? '')).not.toContain('effort: High for');
    } finally {
      app.unmount();
    }

    const placeSwitch = freshPlace();
    const switched = await startOnModedTerminal(
      { ...SIZE, screen: 'scrollback' },
      { settingsPlace: { home: placeSwitch.home, projectDir: placeSwitch.project }, planProfiles: SHIPPED_PLAN_PROFILES, models: [SCRIPTED_MODEL, AGENT_MODEL], conversationModels: [AGENT_MODEL], session: { model: SCRIPTED_MODEL } },
      { ready: 'tokens:' },
    );
    const baseSetModel = switched.backend.setModel.bind(switched.backend);
    switched.backend.setModel = async (chosen, effort) => {
      const result = await baseSetModel(chosen, effort);
      return { ...result, ...(chosen === AGENT_MODEL ? { agent: AGENT, effort: 'low' } : {}) };
    };
    const baseOpenSession = switched.backend.openSession.bind(switched.backend);
    let opens = 0;
    switched.backend.openSession = async (chosen, permissionMode, effort) => {
      opens += 1;
      const result = await baseOpenSession(chosen, permissionMode, effort);
      return chosen === AGENT_MODEL ? { ...result, id: 'session-after-clear', model: AGENT_MODEL, agent: AGENT } : result;
    };
    const switchedScreen = await switched.type(`/model ${AGENT_MODEL}${KEYS.enter}`, shows('model: agy (effort: low)'), 'switched to agent with effort');
    expect(switchedScreen.join('\n')).toContain('shadowed by a command of MomongaCode');
    const afterClear = await switched.type(
      `/clear${KEYS.enter}`,
      (lines) => opens >= 1 && !lines.some((line) => line.includes('model: agy (effort: low)')) && lines.some((line) => line.includes('shadowed by a command of MomongaCode')),
      'shadow note re-announced after /clear',
    );
    expect(afterClear.join('\n')).toContain('shadowed by a command of MomongaCode');
    switched.close();
  });

  it('switches agent mode from the mode drop-up when clicking the pill', async () => {
    const place = freshPlace();
    const { app, backend, terminal } = await start(
      { settingsPlace: { home: place.home, projectDir: place.project }, models: [SCRIPTED_MODEL, AGENT_MODEL], conversationModels: [AGENT_MODEL], session: { model: AGENT_MODEL, agent: AGENT } },
      {},
      { columns: 110, rows: 30 },
    );
    try {
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('Default'));
      const plain = stripVTControlCharacters(app.lastFrame() ?? '').split('\n');
      const pillRow = plain.findLastIndex((line) => line.includes('Default'));
      const pillCol = (plain[pillRow] ?? '').indexOf('Default') + 2;
      const mouse = (kind: 'press' | 'release', row: number, col: number): TerminalEvent => ({ type: 'mouse', kind, button: 'left', row, col, ctrl: false, alt: false, shift: false });
      terminal.emit(mouse('press', pillRow + 1, pillCol));
      terminal.emit(mouse('release', pillRow + 1, pillCol));
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('Plan'));
      const openPlain = stripVTControlCharacters(app.lastFrame() ?? '').split('\n');
      const planRow = openPlain.findIndex((row) => row.includes('Plan'));
      const planCol = (openPlain[planRow] ?? '').indexOf('Plan') + 2;
      terminal.emit(mouse('press', planRow + 1, planCol));
      terminal.emit(mouse('release', planRow + 1, planCol));
      await backend.called('agentMode:plan');
      expect(backend.calls).toContain('agentMode:plan');
    } finally {
      app.unmount();
    }
  });

  it('does not re-announce status in screen-reader mode on agent usage or command updates, only on mode changes', async () => {
    const place = freshPlace();
    const { app, backend } = await start(
      {
        settingsPlace: { home: place.home, projectDir: place.project },
        models: [SCRIPTED_MODEL, AGENT_MODEL],
        conversationModels: [AGENT_MODEL],
        conversations: [{ session: { id: 'session-sr', model: AGENT_MODEL, agent: AGENT }, firstPrompt: 'go', runs: [] }],
      },
      {
        reopen: { kind: 'id', id: 'session-sr' },
        tuiSettings: { initial: { theme: 'auto', notify: 'off', screenReader: true, reducedMotion: true, screen: 'scrollback', mouse: true, copyOnSelect: true, attachFileMentions: true, promptSuggestions: true, sidebar: true }, save: async () => undefined },
      },
      { columns: 140, rows: 30, screen: 'scrollback' },
    );
    try {
      await untilOutput(app, 'mode: Default');
      const baseline = app.stdout.frames.join('').split('mode: Default').length - 1;
      backend.emitAgentState({ fact: 'usage', used: 500, size: 1000 });
      backend.emitAgentState({ fact: 'commands', commands: [{ name: 'other', description: 'other command' }] });
      backend.emitAgentState({ fact: 'mode', mode: 'plan' });
      await untilOutput(app, 'mode: Plan');
      const afterUsage = app.stdout.frames.join('').split('mode: Default').length - 1;
      expect(afterUsage).toBe(baseline);
      expect(app.stdout.frames.join('')).toContain('context: 50%');
    } finally {
      app.unmount();
    }
  });

  it('handles /mode picker, --start, and unknown choices, and /effort picker, saved level, reset, and unknown choices, and refuses /auto-mode check & /context improve', async () => {
    const place = freshPlace();
    const fsNode = await import('node:fs');
    const pathNode = await import('node:path');
    fsNode.mkdirSync(pathNode.dirname(place.userFile), { recursive: true });
    fsNode.writeFileSync(place.userFile, JSON.stringify({ models: { connections: [{ adapter: 'acp-agent', plan: { profile: 'antigravity' }, models: [{ id: 'agy' }] }] } }));
    const { app, backend } = await start(
      { settingsPlace: { home: place.home, projectDir: place.project }, planProfiles: SHIPPED_PLAN_PROFILES, models: [SCRIPTED_MODEL, 'antigravity/agy'], conversationModels: ['antigravity/agy'], session: { model: 'antigravity/agy', agent: AGENT } },
      {},
      { columns: 110, rows: 30, screen: 'scrollback' },
    );
    try {
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('Default'));

      app.stdin.write('/mode');
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('/mode'));
      app.stdin.write(KEYS.enter);
      await untilFrame(app, (shown) => {
        const plain = stripVTControlCharacters(shown);
        return plain.includes(AGENT_MODE_PICKER_TITLE) && plain.includes(ALSO_START_LABEL);
      });
      app.stdin.write(KEYS.escape);
      await untilFrame(app, (shown) => !stripVTControlCharacters(shown).includes(AGENT_MODE_PICKER_TITLE));

      app.stdin.write('/mode yolo --start');
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('/mode yolo --start'));
      app.stdin.write(KEYS.enter);
      await backend.called('agentMode:yolo');

      app.stdin.write('/effort');
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('/effort'));
      app.stdin.write(KEYS.enter);
      await untilFrame(app, (shown) => {
        const plain = stripVTControlCharacters(shown);
        return plain.includes(EFFORT_PICKER_TITLE) && plain.includes(SESSION_ONLY_LABEL);
      });
      app.stdin.write(KEYS.escape);
      await untilFrame(app, (shown) => !stripVTControlCharacters(shown).includes(EFFORT_PICKER_TITLE));

      app.stdin.write('/effort high');
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('/effort high'));
      app.stdin.write(KEYS.enter);
      await untilOutput(app, 'effort: high for agy; saved');

      app.stdin.write('/effort reset');
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('/effort reset'));
      app.stdin.write(KEYS.enter);
      await untilOutput(app, 'effort for agy: the level saved for it is removed');

      app.stdin.write('/auto-mode check');
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('/auto-mode check'));
      app.stdin.write(KEYS.enter);
      await untilOutput(app, modelRequestRefusal('agy', { outputKind: 'conversation' }));

      app.stdin.write('/context improve');
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('/context improve'));
      app.stdin.write(KEYS.enter);
      await untilOutput(app, modelRequestRefusal('agy', { outputKind: 'conversation' }));
    } finally {
      app.unmount();
    }

    const placeEmpty = freshPlace();
    const empty = await start(
      {
        settingsPlace: { home: placeEmpty.home, projectDir: placeEmpty.project },
        models: [AGENT_MODEL],
        conversationModels: [AGENT_MODEL],
        conversations: [{ session: { id: 'session-empty', model: AGENT_MODEL, agent: {} }, firstPrompt: 'go', runs: [] }],
      },
      { reopen: { kind: 'id', id: 'session-empty' } },
      { columns: 140, rows: 30, screen: 'scrollback' },
    );
    try {
      await untilFrame(empty.app, (shown) => stripVTControlCharacters(shown).includes('Ask anything'));
      empty.app.stdin.write('/mode');
      await untilFrame(empty.app, (shown) => stripVTControlCharacters(shown).includes('/mode'));
      empty.app.stdin.write(KEYS.enter);
      await untilOutput(empty.app, agentChoicesNotKnownText('mode', 'agy'));
      empty.app.stdin.write('/effort');
      await untilFrame(empty.app, (shown) => stripVTControlCharacters(shown).includes('/effort'));
      empty.app.stdin.write(KEYS.enter);
      await untilOutput(empty.app, agentChoicesNotKnownText('effort', 'agy'));
    } finally {
      empty.app.unmount();
    }
  });

  it('allows a choice-kind classifier in /auto-mode check while refusing a conversation-kind classifier', async () => {
    const place = freshPlace();
    const { app } = await start(
      {
        settingsPlace: { home: place.home, projectDir: place.project },
        models: [SCRIPTED_MODEL, 'choice/judge', AGENT_MODEL],
        choiceModels: ['choice/judge'],
        conversationModels: [AGENT_MODEL],
        conversations: [{ session: { id: 'session-own', model: SCRIPTED_MODEL }, firstPrompt: 'hi', runs: [] }],
      },
      { reopen: { kind: 'id', id: 'session-own' } },
      { columns: 140, rows: 30, screen: 'scrollback' },
    );
    try {
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('Ask anything'));

      app.stdin.write('/auto-mode check agy');
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('/auto-mode check agy'));
      app.stdin.write(KEYS.enter);
      await untilOutput(app, modelJobRefusal('agy', 'classifier', { outputKind: 'conversation' }));

      app.stdin.write('/auto-mode check judge');
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('/auto-mode check judge'));
      app.stdin.write(KEYS.enter);
      await untilOutput(app, 'auto-mode check stopped:');
      expect(app.stdout.frames.join('')).not.toContain('only judges approvals');
    } finally {
      app.unmount();
    }
  });

  it('uses the opened session effort in noteModelSwitch when connecting from unconnected via switchModelThen', async () => {
    const place = freshPlace();
    const { app, backend } = await start(
      {
        settingsPlace: { home: place.home, projectDir: place.project },
        planProfiles: SHIPPED_PLAN_PROFILES,
        models: [],
        session: { model: 'antigravity/agy', agent: AGENT, effort: 'high' },
      },
      {},
      { columns: 140, rows: 30, screen: 'scrollback' },
    );
    try {
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('Connect a model to start'));
      app.stdin.write(KEYS.escape);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('Ask anything'));

      const seeded = fakeBackend({ planProfiles: SHIPPED_PLAN_PROFILES, models: ['antigravity/agy'], conversationModels: ['antigravity/agy'] });
      backend.models = () => seeded.models();
      backend.modelList = () => seeded.modelList();

      app.stdin.write('/model');
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('/model'));
      app.stdin.write(KEYS.enter);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('agy'));
      app.stdin.write(KEYS.enter);
      await backend.called('openSession');
      await untilOutput(app, 'model: agy (effort: high); applies from the next run');
    } finally {
      app.unmount();
    }
  });
});

describe('a session of an own model', () => {
  it('shows the permission mode as before and no commands of an agent', async () => {
    const app = await opened({ conversationModels: [], session: { model: SCRIPTED_MODEL } });
    const screen = await app.type('', shows('◇ manual'), 'the permission mode is the pill');
    expect(screen.join('\n')).not.toContain('Default');
    await app.type('/rev', gone('review the changes'), 'no agent command is listed');
    app.close();
  });
});
