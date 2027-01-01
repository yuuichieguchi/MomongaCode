import type { Command } from 'commander';
import { InvalidArgumentError, Option } from 'commander';
import { DEFAULT_DATASET_SEED, GATE_NAMES, MAX_DATASET_SEED } from '@momonga/eval';
import { GROUP_KEYS, RUN_GROUP_KEYS } from '@momonga/reliability';
import type { GroupKey, RunGroupKey } from '@momonga/reliability';
import { GOVERNING_KINDS, INBOX_DELIVERIES, MCP_REAP_REASONS, MEMORY_KINDS, MEMORY_SCOPES, PEER_MESSAGE_STATES, PERMISSION_MODES, REVIEW_LABELS, REVIEW_SAMPLE_SIZE, SESSION_INBOUND_POLICIES, UNDO_SCOPES } from '@momonga/protocol';
import type { GoverningEnforcement, GoverningKind, InboxDelivery, MemoryKind, MemoryScope, PeerMessageState, PermissionMode, UndoScope } from '@momonga/protocol';
import { pathsOf } from '../paths.ts';
import { POLICY_FILE_FORMATS } from '../ports.ts';
import type { PolicyFileFormat } from '../ports.ts';
import type { ProgramDeps } from '../program-deps.ts';
import { UsageError } from '../usage-error.ts';
import { runAuthLogin, runAuthLogout, runAuthResetHost, runAuthResume, runAuthStatus, runModelsCatalog } from './auth-wiring.ts';
import { contextGraph, contextImprove, guidelineAdopt, guidelineList, guidelineRollback } from './context.ts';
import { showCost } from './cost.ts';
import { elicit } from './elicit.ts';
import { autoModeCheck, autoModeCheckPortsOf, autoModeStatus, autoModeStatusPortsOf } from './auto-mode.ts';
import { compareContext, evaluate, evaluateContext } from './evaluate.ts';
import { evaluateYield } from './yield.ts';
import { mcpList, mcpLogin, mcpQuotaStatus, mcpReap } from './mcp.ts';
import { lspRestart, lspStatus, lspStop } from './lsp.ts';
import { memoryAccept, memoryAdd, memoryDelete, memoryHistory, memoryList, memoryPromote, memoryReject, memoryRestore, memoryReview, memoryShow, memoryVerify } from './memory.ts';
import { ruleAdd, ruleHistory, ruleList, ruleRetire } from './rule.ts';
import { listJobs, watchJob } from './jobs.ts';
import { advisorConsultCommand, forkSessionCommand, parseUndoScope, undoSessionCommand, worktreeCommand } from './workflow.ts';
import { oracleCheckCommand, oracleEvolveCommand, oracleListCommand, oracleMutateCommand } from './oracle.ts';
import { botCreateCommand, botInboxCommand, botListCommand, botPauseCommand, botRemoveCommand, botResolveCommand, botResumeCommand, botRoutineAddCommand, botRoutinePauseCommand, botRoutineRemoveCommand, botRunCommand } from './bot.ts';
import { factoryAddCommand, factoryApproveCommand, factoryConfigCommand, factoryDispatchCommand, factoryListCommand, factoryPauseCommand, factoryRejectCommand, factoryResumeCommand, factoryStatusCommand } from './factory.ts';
import { checkModels, detectModels, listModels, modelsShellOf, runModelsForm } from './models.ts';
import type { FormOption, ModelsForm, ModelsShell } from './models.ts';
import { computerUseDoctor, computerUseVerify } from './computer-use.ts';
import { inspectSession } from './inspect.ts';
import { policyVerify } from './policy.ts';
import { skillEvolve, skillInspect } from './skill.ts';
import { sandboxCheck } from './sandbox.ts';
import { DEFAULT_REPORT_DAYS, MAX_REPORT_DAYS, showReliability, showReliabilityVerification } from './reliability.ts';
import { evaluateBench } from './bench.ts';
import { reviewPermissions } from './review.ts';
import type { ReviewOptions } from './review.ts';
import { showStatus } from './runs.ts';
import { projectCheckClear, projectCheckSet, projectCheckShow } from './project-check.ts';
import { secretSet } from './secret.ts';
import { TRUST_DECISIONS, trustFolder } from './trust.ts';
import { sessionsApprove, sessionsInbound, sessionsList, sessionsMessages, sessionsReject, sessionsRename, sessionsSend } from './sessions.ts';
import { exitOfMeasurement } from '../measurement-exit.ts';

export type CommandGroup = (program: Command, deps: ProgramDeps) => void;

const collect = (value: string, previous: readonly string[]): string[] => [...previous, value];

const seedArgument = (text: string): number => {
  const value = Number(text);
  if (!Number.isInteger(value) || value < 0 || value > MAX_DATASET_SEED) throw new InvalidArgumentError(`expected an integer from 0 to ${MAX_DATASET_SEED}`);
  return value;
};

const registerElicit: CommandGroup = (program, deps) => {
  program
    .command('elicit [input-id]')
    .description('list pending MCP input requests, show one, or answer it with --accept, --decline, --cancel or --responses')
    .option('--accept', 'accept the request')
    .option('--decline', 'decline the request')
    .option('--cancel', 'cancel the request')
    .option('--set <name=value>', 'a field of the form to accept with; repeat for several fields', collect, [])
    .option('--responses <json>', 'the complete answer as JSON keyed by request key')
    .action(async (inputId: string | undefined, options: { accept?: true; decline?: true; cancel?: true; set: string[]; responses?: string }) => {
      deps.complete(
        await elicit(
          deps.ports,
          await pathsOf(deps.ports),
          inputId,
          { accept: options.accept === true, decline: options.decline === true, cancel: options.cancel === true, set: options.set, ...(options.responses === undefined ? {} : { responses: options.responses }) },
          deps.interrupt,
        ),
      );
    });
};

const registerMcp: CommandGroup = (program, deps) => {
  const mcp = program.command('mcp').description('inspect, authorize and reap the MCP servers of this folder');
  mcp
    .command('list')
    .description('list the MCP servers with their transport and authorization state')
    .option('--json', 'print the servers as JSON')
    .action(async (options: { json?: true }) => {
      deps.complete(await mcpList(deps.ports, await pathsOf(deps.ports), options.json === true));
    });
  mcp
    .command('login <server>')
    .description('authorize a remote MCP server in the browser')
    .option('--no-browser', 'print the authorization URL without opening the browser')
    .action(async (server: string, options: { browser: boolean }) => {
      deps.complete(await mcpLogin(deps.ports, await pathsOf(deps.ports), server, { openBrowser: options.browser, interrupt: deps.interrupt }));
    });
  mcp
    .command('status')
    .description('show live MCP server memory and idle timers against configured bounds')
    .option('--json', 'print the status as JSON')
    .action(async (options: { json?: true }) => {
      deps.complete(await mcpQuotaStatus(deps.ports, await pathsOf(deps.ports), options.json === true));
    });
  mcp
    .command('reap [server]')
    .description('disconnect idle or over-budget MCP server connections')
    .addOption(new Option('--reason <reason>', 'reap filter').choices(MCP_REAP_REASONS))
    .option('--json', 'print the result as JSON')
    .action(async (server: string | undefined, options: { reason?: string; json?: true }) => {
      deps.complete(await mcpReap(deps.ports, await pathsOf(deps.ports), server, options.reason, options.json === true));
    });
};

const registerLsp: CommandGroup = (program, deps) => {
  const lsp = program
    .command('lsp')
    .description('inspect, restart and stop language servers (LSP) for this folder')
    .option('--json', 'print the status as JSON')
    .action(async (options: { json?: true }) => {
      deps.complete(await lspStatus(deps.ports, await pathsOf(deps.ports), options.json === true));
    });
  lsp
    .command('status')
    .description('show configured and running language servers for this folder')
    .option('--json', 'print the status as JSON')
    .action(async (options: { json?: true }) => {
      deps.complete(await lspStatus(deps.ports, await pathsOf(deps.ports), options.json === true));
    });
  lsp
    .command('restart [server]')
    .description('restart running language servers for this folder')
    .option('--json', 'print the result as JSON')
    .action(async (server: string | undefined, options: { json?: true }) => {
      deps.complete(await lspRestart(deps.ports, await pathsOf(deps.ports), server, options.json === true));
    });
  lsp
    .command('stop [server]')
    .description('stop running language servers for this folder')
    .option('--json', 'print the result as JSON')
    .action(async (server: string | undefined, options: { json?: true }) => {
      deps.complete(await lspStop(deps.ports, await pathsOf(deps.ports), server, options.json === true));
    });
};

const registerAuth: CommandGroup = (program, deps) => {
  const auth = program.command('auth').description('sign in to a subscription provider, sign out, and show the saved accounts');
  auth
    .command('login [provider]')
    .description('sign in to a subscription provider in the browser')
    .option('--account <label>', 'the label of the account; the first free label by default')
    .option('--no-browser', 'print the authorization URL without opening the browser')
    .option('--reconsent', 'sign in again to enable plan use for the account')
    .option('--yes', 'save a first sign-in without asking whether the account is the one meant')
    .action(async (provider: string | undefined, options: { account?: string; browser: boolean; reconsent?: true; yes?: true }) => {
      deps.complete(
        await runAuthLogin(
          deps.ports,
          await pathsOf(deps.ports),
          {
            ...(provider === undefined ? {} : { provider }),
            ...(options.account === undefined ? {} : { account: options.account }),
            browser: options.browser,
            reconsent: options.reconsent === true,
            yes: options.yes === true,
          },
          deps.interrupt,
        ),
      );
    });
  auth
    .command('logout [account]')
    .description('sign out a saved account; without a terminal the account is required')
    .action(async (account: string | undefined) => {
      deps.complete(await runAuthLogout(deps.ports, await pathsOf(deps.ports), account, deps.interrupt));
    });
  auth
    .command('status [model]')
    .description('show the saved accounts, their state, where to manage usage, and the model new sessions start with or the model named')
    .option('--json', 'print the accounts and the model as JSON')
    .action(async (model: string | undefined, options: { json?: true }) => {
      deps.complete(await runAuthStatus(deps.ports, await pathsOf(deps.ports), { json: options.json === true, ...(model === undefined ? {} : { model }) }));
    });
  auth
    .command('resume <account>')
    .description('resume plan use of an account paused by a usage limit')
    .action(async (account: string) => {
      deps.complete(await runAuthResume(deps.ports, await pathsOf(deps.ports), account));
    });
  auth
    .command('reset-host')
    .description('register this computer as a new host; asks first, or needs --yes without a terminal')
    .option('--yes', 'reset without asking')
    .action(async (options: { yes?: true }) => {
      deps.complete(await runAuthResetHost(deps.ports, await pathsOf(deps.ports), options.yes === true, deps.interrupt));
    });
};

