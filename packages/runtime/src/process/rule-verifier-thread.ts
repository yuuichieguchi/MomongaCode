import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { systemTiming, systemWaitTiming } from '@momonga/foundation';
import type { Clock, Timing, UnixSocketPolicy } from '@momonga/foundation';
import type { RuleVerdict, RuleVerdictPhase, SovereignProofReceipt } from '@momonga/protocol';
import { ShellNotFoundError, createHostFilesystem, nodeGlobPorts } from '@momonga/policy';

type VerifyModule = typeof import('@momonga/verify');
type RuleVerifyInput = Parameters<VerifyModule['ruleVerifyInputOf']>[0];
type SolverSource = Parameters<VerifyModule['openZ3']>[0];

export type RuleSolverRecipe =
  | { readonly kind: 'installed'; readonly entry: string }
  | { readonly kind: 'bundled'; readonly entry: string; readonly wasmBinary: Uint8Array };

export type RuleVerifyJob = {
  readonly input: RuleVerifyInput;
  readonly unixSockets: UnixSocketPolicy;
  readonly solver: RuleSolverRecipe;
  readonly solverVersion: string;
  readonly budgetMs: number;
  readonly askedAtMs: number;
  readonly platform: NodeJS.Platform;
  readonly bashPath: string | undefined;
};

export type RuleVerification = { readonly verdict: RuleVerdict; readonly report: string; readonly findings: Record<string, unknown> };

export type RuleVerifyReply = ({ readonly ok: true } & RuleVerification) | { readonly ok: false; readonly reason: string };

export type SovereignVerifyJobInput = {
  readonly question: string;
  readonly context?: string;
  readonly files: readonly { readonly path: string; readonly content: string }[];
  readonly workspaceRoot?: string;
  readonly envSecrets?: readonly string[];
};

export type SovereignVerifyJob = {
  readonly kind: 'sovereign_declassify';
  readonly input: SovereignVerifyJobInput;
  readonly solver: RuleSolverRecipe;
  readonly solverVersion: string;
  readonly budgetMs: number;
};

export type SovereignVerification = {
  readonly outboundPayload: string;
  readonly symbolTable: Readonly<Record<string, string>>;
  readonly receipt: SovereignProofReceipt;
};

export type SovereignVerifyReply = ({ readonly ok: true } & SovereignVerification) | { readonly ok: false; readonly reason: string };

const sourceOf = async (_verifier: VerifyModule, recipe: RuleSolverRecipe): Promise<SolverSource> => {
  if (recipe.kind === 'installed') return { entry: recipe.entry };
  return { entry: recipe.entry, wasmBinary: recipe.wasmBinary };
};

const bashPathOf = (job: RuleVerifyJob): string => {
  if (job.bashPath === undefined) throw new ShellNotFoundError('the runtime found no bash for the verification');
  return job.bashPath;
};

export type RuleVerifyAbort = { readonly abort: string };

export type HostMarks = { askedAtMs: number; enteredAtMs: number; loadedAtMs: number; instantiatedAtMs: number };

export const hostPhasesOf = ({ askedAtMs, enteredAtMs, loadedAtMs, instantiatedAtMs }: HostMarks): RuleVerdictPhase[] => [
  { phase: 'thread-start', ms: enteredAtMs - askedAtMs },
  { phase: 'load', ms: loadedAtMs - enteredAtMs },
  { phase: 'instantiate', ms: instantiatedAtMs - loadedAtMs },
];

