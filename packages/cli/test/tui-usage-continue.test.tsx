import { describe, expect, it, vi } from 'vitest';
import { PLAN_PROFILES, planProfileOf } from '@momonga/config';
import { displayMapOf } from '@momonga/protocol';
import type { PlanModelsResponse, PlanProfileView, TargetHealth } from '@momonga/protocol';
import { systemTiming } from '@momonga/foundation';
import { afterMicrotasks, pollUntil } from '@momonga/testkit';
import { listingViewsOf } from '../src/client/gateway-client.ts';
import { KEY_SETTLE_MS } from '../src/tui/terminal/constants.ts';
import { runView } from './fake-backend.ts';
import { FRAME_BOUND_MS, KEYS, settleAtOnce, untilFrame, untilOutput, withoutLinks } from './ink-helpers.ts';
import type { Instance } from './ink-helpers.ts';
import { runStarted } from './tui-harness.tsx';
import { manualClock } from './tui/screen-clock.ts';
import { account, choose, eventually, PLAN_TEST_TIMEOUT_MS, rowNumberOf, startPlan, untilPromptDrawn, untilRow } from './fake-plan-gateway.tsx';
import type { FakePlanBackend, FakePlanOptions, PlanTiming } from './fake-plan-gateway.tsx';
import { columnOf, flatColumnText } from './tui/screen-fakes.ts';
import { SIDEBAR_WIDTH } from '../src/tui/screen/surface.ts';

vi.setConfig({ testTimeout: PLAN_TEST_TIMEOUT_MS });

const NOW = Date.parse('2026-12-01T03:00:00Z');
const SAME_DAY_END = Date.parse('2026-12-01T13:01:00Z');
const NEXT_DAY_END = Date.parse('2026-12-02T00:00:00Z');
const ZONE = 'Asia/Tokyo';
const FIXED: PlanTiming = { now: () => NOW, timers: settleAtOnce(systemTiming) };
const SAME_DAY_LINE = 'Resets at 22:01 (Asia/Tokyo).';
const NEXT_DAY_LINE = 'Resets at Dec 2, 09:00 (Asia/Tokyo).';

const CHATGPT_PLAN = { profile: 'chatgpt', account: 'chatgpt' };
const CHATGPT_LIMIT = "Usage limit reached — Review your plan or this app's limit in ChatGPT settings.";
const CLAUDE_PLAN = { profile: 'claude-code', account: 'claude-code' };
const CLAUDE_LIMIT = 'Usage limit reached — Review your plan or usage in Claude settings.';
const CLAUDE_NOT_ELIGIBLE = 'Claude Code plan usage is unavailable for the selected account or subscription tier.';
const CONTINUE = 'Continue with another model';
const EMPTY_LINE = 'No other model can answer now. Add one in Model settings…';

const CLAUDE_VIEW: PlanProfileView = (() => {
  const shipped = planProfileOf(PLAN_PROFILES, 'claude-code');
  return {
    id: shipped.id,
    kind: 'externalCli',
    connected: true,
    usageUrl: shipped.usageUrl,
    loginLabel: shipped.loginLabel,
    messages: shipped.messages,
    usesHostIdentity: false,
    externalCli: { command: shipped.externalCli!.command, loginCommand: shipped.externalCli!.loginCommand, installHint: shipped.externalCli!.installHint },
  };
})();

const CLAUDE_ACCOUNT = account({ profile: 'claude-code', label: 'claude-code', email: 'dev@example.com', state: 'active', pinnedBy: [] });