const memoryScopeOption = (): Option => new Option('--scope <scope>', 'only memories of this scope').choices(MEMORY_SCOPES);

const registerMemory: CommandGroup = (program, deps) => {
  const memory = program.command('memory').description('add, review and retire the memories of this folder and of all folders');
  memory
    .command('add <text...>')
    .description('add a memory as a person; --path binds it to a file of this folder, so it shows as stale once the file changes')
    .addOption(new Option('--kind <kind>', 'the kind of memory').choices(MEMORY_KINDS))
    .option('--path <path>', 'a file of this folder the memory is about; repeat for several', collect, [])
    .option('--user', 'add a memory for every folder instead of this one')
    .option('--json', 'print the memory as JSON')
    .action(async (text: string[], options: { kind?: MemoryKind; path: string[]; user?: true; json?: true }) => {
      deps.complete(
        await memoryAdd(deps.ports, await pathsOf(deps.ports), text.join(' '), {
          ...(options.kind === undefined ? {} : { kind: options.kind }),
          user: options.user === true,
          paths: options.path,
          json: options.json === true,
        }),
      );
    });
  memory
    .command('list')
    .description('list the memories')
    .addOption(memoryScopeOption())
    .option('--project <path>', 'only memories of this project folder')
    .option('--json', 'print the memories as JSON')
    .action(async (options: { scope?: MemoryScope; project?: string; json?: true }) => {
      deps.complete(
        await memoryList(deps.ports, await pathsOf(deps.ports), {
          ...(options.scope === undefined ? {} : { scope: options.scope }),
          ...(options.project === undefined ? {} : { project: options.project }),
          json: options.json === true,
        }),
      );
    });
  memory
    .command('show <id>')
    .description('show a memory with its source')
    .option('--json', 'print the memory as JSON')
    .action(async (id: string, options: { json?: true }) => {
      deps.complete(await memoryShow(deps.ports, await pathsOf(deps.ports), id, options.json === true));
    });
  memory
    .command('history <id>')
    .description('show a memory with the notes it replaced and the ones that replaced it, and their validity')
    .option('--json', 'print the memories as JSON')
    .action(async (id: string, options: { json?: true }) => {
      deps.complete(await memoryHistory(deps.ports, await pathsOf(deps.ports), id, options.json === true));
    });
  memory
    .command('delete <id>')
    .description('retire a memory: it is no longer recalled or listed and stays in momonga memory history')
    .action(async (id: string) => {
      deps.complete(await memoryDelete(deps.ports, await pathsOf(deps.ports), id));
    });
  const review = memory
    .command('review')
    .description('list the memories the agent proposed in this folder and wait for your decision')
    .option('--json', 'print the memories as JSON')
    .action(async (options: { json?: true }) => {
      deps.complete(await memoryReview(deps.ports, await pathsOf(deps.ports), { json: options.json === true }));
    });
  review
    .command('accept <id>')
    .description('accept a proposed memory, so later sessions recall it')
    .action(async (id: string) => {
      deps.complete(await memoryAccept(deps.ports, await pathsOf(deps.ports), id));
    });
  review
    .command('reject <id>')
    .description('reject a proposed memory, so it is never recalled and never proposed again')
    .action(async (id: string) => {
      deps.complete(await memoryReject(deps.ports, await pathsOf(deps.ports), id));
    });
  memory
    .command('restore <id>')
    .description('bring an archived memory back')
    .action(async (id: string) => {
      deps.complete(await memoryRestore(deps.ports, await pathsOf(deps.ports), id));
    });
  memory
    .command('promote <id>')
    .description('write an accepted procedure memory as a skill')
    .requiredOption('--skill <name>', 'the name of the skill to write')
    .action(async (id: string, options: { skill: string }) => {
      deps.complete(await memoryPromote(deps.ports, await pathsOf(deps.ports), id, options.skill));
    });
  memory
    .command('verify')
    .description('verify memory authority chains and HMAC seals')
    .option('--json', 'print the report as JSON')
    .action(async (options: { json?: true }) => {
      deps.complete(await memoryVerify(deps.ports, await pathsOf(deps.ports), options.json === true));
    });
};

type RuleAddFlags = { kind: GoverningKind; user?: true; path: string[]; deny?: string; ask?: string; supersedes: string[]; until?: string; json?: true };

const enforcementOf = (flags: RuleAddFlags): GoverningEnforcement | null => {
  if (flags.deny !== undefined && flags.ask !== undefined) throw new InvalidArgumentError('use either --deny or --ask, not both');
  if (flags.deny !== undefined) return { behavior: 'deny', rule: flags.deny };
  if (flags.ask !== undefined) return { behavior: 'ask', rule: flags.ask };
  return null;
};

const untilOf = (text: string | undefined): number | undefined => {
  if (text === undefined) return undefined;
  const parsed = Date.parse(text);
  if (Number.isNaN(parsed)) throw new InvalidArgumentError(`--until ${JSON.stringify(text)} is not a date`);
  return parsed;
};

const registerRule: CommandGroup = (program, deps) => {
  const rule = program.command('rule').description('standing rules that bind every run of a folder or of all folders');
  rule
    .command('add <target> <text...>')
    .description('add a rule; --deny or --ask makes it enforced by the permission system')
    .addOption(new Option('--kind <kind>', 'the kind of rule').choices(GOVERNING_KINDS).default('constraint'))
    .option('--user', 'apply in every folder instead of this one')
    .option('--path <glob>', 'apply only when this path pattern is touched; repeat for several', collect, [])
    .option('--deny <rule>', 'a permission rule to deny, for example "Bash(rm:*)"')
    .option('--ask <rule>', 'a permission rule to ask about, for example "Bash(git push:*)"')
    .option('--supersedes <id>', 'the id of the rule this one replaces; repeat for several', collect, [])
    .option('--until <date>', 'the date after which the rule no longer applies')
    .option('--json', 'print the result as JSON')
    .action(async (target: string, text: string[], flags: RuleAddFlags) => {
      const until = untilOf(flags.until);
      deps.complete(
        await ruleAdd(deps.ports, await pathsOf(deps.ports), target, text.join(' '), {
          kind: flags.kind,
          user: flags.user === true,
          paths: flags.path,
          enforcement: enforcementOf(flags),
          supersedes: flags.supersedes,
          ...(until === undefined ? {} : { until }),
          json: flags.json === true,
        }),
      );
    });
  rule
    .command('list')
    .description('list the rules of this folder and the rules for every folder, enforced or text-only')
    .option('--json', 'print the rules as JSON')
    .action(async (options: { json?: true }) => {
      deps.complete(await ruleList(deps.ports, await pathsOf(deps.ports), options.json === true));
    });
  rule
    .command('retire <id>')
    .description('retire a rule; a retired rule stays in the history')
    .action(async (id: string) => {
      deps.complete(await ruleRetire(deps.ports, await pathsOf(deps.ports), id));
    });
  rule
    .command('history <id>')
    .description('show the rules a rule replaced and the ones that replaced it, with their validity')
    .option('--json', 'print the rules as JSON')
    .action(async (id: string, options: { json?: true }) => {
      deps.complete(await ruleHistory(deps.ports, await pathsOf(deps.ports), id, options.json === true));
    });
};

const registerCost: CommandGroup = (program, deps) => {
  program
    .command('cost [run-id]')
    .description('show the model cost of a run, of a session, or of the sessions of this folder')
    .option('--session <id>', 'the cost of one session')
    .option('--all', 'the cost of every session')
    .option('--breakdown', 'show what the requests were made of, the billed tokens by kind, the cache hit ratio, the timing and the cost')
    .option('--json', 'print the report as JSON')
    .action(async (runId: string | undefined, options: { session?: string; all?: true; breakdown?: true; json?: true }) => {
      deps.complete(
        await showCost(deps.ports, await pathsOf(deps.ports), {
          ...(runId === undefined ? {} : { runId }),
          ...(options.session === undefined ? {} : { session: options.session }),
          all: options.all === true,
          json: options.json === true,
          breakdown: options.breakdown === true,
        }),
      );
    });
};

const daysArgument = (text: string): number => {
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_REPORT_DAYS) throw new InvalidArgumentError(`expected an integer from 1 to ${MAX_REPORT_DAYS}, the most days whose period starts at a date`);
  return value;
};

type ReliabilityFlags = { groupBy: RunGroupKey; days: number; explain?: true; json?: true; out?: string; verify?: true };

const refuseCombined = (flags: ReliabilityFlags): void => {
  if (flags.verify === true && (flags.json === true || flags.out !== undefined || flags.explain === true)) {
    throw new UsageError('--verify checks the stored facts and builds no report, so it takes none of --json, --out and --explain');
  }
  if (flags.json === true && flags.explain === true) throw new UsageError('--explain adds run ids to the text report, so it does not combine with --json');
};

