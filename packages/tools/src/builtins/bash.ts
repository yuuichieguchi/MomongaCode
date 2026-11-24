import { StringDecoder } from 'node:string_decoder';
import { commandSpecsFor, readPathsOfSource } from '@momonga/policy';
import { resolveToolPath } from '@momonga/foundation';
import type { AnyTool } from '../types.ts';
import { COMMAND_TOOL_NAME, USER_SHELL_HEAD_BYTES, USER_SHELL_TAIL_BYTES } from '@momonga/protocol';
import type { SandboxCommand, SandboxExit, SandboxedProcess } from '@momonga/sandbox';
import { createCapture, pumpOutput } from '../capture.ts';
import type { Drained } from '../capture.ts';
import { canonicalDirectories, insideAny, shownPath } from './paths.ts';
import { resolveBashPath } from './shell.ts';
import type { ShellHost } from './shell.ts';
import { bashEnvOf, conciseNetworkOf, keepsCommandsOffTheNetwork, networkSentenceOf, shellCommandToolFor, withLine } from './shell-command.ts';
import type { BuiltinToolOffer, ShellCommandInput } from './shell-command.ts';

export { bashEnvOf, shellCommandSubject } from './shell-command.ts';
export type { BuiltinToolOffer } from './shell-command.ts';

type BashInput = ShellCommandInput;

const CWD_NONCE_BYTES = 16;
const trapScript = (nonce: string): string =>
  `trap 'status=$?; printf "\\n__MOMONGA_CWD_${nonce}__=%s\\n" "$(pwd -P)"; exit $status' EXIT`;

const withoutCwdRecord = (nonce: string, sink: (chunk: Buffer) => void): { push(chunk: Buffer): void; flush(): void } => {
  const record = Buffer.from(`__MOMONGA_CWD_${nonce}__=`);
  let held = Buffer.alloc(0);
  let dropping = false;
  const heldFrom = (data: Buffer): number => {
    for (let start = Math.max(0, data.length - record.length + 1); start < data.length; start += 1) {
      if (record.subarray(0, data.length - start).equals(data.subarray(start))) return start;
    }
    return data.length;
  };
  const push = (chunk: Buffer): void => {
    let data = Buffer.concat([held, chunk]);
    held = Buffer.alloc(0);
    for (;;) {
      if (dropping) {
        const end = data.indexOf(0x0a);
        if (end === -1) return;
        dropping = false;
        data = data.subarray(end + 1);
        continue;
      }
      const found = data.indexOf(record);
      if (found !== -1) {
        if (found > 0) sink(data.subarray(0, found));
        dropping = true;
        data = data.subarray(found + record.length);
        continue;
      }
      const keep = heldFrom(data);
      if (keep > 0) sink(data.subarray(0, keep));
      held = Buffer.from(data.subarray(keep));
      return;
    }
  };
  return {
    push,
    flush: () => {
      if (held.length > 0 && !dropping) sink(held);
      held = Buffer.alloc(0);
    },
  };
};

const extractCwd = (output: string, nonce: string): { output: string; cwd: string | undefined } => {
  const prefix = `__MOMONGA_CWD_${nonce}__=`;
  const index = output.lastIndexOf(prefix);
  if (index === -1) return { output, cwd: undefined };
  const lineEnd = output.indexOf('\n', index);
  const cwd = output.slice(index + prefix.length, lineEnd === -1 ? output.length : lineEnd);
  const removeFrom = output[index - 1] === '\n' ? index - 1 : index;
  const removeTo = lineEnd === -1 ? output.length : lineEnd + 1;
  return { output: output.slice(0, removeFrom) + output.slice(removeTo), cwd };
};

const bashPathFor = (shellHost: ShellHost, env: Readonly<Record<string, string>>): Promise<string> => resolveBashPath(shellHost.platform, { isExecutable: shellHost.isExecutable, env });

const placeOf = (offer: BuiltinToolOffer): string =>
  keepsCommandsOffTheNetwork(offer.sandbox) ? 'inside a sandbox' : 'with no sandbox (the command has the access to files and the network of the person who runs MomongaCode)';

const BASH_DESCRIPTION_REST = `Output combines stdout and stderr. A cd that stays inside the workspace persists to later calls. timeout is in milliseconds; its default and its maximum are the person's settings tools.bash.defaultTimeoutMs and tools.bash.maxTimeoutMs (120000 and 600000 unless changed), and a larger value is reduced to the maximum. No process started by the command outlives it, except that a command that exceeds its timeout is moved to the background (unless the setting tools.bash.onTimeout is kill). With run_in_background the command starts as a background job and the call returns its job id at once; read its output with BashOutput and stop it with KillBash. For a background job timeout is the time the job may run (tools.bash.backgroundTimeoutMs and tools.bash.maxBackgroundTimeoutMs, 1800000 and 7200000 unless changed); a job ends with its command, with KillBash, at its time limit, or when MomongaCode stops.`;

