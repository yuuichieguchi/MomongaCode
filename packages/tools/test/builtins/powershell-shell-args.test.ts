import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nodeFileSystem } from '@momonga/foundation';
import type { FileSystem } from '@momonga/foundation';
import { createTempDir } from '@momonga/testkit';
import { bashEnvOf } from '../../src/builtins/bash.ts';
import { POWERSHELL_UTF8_PREFIX, powerShellArgvOf, powerShellEnvOf, powerShellProbeOn } from '../../src/builtins/powershell-shell.ts';

const PREFIX = 'try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}\n';
const PWSH = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
const DESKTOP = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

describe('powerShellProbeOn examines a candidate through the file-system port', () => {
  let root = '';

  beforeAll(() => {
    root = createTempDir();
    fs.writeFileSync(path.join(root, 'pwsh.exe'), 'x');
    fs.mkdirSync(path.join(root, 'folder'));
    fs.symlinkSync(path.join(root, 'pwsh.exe'), path.join(root, 'link.exe'));
    fs.symlinkSync(path.join(root, 'missing.exe'), path.join(root, 'dangling.exe'));
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('(⑱) a regular file is a file', async () => {
    expect(await powerShellProbeOn(nodeFileSystem)(path.join(root, 'pwsh.exe'))).toEqual({ kind: 'file' });
  });

  it('(⑱) a missing name is absent', async () => {
    expect(await powerShellProbeOn(nodeFileSystem)(path.join(root, 'nothing.exe'))).toBe('absent');
  });

  it('(⑱) a directory is absent', async () => {
    expect(await powerShellProbeOn(nodeFileSystem)(path.join(root, 'folder'))).toBe('absent');
  });

  it('(㊱i) a symbolic link to a file is a link whose target is the real path', async () => {
    expect(await powerShellProbeOn(nodeFileSystem)(path.join(root, 'link.exe'))).toStrictEqual({ kind: 'link', target: path.join(root, 'pwsh.exe') });
  });

  it('(㊱i) a dangling symbolic link is a link with no target member', async () => {
    const answer = await powerShellProbeOn(nodeFileSystem)(path.join(root, 'dangling.exe'));
    expect(answer).toStrictEqual({ kind: 'link' });
    expect(Object.keys(answer as object)).toEqual(['kind']);
  });

  it('(⑱) an lstat that rejects with EACCES gives absent', async () => {
    const asked: string[] = [];
    const files = {
      lstat: (file: string) => {
        asked.push(file);
        return Promise.reject(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));
      },
      realpath: (file: string) => Promise.resolve(file),
      stat: (file: string) => {
        asked.push(file);
        return Promise.reject(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));
      },
    } as unknown as Pick<FileSystem, 'lstat' | 'realpath' | 'stat'>;
    expect(await powerShellProbeOn(files)('C:\\Locked\\pwsh.exe')).toBe('absent');
    expect(asked).toEqual(['C:\\Locked\\pwsh.exe']);
  });
});

describe('powerShellArgvOf starts PowerShell without logo, profile or prompts, with UTF-8 output', () => {
  it('(⑱) V5 the prefix is the exact string, holds exactly one line break and ends with it', () => {
    expect(POWERSHELL_UTF8_PREFIX).toBe(PREFIX);
    expect(POWERSHELL_UTF8_PREFIX.split('\n')).toHaveLength(2);
    expect(POWERSHELL_UTF8_PREFIX.endsWith('\n')).toBe(true);
    expect(POWERSHELL_UTF8_PREFIX).not.toContain('\r');
  });

  it('(⑱) V1 the argv is the path, the four arguments and the prefixed command, for both editions', () => {
    expect(powerShellArgvOf(PWSH, 'Get-ChildItem')).toEqual([PWSH, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `${PREFIX}Get-ChildItem`]);
    expect(powerShellArgvOf(DESKTOP, 'Get-ChildItem')).toEqual([DESKTOP, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `${PREFIX}Get-ChildItem`]);
  });

  it('(⑱) V2 no element names an execution policy', () => {
    for (const element of powerShellArgvOf(PWSH, 'Get-Date')) expect(element.toLowerCase()).not.toMatch(/^-(e|ex|exe|exec|execution|executionpolicy|ep)\b/);
    expect(powerShellArgvOf(PWSH, 'Get-Date').join(' ').toLowerCase()).not.toContain('executionpolicy');
  });

  it('(⑱) V3 a command with quotes, line breaks and a trailing backslash is one element, unchanged after the prefix', () => {
    const command = 'Write-Output "a \'b\' c"\r\nGet-Item \'C:\\x\\\'\nSet-Location C:\\dir\\';
    const argv = powerShellArgvOf(PWSH, command);
    expect(argv).toHaveLength(6);
    expect(argv[5]).toBe(PREFIX + command);
  });

  it('(⑱) V6 the command - gives a last element that starts with the prefix', () => {
    const argv = powerShellArgvOf(PWSH, '-');
    expect(argv[5]).toBe(`${PREFIX}-`);
    expect(argv[5]?.startsWith(PREFIX)).toBe(true);
  });
});

describe('powerShellEnvOf adds the variables Bash adds', () => {
  const BASH_ADDS = { CDPATH: '', GIT_TERMINAL_PROMPT: '0', PAGER: 'cat', GIT_PAGER: 'cat' };

  it('(㊱h) V8 holds the four names with the values Bash gives them', () => {
    expect(powerShellEnvOf({ Path: 'C:\\Windows' })).toEqual({ Path: 'C:\\Windows', ...BASH_ADDS });
  });

  it('(㊱h) V8 replaces the four names in other letter cases by one entry each in Bash spelling, leaving the rest untouched', () => {
    const given = { Path: 'C:\\Windows', pager: 'less', Git_Pager: 'more', cdpath: 'C:\\', git_terminal_prompt: '1', LANG: 'C', pagerx: 'kept' };
    const result = powerShellEnvOf(given);
    expect(result).toEqual({ Path: 'C:\\Windows', LANG: 'C', pagerx: 'kept', ...BASH_ADDS });
    expect(Object.keys(result).filter((name) => name.toUpperCase() === 'PAGER')).toEqual(['PAGER']);
    expect(given).toEqual({ Path: 'C:\\Windows', pager: 'less', Git_Pager: 'more', cdpath: 'C:\\', git_terminal_prompt: '1', LANG: 'C', pagerx: 'kept' });
  });

  it('(㊱h) bashEnvOf and powerShellEnvOf give the same four values', () => {
    const bash = bashEnvOf({});
    const powerShell = powerShellEnvOf({});
    for (const name of Object.keys(BASH_ADDS)) expect(powerShell[name]).toBe(bash[name]);
    expect(bash).toEqual(BASH_ADDS);
    expect(powerShell).toEqual(BASH_ADDS);
  });
});