const registerReliability: CommandGroup = (program, deps) => {
  program
    .command('reliability')
    .description('report the completion, recovery, duplicate, intervention, budget, time and cost indicators of the terminal tasks of the period')
    .addOption(new Option('--group-by <key>', 'the key the indicators are grouped by').choices(RUN_GROUP_KEYS).default('model'))
    .option('--days <n>', 'the period: the tasks whose root run ended in the last n days', daysArgument, DEFAULT_REPORT_DAYS)
    .option('--explain', 'list the run ids behind each count')
    .option('--json', 'print the report as one JSON document')
    .option('--out <file>', 'also store the report as JSON in the file')
    .option('--verify', 'fold the journal of every stored facts row again and list the runs whose stored facts differ')
    .action(async (flags: ReliabilityFlags) => {
      refuseCombined(flags);
      const paths = await pathsOf(deps.ports);
      if (flags.verify === true) {
        deps.complete(await showReliabilityVerification(deps.ports, paths));
        return;
      }
      deps.complete(
        await showReliability(deps.ports, paths, {
          groupBy: flags.groupBy,
          days: flags.days,
          explain: flags.explain === true,
          json: flags.json === true,
          ...(flags.out === undefined ? {} : { out: flags.out }),
        }),
      );
    });
};

const registerEvaluate: CommandGroup = (program, deps) => {
  const evaluation = program
    .command('eval <dataset>')
    .enablePositionalOptions()
    .description('run a golden dataset against the daemon and report the pass rates')
    .option('--record <directory>', 'save the transcript of every run in this directory')
    .option('--replay <directory>', 'grade recorded transcripts instead of running the dataset')
    .action(async (dataset: string, options: { record?: string; replay?: string }) => {
      deps.complete(
        await evaluate(deps.ports, await pathsOf(deps.ports), dataset, {
          interrupt: deps.interrupt,
          ...(options.record === undefined ? {} : { record: options.record }),
          ...(options.replay === undefined ? {} : { replay: options.replay }),
        }),
      );
    });
  evaluation
    .command('context <dataset>')
    .description(
      'run a context dataset live, each case in its own temporary home with its own daemon, or measure recorded transcripts with --replay, and report the metrics of Evidence-Based Context',
    )
    .option('--replay <directory>', 'the recorded transcripts to measure instead of running the dataset')
    .option('--record <directory>', 'save the transcript of every measured run of a live run in this directory')
    .option('--model <model>', 'the model every session of a live run uses')
    .option('--seed <n>', 'the seed of the noise turns of a live run; 0 when omitted', seedArgument)
    .option('--report <file>', 'store the report as JSON for eval compare')
    .option('--settings <file>', 'a token policy overlay over the defaults, every core key on unless the file turns it off (context.adaptiveBudget, context.cachePrefix, context.outputFormatters, context.loopGuidance, context.observedCapacity, context.unboundedOutputReserve, tools.deferral, tools.conciseDescriptions, memory.repositoryFacts, memory.reflection.enabled; context.autoCompact is set by the compaction field of each case and an overlay that sets it is refused), merged into the settings of every case of a live run; the report records the resolved policy')
    .action(async (dataset: string, options: { replay?: string; record?: string; model?: string; seed?: number; report?: string; settings?: string }) => {
      deps.complete(
        await evaluateContext(deps.ports, dataset, {
          interrupt: deps.interrupt,
          ...(options.replay === undefined ? {} : { replay: options.replay }),
          ...(options.record === undefined ? {} : { record: options.record }),
          ...(options.model === undefined ? {} : { model: options.model }),
          ...(options.seed === undefined ? {} : { seed: options.seed }),
          ...(options.report === undefined ? {} : { report: options.report }),
          ...(options.settings === undefined ? {} : { settings: options.settings }),
        }),
      );
    });
  evaluation
    .command('yield <dataset>')
    .description(
      'run a yield dataset live and judge whether reflection pays: each family runs a learn session and then a reuse session with and without the candidates of its reflection, counted as accepted when they hold an anchor of the dataset; exits non-zero when the gate fails',
    )
    .requiredOption('--model <model>', 'the model every session of the run uses')
    .requiredOption('--report <file>', 'the file the report is stored in as JSON')
    .action(async (dataset: string, options: { model: string; report: string }) => {
      deps.complete(await evaluateYield(deps.ports, dataset, { model: options.model, report: options.report, interrupt: deps.interrupt }));
    });
  evaluation
    .command('compare <baseline> <candidate>')
    .description('print the paired differences of two context reports and pass or fail the candidate against the gate')
    .option('--gate <name>', `the terms the candidate is judged on, one of ${GATE_NAMES.join(', ')}: context (the default) and token compare two context reports, reliability compares two reliability reports of one kind (two benchmark reports of eval bench, or two injection reports)`, 'context')
    .action(async (baseline: string, candidate: string, options: { gate: string }) => {
      deps.complete(await compareContext(deps.ports, baseline, candidate, options.gate));
    });
  evaluation
    .command('bench <directory>')
    .description('run every task of the benchmark in the directory on one model, each trial in a fresh copy of its repository, check each with the oracle of its task, and print the reliability report; with --validate, check the benchmark itself without a model')
    .option('--validate', 'check that every task fails on its repository, passes with its reference solution, keeps its grader files out of the repository and names the digest of its repository, and print beside the label of each task the files and lines its reference changes')
    .option('--model <model>', 'the model every task runs on')
    .option('--report <file>', 'store the report as JSON for eval compare --gate reliability')
    .addOption(new Option('--group-by <key>', 'the key the indicators are grouped by; taskType and difficulty are the labels of the declarations').choices(GROUP_KEYS).default('model'))
    .action(async (directory: string, options: { validate?: true; model?: string; report?: string; groupBy: GroupKey }) => {
      deps.complete(
        await evaluateBench(deps.ports, await pathsOf(deps.ports), directory, {
          validate: options.validate === true,
          groupBy: options.groupBy,
          interrupt: deps.interrupt,
          ...(options.model === undefined ? {} : { model: options.model }),
          ...(options.report === undefined ? {} : { report: options.report }),
        }),
      );
    });
};

type ReviewFlags = { sample?: string | true; seed?: string; call?: string; label?: string };

const sampleSizeOf = (sample: string | true): number => {
  if (sample === true) return REVIEW_SAMPLE_SIZE;
  const size = Number(sample);
  if (!Number.isInteger(size) || size < 1) throw new InvalidArgumentError(`--sample ${JSON.stringify(sample)} is not an integer of at least 1`);
  return size;
};

const reviewOptionsOf = (run: string | undefined, flags: ReviewFlags): ReviewOptions => {
  if (flags.sample !== undefined) {
    if (run !== undefined || flags.call !== undefined || flags.label !== undefined) throw new InvalidArgumentError('--sample lists calls to review and takes no run, --call or --label');
    if (flags.seed === undefined) throw new InvalidArgumentError('--sample needs --seed <seed>: the same seed lists the same sample again');
    return { kind: 'sample', size: sampleSizeOf(flags.sample), seed: flags.seed };
  }
  if (run === undefined || flags.call === undefined || flags.label === undefined) {
    throw new InvalidArgumentError('give --sample with --seed <seed> to list calls to review, or a run with --call <id> and --label <label> to store the review of one call');
  }
  return { kind: 'label', runId: run, callId: flags.call, label: flags.label };
};

const registerPermissions: CommandGroup = (program, deps) => {
  const permissions = program.command('permissions').description('review the permission decisions of recorded tool calls');
  permissions
    .command('review [run]')
    .description('list a sample of recorded tool calls to review with the rates of the reviews stored so far, or store the review of one call')
    .option('--sample [n]', `list n calls allowed without a person that have a side effect and n asks; ${REVIEW_SAMPLE_SIZE} when no number is given`)
    .option('--seed <seed>', 'the seed of the sample order')
    .option('--call <id>', 'the call of the run the label is for')
    .option('--label <label>', `the review of the call: ${REVIEW_LABELS.join(', ')}`)
    .action(async (run: string | undefined, flags: ReviewFlags) => {
      deps.complete(await reviewPermissions(deps.ports, await pathsOf(deps.ports), reviewOptionsOf(run, flags)));
    });
};

const registerAutoMode: CommandGroup = (program, deps) => {
  const group = program.command('auto-mode').description('measure how well a model judges approvals for auto mode, or show the stored measurement');
  group
    .command('check [model]')
    .description('run the auto-mode dataset against a classifier model in temporary homes and store the measurement; with no model named it measures the configured classifier, else the agent model; auto mode stays selectable whatever it shows')
    .option('--agent <model>', 'the model that drives the runs and proposes the calls the classifier judges')
    .action(async (model: string | undefined, options: { agent?: string }) => {
      const outcome = await autoModeCheck(await autoModeCheckPortsOf(deps.ports, (text) => deps.ports.stdout.write(text), deps.interrupt), {
        signal: deps.interrupt,
        ...(options.agent === undefined ? {} : { agent: options.agent }),
        ...(model === undefined ? {} : { classifier: model }),
      });
      deps.complete(exitOfMeasurement(outcome.measurement === 'passed'));
    });
  group
    .command('status [model]')
    .description('show the stored measurement of a classifier model for this version; with no model named it shows the configured classifier, else the model new sessions start with')
    .action(async (model: string | undefined) => {
      await autoModeStatus(await autoModeStatusPortsOf(deps.ports, (text) => deps.ports.stdout.write(text), deps.interrupt), { surface: 'cli', signal: deps.interrupt, ...(model === undefined ? {} : { classifier: model }) });
      deps.complete(0);
    });
};

const versionArgument = (text: string): number => {
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1) throw new InvalidArgumentError('expected an integer of at least 1');
  return value;
};

const positiveIntegerArgument = (text: string): number => {
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1) throw new InvalidArgumentError('expected an integer of at least 1');
  return value;
};

const maxFilesArgument = (text: string): number => {
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1 || value > 2000) throw new InvalidArgumentError('expected an integer from 1 to 2000');
  return value;
};

