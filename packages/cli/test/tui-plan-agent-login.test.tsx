import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { PLAN_PROFILES, assertPlanProfile } from '@momonga/config';
import type { PlanProfiles } from '@momonga/config';
import type { AgentAccountView, AgentProfileView, PlanAgentAccountsResponse } from '@momonga/protocol';
import { TEST_AGENT_PROFILE_ID, testAgentProfileData } from '@momonga/testkit';
import { untilFrame, untilOutput } from './ink-helpers.ts';
import type { Instance } from './ink-helpers.ts';
import { freshHome } from './fresh-home.ts';
import { account, CHATGPT, choose, eventually, fakePlanBackend, PLAN_TEST_TIMEOUT_MS, rowNumberOf, startPlan, submitLine, untilRow } from './fake-plan-gateway.tsx';
import type { FakePlanBackend } from './fake-plan-gateway.tsx';
import { authLogin, authLogout, authResetHost, authResume, authStatus } from '../src/commands/auth.ts';
import type { AuthLoginPorts } from '../src/commands/auth.ts';
import { modelsCatalog } from '../src/commands/models.ts';
import { agentNotConnectedLines } from '../src/plan/accounts.ts';
import { EXIT_FAILURE, EXIT_USAGE, momongaLayout, systemTiming } from '@momonga/foundation';

vi.setConfig({ testTimeout: PLAN_TEST_TIMEOUT_MS });

const PROFILES: PlanProfiles = { ...PLAN_PROFILES, [TEST_AGENT_PROFILE_ID]: assertPlanProfile(testAgentProfileData(), 'test profile') };

const AGENT_VIEW: AgentProfileView = {
  id: TEST_AGENT_PROFILE_ID,
  kind: 'acpAgent',
  loginLabel: 'Use Test Agent',
  connected: false,
  messages: { pickerLabel: 'Test Agent (subscription)', description: 'Runs each session in the local Test Agent program.', planInUseLabel: 'Using Test Agent plan', signInRequiredMessage: 'Not signed in to Test Agent', inviteTitle: 'Use your Test Agent plan in this app.' },
};

const MODELS = [
  { id: 'gemini-4-neon', name: 'Gemini 4 Neon' },
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
];

const agentRow = (): AgentAccountView => ({ profile: TEST_AGENT_PROFILE_ID, label: TEST_AGENT_PROFILE_ID, state: 'active', active: true, pinnedBy: [], models: MODELS, reported: [] });

const notConnectedRow = (cause: string): AgentAccountView => ({ profile: TEST_AGENT_PROFILE_ID, label: TEST_AGENT_PROFILE_ID, state: 'needs_sign_in', active: true, pinnedBy: [], cause });

const agents = (row: AgentAccountView): PlanAgentAccountsResponse => ({ profiles: [AGENT_VIEW], accounts: [row] });

const ROW = 'Test Agent (subscription)';

const ready = async (app: Instance): Promise<void> => {
  await untilFrame(app, '◇ manual');
};

const routesOf = (backend: FakePlanBackend): string[] => backend.planCalls.map((call) => call.route);

const checks = (backend: FakePlanBackend): number => routesOf(backend).filter((route) => route === 'checked-accounts').length;

const settingsOf = (home: string): unknown => JSON.parse(fs.readFileSync(momongaLayout(home, process.platform, {}).settingsFile, 'utf8'));

