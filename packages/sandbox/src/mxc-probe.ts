import { JsonDepthError, nodeBoundedCommandRunner, parseOutsideJson } from '@momonga/foundation';
import type { BoundedCommandRunner, CommandResult } from '@momonga/foundation';

export const MXC_PROBE_OUTPUT_MAX_CHARS = 2000;

export const MXC_PROBE_TIMEOUT_MS = 5000;

export type MxcProbe = { usable: true } | { usable: false; reason: string };

export type MxcProbeOptions = { signal: AbortSignal; run?: BoundedCommandRunner };

const NO_ANSWER = `the Windows sandbox did not answer within ${MXC_PROBE_TIMEOUT_MS / 1000} seconds`;

const NO_FEATURE = 'this Windows version does not have the sandbox feature';

const quoted = (text: string): string => text.slice(0, MXC_PROBE_OUTPUT_MAX_CHARS);

const reported = (text: string): MxcProbe => ({ usable: false, reason: `the Windows sandbox reported: ${quoted(text)}` });

const outputOf = ({ stdout, stderr }: CommandResult): string => {
  const out = stdout.trim();
  return out === '' ? stderr.trim() : out;
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);

const answerOf = (stdout: string): unknown => {
  try {
    return parseOutsideJson(stdout);
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof JsonDepthError) return undefined;
    throw error;
  }
};

export const mxcProbeResultOf = (result: CommandResult): MxcProbe => {
  const notUnderstood = (): MxcProbe => reported(outputOf(result));
  if (result.exitCode !== 0) return notUnderstood();
  const answer = answerOf(result.stdout);
  if (!isRecord(answer) || !isRecord(answer['probes'])) return notUnderstood();
  const present = answer['probes']['baseContainerApiPresent'];
  if (typeof present !== 'boolean') return notUnderstood();
  if (!present) return { usable: false, reason: NO_FEATURE };
  const error = answer['error'];
  if (error === undefined || error === null) return { usable: true };
  if (typeof error === 'string') return reported(error);
  return notUnderstood();
};

export const mxcNotRunReason = (error: unknown): string => `the Windows sandbox program could not be run: ${quoted(error instanceof Error ? error.message : String(error))}`;

export const probeMxc = async (executable: string, { signal, run = nodeBoundedCommandRunner }: MxcProbeOptions): Promise<MxcProbe> => {
  let result: Awaited<ReturnType<BoundedCommandRunner>>;
  try {
    result = await run(executable, ['--probe'], { env: undefined, signal, timeoutMs: MXC_PROBE_TIMEOUT_MS });
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    return { usable: false, reason: mxcNotRunReason(error) };
  }
  if ('timedOut' in result) return { usable: false, reason: NO_ANSWER };
  return mxcProbeResultOf(result);
};