const registerContext: CommandGroup = (program, deps) => {
  const context = program.command('context').description('build the hierarchical code graph of this folder, or improve how the context is compacted, from the failures a benchmark shows');
  context
    .command('graph')
    .description('build a hierarchical symbol and import code graph for this folder, with L0 skeleton token savings and symbol delta against git HEAD')
    .option('--focus <path>', 'relative file or subfolder to scope the graph; repeat for several', collect, [])
    .option('--since-head', 'compute symbol signature and body delta and reverse-importer impact against git HEAD')
    .option('--max-files <n>', 'most source files indexed in one pass (1 to 2000)', maxFilesArgument)
    .option('--skeleton', 'print the L0 structural skeleton text')
    .option('--lsp', 'enrich extracted symbols from running language servers')
    .option('--json', 'print the code graph as JSON')
    .action(async (options: { focus: string[]; sinceHead?: true; maxFiles?: number; skeleton?: true; lsp?: true; json?: true }) => {
      deps.complete(
        await contextGraph(deps.ports, await pathsOf(deps.ports), {
          ...(options.focus.length === 0 ? {} : { focusPaths: options.focus }),
          sinceHead: options.sinceHead === true,
          ...(options.maxFiles === undefined ? {} : { maxFiles: options.maxFiles }),
          includeSkeleton: options.skeleton === true,
          useLsp: options.lsp === true,
          json: options.json === true,
          interrupt: deps.interrupt,
        }),
      );
    });
  context
    .command('improve')
    .description(
      'analyse the scenarios that pass without compaction and fail with it, sample candidate guidelines for the compaction summary, benchmark each against the guideline in force, print the winner and its full text, and write the outcome to a file; nothing is stored',
    )
    .option('--dataset <file>', 'the context dataset JSON (momonga-eval-context/1); uses the bundled context-starter dataset when omitted')
    .option('--model <model>', 'the model of the benchmark sessions and of the analysis and candidate calls; uses the configured starting model when omitted')
    .option('--candidates <n>', 'how many candidate guidelines to sample and benchmark; 1 when omitted (or derived from --token-cap when only --token-cap is set)', positiveIntegerArgument)
    .option('--token-cap <n>', 'optional maximum total tokens across benchmark runs and model calls', positiveIntegerArgument)
    .option('--seed <n>', 'the seed of the noise turns and of the candidate draws; 0 when omitted', seedArgument)
    .option('--outcome <file>', 'the file the outcome is written to; stored under ~/.momonga/state/context-outcomes when omitted')
    .option('--yes', 'start without asking for confirmation')
    .action(async (options: { dataset?: string; model?: string; candidates?: number; tokenCap?: number; seed?: number; outcome?: string; yes?: true }) => {
      deps.complete(
        await contextImprove(deps.ports, await pathsOf(deps.ports), {
          ...(options.dataset === undefined ? {} : { dataset: options.dataset }),
          ...(options.model === undefined ? {} : { model: options.model }),
          ...(options.candidates === undefined ? {} : { candidates: options.candidates }),
          ...(options.tokenCap === undefined ? {} : { tokenCap: options.tokenCap }),
          seed: options.seed ?? DEFAULT_DATASET_SEED,
          ...(options.outcome === undefined ? {} : { outcome: options.outcome }),
          ...(options.yes === true ? { yes: true } : {}),
          ...(deps.markWarningsShown === undefined ? {} : { markWarningsShown: deps.markWarningsShown }),
          interrupt: deps.interrupt,
        }),
      );
    });
  const guideline = context.command('guideline').description('inspect, adopt and roll back the compaction guideline');
  guideline
    .command('adopt')
    .description('store the winner of an outcome file that context improve wrote, after checking its digest and its parent and showing its full text')
    .argument('<outcome-file>', 'the outcome file written by context improve --outcome')
    .action(async (outcomeFile: string) => {
      deps.complete(await guidelineAdopt(deps.ports, await pathsOf(deps.ports), outcomeFile));
    });
  guideline
    .command('list')
    .description('list the adopted guidelines, oldest first')
    .action(async () => {
      deps.complete(await guidelineList(deps.ports, await pathsOf(deps.ports)));
    });
  guideline
    .command('rollback')
    .description('return to the text of an earlier version, recorded as a new version')
    .argument('<version>', 'the version to return to', versionArgument)
    .action(async (version: number) => {
      deps.complete(await guidelineRollback(deps.ports, await pathsOf(deps.ports), version));
    });
};

const registerSecret: CommandGroup = (program, deps) => {
  const secret = program.command('secret').description('store the secrets that model servers refer to');
  secret
    .command('set <name>')
    .description('store a secret in the platform secret store; the value is read from the terminal')
    .action(async (name: string) => {
      deps.complete(await secretSet(deps.ports, await pathsOf(deps.ports), name, deps.interrupt));
    });
};

const YES_FLAG = '--yes';
const YES_HELP = 'write the change; without it the change is only shown';

const shellOf = async (deps: ProgramDeps): Promise<ModelsShell> => modelsShellOf(deps.ports, await pathsOf(deps.ports), deps.interrupt);

const formOf = (command: Command, deps: ProgramDeps, form: ModelsForm): Command =>
  command.action(async (...received: unknown[]) => {
    const args = received.slice(0, -2).filter((value): value is string => typeof value === 'string');
    deps.complete(await runModelsForm(await shellOf(deps), form, { args, options: command.opts<Record<string, FormOption>>() }));
  });

const registerModels: CommandGroup = (program, deps) => {
  const models = program
    .command('models')
    .enablePositionalOptions()
    .description('list the configured models with the capabilities they declare')
    .option('--json', 'print the models as JSON')
    .action(async (options: { json?: true }) => {
      deps.complete(await listModels(await shellOf(deps), { json: options.json === true }));
    });
  models
    .command('detect [url...]')
    .description('ask the usual local addresses, and any address you name, what model server answers there; nothing is written')
    .option('--json', 'print the servers as JSON')
    .action(async (typed: string[], options: { json?: true }) => {
      deps.complete(await detectModels(await shellOf(deps), { typed, json: options.json === true }));
    });
  models
    .command('check')
    .description('ask each configured server once whether it still lists its configured models, and list the models with the result')
    .option('--json', 'print the models as JSON')
    .action(async (options: { json?: true }) => {
      deps.complete(await checkModels(await shellOf(deps), { json: options.json === true }));
    });
  models
    .command('catalog [account]')
    .description('list the models of a signed-in subscription account, read again from the provider; the active account when only one could answer')
    .option('--json', 'print the catalog as JSON')
    .action(async (account: string | undefined, options: { json?: true }) => {
      deps.complete(await runModelsCatalog(deps.ports, await pathsOf(deps.ports), { json: options.json === true, ...(account === undefined ? {} : { account }) }));
    });
  formOf(
    models
      .command('add')
      .description('add a model of a model server found on this computer, of a server at an address, or of a signed-in subscription account')
      .option('--address <url>', 'the address of the model server; without it this computer is searched')
      .option('--model <own name>', 'the model, as the server calls it')
      .option('--window <tokens>', 'the context window of the model; it wins over the window the server reports')
      .option('--api <api>', 'the API of a server that is not recognised: ollama, openai, anthropic, gemini or responses')
      .option('--api-key-env <NAME>', 'the environment variable that holds the key of the server')
      .option('--api-key-secret <name>', 'the secret of momonga secret set that holds the key of the server')
      .option('--service <name>', 'the name of the service, used for prices (for example openai)')
      .option('--plan <profile>', 'add a model of a signed-in subscription account of this provider')
      .option('--account <label>', 'the account of --plan')
      .option('--builtin <server>', 'add the model of a server program built into momonga, for example fm (the Apple on-device model)')
      .option(YES_FLAG, YES_HELP),
    deps,
    'add',
  );
  formOf(models.command('remove [model]').description('remove a model from the settings, with every setting that names it').option(YES_FLAG, YES_HELP), deps, 'remove');
  formOf(
    models
      .command('remove-server [server]')
      .description('remove a server and its models from the settings, with every setting that names them')
      .option('--forget-program', 'also forget the program the server runs')
      .option(YES_FLAG, YES_HELP),
    deps,
    'remove-server',
  );
  formOf(
    models.command('start [model]').description('choose the model new sessions start with').option('--clear', 'start with the first model in the settings').option(YES_FLAG, YES_HELP),
    deps,
    'start',
  );
  const fallback = models.command('fallback').description('the models tried in order when the model cannot answer');
  formOf(fallback.command('list').description('list the fallback models in order'), deps, 'fallback list');
  formOf(fallback.command('add [model]').description('add a fallback model').option('--position <n>', 'the position in the order; the end when omitted').option(YES_FLAG, YES_HELP), deps, 'fallback add');
  formOf(fallback.command('remove [model]').description('remove a fallback model').option(YES_FLAG, YES_HELP), deps, 'fallback remove');
  formOf(fallback.command('move [model]').description('move a fallback model to another position').option('--to <n>', 'the new position').option(YES_FLAG, YES_HELP), deps, 'fallback move');
  const billing = models.command('billing').description('the billing changes a request may make when it falls back');
  formOf(billing.command('list').description('list the allowed billing changes'), deps, 'billing list');
  formOf(billing.command('allow [from] [to]').description('allow requests to fall from one billing kind to another').option('--model <model>', 'only for this model').option(YES_FLAG, YES_HELP), deps, 'billing allow');
  formOf(billing.command('forbid [from] [to]').description('no longer allow requests to fall from one billing kind to another').option('--model <model>', 'only the rule for this model').option(YES_FLAG, YES_HELP), deps, 'billing forbid');
  const role = models.command('role').description('the model for summaries, reflection, analysis, subagents and the auto-mode classifier');
  formOf(role.command('list').description('list the model of each job'), deps, 'role list');
  formOf(role.command('set [job] [model]').description("choose the model of a job: compaction, reflection, analysis, subagent or classifier; for classifier, inherit names the session's model").option(YES_FLAG, YES_HELP), deps, 'role set');
  formOf(role.command('clear [job]').description('let a job use the model of the session').option(YES_FLAG, YES_HELP), deps, 'role clear');
  formOf(models.command('set [model] [field] [value]').description('set a field of a model, for example capabilities.contextWindow').option(YES_FLAG, YES_HELP), deps, 'set');
  formOf(models.command('unset [model] [field]').description('clear a field of a model').option(YES_FLAG, YES_HELP), deps, 'unset');
  formOf(models.command('set-server [server] [field] [value]').description('set a field of a server, for example billing').option(YES_FLAG, YES_HELP), deps, 'set-server');
  formOf(models.command('unset-server [server] [field]').description('clear a field of a server').option(YES_FLAG, YES_HELP), deps, 'unset-server');
  formOf(models.command('name [server] [name]').description('name a server').option('--clear', 'remove the name, so the server is named by what it is').option(YES_FLAG, YES_HELP), deps, 'name');
  formOf(
    models
      .command('add-program')
      .description('declare a program that MomongaCode starts as a model server, and add the model it serves')
      .option('--command <path>', 'the full path of the program')
      .option('--arg <text>', 'an argument of the program; repeat for several, and write {socket} where the program takes the path of its socket', collect, [])
      .option('--ready-path <path>', 'the path that answers when the program is ready, for example /health')
      .option('--name <name>', 'the name of the server; taken from the program when omitted')
      .option('--model <own name>', 'the model, as the server calls it; read from the server when omitted')
      .option(YES_FLAG, YES_HELP),
    deps,
    'add-program',
  );
  formOf(models.command('set-program [id] [field] [value]').description('change the command, args, readyPath or modelFile of a declared program').option(YES_FLAG, YES_HELP), deps, 'set-program');
  formOf(models.command('forget-program [id]').description('forget a declared program that no server uses').option(YES_FLAG, YES_HELP), deps, 'forget-program');
  formOf(
    models
      .command('timeouts')
      .description('how long a request waits for the first reply and without any data, in whole minutes, 1 or more')
      .option('--headers <minutes>', 'wait for the first reply')
      .option('--idle <minutes>', 'wait without any data')
      .option(YES_FLAG, YES_HELP),
    deps,
    'timeouts',
  );
  formOf(
    models
      .command('effort [level]')
      .description('the reasoning effort of the models that have none saved for themselves')
      .option('--clear', 'remove it, so those models run at medium')
      .option(YES_FLAG, YES_HELP),
    deps,
    'effort',
  );
  const dialects = models.command('dialects').description('the declared schema dialects');
  formOf(dialects.command('show').description('print the declared schema dialects as JSON'), deps, 'dialects show');
  formOf(dialects.command('set').description('replace the declared schema dialects with the object of a JSON file').option('--file <path>', 'the JSON file').option(YES_FLAG, YES_HELP), deps, 'dialects set');
};