const QWEN = 'ollama/qwen3.8:27b';
const LUNA = 'chatgpt/gpt-6-luna';
const KEYED = 'openai/gpt-keyed';
const CHATGPT_MESSAGES = planProfileOf(PLAN_PROFILES, 'chatgpt').messages;
const PAUSED: TargetHealth = {
  ok: false,
  breaker: 'closed',
  reason: 'sign_in_required',
  detail: CHATGPT_MESSAGES.usageLimitMessage,
  remediation: 'resume plan use in the account picker, or run `momonga auth resume chatgpt`',
};
const signedOutHealth = (label: string): TargetHealth => ({
  ok: false,
  breaker: 'closed',
  reason: 'sign_in_required',
  detail: CHATGPT_MESSAGES.signInRequiredMessage,
  remediation: `sign in with /login in the app, or run \`momonga auth login chatgpt --account ${label}\``,
});
const catalogOf = (slugs: readonly string[]): Record<string, PlanModelsResponse> => ({
  chatgpt: { readAt: '2026-11-10T00:00:00.000Z', models: slugs.map((slug) => ({ slug, displayName: slug.toUpperCase(), usable: true, contextWindow: 272000, maxOutputTokens: 128000 })) },
});

const stopped = (code: string, plan: { profile: string; account?: string }, message: string, resetsAt?: number) =>
  runView({ status: 'STOPPED', stopReason: 'usage_limit' as never, error: { code, message, plan, ...(resetsAt === undefined ? {} : { resetsAt }) } as never });

const ready = async (app: Instance): Promise<void> => {
  await untilFrame(app, '◇ manual');
};

const mainLine = (line: string): string => (line.length >= SIDEBAR_WIDTH && line[SIDEBAR_WIDTH - 1] === '│' ? line.slice(SIDEBAR_WIDTH) : line);

const bare = (line: string): string => mainLine(line).replace(/^[│\s]+/, '').replace(/[│\s]+$/, '');

const noticeLines = (app: Instance, message: string): [string, string, string | undefined] => {
  const lines = app.frames.join('\n').split('\n').map(bare);
  const at = lines.lastIndexOf(message);
  if (at === -1) throw new Error(`no line ${message}`);
  return [lines[at - 1] ?? '', lines[at] ?? '', lines[at + 1]];
};

const numberedRows = (shown: string): string[] =>
  shown
    .split('\n')
    .map(mainLine)
    .filter((line) => /^[\s│]*\W?\s*\d+\. /.test(line))
    .map((line) => bare(line).replace(/^\W?\s*\d+\.\s+/, ''));

const working = async (options: FakePlanOptions, timing: PlanTiming = FIXED, columns = 160) => {
  const started = await startPlan(options, { timeZone: ZONE }, { columns }, timing);
  await ready(started.app);
  await runStarted(started.backend, started.app, 'go');
  return started;
};