const BASH_CONCISE_HEAD = `Runs a bash command in a sandbox in the working directory; output is stdout and stderr. timeout is in milliseconds, default and maximum from the settings tools.bash (120000 and 600000 unless changed); a command past its timeout moves to the background. With run_in_background it returns a job id; use BashOutput and KillBash.`;

const conciseHeadOf = (offer: BuiltinToolOffer): string => (keepsCommandsOffTheNetwork(offer.sandbox) ? BASH_CONCISE_HEAD : BASH_CONCISE_HEAD.replace('in a sandbox', `with ${offer.shell.description} and no sandbox`));

export const bashDescriptionOf = (offer: BuiltinToolOffer): { description: string; conciseDescription: string } => ({
  description: `Runs a shell command with ${offer.shell.description} ${placeOf(offer)}, in the current working directory. ${BASH_DESCRIPTION_REST} ${networkSentenceOf(offer)}`,
  conciseDescription: `${conciseHeadOf(offer)} ${conciseNetworkOf(offer)}`,
});

export const bashToolFor = (offer: BuiltinToolOffer): AnyTool => shellCommandToolFor<BashInput>({
  name: COMMAND_TOOL_NAME,
  offer,
  ...bashDescriptionOf(offer),
  folderOf: (_input, ctx) => ctx.session.cwd,
  foregroundOf: (input, ctx) => {
    const nonce = ctx.random.hex(CWD_NONCE_BYTES);
    return {
      script: `${trapScript(nonce)}\n${input.command}`,
      followFilter: (sink) => withoutCwdRecord(nonce, sink),
      afterRun: async (captured) => {
        const extracted = extractCwd(captured, nonce);
        const notes: string[] = [];
        if (extracted.cwd !== undefined) {
          if (await insideAny(extracted.cwd, await canonicalDirectories(ctx.roots, ctx.paths), ctx.paths)) {
            ctx.session.cwd = extracted.cwd;
          } else {
            notes.push(`Shell cwd was reset to ${await shownPath(ctx, ctx.session.cwd)}`);
          }
        } else {
          notes.push(`Shell cwd could not be determined and stays at ${await shownPath(ctx, ctx.session.cwd)}`);
        }
        return { output: extracted.output, notes };
      },
    };
  },
  locations: (input, ctx) => readPathsOfSource({ command: input.command }, commandSpecsFor(process.platform)).map((target) => ({ path: resolveToolPath(ctx.cwd, target) })),
});

export type UserCommandHost = {
  command: string;
  cwd: string;
  env: Readonly<Record<string, string>>;
  shellHost: ShellHost;
  signal: AbortSignal;
  refusal(command: string): Promise<string | undefined>;
  spawn(command: SandboxCommand, signal: AbortSignal): SandboxedProcess | Promise<SandboxedProcess>;
  onOutput(text: string): void;
  drainIdleMs: number;
};

export type UserCommandOutcome = { kind: 'refused'; reason: string } | { kind: 'ran'; exitCode: number | null; output: string };

export const runUserCommand = async (host: UserCommandHost): Promise<UserCommandOutcome> => {
  const reason = await host.refusal(host.command);
  if (reason !== undefined) return { kind: 'refused', reason };
  const child = await host.spawn({ argv: [await bashPathFor(host.shellHost, host.env), '-c', host.command], cwd: host.cwd, env: bashEnvOf(host.env) }, host.signal);
  const capture = createCapture(USER_SHELL_HEAD_BYTES, USER_SHELL_TAIL_BYTES);
  const stdout = new StringDecoder('utf8');
  const stderr = new StringDecoder('utf8');
  const pump = pumpOutput([child.stdout, child.stderr], (index, chunk) => {
    capture.push(chunk);
    const text = (index === 0 ? stdout : stderr).write(chunk);
    if (text !== '') host.onOutput(text);
  }, host.shellHost.child);
  let exit: SandboxExit;
  let drained: Drained;
  try {
    exit = await child.exited;
    drained = await pump.drainAfterExit(host.drainIdleMs, host.signal);
  } finally {
    await pump.close();
  }
  const failure = pump.failure();
  if (failure !== undefined) throw failure.error;
  const output = withLine(capture.text().replace(/\n+$/, ''), drained.complete ? undefined : drained.note);
  return { kind: 'ran', exitCode: exit.code, output: exit.signal === null ? output : `${output}${output === '' ? '' : '\n'}[terminated by ${exit.signal}]` };
};
