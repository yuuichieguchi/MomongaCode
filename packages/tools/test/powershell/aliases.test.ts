import { describe, expect, it } from 'vitest';
import { POWERSHELL_ALIASES } from '../../src/powershell/aliases.ts';
import type { PowerShellEdition } from '../../src/powershell/edition.ts';

const ONLY_IN_DESKTOP = [
  'algm', 'asnp', 'cfs', 'curl', 'dlu', 'elu', 'epsn', 'glg', 'glgm', 'glu', 'gsnp', 'gwmi',
  'ipsn', 'ise', 'iwmi', 'lp', 'nlg', 'nlu', 'npssc', 'nwsn', 'rlg', 'rlgm', 'rlu', 'rnlg',
  'rnlu', 'rsnp', 'rujb', 'rwmi', 'sc', 'slg', 'slu', 'sujb', 'swmi', 'trcm', 'wget',
];

const EDITIONS: readonly PowerShellEdition[] = ['desktop', 'core'];

const namesOf = (edition: PowerShellEdition): string[] => Object.keys(POWERSHELL_ALIASES[edition]).sort();

describe('the built-in PowerShell alias tables', () => {
  it('(㊱d) PowerShell 7 on Windows has 152 aliases and Windows PowerShell 5.1 has 186', () => {
    expect(namesOf('core')).toHaveLength(152);
    expect(namesOf('desktop')).toHaveLength(186);
  });

  it('(㊱d) exactly 35 aliases exist only in Windows PowerShell 5.1', () => {
    const core = new Set(namesOf('core'));
    expect(ONLY_IN_DESKTOP).toHaveLength(35);
    expect(namesOf('desktop').filter((name) => !core.has(name))).toEqual(ONLY_IN_DESKTOP);
  });

  it('(㊱d) exactly gerr exists only in PowerShell 7', () => {
    const desktop = new Set(namesOf('desktop'));
    expect(namesOf('core').filter((name) => !desktop.has(name))).toEqual(['gerr']);
  });

  it('(㊱d) no alias runs a different command in the two editions', () => {
    const differing = namesOf('core').filter((name) => name in POWERSHELL_ALIASES.desktop && POWERSHELL_ALIASES.desktop[name] !== POWERSHELL_ALIASES.core[name]);
    expect(differing).toEqual([]);
  });

  it.each(EDITIONS)('(㊱d) every key and value of %s is lower-case and holds no .exe', (edition) => {
    const offenders = Object.entries(POWERSHELL_ALIASES[edition]).filter(([name, target]) => name !== name.toLowerCase() || target !== target.toLowerCase() || name.includes('.exe') || target.includes('.exe') || target === '');
    expect(offenders).toEqual([]);
  });

  it.each(EDITIONS)('(㊱d) %s maps rm, gci, %% and ? to their cmdlets', (edition) => {
    const table = POWERSHELL_ALIASES[edition];
    expect([table['rm'], table['gci'], table['%'], table['?'], table['gerr'] === undefined ? undefined : 'present']).toEqual([
      'remove-item',
      'get-childitem',
      'foreach-object',
      'where-object',
      edition === 'core' ? 'present' : undefined,
    ]);
  });

  it('(㊱d) curl and sc are aliases in Windows PowerShell 5.1 and absent in PowerShell 7', () => {
    expect(POWERSHELL_ALIASES.desktop['curl']).toBe('invoke-webrequest');
    expect(POWERSHELL_ALIASES.desktop['sc']).toBe('set-content');
    expect(Object.hasOwn(POWERSHELL_ALIASES.core, 'curl')).toBe(false);
    expect(Object.hasOwn(POWERSHELL_ALIASES.core, 'sc')).toBe(false);
  });

  it('(㊱d) ise of Windows PowerShell 5.1 targets powershell_ise with the .exe dropped', () => {
    expect(POWERSHELL_ALIASES.desktop['ise']).toBe('powershell_ise');
  });

  it('(㊱d) gerr of PowerShell 7 targets get-error and a module alias such as gcb is present', () => {
    expect(POWERSHELL_ALIASES.core['gerr']).toBe('get-error');
    expect(POWERSHELL_ALIASES.core['gcb']).toBe('get-clipboard');
  });
});
