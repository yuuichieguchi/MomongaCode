import { describe, expect, it } from 'vitest';
import { ShellNotFoundError, resolveBashPath, resolveBashPathNow } from '../src/bash-path.ts';

const portsWith = (existing: string[], path = ''): Parameters<typeof resolveBashPath>[1] => ({ isExecutable: (file) => existing.includes(file), env: { Path: path } });

describe('resolveBashPath', () => {
  it('uses /bin/bash on darwin without probing', async () => {
    expect(await resolveBashPath('darwin', portsWith([]))).toBe('/bin/bash');
  });

  it('prefers /bin/bash and then /usr/bin/bash on linux', async () => {
    expect(await resolveBashPath('linux', portsWith(['/bin/bash', '/usr/bin/bash']))).toBe('/bin/bash');
    expect(await resolveBashPath('linux', portsWith(['/usr/bin/bash']))).toBe('/usr/bin/bash');
  });

  it('fails on linux without bash', async () => {
    await expect(resolveBashPath('linux', portsWith([]))).rejects.toThrow(ShellNotFoundError);
  });

  it('finds Git for Windows bash from git.exe in cmd or mingw64\\bin on PATH', async () => {
    const root = 'C:\\Program Files\\Git';
    expect(await resolveBashPath('win32', portsWith([`${root}\\cmd\\git.exe`, `${root}\\bin\\bash.exe`], `C:\\Windows;${root}\\cmd`))).toBe(`${root}\\bin\\bash.exe`);
    expect(await resolveBashPath('win32', portsWith([`${root}\\mingw64\\bin\\git.exe`, `${root}\\bin\\bash.exe`], `${root}\\mingw64\\bin`))).toBe(`${root}\\bin\\bash.exe`);
  });

  it('fails on windows when git.exe is absent or has no bash beside it', async () => {
    await expect(resolveBashPath('win32', portsWith([], 'C:\\Windows'))).rejects.toThrow('Git for Windows');
    await expect(resolveBashPath('win32', portsWith(['C:\\g\\cmd\\git.exe'], 'C:\\g\\cmd'))).rejects.toThrow('Git for Windows');
  });

  it('answers the same through the synchronous driver of the one rule', () => {
    const root = 'C:\\Program Files\\Git';
    const windows = { isExecutable: (file: string) => [`${root}\\cmd\\git.exe`, `${root}\\bin\\bash.exe`].includes(file), env: { Path: `C:\\Windows;${root}\\cmd` } };
    expect(resolveBashPathNow('win32', windows)).toBe(`${root}\\bin\\bash.exe`);
    expect(resolveBashPathNow('linux', { isExecutable: (file) => file === '/usr/bin/bash', env: {} })).toBe('/usr/bin/bash');
    expect(resolveBashPathNow('darwin', { isExecutable: () => false, env: {} })).toBe('/bin/bash');
    expect(() => resolveBashPathNow('linux', { isExecutable: () => false, env: {} })).toThrow(ShellNotFoundError);
  });
});

const errno = (code: string, file: string): Error => Object.assign(new Error(`${code}: ${file}`), { code });

const throwingAt = (failing: Readonly<Record<string, string>>, existing: readonly string[]) => (file: string): boolean => {
  const code = failing[file];
  if (code !== undefined) throw errno(code, file);
  return existing.includes(file);
};

const GIT = 'C:\\Git';
const FOUND = [`${GIT}\\cmd\\git.exe`, `${GIT}\\bin\\bash.exe`];

describe('(R8) on Windows a PATH candidate that cannot be checked counts as not found', () => {
  it.each(['EACCES', 'ENOTDIR'])('(R8) an entry whose git.exe check throws %s is skipped and Git Bash is found after it, through both drivers', async (code) => {
    const isExecutable = throwingAt({ 'C:\\locked\\git.exe': code }, FOUND);
    const env = { Path: `C:\\locked;${GIT}\\cmd` };
    expect(await resolveBashPath('win32', { isExecutable, env })).toBe(`${GIT}\\bin\\bash.exe`);
    expect(resolveBashPathNow('win32', { isExecutable, env })).toBe(`${GIT}\\bin\\bash.exe`);
  });

  it('(R8) a bin\\bash.exe check that throws counts as not found and the search continues', async () => {
    const isExecutable = throwingAt({ 'C:\\A\\bin\\bash.exe': 'EACCES', 'C:\\bin\\bash.exe': 'EACCES' }, ['C:\\A\\git.exe', ...FOUND]);
    const env = { Path: `C:\\A;${GIT}\\cmd` };
    expect(await resolveBashPath('win32', { isExecutable, env })).toBe(`${GIT}\\bin\\bash.exe`);
    expect(resolveBashPathNow('win32', { isExecutable, env })).toBe(`${GIT}\\bin\\bash.exe`);
  });

  it('(R8) every entry throwing gives ShellNotFoundError, through both drivers', async () => {
    const isExecutable = (file: string): boolean => {
      throw errno('EACCES', file);
    };
    const env = { Path: 'C:\\locked;C:\\other' };
    await expect(resolveBashPath('win32', { isExecutable, env })).rejects.toThrow(ShellNotFoundError);
    expect(() => resolveBashPathNow('win32', { isExecutable, env })).toThrow(ShellNotFoundError);
  });

  it('(R8) on linux a /bin/bash check that throws EACCES still rejects with that error, through both drivers', async () => {
    const failure = errno('EACCES', '/bin/bash');
    const isExecutable = (file: string): boolean => {
      if (file === '/bin/bash') throw failure;
      return file === '/usr/bin/bash';
    };
    await expect(resolveBashPath('linux', { isExecutable, env: {} })).rejects.toBe(failure);
    expect(() => resolveBashPathNow('linux', { isExecutable, env: {} })).toThrow(failure);
  });
});
