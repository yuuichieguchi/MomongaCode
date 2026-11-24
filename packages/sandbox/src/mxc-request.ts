import { WindowsCommandLineError, windowsCommandLineOf } from '@momonga/foundation';
import type { MxcPlan } from './mxc-plan.ts';
import { SandboxPolicyError } from './policy-error.ts';

type Direction = 'deny' | 'allow';

export type MxcRequest = {
  readonly version: '1.0.0';
  readonly containment: 'processcontainer';
  readonly containerId: string;
  readonly process: { readonly commandLine: string; readonly cwd: string; readonly env: readonly string[]; readonly inheritDefaultEnv: false };
  readonly filesystem: { readonly readwritePaths: readonly string[]; readonly readonlyPaths: readonly string[]; readonly deniedPaths: readonly string[] };
  readonly network: { readonly egress: { readonly default: Direction }; readonly ingress: { readonly default: Direction; readonly hostLoopback: Direction } };
  readonly ui: { readonly disable: false; readonly clipboard: 'none'; readonly injection: false };
  readonly processContainer: { readonly capabilities: readonly ['registryRead']; readonly ui: { readonly isolation: 'desktop' } };
  readonly telemetry: { readonly enabled: false };
};

export type MxcCommand = { argv: readonly string[]; cwd: string; env: Readonly<Record<string, string>> };

const REQUIRED_VARIABLES = ['SYSTEMROOT', 'LOCALAPPDATA'] as const;

const refused = (message: string, cause?: unknown): SandboxPolicyError =>
  new SandboxPolicyError('mxc_request_invalid', message, cause === undefined ? {} : { cause });

const commandLineOf = (argv: readonly string[]): string => {
  try {
    return windowsCommandLineOf(argv);
  } catch (error) {
    if (error instanceof WindowsCommandLineError) throw refused(error.message, error);
    throw error;
  }
};

const environmentOf = (env: Readonly<Record<string, string>>): string[] => {
  const names = Object.keys(env);
  for (const required of REQUIRED_VARIABLES) {
    if (!names.some((name) => name.toUpperCase() === required)) throw refused(`the environment has no ${required}, which the Windows sandbox (MXC) needs, so the command was not started`);
  }
  const seen = new Map<string, string>();
  for (const name of names) {
    const earlier = seen.get(name.toUpperCase());
    if (earlier !== undefined) throw refused(`the environment names both ${earlier} and ${name}, which Windows treats as one variable, so the command was not started`);
    seen.set(name.toUpperCase(), name);
  }
  for (const [name, value] of Object.entries(env)) {
    if (name === '' || name.includes('=') || name.includes('\0')) throw refused(`the environment variable name "${name}" is empty or holds = or a NUL character, so the command was not started`);
    if (value.includes('\0')) throw refused(`the environment variable ${name} holds a NUL character, so the command was not started`);
  }
  return [...names].sort().map((name) => `${name}=${env[name] as string}`);
};

export const mxcRequestOf = (plan: MxcPlan, command: MxcCommand, containerId: string): MxcRequest => {
  if (containerId === '') throw refused('the Windows sandbox (MXC) request has no container id, so the command was not started');
  if (command.cwd === '' || command.cwd.includes('\0')) throw refused(`the working folder "${command.cwd}" is empty or holds a NUL character, so the command was not started`);
  const direction = plan.network;
  return {
    version: '1.0.0',
    containment: 'processcontainer',
    containerId,
    process: { commandLine: commandLineOf(command.argv), cwd: command.cwd, env: environmentOf(command.env), inheritDefaultEnv: false },
    filesystem: { readwritePaths: [...plan.readwritePaths], readonlyPaths: [...plan.readonlyPaths], deniedPaths: [...plan.deniedPaths] },
    network: { egress: { default: direction }, ingress: { default: direction, hostLoopback: direction } },
    ui: { disable: false, clipboard: 'none', injection: false },
    processContainer: { capabilities: ['registryRead'], ui: { isolation: 'desktop' } },
    telemetry: { enabled: false },
  };
};