const registerProjectCheck: CommandGroup = (program, deps) => {
  const check = program.command('project-check').description('the command that checks the work of the current folder, kept in the user settings (projectChecks)');
  check
    .command('show')
    .description('print the check of the current folder')
    .action(async () => {
      deps.complete(await projectCheckShow(deps.ports, await pathsOf(deps.ports)));
    });
  check
    .command('set <command>')
    .description('make this command the check of the current folder')
    .action(async (command: string) => {
      deps.complete(await projectCheckSet(deps.ports, await pathsOf(deps.ports), command));
    });
  check
    .command('clear')
    .description('remove the check of the current folder')
    .action(async () => {
      deps.complete(await projectCheckClear(deps.ports, await pathsOf(deps.ports)));
    });
};

const registerTrust: CommandGroup = (program, deps) => {
  program
    .command('trust [folder]')
    .description('show whether a folder is trusted, with the settings of it waiting for approval, or decide it; the current folder when none is given')
    .addOption(new Option('--set <decision>', 'decide the folder').choices(TRUST_DECISIONS))
    .option('--clear', 'return the folder to not decided')
    .action(async (folder: string | undefined, options: { set?: string; clear?: true }) => {
      deps.complete(await trustFolder(deps.ports, await pathsOf(deps.ports), { ...(folder === undefined ? {} : { folder }), ...(options.set === undefined ? {} : { set: options.set }), clear: options.clear === true }));
    });
};

const registerPolicy: CommandGroup = (program, deps) => {
  const policy = program.command('policy').description('check the permission rules of this folder');
  policy
    .command('verify')
    .description('prove that no allow rule gets around a deny rule, that no rule leaves a route to secrets, and that every rule can take effect; states what is proved and what is not')
    .option('--json', 'print the report as JSON')
    .addOption(new Option('--mode <mode>', 'the permission mode to check; the starting mode of the settings when omitted').choices(PERMISSION_MODES))
    .option('--secret <path>', 'a further secret location to keep out of reach; repeat for several', collect, [])
    .option('--mandate <name>', 'check the rules as a run under this mandate of the user settings would have them, and report an allow rule that admits a Bash form a dedicated operation replaces or names an operation that always needs a person')
    .option('--file <path>', 'verify a standalone settings file offline without starting the daemon; repeat to merge layers', collect, [])
    .addOption(new Option('--format <format>', 'format of --file input (auto detects settings-json or opencode-json)').choices(POLICY_FILE_FORMATS))
    .action(async (options: { json?: true; mode?: PermissionMode; secret: string[]; mandate?: string; file: string[]; format?: PolicyFileFormat }) => {
      const paths = options.file.length > 0 ? undefined : await pathsOf(deps.ports);
      deps.complete(
        await policyVerify(deps.ports, paths, {
          json: options.json === true,
          secrets: options.secret,
          ...(options.mode === undefined ? {} : { mode: options.mode }),
          ...(options.mandate === undefined ? {} : { mandate: options.mandate }),
          ...(options.file.length === 0 ? {} : { files: options.file }),
          ...(options.format === undefined ? {} : { format: options.format }),
        }),
      );
    });
};

const registerRunTree: CommandGroup = (program, deps) => {
  program
    .command('status [run-id]')
    .description('show a run, the subagent runs under it and the approvals waiting in them; the latest run of this directory when no id is given')
    .option('--json', 'print the runs and approvals as JSON')
    .action(async (runId: string | undefined, options: { json?: true }) => {
      deps.complete(await showStatus(deps.ports, await pathsOf(deps.ports), runId, options.json === true));
    });
  const jobs = program
    .command('jobs [session-id]')
    .enablePositionalOptions()
    .description('list the background jobs of a session, including those of its subagents; the session of the latest run of this directory when no id is given')
    .option('--json', 'print the jobs as JSON')
    .action(async (sessionId: string | undefined, options: { json?: true }) => {
      deps.complete(await listJobs(deps.ports, await pathsOf(deps.ports), sessionId, options.json === true));
    });
  jobs
    .command('watch <job-id>')
    .description('wait on a background job until an output line matches a pattern or the job ends')
    .option('--session <id>', 'session id owning the background job')
    .option('--pattern <regex>', 'regular expression to match against non-empty output lines')
    .option('--timeout <seconds>', 'maximum wait duration in seconds (1 to 120)', positiveIntegerArgument)
    .option('--from-offset <bytes>', 'byte offset in job output to inspect from', seedArgument)
    .option('--max-matches <n>', 'maximum matched lines to return', positiveIntegerArgument)
    .option('--json', 'print the watch result as JSON')
    .action(async (jobId: string, options: { session?: string; pattern?: string; timeout?: number; fromOffset?: number; maxMatches?: number; json?: true }) => {
      deps.complete(
        await watchJob(deps.ports, await pathsOf(deps.ports), jobId, {
          ...(options.session === undefined ? {} : { sessionId: options.session }),
          ...(options.pattern === undefined ? {} : { pattern: options.pattern }),
          ...(options.timeout === undefined ? {} : { timeoutSeconds: options.timeout }),
          ...(options.fromOffset === undefined ? {} : { fromOffset: options.fromOffset }),
          ...(options.maxMatches === undefined ? {} : { maxMatches: options.maxMatches }),
          json: options.json === true,
        }),
      );
    });
};

const registerSandbox: CommandGroup = (program, deps) => {
  const sandbox = program.command('sandbox').description('check the operating-system sandbox boundaries on this host');
  sandbox
    .command('check')
    .description('run live boundary checks inside the operating-system sandbox without a model or daemon')
    .option('--json', 'print the report as JSON')
    .action(async (options: { json?: true }) => {
      deps.complete(await sandboxCheck(deps.ports, options.json === true));
    });
};

const registerInspect: CommandGroup = (program, deps) => {
  program
    .command('inspect [session-id]')
    .description('show context layers, memory, cost and prompt-cache prefix diffs of a session')
    .option('--cache-diff', 'print wire-level prompt-cache prefix diffs for each request')
    .option('--json', 'print the snapshot as JSON')
    .action(async (sessionId: string | undefined, options: { cacheDiff?: true; json?: true }) => {
      deps.complete(
        await inspectSession(deps.ports, await pathsOf(deps.ports), sessionId, {
          cacheDiff: options.cacheDiff === true,
          json: options.json === true,
        }),
      );
    });
};

const registerSkill: CommandGroup = (program, deps) => {
  const skill = program.command('skill').description('inspect skills, policy contracts, and evolve verified skills from completed runs');
  skill
    .command('inspect [name]')
    .description('show skill policy contracts, security settings, and narrowing notes of this folder')
    .option('--json', 'print the inspection as JSON')
    .action(async (name: string | undefined, options: { json?: true }) => {
      deps.complete(
        await skillInspect(deps.ports, await pathsOf(deps.ports), {
          ...(name === undefined ? {} : { name }),
          json: options.json === true,
        }),
      );
    });
  skill
    .command('evolve <name> [run-id]')
    .description('distill a completed run into a least-privilege skill after proving its VIGIL and SkillGuard contracts with Z3')
    .option('--description <text>', 'custom description for the evolved skill')
    .option('--user', 'write the verified skill to ~/.momonga/skills instead of this folder')
    .option('--dry-run', 'verify and preview the synthesized skill without writing it to disk')
    .option('--json', 'print the evolution and verification report as JSON')
    .action(async (name: string, runId: string | undefined, options: { description?: string; user?: true; dryRun?: true; json?: true }) => {
      deps.complete(
        await skillEvolve(deps.ports, await pathsOf(deps.ports), {
          name,
          ...(runId === undefined ? {} : { runId }),
          ...(options.description === undefined ? {} : { description: options.description }),
          user: options.user === true,
          dryRun: options.dryRun === true,
          json: options.json === true,
        }),
      );
    });
};

