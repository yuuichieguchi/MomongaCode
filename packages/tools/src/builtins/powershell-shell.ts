import path from 'node:path';
import { childEnvironmentOn } from '@momonga/foundation';
import type { Awaitable, CommandSyntax, FileSystem } from '@momonga/foundation';
import type { CommandShell } from '@momonga/sandbox';
import { ToolExecutionError } from '../types.ts';
import type { PowerShellEdition } from '../powershell/edition.ts';
import { SHELL_ADDED_ENV } from './shell.ts';

export type PowerShellProbe = 'absent' | { readonly kind: 'file' } | { readonly kind: 'link'; readonly target?: string };

export type PowerShellPorts = { probe(file: string): Awaitable<PowerShellProbe>; env: Readonly<Record<string, string | undefined>> };

export type PowerShellPlace = 'sandboxed' | 'unsandboxed';

export type ResolvedPowerShell = { readonly path: string; readonly edition: PowerShellEdition };

export class PowerShellNotFoundError extends ToolExecutionError {
  constructor() {
    super('PowerShell was not found: neither pwsh.exe nor powershell.exe is on PATH or in its usual folder', { workspaceUnchanged: true });
    this.name = 'PowerShellNotFoundError';
  }
}

const CORE_FILE = 'pwsh.exe';
const DESKTOP_FILE = 'powershell.exe';
const STORE_FOLDER = 'windowsapps';
const STORE_PACKAGE_PREFIX = 'microsoft.powershell';

const envValue = (env: PowerShellPorts['env'], name: string): string | undefined =>
  Object.entries(childEnvironmentOn('win32', env)).find(([key]) => key.toUpperCase() === name.toUpperCase())?.[1];

const isDrivedAbsolute = (folder: string): boolean => {
  if (!path.win32.isAbsolute(folder)) return false;
  const root = path.win32.parse(folder).root;
  return root !== '\\' && root !== '/';
};

const pathEntries = (env: PowerShellPorts['env']): string[] => {
  const raw = envValue(env, 'PATH');
  return raw === undefined ? [] : raw.split(';').filter((entry) => entry !== '' && isDrivedAbsolute(entry));
};

const usualFile = (env: PowerShellPorts['env'], name: string, rest: readonly string[]): string[] => {
  const folder = envValue(env, name);
  return folder === undefined || !isDrivedAbsolute(folder) ? [] : [path.win32.join(folder, ...rest)];
};

const candidatesOf = (env: PowerShellPorts['env']): string[] => {
  const entries = pathEntries(env);
  return [
    ...entries.map((entry) => path.win32.join(entry, CORE_FILE)),
    ...usualFile(env, 'ProgramFiles', ['PowerShell', '7', CORE_FILE]),
    ...entries.map((entry) => path.win32.join(entry, DESKTOP_FILE)),
    ...usualFile(env, 'SystemRoot', ['System32', 'WindowsPowerShell', 'v1.0', DESKTOP_FILE]),
  ];
};

export const isStorePowerShellPath = (file: string): boolean => {
  const components = file.split(/[\\/]/).map((component) => component.toLowerCase());
  return components.some((component, index) => {
    const next = components[index + 1];
    return component === STORE_FOLDER && next !== undefined && (next === CORE_FILE || next === DESKTOP_FILE || next.startsWith(STORE_PACKAGE_PREFIX));
  });
};

const accepted = (candidate: string, answer: PowerShellProbe, place: PowerShellPlace): boolean => {
  if (answer === 'absent') return false;
  if (place === 'unsandboxed') return true;
  if (isStorePowerShellPath(candidate)) return false;
  if (answer.kind === 'file') return true;
  return answer.target !== undefined && !isStorePowerShellPath(answer.target);
};

const editionOf = (candidate: string): PowerShellEdition => (path.win32.basename(candidate).toLowerCase() === CORE_FILE ? 'core' : 'desktop');

const probedOrAbsent = async (probe: PowerShellPorts['probe'], candidate: string): Promise<PowerShellProbe> => {
  try {
    return await probe(candidate);
  } catch {
    return 'absent';
  }
};

export const resolvePowerShell = async (ports: PowerShellPorts, place: PowerShellPlace): Promise<ResolvedPowerShell> => {
  for (const candidate of candidatesOf(ports.env)) {
    if (accepted(candidate, await probedOrAbsent(ports.probe, candidate), place)) return { path: candidate, edition: editionOf(candidate) };
  }
  throw new PowerShellNotFoundError();
};

export const powerShellProbeOn =
  (files: Pick<FileSystem, 'lstat' | 'realpath' | 'stat'>): PowerShellPorts['probe'] =>
  async (file) => {
    let stats: Awaited<ReturnType<FileSystem['lstat']>>;
    try {
      stats = await files.lstat(file);
    } catch {
      return 'absent';
    }
    if (stats.isSymbolicLink()) {
      let target: string;
      try {
        target = await files.realpath(file);
      } catch {
        return { kind: 'link' };
      }
      return (await files.stat(file)).isFile() ? { kind: 'link', target } : 'absent';
    }
    return stats.isFile() ? { kind: 'file' } : 'absent';
  };

export const POWERSHELL_UTF8_PREFIX = 'try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}\n';

export const powerShellArgvOf = (file: string, command: string): string[] => [file, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', POWERSHELL_UTF8_PREFIX + command];

const ADDED_NAMES: ReadonlySet<string> = new Set(Object.keys(SHELL_ADDED_ENV).map((name) => name.toUpperCase()));

export const powerShellEnvOf = (env: Readonly<Record<string, string>>): Record<string, string> => ({
  ...Object.fromEntries(Object.entries(env).filter(([name]) => !ADDED_NAMES.has(name.toUpperCase()))),
  ...SHELL_ADDED_ENV,
});

const SYNTAX_OF: Readonly<Record<PowerShellEdition, CommandSyntax>> = { core: 'powershell-core', desktop: 'powershell-desktop' };

export const powerShellShellOf = async (ports: PowerShellPorts, place: PowerShellPlace): Promise<CommandShell> => {
  const resolved = await resolvePowerShell(ports, place);
  return {
    description: resolved.path,
    argvOf: (script) => powerShellArgvOf(resolved.path, script),
    envOf: powerShellEnvOf,
    builtins: new Set<string>(),
    syntax: SYNTAX_OF[resolved.edition],
  };
};
