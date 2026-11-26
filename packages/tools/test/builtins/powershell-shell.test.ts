import { describe, expect, it } from 'vitest';
import { ToolExecutionError } from '../../src/types.ts';
import { isStorePowerShellPath, resolvePowerShell } from '../../src/builtins/powershell-shell.ts';
import type { PowerShellPlace, PowerShellPorts, PowerShellProbe, ResolvedPowerShell } from '../../src/builtins/powershell-shell.ts';
import type { PowerShellEdition } from '../../src/powershell/edition.ts';

const PROGRAM_FILES = 'C:\\Program Files';
const SYSTEM_ROOT = 'C:\\Windows';
const USUAL_PWSH = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
const SYSTEM_POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const STORE_FOLDER = 'C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps';
const STORE_LAUNCHER = 'C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe';
const STORE_PACKAGE_FOLDER = 'C:\\Program Files\\WindowsApps\\Microsoft.PowerShell_7.6.4.0_x64__8wekyb3d8bbwe';
const STORE_PACKAGE_PWSH = 'C:\\Program Files\\WindowsApps\\Microsoft.PowerShell_7.6.4.0_x64__8wekyb3d8bbwe\\pwsh.exe';
const NOT_FOUND = 'PowerShell was not found: neither pwsh.exe nor powershell.exe is on PATH or in its usual folder';

type Table = Readonly<Record<string, PowerShellProbe>>;

const portsOf = (table: Table, env: PowerShellPorts['env'], asked: string[]): PowerShellPorts => ({
  probe: (file) => {
    asked.push(file);
    return table[file] ?? 'absent';
  },
  env,
});

const FILE: PowerShellProbe = { kind: 'file' };
const TARGETLESS_LINK: PowerShellProbe = { kind: 'link' };
const linkTo = (target: string): PowerShellProbe => ({ kind: 'link', target });

const resolve = (table: Table, env: PowerShellPorts['env'], place: PowerShellPlace = 'unsandboxed', asked: string[] = []): Promise<ResolvedPowerShell> => resolvePowerShell(portsOf(table, env, asked), place);

const EDITIONS: readonly PowerShellEdition[] = ['core', 'desktop'];

