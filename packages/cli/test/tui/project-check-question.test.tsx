import { describe, expect, it } from 'vitest';
import { systemTiming } from '@momonga/foundation';
import { App } from '../../src/tui/app.tsx';
import { DECLINE_CHECK_ROW, useCheckRow } from '../../src/tui/project-check.ts';
import { fakeBackend } from '../fake-backend.ts';
import type { FakeBackendOptions } from '../fake-backend.ts';
import { KEYS, gate, renderObservable, settleAtOnce, untilFrame } from '../ink-helpers.ts';
import { fakeScreenTerminal } from './screen-fakes.ts';

const NPM_TEST = { source: 'package.json', command: 'npm test' } as const;

const start = (options: FakeBackendOptions) => {
  const backend = fakeBackend(options);
  const app = renderObservable(<App backend={backend} terminal={fakeScreenTerminal({ columns: 120, rows: 40 })} initialMode={undefined} now={Date.now} timers={settleAtOnce(systemTiming)} onExit={() => undefined} />);
  return { backend, app };
};

describe('the check a trusted folder declares is proposed at the start', () => {
  it('stores the accepted check for the folder', async () => {
    const { backend, app } = start({ checkProposal: { ask: true, checks: [NPM_TEST] } });
    const question = await untilFrame(app, useCheckRow(NPM_TEST));
    expect(question).toContain(`› 1. ${useCheckRow(NPM_TEST)}`);
    expect(question).toContain(`  3. ${DECLINE_CHECK_ROW}`);
    expect(question).toContain('up/down to move · enter to choose · esc: go back');
    app.stdin.write(KEYS.enter);
    await backend.called('check:{"commands":["npm test"]}');
    await untilFrame(app, '◇ manual');
    app.unmount();
  });

  it('stores nothing when the question is left, and asks nothing when there is no proposal', async () => {
    const left = start({ checkProposal: { ask: true, checks: [NPM_TEST] } });
    await untilFrame(left.app, useCheckRow(NPM_TEST));
    left.app.stdin.write(KEYS.escape);
    await untilFrame(left.app, '◇ manual');
    expect(left.backend.calls.some((call) => call.startsWith('check:'))).toBe(false);
    left.app.unmount();

    const none = start({});
    const frame = await untilFrame(none.app, '◇ manual');
    expect(frame).not.toContain(DECLINE_CHECK_ROW);
    none.app.unmount();
  });

  it('transitions from the undecided folder trust prompt to the declared check question and opens the session without hanging on sending...', async () => {
    const { backend, app } = start({ trust: { path: '/work/project', decision: null }, checkProposal: { ask: true, checks: [NPM_TEST] } });
    await untilFrame(app, 'Do you trust the files in /work/project?');
    app.stdin.write(KEYS.enter);
    const question = await untilFrame(app, useCheckRow(NPM_TEST));
    expect(question).not.toContain('Do you trust the files in /work/project?');
    expect(question).not.toContain('sending...');
    expect(question).toContain(`› 1. ${useCheckRow(NPM_TEST)}`);
    app.stdin.write(KEYS.enter);
    await backend.called('check:{"commands":["npm test"]}');
    await untilFrame(app, '◇ manual');
    expect(backend.calls.slice(0, 4)).toEqual(['boot', 'trust:trusted', 'check:{"commands":["npm test"]}', 'openSession']);
    app.unmount();
  });

  it('transitions from the undecided folder trust prompt to Type another command text overlay and records the custom check', async () => {
    const { backend, app } = start({ trust: { path: '/work/project', decision: null }, checkProposal: { ask: true, checks: [NPM_TEST] } });
    await untilFrame(app, 'Do you trust the files in /work/project?');
    app.stdin.write(KEYS.enter);
    await untilFrame(app, useCheckRow(NPM_TEST));
    app.stdin.write(KEYS.down);
    await untilFrame(app, '› 2. Type another command');
    app.stdin.write(KEYS.enter);
    const editor = await untilFrame(app, 'The check command for this folder');
    expect(editor).toContain('npm test');
    app.stdin.write(' -- --run');
    await untilFrame(app, 'npm test -- --run');
    app.stdin.write(KEYS.enter);
    await backend.called('check:{"commands":["npm test -- --run"]}');
    await untilFrame(app, '◇ manual');
    app.unmount();
  });

  it('never flashes the home screen or input box between the folder trust prompt and follow-up launch overlays', async () => {
    const held = { trust: gate(), items: gate(), check: gate() };
    const base = fakeBackend({
      trust: { path: '/work/project', decision: null },
      checkProposal: { ask: true, checks: [NPM_TEST] },
    });
    const backend = {
      ...base,
      decideTrust: async (...args: Parameters<typeof base.decideTrust>) => {
        await held.trust.pass();
        return base.decideTrust(...args);
      },
      trustItems: async (...args: Parameters<typeof base.trustItems>) => {
        await held.items.pass();
        return base.trustItems(...args);
      },
      checkProposal: async () => {
        await held.check.pass();
        return base.checkProposal();
      },
    };
    const app = renderObservable(
      <App
        backend={backend}
        terminal={fakeScreenTerminal({ columns: 120, rows: 40 })}
        initialMode={undefined}
        now={Date.now}
        timers={settleAtOnce(systemTiming)}
        startup={{ version: '1.2.3', home: '/Users/ada' }}
        onExit={() => undefined}
      />,
    );
    await untilFrame(app, 'Do you trust the files in /work/project?');
    const trustIndex = app.frames.findIndex((frame) => frame.includes('Do you trust the files in /work/project?'));
    app.stdin.write(KEYS.enter);
    for (const step of [held.trust, held.items, held.check]) {
      await step.reached;
      expect(app.lastFrame()).not.toContain('What shall we build');
      expect(app.lastFrame()).not.toContain('Ask anything');
      step.release();
    }
    await untilFrame(app, useCheckRow(NPM_TEST));
    const checkIndex = app.frames.findIndex((frame, index) => index >= trustIndex && frame.includes(useCheckRow(NPM_TEST)));
    const transitionFrames = app.frames.slice(trustIndex, checkIndex + 1);
    expect(transitionFrames.length).toBeGreaterThanOrEqual(2);
    for (const frame of transitionFrames) {
      expect(frame).not.toContain('What shall we build');
      expect(frame).not.toContain('Ask anything');
      expect(frame).not.toContain('◇ manual');
    }
    app.stdin.write(KEYS.enter);
    await base.called('check:{"commands":["npm test"]}');
    await untilFrame(app, '◇ manual');
    app.unmount();
  });

  it('never flashes the home screen or input box when transitioning from trust and check prompts into welcome', async () => {
    const held = { trust: gate(), items: gate(), check: gate(), answer: gate(), models: gate() };
    const base = fakeBackend({
      models: [],
      trust: { path: '/work/project', decision: null },
      checkProposal: { ask: true, checks: [NPM_TEST] },
    });
    const backend = {
      ...base,
      decideTrust: async (...args: Parameters<typeof base.decideTrust>) => {
        await held.trust.pass();
        return base.decideTrust(...args);
      },
      trustItems: async (...args: Parameters<typeof base.trustItems>) => {
        await held.items.pass();
        return base.trustItems(...args);
      },
      checkProposal: async () => {
        await held.check.pass();
        return base.checkProposal();
      },
      answerCheck: async (...args: Parameters<typeof base.answerCheck>) => {
        await held.answer.pass();
        return base.answerCheck(...args);
      },
      models: async () => {
        await held.models.pass();
        return base.models();
      },
    };
    const app = renderObservable(
      <App
        backend={backend}
        terminal={fakeScreenTerminal({ columns: 120, rows: 40 })}
        initialMode={undefined}
        now={Date.now}
        timers={settleAtOnce(systemTiming)}
        startup={{ version: '1.2.3', home: '/Users/ada' }}
        onExit={() => undefined}
      />,
    );
    await untilFrame(app, 'Do you trust the files in /work/project?');
    const trustIndex = app.frames.findIndex((frame) => frame.includes('Do you trust the files in /work/project?'));
    app.stdin.write(KEYS.enter);
    for (const step of [held.trust, held.items, held.check]) {
      await step.reached;
      step.release();
    }
    await untilFrame(app, useCheckRow(NPM_TEST));
    app.stdin.write(KEYS.enter);
    for (const step of [held.answer, held.models]) {
      await step.reached;
      expect(app.lastFrame()).not.toContain('What shall we build');
      expect(app.lastFrame()).not.toContain('Ask anything');
      step.release();
    }
    await untilFrame(app, 'Connect a model to start');
    const welcomeIndex = app.frames.findIndex((frame, index) => index >= trustIndex && frame.includes('Connect a model to start'));
    const transitionFrames = app.frames.slice(trustIndex, welcomeIndex + 1);
    for (const frame of transitionFrames) {
      expect(frame).not.toContain('What shall we build');
      expect(frame).not.toContain('Ask anything');
    }
    app.unmount();
  });
});
