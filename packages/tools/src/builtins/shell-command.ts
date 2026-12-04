import { groupRecordOutcome, hostEntryProblem, normalizedHosts, reconcileProcessGroup, stoppedCommandResult } from '@momonga/foundation';
import type { CommandSyntax, NetworkRequest, SandboxNetworkSetting } from '@momonga/foundation';
import { SANDBOX_NETWORK_SCOPES, STOP_NOT_CONFIRMED_NOTE } from '@momonga/sandbox';
import type { CommandShell, Sandbox, SandboxExit, SandboxedProcess } from '@momonga/sandbox';
import { COMMAND_TOOL_NAME } from '@momonga/protocol';
import { defineTool, policyNameOf, ToolExecutionError, ToolInputError } from '../types.ts';
import type { AnyTool, BashLimits, ToolBody, DisplayContext, GateCall, GateFacts, ReconcileContext, SubjectContext, ToolContext, ToolResult } from '../types.ts';
import type { BackgroundJobs } from '../ports.ts';
import type { Drained } from '../capture.ts';
import { createCapture, launchFailureAfterDrain, pumpOutput } from '../capture.ts';
import { requireSpawnMarker, settleFinishedCommand } from '../marker-settle.ts';
import { describeJobStatus } from './jobs.ts';
import { openGrantedNetwork } from './network-egress.ts';
import { SHELL_ADDED_ENV } from './shell.ts';
import type { WebSearchOfferConfig } from './web-search.ts';

export type ShellCommandInput = { command: string; timeout?: number; description?: string; run_in_background?: boolean; network?: NetworkRequest };

export type OutputFilter = { push(chunk: Buffer): void; flush(): void };

export type ForegroundRun = {
  script: string;
  followFilter?: (sink: (chunk: Buffer) => void) => OutputFilter;
  afterRun?: (captured: string) => Promise<{ output: string; notes: string[] }>;
};

export type ShellCommandParameter = { readonly type: 'string'; readonly description: string; readonly concise: string };

export type CommandSubjectPlace = { cwd?: string; syntax?: CommandSyntax };

export type ShellCommandSpec<I extends ShellCommandInput> = {
  name: string;
  identity?: Pick<ToolBody<unknown>, 'policyName' | 'sandboxSlot'>;
  offer: BuiltinToolOffer;
  description: string;
  conciseDescription: string;
  parameters?: Readonly<Record<string, ShellCommandParameter>>;
  gateFacts?(input: I, ctx: SubjectContext, call: GateCall): Promise<GateFacts>;
  subjectPlaceOf?(input: I, ctx: SubjectContext, gateFacts?: GateFacts): CommandSubjectPlace;
  folderOf(input: I, ctx: ToolContext): string;
  foregroundOf(input: I, ctx: ToolContext): ForegroundRun;
  locations?(input: I, ctx: DisplayContext): { path: string; line?: number }[];
  spawnRefusalOf?(error: unknown): ToolExecutionError | undefined;
};

export const OUTPUT_SENTENCE = 'Output combines stdout and stderr.';

export const JOB_SENTENCES = `timeout is in milliseconds; its default and its maximum are the person's settings tools.bash.defaultTimeoutMs and tools.bash.maxTimeoutMs (120000 and 600000 unless changed), and a larger value is reduced to the maximum. No process started by the command outlives it, except that a command that exceeds its timeout is moved to the background (unless the setting tools.bash.onTimeout is kill). With run_in_background the command starts as a background job and the call returns its job id at once; read its output with BashOutput and stop it with KillBash. For a background job timeout is the time the job may run (tools.bash.backgroundTimeoutMs and tools.bash.maxBackgroundTimeoutMs, 1800000 and 7200000 unless changed); a job ends with its command, with KillBash, at its time limit, or when MomongaCode stops.`;

export const CURRENT_FOLDER_PHRASE = 'in the current working directory.';

export const SANDBOX_PLACE_PHRASE = 'inside a sandbox';

export const NO_SANDBOX_PHRASE = 'with no sandbox';