describe('the usage block of the TUI (sign-in.md 13.5, D16)', () => {
  it.each(['plan_usage_limit', 'plan_workspace_usage_limit'])('%s: the identity, the message, the reset line, and Manage usage, Continue with another model, Dismiss in that order', async (code) => {
    const { app, backend } = await working({ accounts: [account()] });
    backend.finish(stopped(code, CHATGPT_PLAN, 'Manage usage', SAME_DAY_END));
    const block = await untilRow(app, CONTINUE);
    expect(noticeLines(app, CHATGPT_LIMIT)).toEqual(['ChatGPT', CHATGPT_LIMIT, SAME_DAY_LINE]);
    expect(rowNumberOf(block, 'Manage usage')).toBe(1);
    expect(rowNumberOf(block, CONTINUE)).toBe(2);
    expect(rowNumberOf(block, 'Dismiss')).toBe(3);
    expect(numberedRows(block)).toHaveLength(3);
    app.unmount();
  });

  it('an end on another day names the day', async () => {
    const { app, backend } = await working({ accounts: [account()] });
    backend.finish(stopped('plan_usage_limit', CHATGPT_PLAN, 'Manage usage', NEXT_DAY_END));
    await untilOutput(app, NEXT_DAY_LINE);
    expect(noticeLines(app, CHATGPT_LIMIT)).toEqual(['ChatGPT', CHATGPT_LIMIT, NEXT_DAY_LINE]);
    app.unmount();
  });

  it.each([
    ['no resetsAt', undefined],
    ['a resetsAt that is the current time', NOW],
    ['a resetsAt before the current time', NOW - 60_000],
  ])('%s: no reset line, and the picker still offers Continue with another model', async (_case, resetsAt) => {
    const { app, backend } = await working({ accounts: [account()] });
    backend.finish(stopped('plan_usage_limit', CHATGPT_PLAN, 'Manage usage', resetsAt));
    await untilRow(app, CONTINUE);
    const [identity, message, after] = noticeLines(app, CHATGPT_LIMIT);
    expect([identity, message]).toEqual(['ChatGPT', CHATGPT_LIMIT]);
    expect(after ?? '').not.toContain('Resets at');
    expect(app.frames.join('\n')).not.toContain('Resets at');
    app.unmount();
  });

  it('plan_usage_paused: the same notice with the reset line, and no picker', async () => {
    const { app, backend } = await working({ accounts: [account({ paused: { until: '2026-12-01T13:01:00.000Z' } })] });
    backend.finish(stopped('plan_usage_paused', CHATGPT_PLAN, 'Manage usage', SAME_DAY_END));
    await untilOutput(app, SAME_DAY_LINE);
    expect(noticeLines(app, CHATGPT_LIMIT)).toEqual(['ChatGPT', CHATGPT_LIMIT, SAME_DAY_LINE]);
    await untilPromptDrawn(app);
    const shown = app.lastFrame() ?? '';
    expect(numberedRows(shown).filter((row) => row.includes('Manage usage') || row.includes(CONTINUE) || row.includes('Dismiss'))).toEqual([]);
    app.unmount();
  });

  it('the Claude route: Claude Code, its message, the reset line, the three rows, and Manage usage opens the Claude usage page', async () => {
    const { app, backend } = await working({ profiles: [CLAUDE_VIEW], accounts: [CLAUDE_ACCOUNT] });
    backend.finish(stopped('plan_usage_limit', CLAUDE_PLAN, CLAUDE_LIMIT, NEXT_DAY_END));
    const block = await untilRow(app, CONTINUE);
    expect(noticeLines(app, CLAUDE_LIMIT)).toEqual(['Claude Code', CLAUDE_LIMIT, NEXT_DAY_LINE]);
    expect([rowNumberOf(block, 'Manage usage'), rowNumberOf(block, CONTINUE), rowNumberOf(block, 'Dismiss')]).toEqual([1, 2, 3]);
    await choose(app, 'Manage usage');
    await eventually(() => backend.openedUrls.length > 0, 'the usage page opening');
    expect(backend.openedUrls).toEqual(['https://claude.ai/settings/usage']);
    app.unmount();
  });
});

const SCREENS = ['fullscreen', 'scrollback'] as const;

const noticeLinesIn = (output: string, message: string): [string, string, string | undefined] => {
  const lines = withoutLinks(output).split('\n').map(bare);
  const at = lines.lastIndexOf(message);
  if (at === -1) throw new Error(`no line ${message}`);
  return [lines[at - 1] ?? '', lines[at] ?? '', lines[at + 1]];
};

const workingIn = async (screen: (typeof SCREENS)[number]) => {
  const started = await startPlan({ accounts: [account()] }, { timeZone: ZONE }, { columns: 160, rows: 40, screen }, FIXED);
  await ready(started.app);
  await runStarted(started.backend, started.app, 'go');
  return started;
};