describe('resolvePowerShell searches pwsh first, then powershell.exe, by Windows rules', () => {
  it('(⑱) R1 finds pwsh.exe in the second PATH folder as core', async () => {
    expect(await resolve({ 'C:\\B\\pwsh.exe': FILE }, { Path: 'C:\\A;C:\\B' })).toEqual({ path: 'C:\\B\\pwsh.exe', edition: 'core' });
  });

  it('(⑱) R2 takes the first of two PATH folders holding pwsh.exe', async () => {
    expect(await resolve({ 'C:\\A\\pwsh.exe': FILE, 'C:\\B\\pwsh.exe': FILE }, { Path: 'C:\\A;C:\\B' })).toEqual({ path: 'C:\\A\\pwsh.exe', edition: 'core' });
  });

  it('(⑱) R3 falls back to the usual pwsh folder under ProgramFiles', async () => {
    expect(await resolve({ [USUAL_PWSH]: FILE }, { Path: 'C:\\A', ProgramFiles: PROGRAM_FILES })).toEqual({ path: USUAL_PWSH, edition: 'core' });
  });

  it('(⑱) R4 prefers pwsh.exe on PATH over the usual folder', async () => {
    expect(await resolve({ 'C:\\A\\pwsh.exe': FILE, [USUAL_PWSH]: FILE }, { Path: 'C:\\A', ProgramFiles: PROGRAM_FILES })).toEqual({ path: 'C:\\A\\pwsh.exe', edition: 'core' });
  });

  it('(㊱d) R5 without pwsh takes powershell.exe on PATH as desktop, before System32', async () => {
    expect(await resolve({ 'C:\\B\\powershell.exe': FILE, [SYSTEM_POWERSHELL]: FILE }, { Path: 'C:\\A;C:\\B', ProgramFiles: PROGRAM_FILES, SystemRoot: SYSTEM_ROOT })).toEqual({ path: 'C:\\B\\powershell.exe', edition: 'desktop' });
  });

  it('(㊱d) R6 takes the System32 powershell.exe as desktop when it is the only one', async () => {
    expect(await resolve({ [SYSTEM_POWERSHELL]: FILE }, { Path: 'C:\\A', ProgramFiles: PROGRAM_FILES, SystemRoot: SYSTEM_ROOT })).toEqual({ path: SYSTEM_POWERSHELL, edition: 'desktop' });
  });

  it('(⑱) R7 rejects with a ToolExecutionError carrying exactly the approved text when nothing is found', async () => {
    const error = await resolve({}, { Path: 'C:\\A', ProgramFiles: PROGRAM_FILES, SystemRoot: SYSTEM_ROOT }).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(ToolExecutionError);
    expect((error as Error).message).toBe(NOT_FOUND);
  });

  it('(⑱) R7 rejects with the same text in the sandboxed place with an empty environment', async () => {
    const error = await resolve({}, {}, 'sandboxed').catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(ToolExecutionError);
    expect((error as Error).message).toBe(NOT_FOUND);
  });

  it('(⑱) R8 reads PATH, Path and path alike and never probes empty entries', async () => {
    for (const key of ['PATH', 'Path', 'path']) {
      const asked: string[] = [];
      expect(await resolve({ 'C:\\B\\pwsh.exe': FILE }, { [key]: ';C:\\A;;C:\\B;' }, 'unsandboxed', asked)).toEqual({ path: 'C:\\B\\pwsh.exe', edition: 'core' });
      expect(asked).toEqual(['C:\\A\\pwsh.exe', 'C:\\B\\pwsh.exe']);
    }
  });

  it('(⑱) R1 uses the PATH-named key Node keeps on Windows, the first in sorted order, so PATH wins over Path', async () => {
    expect(await resolve({ 'C:\\A\\pwsh.exe': FILE, 'C:\\B\\pwsh.exe': FILE }, { Path: 'C:\\B', PATH: 'C:\\A' })).toEqual({ path: 'C:\\A\\pwsh.exe', edition: 'core' });
  });

  it('(⑱) R9 never probes a relative PATH entry or a rooted entry without a drive', async () => {
    const asked: string[] = [];
    const table = { 'tools\\pwsh.exe': FILE, '\\tools\\pwsh.exe': FILE, 'C:\\B\\pwsh.exe': FILE };
    expect(await resolve(table, { Path: 'tools;\\tools;C:\\B' }, 'unsandboxed', asked)).toEqual({ path: 'C:\\B\\pwsh.exe', edition: 'core' });
    expect(asked).toEqual(['C:\\B\\pwsh.exe']);
  });

  it('(⑱) probes a UNC PATH entry', async () => {
    const asked: string[] = [];
    expect(await resolve({ '\\\\server\\share\\ps\\pwsh.exe': FILE }, { Path: '\\\\server\\share\\ps' }, 'unsandboxed', asked)).toEqual({ path: '\\\\server\\share\\ps\\pwsh.exe', edition: 'core' });
    expect(asked).toEqual(['\\\\server\\share\\ps\\pwsh.exe']);
  });

  it('(⑱) R10 skips the usual folder and System32 when ProgramFiles and SystemRoot are absent', async () => {
    const asked: string[] = [];
    await expect(resolve({ [USUAL_PWSH]: FILE, [SYSTEM_POWERSHELL]: FILE }, { Path: 'C:\\A' }, 'unsandboxed', asked)).rejects.toThrow(NOT_FOUND);
    expect(asked).toEqual(['C:\\A\\pwsh.exe', 'C:\\A\\powershell.exe']);
  });

  it('(⑱) R10 reads SYSTEMROOT and programfiles without regard to letter case', async () => {
    const asked: string[] = [];
    await expect(resolve({}, { programfiles: PROGRAM_FILES, SYSTEMROOT: SYSTEM_ROOT }, 'unsandboxed', asked)).rejects.toThrow(NOT_FOUND);
    expect(asked).toEqual([USUAL_PWSH, SYSTEM_POWERSHELL]);
    expect(await resolve({ [SYSTEM_POWERSHELL]: FILE }, { SYSTEMROOT: SYSTEM_ROOT })).toEqual({ path: SYSTEM_POWERSHELL, edition: 'desktop' });
  });

  it('(⑱) never probes under a relative ProgramFiles or SystemRoot value', async () => {
    const asked: string[] = [];
    const table = { 'Program Files\\PowerShell\\7\\pwsh.exe': FILE, 'Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe': FILE };
    await expect(resolve(table, { ProgramFiles: 'Program Files', SystemRoot: 'Windows' }, 'unsandboxed', asked)).rejects.toThrow(NOT_FOUND);
    expect(asked).toEqual([]);
  });

  it('(⑱) R11 asks in the order PATH pwsh, usual folder, PATH powershell, System32', async () => {
    const asked: string[] = [];
    await expect(resolve({}, { Path: 'C:\\A;C:\\B', ProgramFiles: PROGRAM_FILES, SystemRoot: SYSTEM_ROOT }, 'unsandboxed', asked)).rejects.toThrow(NOT_FOUND);
    expect(asked).toEqual(['C:\\A\\pwsh.exe', 'C:\\B\\pwsh.exe', USUAL_PWSH, 'C:\\A\\powershell.exe', 'C:\\B\\powershell.exe', SYSTEM_POWERSHELL]);
  });

  it('(⑱) R11 stops asking at the first accepted candidate', async () => {
    const asked: string[] = [];
    await resolve({ 'C:\\A\\powershell.exe': FILE, [SYSTEM_POWERSHELL]: FILE }, { Path: 'C:\\A;C:\\B', ProgramFiles: PROGRAM_FILES, SystemRoot: SYSTEM_ROOT }, 'unsandboxed', asked);
    expect(asked).toEqual(['C:\\A\\pwsh.exe', 'C:\\B\\pwsh.exe', USUAL_PWSH, 'C:\\A\\powershell.exe']);
  });

  it('(㊱d) names the edition by the file name only', async () => {
    const found = [await resolve({ 'C:\\A\\pwsh.exe': FILE }, { Path: 'C:\\A' }), await resolve({ 'C:\\A\\powershell.exe': FILE }, { Path: 'C:\\A' })];
    expect(found.map((answer) => answer.edition)).toEqual(EDITIONS);
  });

  it('(⑱) accepts an asynchronous probe answer', async () => {
    const ports: PowerShellPorts = { probe: async (file) => (file === 'C:\\A\\pwsh.exe' ? FILE : 'absent'), env: { Path: 'C:\\A' } };
    expect(await resolvePowerShell(ports, 'sandboxed')).toEqual({ path: 'C:\\A\\pwsh.exe', edition: 'core' });
  });
});