const NO_SANDBOX_ACCESS = '(the command has the access to files and the network of the person who runs MomongaCode)';

export const placePhraseOf = (sandbox: Sandbox['kind']): string => (keepsCommandsOffTheNetwork(sandbox) ? SANDBOX_PLACE_PHRASE : `${NO_SANDBOX_PHRASE} ${NO_SANDBOX_ACCESS}`);

export const CONCISE_SANDBOX_PHRASE = 'in a sandbox';

export const CONCISE_FOLDER_SENTENCE = 'in the working directory; output is stdout and stderr.';

export const CONCISE_JOB_SENTENCES = 'timeout is in milliseconds, default and maximum from the settings tools.bash (120000 and 600000 unless changed); a command past its timeout moves to the background. With run_in_background it returns a job id; use BashOutput and KillBash.';

export const bashEnvOf = (env: Readonly<Record<string, string>>): Record<string, string> => ({ ...env, ...SHELL_ADDED_ENV });

const networkRequestOf = (network: NetworkRequest): NetworkRequest => {
  if (network === 'open') return network;
  for (const entry of network.hosts) {
    const problem = hostEntryProblem(entry);
    if (problem !== undefined) throw new ToolInputError(`network.hosts: ${problem}`);
  }
  return { hosts: normalizedHosts(network.hosts) };
};

const requireJobs = (ctx: ReconcileContext): BackgroundJobs => {
  if (ctx.jobs === undefined) throw new ToolExecutionError('Background jobs are not available in this runtime');
  return ctx.jobs;
};

const withLateChunk = async function* (stream: AsyncIterable<Uint8Array>, late: Promise<Uint8Array | undefined>): AsyncGenerator<Uint8Array> {
  const chunks = stream[Symbol.asyncIterator]();
  let awaited: Promise<{ late: Uint8Array | undefined }> | undefined = late.then((chunk) => ({ late: chunk }));
  let next = chunks.next();
  for (;;) {
    const first = await (awaited === undefined ? next : Promise.race([next, awaited]));
    if ('late' in first) {
      awaited = undefined;
      if (first.late !== undefined) yield first.late;
    } else if (first.done === true) {
      break;
    } else {
      yield first.value;
      next = chunks.next();
    }
  }
  if (awaited === undefined) return;
  const last = (await awaited).late;
  if (last !== undefined) yield last;
};

const clamped = (requested: number, maximum: number): { ms: number; note: string | undefined } =>
  requested > maximum ? { ms: maximum, note: `timeout reduced to the configured maximum of ${maximum} ms` } : { ms: requested, note: undefined };

const foregroundTimeoutOf = (input: ShellCommandInput, limits: BashLimits): { ms: number; note: string | undefined } => clamped(input.timeout ?? limits.defaultTimeoutMs, limits.maxTimeoutMs);

const backgroundTimeoutOf = (input: ShellCommandInput, limits: BashLimits): { ms: number; note: string | undefined } => clamped(input.timeout ?? limits.backgroundTimeoutMs, limits.maxBackgroundTimeoutMs);

export const withLine = (output: string, line: string | undefined): string => (line === undefined ? output : `${output}${output === '' ? '' : '\n'}${line}`);

