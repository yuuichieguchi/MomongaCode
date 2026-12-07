import path from 'node:path';
import { mapAsync, nodeFileSystem, protectedSetFor, sha256Hex } from '@momonga/foundation';
import type { Awaitable, Clock, LayoutLocks, MomongaPaths, UnixSocketPolicy, VerdictSubject } from '@momonga/foundation';
import { ShellNotFoundError, askedBy } from '@momonga/policy';
import type { PolicyHostFilesystem } from '@momonga/policy';
import { createPolicyFilesystem, resolveBashPath } from '@momonga/tools';
import type { ShellHost } from '@momonga/tools';
import { RULE_VERIFY_BUDGET_MS, RULE_VERIFY_LOAD_ALLOWANCE_MS } from '@momonga/protocol';
import type { PermissionMode, SovereignProofReceipt } from '@momonga/protocol';
import type { RuleVerification, RuleVerifierPort } from '../ports.ts';
import type { ServiceTimers } from '../service/timers.ts';
import { RULE_VERIFIER_THREAD_CODE } from './rule-verifier-thread-code.generated.ts';
import { verifyInThread, verifySovereignInThread } from './rule-verifier-thread-client.ts';
import type { RuleSolverRecipe, SovereignVerifyJobInput } from './rule-verifier-thread.ts';

type VerifyModule = typeof import('@momonga/verify');
type VerifyRequest = Parameters<VerifyModule['verifyPermissions']>[1];
type RuleVerifyInput = Parameters<VerifyModule['ruleVerifyInputOf']>[0];
type VigilExtras = Pick<VerifyRequest, 'skills' | 'tracePolicies' | 'security'>;

export type RuleSolverHost = {
  solverVersion(): Promise<string>;
  loadVerifier(): Promise<VerifyModule>;
  recipe(verifier: VerifyModule): Promise<RuleSolverRecipe>;
  threadCode?: string;
};

export type RuleSolverSource = (paths: Pick<MomongaPaths, 'executables'>, locks: LayoutLocks) => RuleSolverHost;

export { RULE_VERIFY_LOAD_ALLOWANCE_MS } from '@momonga/protocol';

const INSTALLED_SOLVER_CODE: readonly string[] = ['z3-built.js', 'z3-built.wasm'];

const installedIdentityOf = async (entry: string): Promise<string> => {
  const files = [entry, ...INSTALLED_SOLVER_CODE.map((name) => path.join(path.dirname(entry), name))];
  const hashes = await mapAsync(files, async (file) => sha256Hex(await nodeFileSystem.readFile(file)));
  return `z3 ${sha256Hex(JSON.stringify(hashes))}`;
};

export const installedRuleSolver = (from: string): RuleSolverHost => {
  const loadVerifier = (): Promise<VerifyModule> => import('@momonga/verify');
  let identity: Promise<string> | undefined;
  return {
    loadVerifier,
    solverVersion: () => (identity ??= loadVerifier().then((verifier) => installedIdentityOf(verifier.resolveInstalledZ3(from)))),
    recipe: async (verifier) => ({ kind: 'installed', entry: verifier.resolveInstalledZ3(from) }),
  };
};

export type RuleVerifierDeps = {
  host: RuleSolverHost;
  fs: PolicyHostFilesystem;
  paths: Pick<MomongaPaths, 'home' | 'root' | 'keychains'>;
  timers: ServiceTimers;
  bashPath: () => Awaitable<string>;
  clock: Clock;
  budgetMs: number;
  startBoundMs: number;
};

