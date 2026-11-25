import { describe, expect, it } from 'vitest';
import { PowerShellNotFoundError, powerShellArgvOf, powerShellEnvOf, powerShellShellOf } from '../../src/builtins/powershell-shell.ts';
import type { PowerShellPlace, PowerShellPorts, PowerShellProbe } from '../../src/builtins/powershell-shell.ts';

const CORE = 'C:\\Tools\\pwsh.exe';
const DESKTOP = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const NOT_FOUND = 'PowerShell was not found: neither pwsh.exe nor powershell.exe is on PATH or in its usual folder';
const FILE: PowerShellProbe = { kind: 'file' };

const portsOf = (table: Readonly<Record<string, PowerShellProbe>>, asked: string[]): PowerShellPorts => ({
  probe: (file) => {
    asked.push(file);
    return table[file] ?? 'absent';
  },
  env: { Path: 'C:\\Tools', SystemRoot: 'C:\\Windows' },
});

const PLACES: readonly PowerShellPlace[] = ['sandboxed', 'unsandboxed'];

describe('(⑱ B5) powerShellShellOf builds the place shell from one resolution', () => {
  for (const place of PLACES) {
    it(`(⑱) ${place}: core resolves to syntax powershell-core with the resolved path as description`, async () => {
      const shell = await powerShellShellOf(portsOf({ [CORE]: FILE }, []), place);
      expect(shell.syntax).toBe('powershell-core');
      expect(shell.description).toBe(CORE);
      expect(shell.builtins.size).toBe(0);
    });

    it(`(⑱) ${place}: desktop resolves to syntax powershell-desktop`, async () => {
      const shell = await powerShellShellOf(portsOf({ [DESKTOP]: FILE }, []), place);
      expect(shell.syntax).toBe('powershell-desktop');
      expect(shell.description).toBe(DESKTOP);
    });
  }

  it('(⑱) resolves once: a second argvOf asks the probe nothing more', async () => {
    const asked: string[] = [];
    const shell = await powerShellShellOf(portsOf({ [DESKTOP]: FILE }, asked), 'sandboxed');
    const count = asked.length;
    expect(count).toBeGreaterThan(0);
    await shell.argvOf('Get-Date', {});
    await shell.argvOf('Get-Location', {});
    expect(asked.length).toBe(count);
  });

  it('(⑱) argvOf is powerShellArgvOf of the resolved path, with the UTF-8 prefix', async () => {
    const shell = await powerShellShellOf(portsOf({ [CORE]: FILE }, []), 'unsandboxed');
    const argv = await shell.argvOf('Write-Output "é"', {});
    expect(argv).toEqual(powerShellArgvOf(CORE, 'Write-Output "é"'));
    expect(argv).toEqual([CORE, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', 'try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}\nWrite-Output "é"']);
  });

  it('(⑱) envOf is powerShellEnvOf', async () => {
    const shell = await powerShellShellOf(portsOf({ [CORE]: FILE }, []), 'unsandboxed');
    const env = { Path: 'C:\\Tools', TERM: 'xterm', HOME: 'C:\\Users\\u' };
    expect(shell.envOf(env)).toEqual(powerShellEnvOf(env));
  });

  for (const place of PLACES) {
    it(`(⑱) ${place}: nothing found throws PowerShellNotFoundError with its approved text`, async () => {
      const failure = await powerShellShellOf(portsOf({}, []), place).then(() => undefined, (error: unknown) => error);
      expect(failure).toBeInstanceOf(PowerShellNotFoundError);
      expect((failure as Error).message).toBe(NOT_FOUND);
    });
  }
});
