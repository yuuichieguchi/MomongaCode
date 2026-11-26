import type { Stats } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PowerShellNotFoundError, powerShellProbeOn, resolvePowerShell } from '../../src/builtins/powershell-shell.ts';
import type { PowerShellPorts } from '../../src/builtins/powershell-shell.ts';

const everyCandidateIsAFile: PowerShellPorts['probe'] = () => ({ kind: 'file' });

describe('(R1) PowerShell is looked for on the PATH a Windows child receives', () => {
  it('(R1) of Path and PATH, the PATH value is read', async () => {
    expect(await resolvePowerShell({ probe: everyCandidateIsAFile, env: { Path: 'C:\\host', PATH: 'C:\\settings' } }, 'unsandboxed')).toStrictEqual({ path: 'C:\\settings\\pwsh.exe', edition: 'core' });
  });

  it('(R1) of Path and path, the Path value is read', async () => {
    expect(await resolvePowerShell({ probe: everyCandidateIsAFile, env: { path: 'C:\\lower', Path: 'C:\\mixed' } }, 'unsandboxed')).toStrictEqual({ path: 'C:\\mixed\\pwsh.exe', edition: 'core' });
  });

  it('(R1) an undefined PATH wins its group over Path, so no PATH is read and PowerShell is not found', async () => {
    expect(await resolvePowerShell({ probe: everyCandidateIsAFile, env: { Path: 'C:\\host' } }, 'unsandboxed')).toStrictEqual({ path: 'C:\\host\\pwsh.exe', edition: 'core' });
    await expect(resolvePowerShell({ probe: everyCandidateIsAFile, env: { PATH: undefined, Path: 'C:\\host' } }, 'unsandboxed')).rejects.toBeInstanceOf(PowerShellNotFoundError);
  });
});

type Node = 'file' | 'directory' | { link: string };

const statsOf = (kind: 'file' | 'directory' | 'link'): Stats => ({ isFile: () => kind === 'file', isDirectory: () => kind === 'directory', isSymbolicLink: () => kind === 'link' }) as Stats;

const filesWith = (layout: Readonly<Record<string, Node>>) => {
  const resolved = (file: string): string => {
    const node = layout[file];
    return node !== undefined && typeof node === 'object' ? resolved(node.link) : file;
  };
  const missing = (file: string): Error => Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' });
  const kindAt = (file: string): 'file' | 'directory' => {
    const node = layout[resolved(file)];
    if (node === undefined || typeof node === 'object') throw missing(file);
    return node;
  };
  return {
    lstat: async (file: string): Promise<Stats> => {
      const node = layout[file];
      if (node === undefined) throw missing(file);
      return statsOf(typeof node === 'object' ? 'link' : node);
    },
    stat: async (file: string): Promise<Stats> => statsOf(kindAt(file)),
    realpath: async (file: string): Promise<string> => (kindAt(file), resolved(file)),
  };
};

describe('(R9b) a pwsh.exe link is taken only when it leads to a file', () => {
  it('(R9b) a pwsh.exe link to a directory is passed over and the next candidate follows', async () => {
    const files = filesWith({ 'C:\\A\\pwsh.exe': { link: 'C:\\Folder' }, 'C:\\Folder': 'directory', 'C:\\B\\pwsh.exe': 'file' });
    const probe = powerShellProbeOn(files as Parameters<typeof powerShellProbeOn>[0]);
    expect(await resolvePowerShell({ probe, env: { PATH: 'C:\\A;C:\\B' } }, 'sandboxed')).toStrictEqual({ path: 'C:\\B\\pwsh.exe', edition: 'core' });
  });

  it('(R9b) a pwsh.exe link to a directory and nothing else is PowerShell not found', async () => {
    const files = filesWith({ 'C:\\A\\pwsh.exe': { link: 'C:\\Folder' }, 'C:\\Folder': 'directory' });
    const probe = powerShellProbeOn(files as Parameters<typeof powerShellProbeOn>[0]);
    await expect(resolvePowerShell({ probe, env: { PATH: 'C:\\A' } }, 'sandboxed')).rejects.toBeInstanceOf(PowerShellNotFoundError);
  });

  it('(R9b) a pwsh.exe link to a file is still taken', async () => {
    const files = filesWith({ 'C:\\A\\pwsh.exe': { link: 'C:\\Real\\pwsh.exe' }, 'C:\\Real\\pwsh.exe': 'file' });
    const probe = powerShellProbeOn(files as Parameters<typeof powerShellProbeOn>[0]);
    expect(await resolvePowerShell({ probe, env: { PATH: 'C:\\A' } }, 'sandboxed')).toStrictEqual({ path: 'C:\\A\\pwsh.exe', edition: 'core' });
  });
});

describe('(R8) a PowerShell candidate that cannot be checked counts as not found', () => {
  const failingAt = (code: string) => (file: string) => Object.assign(new Error(`${code}: ${file}`), { code });

  it.each(['EACCES', 'ENOTDIR'])('(R8) a PATH directory whose probe throws %s comes first, and pwsh.exe after it is found', async (code) => {
    const probe: PowerShellPorts['probe'] = (file) => {
      if (file === 'C:\\locked\\pwsh.exe') throw failingAt(code)(file);
      return file === 'C:\\B\\pwsh.exe' ? { kind: 'file' } : 'absent';
    };
    expect(await resolvePowerShell({ probe, env: { PATH: 'C:\\locked;C:\\B' } }, 'unsandboxed')).toStrictEqual({ path: 'C:\\B\\pwsh.exe', edition: 'core' });
  });

  it.each(['EACCES', 'ENOTDIR'])('(R8) through the file-system probe, a PATH directory whose lstat throws %s is passed over', async (code) => {
    const files = filesWith({ 'C:\\B\\pwsh.exe': 'file' });
    const probe = powerShellProbeOn({
      ...files,
      lstat: async (file: string) => (file === 'C:\\locked\\pwsh.exe' ? Promise.reject(failingAt(code)(file)) : files.lstat(file)),
    } as Parameters<typeof powerShellProbeOn>[0]);
    expect(await resolvePowerShell({ probe, env: { PATH: 'C:\\locked;C:\\B' } }, 'unsandboxed')).toStrictEqual({ path: 'C:\\B\\pwsh.exe', edition: 'core' });
  });
});