export const createRuleVerifier = ({ host, fs: policyFilesystem, paths, timers, bashPath, clock, budgetMs, startBoundMs }: RuleVerifierDeps): RuleVerifierPort => {
  const foundBashPath = async (): Promise<string | undefined> => {
    try {
      return await bashPath();
    } catch (error) {
      if (error instanceof ShellNotFoundError) return undefined;
      throw error;
    }
  };
  const prepared = new WeakMap<object, { readonly unixSockets: UnixSocketPolicy; readonly vigilChecks?: VigilExtras }>();
  const preparedInput = (input: VerdictSubject): RuleVerifyInput => {
    if (!prepared.has(input)) throw new Error('the rule verifier was given an input it did not prepare');
    return input as RuleVerifyInput;
  };
  const preparedExtrasOf = (input: VerdictSubject): { readonly unixSockets: UnixSocketPolicy; readonly vigilChecks?: VigilExtras } => {
    const extras = prepared.get(input);
    if (extras === undefined) throw new Error('the rule verifier was given an input it did not prepare');
    return extras;
  };
  const report = async (input: VerdictSubject, signal: AbortSignal): Promise<RuleVerification> => {
    const request = preparedInput(input);
    const extras = preparedExtrasOf(input);
    signal.throwIfAborted();
    const verifier = await host.loadVerifier();
    return verifyInThread(
      { code: host.threadCode ?? RULE_VERIFIER_THREAD_CODE, timers, startBoundMs },
      {
        input: extras.vigilChecks === undefined ? request : ({ ...request, ...extras.vigilChecks } as RuleVerifyInput),
        unixSockets: extras.unixSockets,
        solver: await host.recipe(verifier),
        solverVersion: await host.solverVersion(),
        budgetMs,
        askedAtMs: clock.now(),
        platform: policyFilesystem.platform,
        bashPath: await foundBashPath(),
      },
      signal,
    );
  };
  return {
    solverVersion: host.solverVersion,
    inputOf: async ({ secrets, mandateChecks, vigilChecks, ...request }, signal) => {
      const verifier = await host.loadVerifier();
      const subject = verifier.ruleVerifyInputOf({
        ...request,
        protectedSet: await protectedSetFor(request.roots, askedBy(policyFilesystem, signal)),
        secretLocations: verifier.secretLocationsOf(paths, secrets),
        deniedLocations: verifier.secretLocationsOf(paths, []),
      });
      const input = mandateChecks === undefined ? subject : { ...subject, ...mandateChecks };
      prepared.set(input, {
        unixSockets: request.unixSockets,
        ...(vigilChecks === undefined ? {} : { vigilChecks }),
      });
      return input;
    },
    needsVerdict: async (input) => (await host.loadVerifier()).needsVerdict(preparedInput(input)),
    report,
    verify: async (input, signal) => (await report(input, signal)).verdict,
  };
};

export type ProductRuleVerifierDeps = {
  solver: RuleSolverSource | undefined;
  paths: Pick<MomongaPaths, 'home' | 'root' | 'keychains' | 'executables'>;
  locks: LayoutLocks;
  timers: ServiceTimers;
  shellHost: Pick<ShellHost, 'platform' | 'isExecutable'>;
  env: NodeJS.ProcessEnv;
  clock: Clock;
  budgetMs: number;
};

export type StandalonePolicyFileRequest = {
  readonly file: string;
  readonly format: 'auto' | 'settings-json' | 'opencode-json';
  readonly home: string;
  readonly cwd: string;
  readonly platform: NodeJS.Platform;
  readonly modeOverride?: PermissionMode;
  readonly secrets?: readonly string[];
};

export type StandalonePolicyFileVerifier = (
  request: StandalonePolicyFileRequest,
  signal: AbortSignal,
) => Promise<{ readonly ok: boolean; readonly output: string }>;