describe('the usage block in both screen modes (sign-in.md 13.5, cli-tui.md)', () => {
  it.each(SCREENS)('a future resetsAt: the identity, the message, the reset line and the three rows (%s)', async (screen) => {
    const { app, backend } = await workingIn(screen);
    backend.finish(stopped('plan_usage_limit', CHATGPT_PLAN, 'Manage usage', SAME_DAY_END));
    const block = await untilRow(app, CONTINUE);
    const output = await untilOutput(app, SAME_DAY_LINE);
    expect(noticeLinesIn(output, CHATGPT_LIMIT)).toEqual(['ChatGPT', CHATGPT_LIMIT, SAME_DAY_LINE]);
    expect([rowNumberOf(block, 'Manage usage'), rowNumberOf(block, CONTINUE), rowNumberOf(block, 'Dismiss')]).toEqual([1, 2, 3]);
    expect(numberedRows(block)).toHaveLength(3);
    app.unmount();
  });

  it.each(
    SCREENS.flatMap((screen) => [
      [screen, 'no resetsAt', undefined],
      [screen, 'a resetsAt in the past', NOW - 60_000],
    ] as const),
  )('%s, %s: no reset line, and the three rows', async (screen, _case, resetsAt) => {
    const { app, backend } = await workingIn(screen);
    backend.finish(stopped('plan_usage_limit', CHATGPT_PLAN, 'Manage usage', resetsAt));
    const block = await untilRow(app, CONTINUE);
    const output = await untilOutput(app, CHATGPT_LIMIT);
    const [identity, message, after] = noticeLinesIn(output, CHATGPT_LIMIT);
    expect([identity, message]).toEqual(['ChatGPT', CHATGPT_LIMIT]);
    expect(after ?? '').not.toContain('Resets at');
    expect(withoutLinks(output)).not.toContain('Resets at');
    expect([rowNumberOf(block, 'Manage usage'), rowNumberOf(block, CONTINUE), rowNumberOf(block, 'Dismiss')]).toEqual([1, 2, 3]);
    app.unmount();
  });
});

const CONTINUE_SETUP: FakePlanOptions = {
  session: { model: QWEN },
  models: [QWEN, LUNA, KEYED],
  billing: { [QWEN]: 'local', [LUNA]: 'plan', [KEYED]: 'metered' },
  planTargets: { [LUNA]: CHATGPT_PLAN },
  health: { [LUNA]: PAUSED },
  accounts: [account({ paused: {} })],
  catalogs: catalogOf(['gpt-6.2-sol']),
};

const displaysOf = async (backend: FakePlanBackend): Promise<ReadonlyMap<string, string>> => displayMapOf(listingViewsOf(await backend.models()));

const listShown = (shown: string): boolean => shown.includes('Model settings…') && shown.includes('esc: go back');

const modelRows = (shown: string): string[] => numberedRows(shown).filter((row) => !row.startsWith('Model settings'));

const continueListOf = async (options: FakePlanOptions): Promise<{ app: Instance; backend: FakePlanBackend; list: string }> => {
  const { app, backend } = await working(options);
  backend.finish(stopped('plan_usage_limit', CHATGPT_PLAN, 'Manage usage'));
  await choose(app, CONTINUE);
  const list = await untilFrame(app, listShown);
  return { app, backend, list };
};

const switches = (backend: FakePlanBackend): string[] => backend.calls.filter((call) => call.startsWith('model:'));