describe('resolvePowerShell avoids a Store pwsh only inside the sandbox', () => {
  const env = { Path: `${STORE_FOLDER};C:\\B`, ProgramFiles: PROGRAM_FILES, SystemRoot: SYSTEM_ROOT };

  it('(㊱i) R12 takes the Store launcher, a link without target first on PATH, when unsandboxed', async () => {
    expect(await resolve({ [STORE_LAUNCHER]: TARGETLESS_LINK, [USUAL_PWSH]: FILE }, env)).toEqual({ path: STORE_LAUNCHER, edition: 'core' });
  });

  it('(㊱i) R13 sandboxed, probes the Store launcher, then takes the usual-folder pwsh', async () => {
    const asked: string[] = [];
    expect(await resolve({ [STORE_LAUNCHER]: TARGETLESS_LINK, [USUAL_PWSH]: FILE }, env, 'sandboxed', asked)).toEqual({ path: USUAL_PWSH, edition: 'core' });
    expect(asked).toEqual([STORE_LAUNCHER, 'C:\\B\\pwsh.exe', USUAL_PWSH]);
  });

  it('(㊱i) (㊱d) R14 sandboxed with no other pwsh takes the System32 powershell.exe as desktop', async () => {
    const asked: string[] = [];
    expect(await resolve({ [STORE_LAUNCHER]: TARGETLESS_LINK, [SYSTEM_POWERSHELL]: FILE }, env, 'sandboxed', asked)).toEqual({ path: SYSTEM_POWERSHELL, edition: 'desktop' });
    expect(asked).toEqual([STORE_LAUNCHER, 'C:\\B\\pwsh.exe', USUAL_PWSH, `${STORE_FOLDER}\\powershell.exe`, 'C:\\B\\powershell.exe', SYSTEM_POWERSHELL]);
  });

  it('(㊱i) a link without target outside WindowsApps is refused when sandboxed and used when unsandboxed', async () => {
    const table = { 'C:\\Tools\\pwsh.exe': TARGETLESS_LINK, [USUAL_PWSH]: FILE };
    const linkEnv = { Path: 'C:\\Tools', ProgramFiles: PROGRAM_FILES };
    expect(await resolve(table, linkEnv, 'sandboxed')).toEqual({ path: USUAL_PWSH, edition: 'core' });
    expect(await resolve(table, linkEnv, 'unsandboxed')).toEqual({ path: 'C:\\Tools\\pwsh.exe', edition: 'core' });
  });

  it('(㊱i) R15 a Store package pwsh file on PATH is skipped when sandboxed and used when unsandboxed', async () => {
    const table = { [STORE_PACKAGE_PWSH]: FILE, [USUAL_PWSH]: FILE };
    const storeEnv = { Path: STORE_PACKAGE_FOLDER, ProgramFiles: PROGRAM_FILES };
    expect(await resolve(table, storeEnv, 'sandboxed')).toEqual({ path: USUAL_PWSH, edition: 'core' });
    expect(await resolve(table, storeEnv, 'unsandboxed')).toEqual({ path: STORE_PACKAGE_PWSH, edition: 'core' });
  });

  it('(㊱i) R16 a windowsapps folder in another letter case is skipped when sandboxed; NotWindowsApps is accepted', async () => {
    const lower = 'C:\\Users\\u\\AppData\\Local\\Microsoft\\windowsapps';
    const asked: string[] = [];
    const table = { [`${lower}\\pwsh.exe`]: FILE, 'C:\\portable\\NotWindowsApps\\pwsh.exe': FILE };
    expect(await resolve(table, { Path: `${lower};C:\\portable\\NotWindowsApps` }, 'sandboxed', asked)).toEqual({ path: 'C:\\portable\\NotWindowsApps\\pwsh.exe', edition: 'core' });
    expect(asked).toEqual([`${lower}\\pwsh.exe`, 'C:\\portable\\NotWindowsApps\\pwsh.exe']);
  });

  it('(㊱i) R17 a link whose target is outside WindowsApps is accepted when sandboxed', async () => {
    expect(await resolve({ 'C:\\Tools\\pwsh.exe': linkTo('D:\\PowerShell\\7\\pwsh.exe') }, { Path: 'C:\\Tools' }, 'sandboxed')).toEqual({ path: 'C:\\Tools\\pwsh.exe', edition: 'core' });
  });

  it('(㊱i) a link outside WindowsApps whose target is a Store path is skipped when sandboxed and used when unsandboxed', async () => {
    const table = { 'C:\\Tools\\pwsh.exe': linkTo(STORE_PACKAGE_PWSH), [USUAL_PWSH]: FILE };
    const linkEnv = { Path: 'C:\\Tools', ProgramFiles: PROGRAM_FILES };
    expect(await resolve(table, linkEnv, 'sandboxed')).toEqual({ path: USUAL_PWSH, edition: 'core' });
    expect(await resolve(table, linkEnv, 'unsandboxed')).toEqual({ path: 'C:\\Tools\\pwsh.exe', edition: 'core' });
  });

  it('(㊱i) a Store-folder link with a target outside WindowsApps is still skipped when sandboxed', async () => {
    const table = { [STORE_LAUNCHER]: linkTo('D:\\PowerShell\\7\\pwsh.exe'), [USUAL_PWSH]: FILE };
    expect(await resolve(table, { Path: STORE_FOLDER, ProgramFiles: PROGRAM_FILES }, 'sandboxed')).toEqual({ path: USUAL_PWSH, edition: 'core' });
  });
});

describe('isStorePowerShellPath is a lexical test of the path', () => {
  it.each([
    [STORE_LAUNCHER, true],
    ['C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps\\powershell.exe', true],
    [STORE_PACKAGE_PWSH, true],
    ['C:\\Users\\u\\AppData\\Local\\Microsoft\\WINDOWSAPPS\\PWSH.EXE', true],
    ['C:\\Program Files\\windowsapps\\microsoft.powershellpreview_7.6.0.0_x64__8wekyb3d8bbwe\\pwsh.exe', true],
    ['C:/Users/u/AppData/Local/Microsoft/WindowsApps/pwsh.exe', true],
    ['C:\\portable\\NotWindowsApps\\pwsh.exe', false],
    [USUAL_PWSH, false],
    ['C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe', false],
    ['C:\\Program Files\\WindowsApps\\Contoso.Tool_1.0.0.0_x64__abc\\pwsh.exe', false],
    ['C:\\WindowsApps.old\\pwsh.exe', false],
  ])('(㊱i) %s gives %s', (file, expected) => {
    expect(isStorePowerShellPath(file)).toBe(expected);
  });
});