describe('/login lists a row for each agent-kind plan profile from its check', () => {
  it('a signed-in agent row is listed once checked; the start and the list read do not check any other time', async () => {
    const { app, backend } = await startPlan({ accounts: [], agentAccounts: agents(agentRow()) });
    await ready(app);
    expect(checks(backend)).toBe(0);
    await submitLine(app, '/login');
    const listed = await untilFrame(app, 'Add an API key');
    expect(listed).toContain(`${ROW} [subscription] · signed in as ${TEST_AGENT_PROFILE_ID}`);
    expect(checks(backend)).toBe(1);
    app.unmount();
  });

  it('choosing a signed-in row opens the models it reported; choosing one writes it as a model of the profile and shows the plan line, with no second check and no usage line', async () => {
    const home = freshHome();
    const { app, backend } = await startPlan({ accounts: [], agentAccounts: agents(agentRow()), planProfiles: PROFILES, settingsPlace: { home, projectDir: home } });
    await ready(app);
    await submitLine(app, '/login');
    await choose(app, ROW);
    await untilRow(app, `gemini-4-neon · Gemini 4 Neon · ${ROW}`, `Choose a model of ${TEST_AGENT_PROFILE_ID}`);
    await choose(app, `claude-opus-5-5 · Claude Opus 5.5 · ${ROW}`);
    await untilOutput(app, 'Using Test Agent plan.');
    expect(settingsOf(home)).toMatchObject({ models: { connections: [{ adapter: 'acp-agent', plan: { profile: TEST_AGENT_PROFILE_ID }, models: [{ id: 'claude-opus-5-5' }] }] } });
    expect(checks(backend)).toBe(1);
    expect(routesOf(backend).filter((route) => route.endsWith('/models') || route.endsWith('/targets'))).toEqual([]);
    expect(app.frames.join('\n')).not.toContain('Manage usage');
    app.unmount();
  });

  it.each([
    ['not installed', 'Install the Test Agent program.'],
    ['not signed in', 'Sign in with the Test Agent program itself.'],
    ['another failure', 'agy exited with code 3'],
  ])('a row whose agent is %s shows sign-in required, and choosing it prints its cause and writes nothing', async (_case, cause) => {
    const home = freshHome();
    const { app, backend } = await startPlan({ accounts: [], agentAccounts: agents(notConnectedRow(cause)), planProfiles: PROFILES, settingsPlace: { home, projectDir: home } });
    await ready(app);
    await submitLine(app, '/login');
    const listed = await untilFrame(app, 'Add an API key');
    expect(listed).toContain(`${ROW} [subscription] · sign-in required`);
    await choose(app, ROW);
    await untilOutput(app, cause);
    expect(fs.existsSync(momongaLayout(home, process.platform, {}).settingsFile)).toBe(false);
    expect(checks(backend)).toBe(1);
    app.unmount();
  });

  it('/login with the profile named runs the check once and goes to the row', async () => {
    const { app, backend } = await startPlan({ accounts: [], agentAccounts: agents(notConnectedRow('Install the Test Agent program.')) });
    await ready(app);
    await submitLine(app, `/login ${TEST_AGENT_PROFILE_ID}`);
    await untilOutput(app, 'Install the Test Agent program.');
    expect(checks(backend)).toBe(1);
    app.unmount();
  });
});

describe('/logout and the other readers of the account list', () => {
  it('/logout does not offer a row of the agent kind; other rows are offered as before', async () => {
    const { app } = await startPlan({ profiles: [CHATGPT, AGENT_VIEW], accounts: [account({ label: 'work' }), agentRow()] });
    await ready(app);
    await submitLine(app, '/logout');
    const listed = await untilFrame(app, 'work · ada@example.com');
    expect(listed).not.toContain(`${TEST_AGENT_PROFILE_ID} · active`);
    app.unmount();
  });

  it('/model does not check the agent', async () => {
    const { app, backend } = await startPlan({ accounts: [], agentAccounts: agents(agentRow()) });
    await ready(app);
    const readsBefore = routesOf(backend).filter((route) => route === 'agent-accounts').length;
    await submitLine(app, '/model');
    await eventually(() => routesOf(backend).filter((route) => route === 'agent-accounts').length > readsBefore, 'the model list read the account list after /model');
    expect(checks(backend)).toBe(0);
    app.unmount();
  });
});

describe('/auth status and momonga auth status show the checked agent rows', () => {
  it('prints the agent row with its state and cause, and no usage line for a profile that has none', async () => {
    const written: string[] = [];
    const reads: string[] = [];
    const code = await authStatus(
      {
        stdout: { write: (text: string) => void written.push(text) },
        plan: {
          accounts: async (checking) => {
            reads.push(checking.kind);
            return { profiles: [AGENT_VIEW], accounts: [notConnectedRow('Sign in with the Test Agent program itself.')] };
          },
          agentRow: async () => {
            throw new Error('auth status reads no single agent row');
          },
        },
        listing: async () => ({ object: 'list', data: [], start: null, roles: {} }),
      },
      { json: false },
    );
    expect(code).toBe(0);
    const text = written.join('');
    expect(text).toContain(`${ROW} (${TEST_AGENT_PROFILE_ID})`);
    expect(text).toContain(`${TEST_AGENT_PROFILE_ID}    sign-in required`);
    expect(text).toContain('Sign in with the Test Agent program itself.');
    expect(text).not.toContain('Manage usage');
    expect(reads).toEqual(['all']);
  });
});