describe('Continue with another model (sign-in.md 13.5, D16)', () => {
  it('opens the /model list without the current model, the models of a paused account, and the catalog rows of a paused account', async () => {
    const { app, backend, list } = await continueListOf(CONTINUE_SETUP);
    const displays = await displaysOf(backend);
    const rows = modelRows(list);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain(displays.get(KEYED) ?? KEYED);
    expect(list).not.toContain(displays.get(QWEN) ?? QWEN);
    expect(list).not.toContain(displays.get(LUNA) ?? LUNA);
    expect(list).not.toContain('gpt-6.2-sol');
    expect(list).toContain('a change applies from the next run');
    app.unmount();
  });

  it('choosing a model is the /model choice: the switch and its note, and no run is started', async () => {
    const { app, backend } = await continueListOf(CONTINUE_SETUP);
    const display = (await displaysOf(backend)).get(KEYED) ?? KEYED;
    await choose(app, display);
    await untilOutput(app, `model: ${display} (effort: not available); applies from the next run`);
    expect(switches(backend)).toEqual([`model:${KEYED}`]);
    expect(backend.started).toHaveLength(1);
    app.unmount();
  });

  it('esc closes the list and changes nothing; /model afterwards still lists every model', async () => {
    const { app, backend } = await continueListOf(CONTINUE_SETUP);
    app.stdin.write(KEYS.escape);
    await untilFrame(app, (shown) => !listShown(shown));
    await untilPromptDrawn(app);
    expect(switches(backend)).toEqual([]);
    expect(backend.started).toHaveLength(1);
    app.stdin.write('/model');
    await untilFrame(app, '/model');
    app.stdin.write(KEYS.enter);
    const full = await untilFrame(app, listShown);
    const displays = await displaysOf(backend);
    const rows = modelRows(full);
    expect(rows.some((row) => row.includes(`${displays.get(QWEN) ?? QWEN} (current)`))).toBe(true);
    expect(rows.some((row) => row.includes(displays.get(LUNA) ?? LUNA))).toBe(true);
    expect(rows.some((row) => row.includes('gpt-6.2-sol'))).toBe(true);
    expect(rows.some((row) => row.includes(displays.get(KEYED) ?? KEYED))).toBe(true);
    expect(full).not.toContain(EMPTY_LINE);
    app.unmount();
  });

  it('the Claude route, whose account is never paused, leaves out only the current model', async () => {
    const SONNET = 'claude-code/sonnet';
    const OPUS = 'claude-code/opus';
    const { app, backend, list } = await (async () => {
      const started = await working({ session: { model: OPUS }, models: [OPUS, SONNET], billing: { [OPUS]: 'plan', [SONNET]: 'plan' }, planTargets: { [OPUS]: CLAUDE_PLAN, [SONNET]: CLAUDE_PLAN }, profiles: [CLAUDE_VIEW], accounts: [CLAUDE_ACCOUNT] });
      started.backend.finish(stopped('plan_usage_limit', CLAUDE_PLAN, CLAUDE_LIMIT));
      await choose(started.app, CONTINUE);
      return { ...started, list: await untilFrame(started.app, listShown) };
    })();
    const displays = await displaysOf(backend);
    const rows = modelRows(list);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain(displays.get(SONNET) ?? SONNET);
    app.unmount();
  });

  it('leaves out an unpinned plan model whose profile has its active account paused', async () => {
    const { app, backend, list } = await continueListOf({
      ...CONTINUE_SETUP,
      planTargets: { [LUNA]: { profile: 'chatgpt' } },
      accounts: [account({ label: 'home', active: false }), account({ label: 'work', active: true, paused: { until: '2026-12-01T13:01:00.000Z' } })],
      catalogs: {},
    });
    const displays = await displaysOf(backend);
    const rows = modelRows(list);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain(displays.get(KEYED) ?? KEYED);
    expect(list).not.toContain(displays.get(LUNA) ?? LUNA);
    app.unmount();
  });

  it('keeps a model pinned to an account that is not paused while another account of the same profile is paused', async () => {
    const { app, backend, list } = await continueListOf({
      ...CONTINUE_SETUP,
      planTargets: { [LUNA]: { profile: 'chatgpt', account: 'work' } },
      health: {},
      accounts: [account({ label: 'work', active: false }), account({ label: 'home', active: true, paused: {} })],
      catalogs: {},
    });
    const displays = await displaysOf(backend);
    const rows = modelRows(list);
    expect(rows).toHaveLength(2);
    expect(rows.some((row) => row.includes(displays.get(LUNA) ?? LUNA))).toBe(true);
    expect(rows.some((row) => row.includes(displays.get(KEYED) ?? KEYED))).toBe(true);
    expect(list).not.toContain(displays.get(QWEN) ?? QWEN);
    app.unmount();
  });

  it('keeps a model whose account is signed out but not paused', async () => {
    const { app, backend, list } = await continueListOf({
      ...CONTINUE_SETUP,
      health: { [LUNA]: signedOutHealth('chatgpt') },
      accounts: [account({ state: 'needs_sign_in' })],
      catalogs: {},
    });
    const displays = await displaysOf(backend);
    const rows = modelRows(list);
    expect(rows.some((row) => row.includes(displays.get(LUNA) ?? LUNA))).toBe(true);
    expect(rows.some((row) => row.includes(displays.get(KEYED) ?? KEYED))).toBe(true);
    expect(list).not.toContain(displays.get(QWEN) ?? QWEN);
    app.unmount();
  });

  it('with no model row left, the line says no other model can answer now, never that no model is connected', async () => {
    const { app, list } = await continueListOf({ session: { model: QWEN }, models: [QWEN], billing: { [QWEN]: 'local' }, accounts: [account({ paused: {} })], catalogs: catalogOf(['gpt-6.2-sol']) });
    expect(modelRows(list)).toEqual([]);
    expect(list).toContain(EMPTY_LINE);
    expect(list).not.toContain('No model is connected');
    expect(list).toContain('Model settings…');
    app.unmount();
  });
});