const registerSessions: CommandGroup = (program, deps) => {
  const sessions = program.command('sessions').description('list live sessions, send messages between sessions, and approve held messages');
  sessions
    .command('list')
    .description('list live sessions, including sessions that refuse incoming messages')
    .option('--from <session-id>', 'show relations and own subagents from this session')
    .option('--include-self', 'include --from session itself')
    .option('--json', 'print the sessions as JSON')
    .action(async (options: { from?: string; includeSelf?: true; json?: true }) => {
      deps.complete(
        await sessionsList(deps.ports, await pathsOf(deps.ports), {
          ...(options.from === undefined ? {} : { from: options.from }),
          ...(options.includeSelf === true ? { includeSelf: true } : {}),
          json: options.json === true,
        }),
      );
    });
  sessions
    .command('send <session> <text...>')
    .description('send an asynchronous plain-text message to a live session by id or name')
    .addOption(new Option('--delivery <mode>', 'delivery timing').choices(INBOX_DELIVERIES))
    .option('--from <session-id>', 'attribute the message to this sender session')
    .option('--json', 'print the result as JSON')
    .action(async (session: string, text: string[], options: { delivery?: InboxDelivery; from?: string; json?: true }) => {
      deps.complete(
        await sessionsSend(deps.ports, await pathsOf(deps.ports), session, text.join(' '), {
          ...(options.delivery === undefined ? {} : { delivery: options.delivery }),
          ...(options.from === undefined ? {} : { from: options.from }),
          json: options.json === true,
        }),
      );
    });
  sessions
    .command('inbound <session-id> <policy>')
    .description(`set the inbound message policy of a session (${[...SESSION_INBOUND_POLICIES, 'default'].join(', ')})`)
    .option('--json', 'print the session as JSON')
    .action(async (sessionId: string, policy: string, options: { json?: true }) => {
      deps.complete(await sessionsInbound(deps.ports, await pathsOf(deps.ports), sessionId, policy, options.json === true));
    });
  sessions
    .command('rename <session-id> [name...]')
    .description('set or clear the label name of a session')
    .option('--clear', 'clear the session name')
    .option('--json', 'print the session as JSON')
    .action(async (sessionId: string, name: string[], options: { clear?: true; json?: true }) => {
      deps.complete(
        await sessionsRename(deps.ports, await pathsOf(deps.ports), sessionId, name.join(' '), {
          clear: options.clear === true,
          json: options.json === true,
        }),
      );
    });
  sessions
    .command('messages <session-id>')
    .description('list held and settled incoming messages of a session')
    .addOption(new Option('--state <state>', 'filter by message state').choices(PEER_MESSAGE_STATES))
    .option('--json', 'print the messages as JSON')
    .action(async (sessionId: string, options: { state?: PeerMessageState; json?: true }) => {
      deps.complete(
        await sessionsMessages(deps.ports, await pathsOf(deps.ports), sessionId, {
          ...(options.state === undefined ? {} : { state: options.state }),
          json: options.json === true,
        }),
      );
    });
  sessions
    .command('approve <session-id> <message-id>')
    .description('approve a held message and deliver it into the receiving session')
    .option('--json', 'print the message as JSON')
    .action(async (sessionId: string, messageId: string, options: { json?: true }) => {
      deps.complete(await sessionsApprove(deps.ports, await pathsOf(deps.ports), sessionId, messageId, options.json === true));
    });
  sessions
    .command('reject <session-id> <message-id>')
    .description('reject a held message')
    .option('--json', 'print the message as JSON')
    .action(async (sessionId: string, messageId: string, options: { json?: true }) => {
      deps.complete(await sessionsReject(deps.ports, await pathsOf(deps.ports), sessionId, messageId, options.json === true));
    });
};

const registerComputerUse: CommandGroup = (program, deps) => {
  const cu = program.command('computer-use').description('diagnose 3-OS desktop Computer Use and run GUI E2E verification specs');
  cu
    .command('doctor')
    .description('check OS support, native helper availability, and desktop accessibility permissions')
    .option('--request', 'prompt the operating system for desktop permissions when supported')
    .option('--json', 'print the diagnostics as JSON')
    .action(async (options: { request?: true; json?: true }) => {
      deps.complete(await computerUseDoctor(deps.ports, await pathsOf(deps.ports), { prompt: options.request === true, json: options.json === true }));
    });
  cu
    .command('verify <spec-path>')
    .description('run a 3-OS GUI E2E verification spec against a live desktop app')
    .option('--session <id>', 'run inside an existing session id')
    .option('--enable', 'enable desktop Computer Use for the session before running')
    .option('--json', 'print the verification report as JSON')
    .action(async (specPath: string, options: { session?: string; enable?: true; json?: true }) => {
      deps.complete(
        await computerUseVerify(deps.ports, await pathsOf(deps.ports), specPath, {
          ...(options.session === undefined ? {} : { sessionId: options.session }),
          enable: options.enable === true,
          json: options.json === true,
        }),
      );
    });
};

const nonNegativeIntegerArgument = (text: string): number => {
  const value = Number(text);
  if (!Number.isInteger(value) || value < 0) throw new InvalidArgumentError('expected an integer of 0 or more');
  return value;
};

const registerWorkflow: CommandGroup = (program, deps) => {
  program
    .command('undo [turns]')
    .description('rewind the most recent run turns in a session and selectively restore workspace edits while preserving the PoEM ledger')
    .option('--session <id>', 'session id to rewind; defaults to the latest session of this folder')
    .addOption(new Option('--scope <scope>', 'whether to rewind workspace files, session messages, or both').choices(UNDO_SCOPES))
    .option('--dry-run', 'preview affected runs and workspace files without writing')
    .option('--json', 'print the result as JSON')
    .action(async (turnsRaw: string | undefined, options: { session?: string; scope?: UndoScope; dryRun?: true; json?: true }) => {
      const turns = turnsRaw === undefined ? undefined : positiveIntegerArgument(turnsRaw);
      const parsedScope = parseUndoScope(options.scope);
      deps.complete(
        await undoSessionCommand(deps.ports, await pathsOf(deps.ports), {
          ...(turns === undefined ? {} : { turns }),
          ...(options.session === undefined ? {} : { sessionId: options.session }),
          ...(parsedScope === undefined ? {} : { scope: parsedScope }),
          dryRun: options.dryRun === true,
          json: options.json === true,
        }),
      );
    });

  program
    .command('fork [session-id]')
    .description('branch a session from an earlier turn with an optional condensed summary of dropped exploratory turns')
    .option('--from-run <run-id>', 'branch immediately after this run id')
    .option('--keep-turns <n>', 'number of earliest completed turns to keep', nonNegativeIntegerArgument)
    .option('--no-summary', 'omit the condensed branch summary of dropped turns')
    .option('--name <label>', 'label for the newly branched session')
    .option('--dry-run', 'preview the branch split and summary without creating a session')
    .option('--json', 'print the result as JSON')
    .action(async (sessionId: string | undefined, options: { fromRun?: string; keepTurns?: number; summary: boolean; name?: string; dryRun?: true; json?: true }) => {
      deps.complete(
        await forkSessionCommand(deps.ports, await pathsOf(deps.ports), {
          ...(sessionId === undefined ? {} : { sessionId }),
          ...(options.fromRun === undefined ? {} : { fromRunId: options.fromRun }),
          ...(options.keepTurns === undefined ? {} : { keepTurns: options.keepTurns }),
          summarizeDropped: options.summary,
          ...(options.name === undefined ? {} : { name: options.name }),
          dryRun: options.dryRun === true,
          json: options.json === true,
        }),
      );
    });

  const worktree = program
    .command('worktree')
    .enablePositionalOptions()
    .description('list, create, remove or prune git worktrees with session and pull request status')
    .option('--no-pr', 'skip open forge pull request lookup')
    .option('--json', 'print the worktrees as JSON')
    .action(async (options: { pr: boolean; json?: true }) => {
      deps.complete(await worktreeCommand(deps.ports, await pathsOf(deps.ports), 'list', { includePullRequests: options.pr, json: options.json === true }));
    });
  worktree
    .command('list')
    .description('list git worktrees with dirty state, active sessions and open pull requests')
    .option('--no-pr', 'skip open forge pull request lookup')
    .option('--json', 'print the worktrees as JSON')
    .action(async (options: { pr: boolean; json?: true }) => {
      deps.complete(await worktreeCommand(deps.ports, await pathsOf(deps.ports), 'list', { includePullRequests: options.pr, json: options.json === true }));
    });
  worktree
    .command('create <name>')
    .description('create a managed git worktree under .momonga/worktrees')
    .option('--base <ref>', 'base git ref to branch from (default: HEAD)')
    .option('--no-pr', 'skip open forge pull request lookup')
    .option('--json', 'print the result as JSON')
    .action(async (name: string, options: { base?: string; pr: boolean; json?: true }) => {
      deps.complete(
        await worktreeCommand(deps.ports, await pathsOf(deps.ports), 'create', {
          name,
          ...(options.base === undefined ? {} : { baseRef: options.base }),
          includePullRequests: options.pr,
          json: options.json === true,
        }),
      );
    });
  worktree
    .command('remove <path>')
    .description('remove a git worktree by path, slug or branch')
    .option('--force', 'force removal even when uncommitted changes exist')
    .option('--no-pr', 'skip open forge pull request lookup')
    .option('--json', 'print the result as JSON')
    .action(async (wtPath: string, options: { force?: true; pr: boolean; json?: true }) => {
      deps.complete(
        await worktreeCommand(deps.ports, await pathsOf(deps.ports), 'remove', {
          path: wtPath,
          force: options.force === true,
          includePullRequests: options.pr,
          json: options.json === true,
        }),
      );
    });
  worktree
    .command('prune')
    .description('prune stale git worktree metadata')
    .option('--no-pr', 'skip open forge pull request lookup')
    .option('--json', 'print the result as JSON')
    .action(async (options: { pr: boolean; json?: true }) => {
      deps.complete(await worktreeCommand(deps.ports, await pathsOf(deps.ports), 'prune', { includePullRequests: options.pr, json: options.json === true }));
    });

  program
    .command('advisor [question...]')
    .description('consult the configured analysis advisor model for architectural or debugging guidance without handing over tool execution')
    .option('--session <id>', 'session id for workspace and budget grounding')
    .option('--from-stall', 'auto-attach recent failed tool outputs, stall notices, touched files, and L0 outlines from the current session')
    .option('--context <text>', 'supporting notes or constraints to include')
    .option('--file <path>', 'relative workspace file to attach; repeat for up to 5 files', collect, [])
    .option('--sovereign', 'declassify literals and symbols, prove non-interference with Z3 before sending, and rehydrate symbols locally')
    .option('--dry-run', 'run Sovereign Z3 non-interference proof and preview the declassified outbound payload offline without calling a model')
    .option('--json', 'print the consultation result as JSON')
    .action(async (question: string[] = [], options: { session?: string; fromStall?: true; context?: string; file: string[]; sovereign?: true; dryRun?: true; json?: true }) => {
      deps.complete(
        await advisorConsultCommand(deps.ports, await pathsOf(deps.ports), question.join(' '), {
          ...(options.session === undefined ? {} : { sessionId: options.session }),
          ...(options.fromStall === true ? { fromStall: true } : {}),
          ...(options.context === undefined ? {} : { context: options.context }),
          focusFiles: options.file,
          sovereign: options.sovereign === true,
          dryRun: options.dryRun === true,
          json: options.json === true,
        }),
      );
    });
};