describe('the invitation line of an agent-kind profile at the start', () => {
  const INVITATION = 'Use your Test Agent plan in this app. /login connects it';
  const NO_CHATGPT_INVITATION = { 'invite:chatgpt': 'x' };

  it('a profile with no model in settings is invited, and the start checks no agent', async () => {
    const { app, backend } = await startPlan({ accounts: [], agentProfiles: [AGENT_VIEW], dismissed: NO_CHATGPT_INVITATION });
    await ready(app);
    await untilFrame(app, INVITATION);
    expect(checks(backend)).toBe(0);
    expect(routesOf(backend)).toContain('agent-accounts');
    app.unmount();
  });

  it.each([
    ['a model of it is in settings', [{ ...AGENT_VIEW, connected: true }], NO_CHATGPT_INVITATION],
    ['its invitation was dismissed', [AGENT_VIEW], { ...NO_CHATGPT_INVITATION, [`invite:${TEST_AGENT_PROFILE_ID}`]: 'x' }],
  ])('no line when %s, and the start checks no agent', async (_case, agentProfiles, dismissed) => {
    const { app, backend } = await startPlan({ accounts: [], agentProfiles, dismissed });
    await ready(app);
    await eventually(() => routesOf(backend).includes('agent-accounts'), 'the start read the agent profiles');
    await submitLine(app, '/status');
    expect(app.frames.join('\n')).not.toContain(INVITATION);
    expect(checks(backend)).toBe(0);
    app.unmount();
  });
});

describe('the welcome screen lists the agent-kind profiles from the one start listing', () => {
  const welcomeShown = (app: Instance): Promise<string> => untilFrame(app, (shown) => shown.includes('Connect a model to start') && shown.includes('Use a local server'));

  it('lists the agent row after the existing rows, and nothing is checked until it is chosen', async () => {
    const { app, backend } = await startPlan({ models: [], accounts: [], agentProfiles: [AGENT_VIEW], agentAccounts: agents(agentRow()) });
    const frame = await welcomeShown(app);
    expect(rowNumberOf(frame, 'Continue with ChatGPT')).toBe(1);
    expect(rowNumberOf(frame, 'Use Test Agent')).toBe(2);
    expect(rowNumberOf(frame, 'Use an API key')).toBe(3);
    expect(rowNumberOf(frame, 'Use a local server')).toBe(4);
    expect(checks(backend)).toBe(0);
    expect(routesOf(backend).filter((route) => route === 'agent-accounts')).toHaveLength(1);
    app.unmount();
  });

  it('choosing the agent row checks once, then opens the models it reported, and choosing one writes it', async () => {
    const home = freshHome();
    const { app, backend } = await startPlan({ models: [], accounts: [], agentProfiles: [AGENT_VIEW], agentAccounts: agents(agentRow()), planProfiles: PROFILES, settingsPlace: { home, projectDir: home } });
    await welcomeShown(app);
    await choose(app, 'Use Test Agent');
    await untilRow(app, `gemini-4-neon · Gemini 4 Neon · ${ROW}`, `Choose a model of ${TEST_AGENT_PROFILE_ID}`);
    expect(checks(backend)).toBe(1);
    await choose(app, `claude-opus-5-5 · Claude Opus 5.5 · ${ROW}`);
    await untilOutput(app, 'Using Test Agent plan.');
    expect(settingsOf(home)).toMatchObject({ models: { connections: [{ adapter: 'acp-agent', plan: { profile: TEST_AGENT_PROFILE_ID }, models: [{ id: 'claude-opus-5-5' }] }] } });
    expect(checks(backend)).toBe(1);
    app.unmount();
  });
});