const verifyPolicyFileWithHost =
  (host: RuleSolverHost): StandalonePolicyFileVerifier =>
  async (request, signal) => {
    const verifier = await host.loadVerifier();
    try {
      const recipe = await host.recipe(verifier);
      const solver =
        recipe.kind === 'bundled'
          ? { entry: recipe.entry, ...(recipe.wasmBinary === undefined ? {} : { wasmBinary: recipe.wasmBinary }) }
          : { entry: recipe.entry };
      const result = await verifier.verifyPolicyFiles({
        files: [request.file],
        format: request.format,
        home: request.home,
        cwd: request.cwd,
        platform: request.platform,
        signal,
        solver,
        ...(request.modeOverride === undefined ? {} : { modeOverride: request.modeOverride }),
        ...(request.secrets === undefined || request.secrets.length === 0 ? {} : { secrets: request.secrets }),
      });
      return { ok: result.exitCode === 0, output: result.text };
    } catch (error) {
      if (error instanceof verifier.PolicyFileError) {
        return { ok: false, output: error.message };
      }
      throw error;
    }
  };

export const defaultStandalonePolicyFileVerifier: StandalonePolicyFileVerifier = verifyPolicyFileWithHost(
  installedRuleSolver(import.meta.url),
);

export const createStandalonePolicyFileVerifier = ({
  solver,
  paths,
  locks,
}: {
  readonly solver: RuleSolverSource | undefined;
  readonly paths: Pick<MomongaPaths, 'executables'>;
  readonly locks: LayoutLocks;
}): StandalonePolicyFileVerifier =>
  solver === undefined ? defaultStandalonePolicyFileVerifier : verifyPolicyFileWithHost(solver(paths, locks));

export type SovereignDeclassifyVerified = {
  readonly outboundPayload: string;
  readonly receipt: SovereignProofReceipt;
  rehydrate(advice: string): string;
};

export type SovereignDeclassifyVerifier = (
  input: SovereignVerifyJobInput,
  signal: AbortSignal,
) => Promise<SovereignDeclassifyVerified>;

const verifySovereignWithHost =
  (host: RuleSolverHost, timers: ServiceTimers, budgetMs: number): SovereignDeclassifyVerifier =>
  async (input, signal) => {
    signal.throwIfAborted();
    const verifier = await host.loadVerifier();
    const verified = await verifySovereignInThread(
      { code: host.threadCode ?? RULE_VERIFIER_THREAD_CODE, timers, startBoundMs: RULE_VERIFY_LOAD_ALLOWANCE_MS },
      {
        kind: 'sovereign_declassify',
        input,
        solver: await host.recipe(verifier),
        solverVersion: await host.solverVersion(),
        budgetMs,
      },
      signal,
    );
    return {
      outboundPayload: verified.outboundPayload,
      receipt: verified.receipt,
      rehydrate: (advice: string) => verifier.rehydrateSovereignAdvice(advice, verified.symbolTable),
    };
  };

export const defaultSovereignDeclassifyVerifier = (
  timers: ServiceTimers,
  budgetMs: number = RULE_VERIFY_BUDGET_MS,
): SovereignDeclassifyVerifier => verifySovereignWithHost(installedRuleSolver(import.meta.url), timers, budgetMs);

export const createSovereignDeclassifyVerifier = ({
  solver,
  paths,
  locks,
  timers,
  budgetMs = RULE_VERIFY_BUDGET_MS,
}: {
  readonly solver: RuleSolverSource | undefined;
  readonly paths: Pick<MomongaPaths, 'executables'>;
  readonly locks: LayoutLocks;
  readonly timers: ServiceTimers;
  readonly budgetMs?: number;
}): SovereignDeclassifyVerifier =>
  verifySovereignWithHost(solver === undefined ? installedRuleSolver(import.meta.url) : solver(paths, locks), timers, budgetMs);

export const productRuleVerifier = ({ solver, paths, locks, timers, shellHost, env, clock, budgetMs }: ProductRuleVerifierDeps): RuleVerifierPort =>
  createRuleVerifier({
    host: solver === undefined ? installedRuleSolver(import.meta.url) : solver(paths, locks),
    fs: createPolicyFilesystem(),
    paths,
    timers,
    bashPath: () => resolveBashPath(shellHost.platform, { isExecutable: shellHost.isExecutable, env }),
    clock,
    budgetMs,
    startBoundMs: RULE_VERIFY_LOAD_ALLOWANCE_MS,
  });