describe('Continue with another model with the timing of the real program (shared /model list)', () => {
  const STEP_MS = 5;

  const atRealTiming = async () => {
    const clock = manualClock(NOW);
    const started = await startPlan({ ...CONTINUE_SETUP, answerTimers: clock.timers }, { timeZone: ZONE }, {}, { now: clock.now, timers: clock.timers });
    const pause = async (ms: number): Promise<void> => {
      for (let passed = 0; passed < ms; passed += STEP_MS) {
        clock.advance(Math.min(STEP_MS, ms - passed));
        await afterMicrotasks();
      }
    };
    const until = async (holds: () => boolean, description: string): Promise<void> => {
      await pollUntil(
        async () => {
          await pause(STEP_MS);
          return holds();
        },
        { description, boundMs: FRAME_BOUND_MS },
      );
    };
    const untilShown = (holds: (shown: string) => boolean, description: string): Promise<void> => until(() => holds(started.app.lastFrame() ?? ''), description);
    const untilWritten = (text: string): Promise<void> => until(() => started.app.frames.join('\n').includes(text), text);
    await untilShown((shown) => shown.includes('◇ manual'), 'the prompt');
    started.app.stdin.write('go');
    await untilShown((shown) => shown.includes('go'), 'the typed prompt');
    started.app.stdin.write(KEYS.enter);
    await until(() => started.backend.started.length === 1, 'the run started');
    await pause(KEY_SETTLE_MS * 2);
    return { ...started, clock, pause, until, untilShown, untilWritten };
  };

  it('2 on the usage list opens the list, and enter on its row switches the model and starts no run', async () => {
    const { app, backend, pause, until, untilShown, untilWritten } = await atRealTiming();
    let displays: ReadonlyMap<string, string> | undefined;
    void displaysOf(backend).then((read) => {
      displays = read;
    });
    await until(() => displays !== undefined, 'the model display names');
    const display = displays?.get(KEYED) ?? KEYED;
    backend.finish(stopped('plan_usage_limit', CHATGPT_PLAN, 'Manage usage', NOW + 60_000));
    await untilShown((shown) => numberedRows(shown).some((row) => row.includes('Manage usage')), 'the usage list');
    const rows = numberedRows(app.lastFrame() ?? '');
    expect([rows.length, rows[1] ?? '', rows[2] ?? '']).toEqual([3, expect.stringContaining(CONTINUE), expect.stringContaining('Dismiss')]);
    await pause(KEY_SETTLE_MS * 2);
    app.stdin.write('2');
    await untilShown(listShown, 'the Continue list');
    await pause(KEY_SETTLE_MS * 2);
    app.stdin.write(KEYS.enter);
    await untilWritten(`model: ${display} (effort: not available); applies from the next run`);
    expect(switches(backend)).toEqual([`model:${KEYED}`]);
    expect(backend.started).toHaveLength(1);
    app.unmount();
  });

  for (const gap of [0, 20, 60]) {
    it(`esc ${gap} ms after the Continue list is drawn closes it and switches nothing`, async () => {
      const { app, backend, pause, untilShown } = await atRealTiming();
      backend.finish(stopped('plan_usage_limit', CHATGPT_PLAN, 'Manage usage'));
      await untilShown((shown) => numberedRows(shown).some((row) => row.includes('Manage usage')), 'the usage list');
    const rows = numberedRows(app.lastFrame() ?? '');
    expect([rows.length, rows[1] ?? '', rows[2] ?? '']).toEqual([3, expect.stringContaining(CONTINUE), expect.stringContaining('Dismiss')]);
      await pause(KEY_SETTLE_MS * 2);
      app.stdin.write('2');
      await untilShown(listShown, 'the Continue list');
      if (gap > 0) await pause(gap);
      app.stdin.write(KEYS.escape);
      await pause(1500);
      expect(listShown(app.lastFrame() ?? '')).toBe(false);
      expect(switches(backend)).toEqual([]);
      expect(backend.started).toHaveLength(1);
      app.unmount();
    });
  }
});