export const runRuleVerifyJob = async (job: RuleVerifyJob, { signal, clock, timing, onEntered }: { signal: AbortSignal; clock: Clock & Pick<Timing, 'monotonicMs'>; timing: Timing; onEntered: () => void }): Promise<RuleVerification> => {
  const enteredAtMs = clock.now();
  signal.throwIfAborted();
  const verifier = await import('@momonga/verify');
  const source = await sourceOf(verifier, job.solver);
  const loadedAtMs = clock.now();
  const engine = await verifier.openZ3(source, timing);
  const hostPhases = hostPhasesOf({ askedAtMs: job.askedAtMs, enteredAtMs, loadedAtMs, instantiatedAtMs: clock.now() });
  try {
    onEntered();
    const report = await verifier.verifyPermissions(engine.api, {
      ...job.input,
      fs: createHostFilesystem(job.platform, () => bashPathOf(job), process.env, nodeGlobPorts()),
      budgetMs: job.budgetMs,
      signal,
      clock,
      hostPhases,
      unixSockets: job.unixSockets,
    });
    return { verdict: verifier.verdictOfReport(report, job.solverVersion), report: verifier.formatReport(report), findings: report };
  } finally {
    await engine.close();
  }
};

export const runSovereignVerifyJob = async (
  job: SovereignVerifyJob,
  { signal, timing, onEntered }: { signal: AbortSignal; timing: Timing; onEntered: () => void },
): Promise<SovereignVerification> => {
  signal.throwIfAborted();
  const verifier = await import('@momonga/verify');
  const source = await sourceOf(verifier, job.solver);
  const engine = await verifier.openZ3(source, timing);
  try {
    onEntered();
    const proved = await verifier.proveSovereignSplitExecution(engine.api, job.input, {
      solverVersion: job.solverVersion,
      budgetMs: job.budgetMs,
      signal,
    });
    return {
      outboundPayload: proved.bundle.outboundPayload,
      symbolTable: proved.bundle.symbolTable,
      receipt: proved.receipt,
    };
  } finally {
    await engine.close();
  }
};

const isSovereignVerifyJob = (value: unknown): value is SovereignVerifyJob =>
  typeof value === 'object' &&
  value !== null &&
  'kind' in value &&
  value.kind === 'sovereign_declassify' &&
  'input' in value &&
  'solver' in value &&
  'solverVersion' in value &&
  typeof value.solverVersion === 'string' &&
  'budgetMs' in value &&
  typeof value.budgetMs === 'number';

const isRuleVerifyJob = (value: unknown): value is RuleVerifyJob =>
  typeof value === 'object' && value !== null && 'input' in value && 'solver' in value && 'solverVersion' in value && typeof value.solverVersion === 'string' && 'budgetMs' in value && typeof value.budgetMs === 'number' && 'askedAtMs' in value && typeof value.askedAtMs === 'number' && 'platform' in value && typeof value.platform === 'string';

const isRuleVerifyAbort = (value: unknown): value is RuleVerifyAbort => typeof value === 'object' && value !== null && 'abort' in value && typeof value.abort === 'string';

if (!isMainThread && parentPort !== null && isSovereignVerifyJob(workerData)) {
  const port = parentPort;
  const asker = new AbortController();
  port.on('message', (message: unknown) => {
    if (isRuleVerifyAbort(message)) asker.abort(new Error(message.abort));
  });
  const post = (reply: SovereignVerifyReply): void => port.postMessage(reply);
  void runSovereignVerifyJob(workerData, { signal: asker.signal, timing: systemWaitTiming, onEntered: () => port.postMessage({ entered: true }) }).then(
    (verification) => post({ ok: true, ...verification }),
    (error: unknown) => post({ ok: false, reason: error instanceof Error ? error.message : String(error) }),
  );
} else if (!isMainThread && parentPort !== null && isRuleVerifyJob(workerData)) {
  const port = parentPort;
  const asker = new AbortController();
  port.on('message', (message: unknown) => {
    if (isRuleVerifyAbort(message)) asker.abort(new Error(message.abort));
  });
  const post = (reply: RuleVerifyReply): void => port.postMessage(reply);
  void runRuleVerifyJob(workerData, { signal: asker.signal, clock: systemTiming, timing: systemWaitTiming, onEntered: () => port.postMessage({ entered: true }) }).then(
    (verification) => post({ ok: true, ...verification }),
    (error: unknown) => post({ ok: false, reason: error instanceof Error ? error.message : String(error) }),
  );
}