describe('the CLI subcommands read the account list through the one reader, with the arguments of their terminal UI faces', () => {
  const written = () => {
    const lines: string[] = [];
    return { lines, write: (text: string): void => void lines.push(text), text: (): string => lines.join('') };
  };

  const loginPortsOf = (backend: FakePlanBackend, out: ReturnType<typeof written>, err: ReturnType<typeof written>): AuthLoginPorts => ({
    planProfiles: PROFILES,
    stdout: out,
    stderr: err,
    plan: backend.plan,
    startListener: backend.startSignInListener,
    openUrl: () => Promise.resolve(),
    sandbox: async () => 'seatbelt' as const,
    signal: new AbortController().signal,
    timers: systemTiming,
    isTerminal: false,
  });

  it('auth login <agent profile> checks that profile once and prints the cause /login <provider> shows', async () => {
    const cause = 'Sign in with the Test Agent program itself.';
    const row = notConnectedRow(cause);
    const backend = fakePlanBackend({ accounts: [], agentAccounts: agents(row) });
    const out = written();
    const err = written();
    expect(await authLogin(loginPortsOf(backend, out, err), { provider: TEST_AGENT_PROFILE_ID })).toBe(EXIT_FAILURE);
    expect(err.text()).toBe(`${agentNotConnectedLines({ cause }).join('\n')}\n`);
    expect(checks(backend)).toBe(1);
  });

  it('auth login with no provider reads the /login list, which checks every agent profile', async () => {
    const backend = fakePlanBackend({ accounts: [], agentAccounts: agents(agentRow()) });
    const err = written();
    expect(await authLogin(loginPortsOf(backend, written(), err), {})).toBe(EXIT_USAGE);
    expect(err.text()).toContain(TEST_AGENT_PROFILE_ID);
    expect(checks(backend)).toBe(1);
  });

  it('auth logout offers no row of the agent kind and refuses to sign one out by its label, and starts no agent', async () => {
    const backend = fakePlanBackend({ accounts: [account({ label: 'work' })], agentAccounts: agents(agentRow()) });
    const offered: string[][] = [];
    const choose = async (_question: string, rows: readonly string[]): Promise<number | undefined> => {
      offered.push([...rows]);
      return undefined;
    };
    expect(await authLogout({ stdout: written(), stderr: written(), plan: backend.plan, isTerminal: true, choose }, {})).toBe(EXIT_USAGE);
    expect(offered).toEqual([[expect.stringContaining('work')]]);
    await expect(authLogout({ stdout: written(), stderr: written(), plan: backend.plan, isTerminal: false }, { account: TEST_AGENT_PROFILE_ID })).rejects.toThrow(`no saved account is labelled "${TEST_AGENT_PROFILE_ID}"`);
    expect(routesOf(backend)).not.toContain('sign-out');
    expect(checks(backend)).toBe(0);
  });

  it('auth resume, auth reset-host and models catalog start no agent', async () => {
    const backend = fakePlanBackend({ accounts: [account({ label: 'work' })], agentAccounts: agents(agentRow()) });
    await authResume({ stdout: written(), stderr: written(), plan: backend.plan }, { account: 'work' });
    await authResetHost({ stdout: written(), stderr: written(), plan: backend.plan, isTerminal: false }, { yes: true });
    await modelsCatalog({ stdout: written(), stderr: written(), plan: backend.plan }, { json: true, account: 'work' });
    expect(routesOf(backend).filter((route) => route === 'agent-accounts').length).toBe(3);
    expect(checks(backend)).toBe(0);
  });
});

describe('a row of an agent-kind profile met outside a /login visit reads that profile', () => {
  it('choosing an agent model whose target needs a sign-in checks that profile once and shows the cause, with no error', async () => {
    const cause = 'Sign in with the Test Agent program itself.';
    const row = notConnectedRow(cause);
    const { app, backend } = await startPlan({
      chain: ['agent-model'],
      billing: { 'agent-model': 'plan' },
      planTargets: { 'agent-model': { profile: TEST_AGENT_PROFILE_ID } },
      health: { 'agent-model': { ok: false, breaker: 'closed', reason: 'sign_in_required' } },
      accounts: [],
      agentAccounts: agents(row),
    });
    await ready(app);
    await submitLine(app, '/model');
    await choose(app, 'agent-model');
    await untilOutput(app, 'Sign in with the Test Agent program itself.');
    expect(checks(backend)).toBe(1);
    expect(app.frames.join('\n')).not.toContain('unknown subscription provider');
    expect(app.frames.join('\n')).not.toContain('has no');
    app.unmount();
  });
});