describe('the blocks of a profile that signs in through its own CLI (sign-in.md 13.5, 13.9)', () => {
  it('plan_not_eligible: Claude Code, the message, the claude auth login line, and only Use an API key and Dismiss', async () => {
    const { app, backend } = await working({ profiles: [CLAUDE_VIEW], accounts: [CLAUDE_ACCOUNT] });
    backend.finish(runView({ status: 'FAILED', error: { code: 'plan_not_eligible', message: CLAUDE_NOT_ELIGIBLE, plan: CLAUDE_PLAN } }));
    const block = await untilRow(app, 'Use an API key');
    await untilOutput(app, 'Run claude auth login in a terminal to use another account.');
    expect(noticeLines(app, CLAUDE_NOT_ELIGIBLE).slice(0, 2)).toEqual(['Claude Code', CLAUDE_NOT_ELIGIBLE]);
    expect(rowNumberOf(block, 'Use an API key')).toBe(1);
    expect(rowNumberOf(block, 'Dismiss')).toBe(2);
    expect(numberedRows(block)).toHaveLength(2);
    expect(block).not.toContain('Use another account');
    app.unmount();
  });

  it('plan_credential_rejected: one line naming claude auth login in a terminal, the cause on the next', async () => {
    const { app, backend } = await working({ profiles: [CLAUDE_VIEW], accounts: [CLAUDE_ACCOUNT] });
    backend.finish(runView({ status: 'FAILED', error: { code: 'plan_credential_rejected', message: 'Claude Code sign-in required', plan: CLAUDE_PLAN } }));
    const line = 'Claude Code sign-in required · Run claude auth login in a terminal to sign in again';
    const shown = await untilFrame(app, (frame) => flatColumnText(frame, 160).includes(line) && frame.includes('cause: plan_credential_rejected'));
    const colRows = columnOf(shown, 160).map((row) => row.trim());
    const causeIndex = colRows.findIndex((row) => row.includes('cause: plan_credential_rejected'));
    expect(causeIndex).toBeGreaterThan(0);
    expect(colRows.slice(0, causeIndex).join(' ').replace(/\s+/g, ' ')).toContain(line);
    expect(app.frames.join('\n')).not.toContain('Run /login');
    app.unmount();
  });

  it('a claude CLI that was not found: its own message with nothing appended, the cause on the next line', async () => {
    const message = 'Claude Code CLI (claude) was not found. Install Claude Code (https://code.claude.com/docs) and run claude auth login';
    const { app, backend } = await working({ profiles: [CLAUDE_VIEW], accounts: [CLAUDE_ACCOUNT] }, FIXED, 240);
    backend.finish(runView({ status: 'FAILED', error: { code: 'sign_in_required', message, plan: CLAUDE_PLAN } }));
    const shown = await untilFrame(app, (frame) => frame.includes('cause: sign_in_required'));
    const all = withoutLinks(flatColumnText(shown, 240));
    expect(all).toContain(message);
    expect(all).not.toContain(`${message} ·`);
    expect(all).not.toContain('Run /login');
    app.unmount();
  });
});

const PROVIDER_LIMIT = 'Resource has been exhausted (e.g. check quota).';