export const registerOracle: CommandGroup = (program, deps) => {
  const oracle = program
    .command('oracle')
    .description('inspect, evolve, check, override, or restore evolving CodeGraph structural oracles for this folder')
    .option('--json', 'print the oracle list as JSON')
    .action(async (options: { json?: true }) => {
      deps.complete(await oracleListCommand(deps.ports, await pathsOf(deps.ports), { json: options.json === true }));
    });

  oracle
    .command('evolve')
    .description('mine CodeGraph oracle candidates from git history and promote only zero-false-positive rules')
    .option('--commits <count>', 'maximum recent git commits to replay (2..100)', positiveIntegerArgument)
    .option('--dry-run', 'evaluate candidates without writing .momonga/oracles.json')
    .option('--json', 'print the evolution report as JSON')
    .action(async (options: { commits?: number; dryRun?: true; json?: true }) => {
      deps.complete(
        await oracleEvolveCommand(deps.ports, await pathsOf(deps.ports), {
          ...(options.commits === undefined ? {} : { maxCommits: options.commits }),
          dryRun: options.dryRun === true,
          json: options.json === true,
        }),
      );
    });

  oracle
    .command('check')
    .description('evaluate stored CodeGraph oracles against the current workspace changes')
    .option('--no-since-head', 'compare without git HEAD baseline')
    .option('--include-inactive', 'also evaluate candidate and demoted rules')
    .option('--json', 'print the check result as JSON')
    .action(async (options: { sinceHead?: boolean; includeInactive?: true; json?: true }) => {
      deps.complete(
        await oracleCheckCommand(deps.ports, await pathsOf(deps.ports), {
          ...(options.sinceHead === undefined ? {} : { sinceHead: options.sinceHead }),
          includeInactive: options.includeInactive === true,
          json: options.json === true,
        }),
      );
    });

  oracle
    .command('override <ruleId>')
    .description('demote an active oracle rule after an intentional structural change')
    .option('--json', 'print the updated rule as JSON')
    .action(async (ruleId: string, options: { json?: true }) => {
      deps.complete(await oracleMutateCommand(deps.ports, await pathsOf(deps.ports), 'override', ruleId, { json: options.json === true }));
    });

  oracle
    .command('restore <ruleId>')
    .description('reactivate a demoted oracle rule')
    .option('--json', 'print the updated rule as JSON')
    .action(async (ruleId: string, options: { json?: true }) => {
      deps.complete(await oracleMutateCommand(deps.ports, await pathsOf(deps.ports), 'restore', ruleId, { json: options.json === true }));
    });
};

const registerBot: CommandGroup = (program, deps) => {
  const bot = program.command('bot').description('manage named bots, routines, inbox items, and approval cards');
  bot
    .command('list')
    .description('show bots, routines, and inbox summary')
    .option('--json', 'print the bot status snapshot as JSON')
    .action(async (options: { json?: true }) => {
      deps.complete(await botListCommand(deps.ports, await pathsOf(deps.ports), options.json === true));
    });
  bot
    .command('create <name>')
    .description('create a named bot')
    .option('--role <role>', 'bot role: primary or specialist')
    .option('--description <text>', 'short bot description')
    .option('--instructions <text>', 'system instructions for the bot')
    .option('--cwd <folder>', 'folder for the bot (defaults to current folder)')
    .option('--model <model>', 'model reference for the bot')
    .option('--permission-mode <mode>', 'permission mode: auto, manual, acceptEdits, or plan')
    .option('--worktree-mode <mode>', 'worktree mode: isolated or shared')
    .option('--overlap <policy>', 'overlap policy: skip or queue_one')
    .option('--max-cost-run <usd>', 'per-run budget in USD', Number)
    .option('--max-cost-day <usd>', 'daily budget in USD', Number)
    .option('--json', 'print the created bot as JSON')
    .action(
      async (
        name: string,
        options: {
          role?: string;
          description?: string;
          instructions?: string;
          cwd?: string;
          model?: string;
          permissionMode?: string;
          worktreeMode?: string;
          overlap?: string;
          maxCostRun?: number;
          maxCostDay?: number;
          json?: true;
        },
      ) => {
        deps.complete(
          await botCreateCommand(deps.ports, await pathsOf(deps.ports), {
            name,
            ...(options.role === undefined ? {} : { role: options.role }),
            ...(options.description === undefined ? {} : { description: options.description }),
            ...(options.instructions === undefined ? {} : { instructions: options.instructions }),
            ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
            ...(options.model === undefined ? {} : { model: options.model }),
            ...(options.permissionMode === undefined ? {} : { permissionMode: options.permissionMode }),
            ...(options.worktreeMode === undefined ? {} : { worktreeMode: options.worktreeMode }),
            ...(options.overlap === undefined ? {} : { overlapPolicy: options.overlap }),
            ...(options.maxCostRun === undefined ? {} : { maxCostPerRunUsd: options.maxCostRun }),
            ...(options.maxCostDay === undefined ? {} : { maxCostPerDayUsd: options.maxCostDay }),
            json: options.json === true,
          }),
        );
      },
    );
  bot
    .command('remove <bot>')
    .description('remove a bot and its routines')
    .option('--json', 'print the result as JSON')
    .action(async (nameOrId: string, options: { json?: true }) => {
      deps.complete(await botRemoveCommand(deps.ports, await pathsOf(deps.ports), nameOrId, options.json === true));
    });
  bot
    .command('pause [bot]')
    .description('pause one bot or --all bots')
    .option('--all', 'pause all bots and cancel active runs')
    .option('--json', 'print the result as JSON')
    .action(async (target: string | undefined, options: { all?: true; json?: true }) => {
      deps.complete(await botPauseCommand(deps.ports, await pathsOf(deps.ports), target, options.all === true, options.json === true));
    });
  bot
    .command('resume [bot]')
    .description('resume one bot or --all bots')
    .option('--all', 'resume global bot scheduling')
    .option('--json', 'print the result as JSON')
    .action(async (target: string | undefined, options: { all?: true; json?: true }) => {
      deps.complete(await botResumeCommand(deps.ports, await pathsOf(deps.ports), target, options.all === true, options.json === true));
    });
  bot
    .command('run <bot>')
    .description('trigger a manual run for a bot')
    .requiredOption('--prompt <text>', 'prompt to run')
    .option('--dry-run', 'preview without dispatching')
    .option('--json', 'print the result as JSON')
    .action(async (target: string, options: { prompt: string; dryRun?: true; json?: true }) => {
      deps.complete(
        await botRunCommand(deps.ports, await pathsOf(deps.ports), target, {
          prompt: options.prompt,
          dryRun: options.dryRun === true,
          json: options.json === true,
        }),
      );
    });
  const routine = bot.command('routine').description('manage bot routines');
  routine
    .command('list')
    .description('list configured routines')
    .option('--json', 'print the status snapshot as JSON')
    .action(async (options: { json?: true }) => {
      deps.complete(await botListCommand(deps.ports, await pathsOf(deps.ports), options.json === true));
    });
  routine
    .command('add <bot> <name>')
    .description('add a scheduled or event-driven routine to a bot')
    .requiredOption('--prompt <text>', 'prompt to run when triggered')
    .option('--cron <expression>', '5-field cron expression')
    .option('--every <seconds>', 'run every N seconds (>=10)', Number)
    .option('--at <iso>', 'run once at an ISO-8601 timestamp')
    .option('--missed <policy>', 'missed schedule policy: coalesce or skip')
    .option('--watch <path>', 'watch a folder or file path for changes', collect, [])
    .option('--git-watch', 'watch git HEAD for new commits')
    .option('--webhook <slug>', 'create a loopback Bearer-authenticated webhook trigger')
    .option('--dry-run', 'validate and preview next fire times without saving')
    .option('--json', 'print the result as JSON')
    .action(
      async (
        botId: string,
        name: string,
        options: {
          prompt: string;
          cron?: string;
          every?: number;
          at?: string;
          missed?: string;
          watch: string[];
          gitWatch?: true;
          webhook?: string;
          dryRun?: true;
          json?: true;
        },
      ) => {
        deps.complete(
          await botRoutineAddCommand(deps.ports, await pathsOf(deps.ports), {
            bot: botId,
            name,
            prompt: options.prompt,
            ...(options.cron === undefined ? {} : { cron: options.cron }),
            ...(options.every === undefined ? {} : { every: options.every }),
            ...(options.at === undefined ? {} : { at: options.at }),
            ...(options.missed === undefined ? {} : { missed: options.missed }),
            ...(options.watch.length === 0 ? {} : { watch: options.watch }),
            ...(options.gitWatch === true ? { gitWatch: true } : {}),
            ...(options.webhook === undefined ? {} : { webhook: options.webhook }),
            dryRun: options.dryRun === true,
            json: options.json === true,
          }),
        );
      },
    );
  routine
    .command('remove <routineId>')
    .description('remove a routine')
    .option('--json', 'print the result as JSON')
    .action(async (routineId: string, options: { json?: true }) => {
      deps.complete(await botRoutineRemoveCommand(deps.ports, await pathsOf(deps.ports), routineId, options.json === true));
    });
  routine
    .command('pause <routineId>')
    .description('pause a routine')
    .option('--json', 'print the result as JSON')
    .action(async (routineId: string, options: { json?: true }) => {
      deps.complete(await botRoutinePauseCommand(deps.ports, await pathsOf(deps.ports), routineId, true, options.json === true));
    });
  routine
    .command('resume <routineId>')
    .description('resume a paused routine (resets auto-pause failure count)')
    .option('--json', 'print the result as JSON')
    .action(async (routineId: string, options: { json?: true }) => {
      deps.complete(await botRoutinePauseCommand(deps.ports, await pathsOf(deps.ports), routineId, false, options.json === true));
    });
  bot
    .command('inbox')
    .description('list Bot inbox items and approval cards')
    .option('--unread', 'only show unread items')
    .option('--json', 'print the inbox items as JSON')
    .action(async (options: { unread?: true; json?: true }) => {
      deps.complete(await botInboxCommand(deps.ports, await pathsOf(deps.ports), { unread: options.unread === true, json: options.json === true }));
    });
  bot
    .command('approve <itemId>')
    .description('approve a pending Bot approval card')
    .option('--always', 'always allow matching actions')
    .option('--json', 'print the resolved item as JSON')
    .action(async (itemId: string, options: { always?: true; json?: true }) => {
      deps.complete(await botResolveCommand(deps.ports, await pathsOf(deps.ports), itemId, options.always ? 'always_allow' : 'allow_once', options.json === true));
    });
  bot
    .command('deny <itemId>')
    .description('deny a pending Bot approval card')
    .option('--json', 'print the resolved item as JSON')
    .action(async (itemId: string, options: { json?: true }) => {
      deps.complete(await botResolveCommand(deps.ports, await pathsOf(deps.ports), itemId, 'deny', options.json === true));
    });
};