const signalled = (signal: AbortSignal): { fired: Promise<void>; dispose(): void } => {
  let onAbort: (() => void) | undefined;
  const fired = new Promise<void>((resolve) => {
    onAbort = () => resolve();
    if (signal.aborted) resolve();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  return { fired, dispose: () => onAbort !== undefined && signal.removeEventListener('abort', onAbort) };
};

const movedText = (jobId: string, timeoutMs: number): string =>
  `The command did not complete within its timeout of ${timeoutMs} ms and was moved to the background as ${jobId}. Read its output with BashOutput (bash_id ${jobId}) and stop it with KillBash (shell_id ${jobId}).`;

const startBackgroundJob = async (input: ShellCommandInput, folder: () => string, ctx: ToolContext, spawnRefusalOf: ShellCommandSpec<ShellCommandInput>['spawnRefusalOf']): Promise<ToolResult> => {
  const jobs = requireJobs(ctx);
  const timeout = backgroundTimeoutOf(input, ctx.limits.bash);
  const shell = await ctx.shell();
  const argv = await shell.argvOf(input.command, ctx.env);
  const network = await openGrantedNetwork(ctx);
  let jobId: string;
  try {
    ({ jobId } = await jobs.start({
      runId: ctx.runId,
      callKey: ctx.idemKey,
      callId: ctx.callId,
      command: input.command,
      timeoutMs: timeout.ms,
      drainIdleMs: ctx.limits.bash.drainIdleMs,
      spawn: async (markerFile, signal, markerFd) => {
        const child = await ctx.sandbox.spawn(
          {
            argv,
            cwd: folder(),
            env: shell.envOf(bashEnvOf(network.env)),
            markerFile,
            ...(ctx.tmpDir === undefined ? {} : { tmpDir: ctx.tmpDir }),
          },
          network.sandboxPolicy,
          signal,
          markerFd === undefined ? {} : { markerFd },
        );
        const settled = child.exited.then(
          async (exit) => ({ exit, refusals: await network.settle() }),
          async (error: unknown) => {
            await network.settle();
            throw error;
          },
        );
        const refusalText = settled.then(
          ({ refusals }) => (refusals.length === 0 ? undefined : Buffer.from(`${refusals.join('\n')}\n`)),
          () => undefined,
        );
        return { ...child, stderr: withLateChunk(child.stderr, refusalText), exited: settled.then(({ exit }) => exit) };
      },
    }));
  } catch (error) {
    await network.settle();
    throw spawnRefusalOf?.(error) ?? error;
  }
  return {
    status: 'completed',
    output: `Started background job ${jobId}. Read its output with BashOutput (bash_id ${jobId}) and stop it with KillBash (shell_id ${jobId}).`,
    ...(timeout.note === undefined ? {} : { notes: [timeout.note] }),
    detached: true,
  };
};

const commandSubjectOf = (tool: string, command: string): { kind: 'command'; tool: string; command: string } => ({ kind: 'command', tool, command });

const extraPropertiesOf = (parameters: Readonly<Record<string, ShellCommandParameter>>): Record<string, { type: 'string'; description: string }> =>
  Object.fromEntries(Object.entries(parameters).map(([name, parameter]) => [name, { type: parameter.type, description: parameter.description }]));

const extraConciseOf = (parameters: Readonly<Record<string, ShellCommandParameter>>): Record<string, string> =>
  Object.fromEntries(Object.entries(parameters).map(([name, parameter]) => [name, parameter.concise]));

export const shellCommandSubject = (command: string): { kind: 'command'; tool: string; command: string } => commandSubjectOf(COMMAND_TOOL_NAME, command);

export type BuiltinToolOffer = {
  sandbox: Sandbox['kind'];
  sandboxNetwork: SandboxNetworkSetting;
  shell: Pick<CommandShell, 'description'>;
  powershell?: { sandbox: Sandbox['kind'] };
  webSearch?: WebSearchOfferConfig;
  planModeTools?: boolean;
};

export const keepsCommandsOffTheNetwork = (sandbox: Sandbox['kind']): boolean => SANDBOX_NETWORK_SCOPES[sandbox].includes('none');

const takesHosts = (sandbox: Sandbox['kind']): boolean => SANDBOX_NETWORK_SCOPES[sandbox].includes('hosts');

const settingSentenceOf = (offer: BuiltinToolOffer): string => {
  switch (offer.sandboxNetwork) {
    case 'ask':
      return takesHosts(offer.sandbox) ? 'Either asks the person before the command runs, so name the fewest hosts that do the work.' : 'This asks the person before the command runs.';
    case 'allow':
      return 'The setting sandboxNetwork is allow, so a command that sets network runs without approval for it.';
    case 'deny':
      return 'The setting sandboxNetwork is deny, so a command that sets network is refused.';
  }
};

export const networkSentenceOf = (offer: BuiltinToolOffer): string => {
  if (!keepsCommandsOffTheNetwork(offer.sandbox)) {
    return `Without a sandbox nothing keeps the command off the network, and a list of hosts cannot be kept: a command that needs the network sets network to "open". ${settingSentenceOf(offer)}`;
  }
  if (takesHosts(offer.sandbox)) {
    return `The sandbox has no network: a command that needs it sets network to {"hosts": ["name", ...]} to reach only those hosts through a filtering proxy (HTTP and HTTPS; a program that ignores the proxy variables stays without network), or to "open" for unrestricted access. ${settingSentenceOf(offer)}`;
  }
  return `The sandbox has no network: a command that needs it sets network to "open" for unrestricted access. ${settingSentenceOf(offer)}`;
};

export const conciseNetworkOf = (offer: BuiltinToolOffer): string => {
  if (!keepsCommandsOffTheNetwork(offer.sandbox)) return `Set network to "open" when the command needs it. ${settingSentenceOf(offer)}`;
  if (takesHosts(offer.sandbox)) return `The sandbox has no network; set network to {"hosts": ["name", ...]} (those hosts only, through a proxy for HTTP and HTTPS) or "open" when the command needs it. ${settingSentenceOf(offer)}`;
  return `The sandbox has no network; set network to "open" when the command needs it. ${settingSentenceOf(offer)}`;
};

const networkAlternativesOf = (offer: BuiltinToolOffer): unknown[] => [
  { enum: ['open'] },
  ...(takesHosts(offer.sandbox) ? [{ type: 'object', properties: { hosts: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1 } }, required: ['hosts'], additionalProperties: false }] : []),
];

const networkParameterOf = (offer: BuiltinToolOffer): string => {
  if (!keepsCommandsOffTheNetwork(offer.sandbox)) return `Network access the command needs. "open": unrestricted, which a command without a sandbox has in any case; a list of hosts cannot be kept without a sandbox. ${settingSentenceOf(offer)}`;
  const hosts = takesHosts(offer.sandbox) ? ' {"hosts": ["registry.example.org", "example.org:443"]}: only those hosts (a name or an IP address, optionally with :port), through a proxy.' : '';
  return `Network access the command needs. Absent: none.${hosts} "open": unrestricted. ${settingSentenceOf(offer)}`;
};

export const shellCommandToolFor = <I extends ShellCommandInput>(spec: ShellCommandSpec<I>): AnyTool => {
  const tool: AnyTool = defineTool<I>({
    name: spec.name,
    ...spec.identity,
    description: spec.description,
    conciseDescription: spec.conciseDescription,
    conciseParameterDescriptions: {
      command: 'Command to run',
      timeout: 'Timeout in milliseconds',
      description: 'What the command does',
      run_in_background: 'Run as a background job and return its job id',
      network: keepsCommandsOffTheNetwork(spec.offer.sandbox) ? 'Network the command needs; absent means none' : 'Network the command needs; without a sandbox it has the network in any case',
      ...(spec.parameters === undefined ? {} : extraConciseOf(spec.parameters)),
    },
    kind: 'execute',
    sideEffect: 'exec',
    subjectKind: 'command',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', minLength: 1, description: 'The command to run' },
        timeout: {
          type: 'integer',
          minimum: 1,
          description: 'Timeout in milliseconds; a value above the configured maximum is reduced to it',
        },
        description: { type: 'string', description: 'Short description of what the command does' },
        run_in_background: { type: 'boolean', description: 'Run the command as a background job and return its job id immediately' },
        network: {
          anyOf: networkAlternativesOf(spec.offer),
          description: networkParameterOf(spec.offer),
        },
        ...(spec.parameters === undefined ? {} : extraPropertiesOf(spec.parameters)),
      },
      required: ['command'],
      additionalProperties: false,
    },
    timeoutMs: (input, limits) => (input.run_in_background === true ? limits.bash.defaultTimeoutMs : foregroundTimeoutOf(input, limits.bash).ms),
    expiry: 'detach',
    title: (input) => input.command,
    approval: async (input) => ({ effect: input.command, ...(input.description === undefined ? {} : { claim: input.description }) }),
    ...(spec.gateFacts === undefined ? {} : { gateFacts: spec.gateFacts }),
    subject: (input, ctx, gateFacts) => ({
      ...commandSubjectOf(policyNameOf(tool), input.command),
      ...(input.network === undefined ? {} : { network: networkRequestOf(input.network) }),
      ...(spec.subjectPlaceOf === undefined ? {} : spec.subjectPlaceOf(input, ctx, gateFacts)),
    }),
    ...(spec.locations === undefined ? {} : { locations: spec.locations }),
    execute: async (input, ctx) => {
      if (input.run_in_background === true) {
        const started = startBackgroundJob(input, () => spec.folderOf(input, ctx), ctx, spec.spawnRefusalOf);
        const expiry = signalled(ctx.expired);
        try {
          await Promise.race([started, expiry.fired.then(() => ctx.stopForTimeout())]);
        } finally {
          expiry.dispose();
        }
        return await started;
      }
      const timeout = foregroundTimeoutOf(input, ctx.limits.bash);
      const shell = await ctx.shell();
      const { file: marker, fd: markerFd, mode: markerMode, settle } = await requireSpawnMarker(ctx, spec.name);
      const foreground = spec.foregroundOf(input, ctx);
      const network = await openGrantedNetwork(ctx);
      let child: SandboxedProcess;
      try {
        child = await ctx.sandbox.spawn(
          {
            argv: await shell.argvOf(foreground.script, ctx.env),
            cwd: spec.folderOf(input, ctx),
            env: shell.envOf(bashEnvOf(network.env)),
            markerFile: marker,
            ...(ctx.tmpDir === undefined ? {} : { tmpDir: ctx.tmpDir }),
          },
          network.sandboxPolicy,
          ctx.signal,
          { markerFd },
        );
      } catch (error) {
        await network.settle();
        throw spec.spawnRefusalOf?.(error) ?? error;
      }
      const attached = groupRecordOutcome(ctx.attachProcess({ pgid: child.pgid, startedAt: ctx.clock.now() }), marker);
      const capture = createCapture();
      let forward: ((chunk: Buffer) => void) | undefined;
      let flushForwarded: (() => void) | undefined;
      const pump = pumpOutput(
        [child.stdout, child.stderr],
        (_index, chunk) => {
          if (forward === undefined) capture.push(chunk);
          else forward(chunk);
        },
        ctx.shellHost.child,
      );
      const finished = Promise.all([child.exited, attached]);
      const expiry = signalled(ctx.expired);
      let expired: boolean;
      try {
        expired = await Promise.race([finished.then(() => false), expiry.fired.then(() => true)]);
      } finally {
        expiry.dispose();
      }
      if (expired) {
        const jobs = ctx.jobs;
        if (ctx.limits.bash.onTimeout === 'kill' || jobs === undefined) ctx.stopForTimeout();
        else {
          const groupNotice = await attached;
          const printed = capture.text().replace(/\n+$/, '');
          const seen = withLine(printed, groupNotice);
          try {
            const { jobId } = await jobs.adopt({
              runId: ctx.runId,
              callKey: ctx.idemKey,
              callId: ctx.callId,
              command: input.command,
              timeoutMs: ctx.limits.bash.backgroundTimeoutMs,
              drainIdleMs: ctx.limits.bash.drainIdleMs,
              process: {
                ...child,
                exited: child.exited.then(async (exit) => {
                  const refusals = await network.settle();
                  if (refusals.length > 0) forward?.(Buffer.from(`${refusals.join('\n')}\n`));
                  return exit;
                }),
              },
              marker: { file: marker, mode: markerMode },
              output: {
                seen: Buffer.from(seen === '' ? '' : `${seen}\n`),
                follow: (sink) => {
                  if (foreground.followFilter === undefined) {
                    forward = sink;
                    return;
                  }
                  const filtered = foreground.followFilter(sink);
                  forward = filtered.push;
                  flushForwarded = filtered.flush;
                },
                drainAfterExit: async (idleMs, owner) => {
                  const drained = await pump.drainAfterExit(idleMs, owner);
                  flushForwarded?.();
                  return drained;
                },
                close: () => pump.close(),
                failure: () => pump.failure(),
                stderrTail: () => pump.stderrTail(),
              },
            });
            return { status: 'completed', output: printed, notes: [...(groupNotice === undefined ? [] : [groupNotice]), ...(timeout.note === undefined ? [] : [timeout.note]), movedText(jobId, timeout.ms)], detached: true };
          } catch (error) {
            if (!(error instanceof ToolExecutionError)) throw error;
            ctx.stopForTimeout(error.message);
          }
        }
      }
      let exit: SandboxExit;
      const notes: string[] = [];
      let residue = false;
      let refusals: string[];
      let drained: Drained;
      try {
        let groupNotice: string | undefined;
        [exit, groupNotice] = await finished;
        if (groupNotice !== undefined) notes.push(groupNotice);
        if (exit.stop === 'not_confirmed') notes.push(STOP_NOT_CONFIRMED_NOTE);
        notes.push(...(await settleFinishedCommand(settle, { pgid: child.pgid, exit, signal: ctx.signal })));
        drained = await pump.drainAfterExit(ctx.limits.bash.drainIdleMs, AbortSignal.any([ctx.signal, ctx.expired]));
        if (!drained.complete) {
          notes.push(drained.note);
          residue = true;
        }
      } finally {
        await pump.close();
        refusals = await network.settle();
      }
      notes.push(...refusals);
      const failure = pump.failure();
      if (failure !== undefined) throw failure.error;
      const launchFailure = launchFailureAfterDrain(child, exit, drained, pump);
      const captured = capture.text();
      const after = foreground.afterRun === undefined ? { output: captured, notes: [] } : await foreground.afterRun(captured);
      const output = after.output.replace(/\n+$/, '');
      const ending = exit.signal !== null ? [`[terminated by ${exit.signal}]`] : exit.code !== 0 ? [`[exit code ${exit.code}]`] : [];
      const productNotes = [...after.notes, ...notes, ...(timeout.note === undefined ? [] : [timeout.note]), ...ending, ...(launchFailure === undefined ? [] : [launchFailure.message])];
      const noted = productNotes.length === 0 ? {} : { notes: productNotes };
      const exitCode = exit.code === null ? {} : { exitCode: exit.code };
      const incomplete = residue ? { outputIncomplete: 'residue' as const } : {};
      if (exit.signal !== null) return { status: 'failed', output, ...noted, ...incomplete };
      if (exit.code !== 0) return { status: 'failed', output, ...noted, ...exitCode, ...incomplete };
      return { status: 'completed', output, ...noted, ...exitCode, ...incomplete };
    },
    reconcile: async (input, record, ctx) => {
      if (input.run_in_background === true) {
        const job = requireJobs(ctx).byCall(ctx.idemKey);
        if (job === undefined) return { outcome: 'not_applied', output: '' };
        return {
          outcome: 'already_applied',
          output: `Started background job ${job.id}. The call was interrupted after the job started, so ${describeJobStatus(job)}.`,
        };
      }
      const promoted = ctx.jobs?.byCall(ctx.idemKey);
      if (promoted !== undefined) {
        return { outcome: 'unknown', output: `The command was being moved to the background as ${promoted.id} when the call was interrupted, so ${describeJobStatus(promoted)}.` };
      }
      if (ctx.earlierAttempt?.stopped === true) return stoppedCommandResult();
      if (record.pgid !== undefined && ctx.processMarker !== undefined) {
        return reconcileProcessGroup({ pgid: record.pgid, marker: ctx.processMarker }, { signal: ctx.signal, inspector: ctx.inspector });
      }
      return {
        outcome: 'unknown',
        output: 'The interrupted command may or may not have started, and its effect is unknown; inspect the current state before retrying it.',
      };
    },
  });
  return tool;
};