const providerStopped = (resetsAt?: number) =>
  runView({ status: 'STOPPED', stopReason: 'usage_limit' as never, error: { code: 'provider_rate_limited', message: PROVIDER_LIMIT, ...(resetsAt === undefined ? {} : { resetsAt }) } as never });

const messageLines = (app: Instance, message: string): [string, string | undefined] => {
  const lines = app.frames.join('\n').split('\n').map(bare);
  const at = lines.lastIndexOf(message);
  if (at === -1) throw new Error(`no line ${message}`);
  return [lines[at] ?? '', lines[at + 1]];
};

describe('the usage stop of a service that is not a plan (gemini-api.md 4.2)', () => {
  it('the server message, the reset line, and only Continue with another model and Dismiss', async () => {
    const { app, backend } = await working({ accounts: [account()] });
    backend.finish(providerStopped(SAME_DAY_END));
    const block = await untilRow(app, CONTINUE);
    expect(messageLines(app, PROVIDER_LIMIT)).toEqual([PROVIDER_LIMIT, SAME_DAY_LINE]);
    expect(rowNumberOf(block, CONTINUE)).toBe(1);
    expect(rowNumberOf(block, 'Dismiss')).toBe(2);
    expect(numberedRows(block)).toEqual([CONTINUE, 'Dismiss']);
    expect(app.frames.join('\n')).not.toContain('Manage usage');
    app.unmount();
  });

  it('an end on another day names the day', async () => {
    const { app, backend } = await working({ accounts: [account()] });
    backend.finish(providerStopped(NEXT_DAY_END));
    await untilRow(app, CONTINUE);
    expect(messageLines(app, PROVIDER_LIMIT)).toEqual([PROVIDER_LIMIT, NEXT_DAY_LINE]);
    app.unmount();
  });

  it('no resetsAt: no reset line, and the same two rows', async () => {
    const { app, backend } = await working({ accounts: [account()] });
    backend.finish(providerStopped());
    const block = await untilRow(app, CONTINUE);
    expect(messageLines(app, PROVIDER_LIMIT)[0]).toBe(PROVIDER_LIMIT);
    expect(app.frames.join('\n')).not.toContain('Resets at');
    expect(numberedRows(block)).toEqual([CONTINUE, 'Dismiss']);
    app.unmount();
  });

  it('Continue with another model opens the /model list without the current model, and choosing one switches the model and starts no run', async () => {
    const { app, backend } = await working(CONTINUE_SETUP);
    backend.finish(providerStopped(SAME_DAY_END));
    await choose(app, CONTINUE);
    const list = await untilFrame(app, listShown);
    const displays = await displaysOf(backend);
    const rows = modelRows(list);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain(displays.get(KEYED) ?? KEYED);
    expect(list).not.toContain(displays.get(QWEN) ?? QWEN);
    const display = displays.get(KEYED) ?? KEYED;
    await choose(app, display);
    await untilOutput(app, `model: ${display} (effort: not available); applies from the next run`);
    expect(switches(backend)).toEqual([`model:${KEYED}`]);
    expect(backend.started).toHaveLength(1);
    app.unmount();
  });

  it('Dismiss closes the block, switches nothing and starts no run', async () => {
    const { app, backend } = await working(CONTINUE_SETUP);
    backend.finish(providerStopped(SAME_DAY_END));
    await choose(app, 'Dismiss');
    await untilFrame(app, (shown) => !numberedRows(shown).includes(CONTINUE));
    await untilPromptDrawn(app);
    expect(switches(backend)).toEqual([]);
    expect(backend.started).toHaveLength(1);
    app.unmount();
  });

  it('a plan usage stop still offers Manage usage first', async () => {
    const { app, backend } = await working({ accounts: [account()] });
    backend.finish(stopped('plan_usage_limit', CHATGPT_PLAN, 'Manage usage', SAME_DAY_END));
    const block = await untilRow(app, CONTINUE);
    expect(numberedRows(block)).toEqual(['Manage usage', CONTINUE, 'Dismiss']);
    app.unmount();
  });
});