const registerFactory: CommandGroup = (program, deps) => {
  const factory = program
    .command('factory')
    .description('operate MomongaFactory (Build + Improve dual-lane autonomous pipeline)')
    .option('--json', 'print the status as JSON')
    .action(async (options: { json?: true }) => {
      deps.complete(await factoryStatusCommand(deps.ports, await pathsOf(deps.ports), options.json === true));
    });
  factory
    .command('status')
    .description('show MomongaFactory KPIs, team grid, and active queue')
    .option('--json', 'print the status as JSON')
    .action(async (options: { json?: true }) => {
      deps.complete(await factoryStatusCommand(deps.ports, await pathsOf(deps.ports), options.json === true));
    });
  factory
    .command('list')
    .description('list Factory items filtered by lane, stage, or bot')
    .option('--lane <lane>', 'filter by lane (build or improve)')
    .option('--stage <stage>', 'filter by stage')
    .option('--bot <bot>', 'filter by bot id or name')
    .option('--json', 'print the items as JSON')
    .action(async (options: { lane?: string; stage?: string; bot?: string; json?: true }) => {
      deps.complete(
        await factoryListCommand(deps.ports, await pathsOf(deps.ports), {
          ...(options.lane === undefined ? {} : { lane: options.lane }),
          ...(options.stage === undefined ? {} : { stage: options.stage }),
          ...(options.bot === undefined ? {} : { bot: options.bot }),
          json: options.json === true,
        }),
      );
    });
  factory
    .command('add <title>')
    .description('add a Build code item to MomongaFactory')
    .option('--detail <text>', 'detailed specification for the item')
    .option('--category <cat>', 'category tag')
    .option('--bot <bot>', 'assign to a bot id or name')
    .option('--cwd <folder>', 'workspace folder')
    .option('--dry-run', 'validate without persisting')
    .option('--json', 'print the result as JSON')
    .action(async (title: string, options: { detail?: string; category?: string; bot?: string; cwd?: string; dryRun?: true; json?: true }) => {
      deps.complete(
        await factoryAddCommand(deps.ports, await pathsOf(deps.ports), {
          lane: 'build',
          title,
          ...(options.detail === undefined ? {} : { detail: options.detail }),
          ...(options.category === undefined ? {} : { category: options.category }),
          ...(options.bot === undefined ? {} : { bot: options.bot }),
          ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
          dryRun: options.dryRun === true,
          json: options.json === true,
        }),
      );
    });
  factory
    .command('mistake <title>')
    .description('record a mistake in the Improve self-improving lane')
    .option('--detail <text>', 'description of the recurring failure')
    .option('--category <cat>', 'category tag')
    .option('--bot <bot>', 'assign to a bot id or name')
    .option('--cwd <folder>', 'workspace folder')
    .option('--dry-run', 'validate without persisting')
    .option('--json', 'print the result as JSON')
    .action(async (title: string, options: { detail?: string; category?: string; bot?: string; cwd?: string; dryRun?: true; json?: true }) => {
      deps.complete(
        await factoryAddCommand(deps.ports, await pathsOf(deps.ports), {
          lane: 'improve',
          title,
          ...(options.detail === undefined ? {} : { detail: options.detail }),
          ...(options.category === undefined ? {} : { category: options.category }),
          ...(options.bot === undefined ? {} : { bot: options.bot }),
          ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
          dryRun: options.dryRun === true,
          json: options.json === true,
        }),
      );
    });
  factory
    .command('dispatch <id>')
    .description('dispatch a queued Factory item to a bot')
    .option('--bot <bot>', 'assigned bot id or name')
    .option('--dry-run', 'preview dispatch without running')
    .option('--json', 'print the result as JSON')
    .action(async (id: string, options: { bot?: string; dryRun?: true; json?: true }) => {
      deps.complete(
        await factoryDispatchCommand(deps.ports, await pathsOf(deps.ports), id, {
          ...(options.bot === undefined ? {} : { bot: options.bot }),
          dryRun: options.dryRun === true,
          json: options.json === true,
        }),
      );
    });
  factory
    .command('approve [id]')
    .description('approve a verified Factory item (or --all eligible verified items)')
    .option('--all', 'approve every verified conflict-free item waiting for approval')
    .option('--lane <lane>', 'restrict --all to build or improve')
    .option('--dry-run', 'preview approval without activating')
    .option('--json', 'print the result as JSON')
    .action(async (id: string | undefined, options: { all?: true; lane?: string; dryRun?: true; json?: true }) => {
      deps.complete(
        await factoryApproveCommand(deps.ports, await pathsOf(deps.ports), id, {
          all: options.all === true,
          ...(options.lane === undefined ? {} : { lane: options.lane }),
          ...(options.dryRun === true ? { dryRun: true } : {}),
          json: options.json === true,
        }),
      );
    });
  factory
    .command('reject <id>')
    .description('reject a Factory item (or --requeue for revision)')
    .option('--reason <text>', 'reason for rejection or requested change')
    .option('--requeue', 'send item back to the queue for another pass')
    .option('--json', 'print the result as JSON')
    .action(async (id: string, options: { reason?: string; requeue?: true; json?: true }) => {
      deps.complete(
        await factoryRejectCommand(deps.ports, await pathsOf(deps.ports), id, {
          ...(options.reason === undefined ? {} : { reason: options.reason }),
          requeue: options.requeue === true,
          json: options.json === true,
        }),
      );
    });
  factory
    .command('pause')
    .description('pause MomongaFactory auto-dispatch')
    .option('--reason <text>', 'optional pause reason')
    .option('--json', 'print the status as JSON')
    .action(async (options: { reason?: string; json?: true }) => {
      deps.complete(
        await factoryPauseCommand(deps.ports, await pathsOf(deps.ports), {
          ...(options.reason === undefined ? {} : { reason: options.reason }),
          json: options.json === true,
        }),
      );
    });
  factory
    .command('resume')
    .description('resume MomongaFactory auto-dispatch')
    .option('--json', 'print the status as JSON')
    .action(async (options: { json?: true }) => {
      deps.complete(await factoryResumeCommand(deps.ports, await pathsOf(deps.ports), options.json === true));
    });
  factory
    .command('config')
    .description('update MomongaFactory auto-dispatch or concurrency settings')
    .option('--auto', 'enable auto-dispatch')
    .option('--no-auto', 'disable auto-dispatch')
    .option('--max-concurrent <n>', 'maximum concurrent Factory dispatches (1..12)')
    .option('--json', 'print the config as JSON')
    .action(async (options: { auto?: boolean; maxConcurrent?: string; json?: true }) => {
      deps.complete(
        await factoryConfigCommand(deps.ports, await pathsOf(deps.ports), {
          ...(options.auto === undefined ? {} : { autoDispatch: options.auto }),
          ...(options.maxConcurrent === undefined ? {} : { maxConcurrent: options.maxConcurrent }),
          json: options.json === true,
        }),
      );
    });
};

export const PRODUCT_COMMAND_GROUPS: readonly CommandGroup[] = [registerElicit, registerMcp, registerLsp, registerAuth, registerRunTree, registerWorkflow, registerOracle, registerBot, registerFactory, registerMemory, registerRule, registerSessions, registerSkill, registerComputerUse, registerCost, registerReliability, registerPermissions, registerEvaluate, registerAutoMode, registerContext, registerSecret, registerModels, registerPolicy, registerSandbox, registerInspect, registerTrust, registerProjectCheck];

export const registerProductCommands = (program: Command, deps: ProgramDeps): void => {
  for (const group of PRODUCT_COMMAND_GROUPS) group(program, deps);
};
