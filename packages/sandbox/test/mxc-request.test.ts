import { describe, expect, it } from 'vitest';
import { SandboxPolicyError } from '@momonga/sandbox';
import { WindowsCommandLineError } from '@momonga/foundation';
import { mxcRequestOf } from '../src/mxc-request.ts';
import type { MxcPlan } from '../src/mxc-plan.ts';

const PLAN: MxcPlan = {
  readwritePaths: ['C:\\ws'],
  readonlyPaths: ['C:\\', 'C:\\ws\\.git\\config'],
  deniedPaths: ['C:\\ws\\.git\\commondir'],
  pins: ['C:\\ws\\.git\\objects'],
  network: 'deny',
};

const ENV = { SYSTEMROOT: 'C:\\Windows', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' };

const COMMAND = { argv: ['C:\\Program Files\\Git\\bin\\bash.exe', '-c', 'echo hi'], cwd: 'C:\\ws', env: ENV };

const refusalOf = (run: () => unknown): unknown => {
  try {
    run();
    return undefined;
  } catch (failure) {
    return failure;
  }
};

describe('mxcRequestOf', () => {
  it('builds the exact request for a small plan', () => {
    expect(mxcRequestOf(PLAN, { ...COMMAND, env: { ...ENV, A: '2', 'A.B': '1' } }, 'momonga-1')).toStrictEqual({
      version: '1.0.0',
      containment: 'processcontainer',
      containerId: 'momonga-1',
      process: {
        commandLine: '"C:\\Program Files\\Git\\bin\\bash.exe" -c "echo hi"',
        cwd: 'C:\\ws',
        env: ['A=2', 'A.B=1', 'LOCALAPPDATA=C:\\Users\\me\\AppData\\Local', 'SYSTEMROOT=C:\\Windows'],
        inheritDefaultEnv: false,
      },
      filesystem: { readwritePaths: ['C:\\ws'], readonlyPaths: ['C:\\', 'C:\\ws\\.git\\config'], deniedPaths: ['C:\\ws\\.git\\commondir'] },
      network: { egress: { default: 'deny' }, ingress: { default: 'deny', hostLoopback: 'deny' } },
      ui: { disable: false, clipboard: 'none', injection: false },
      processContainer: { capabilities: ['registryRead'], ui: { isolation: 'desktop' } },
      telemetry: { enabled: false },
    });
  });

  it('asks for registry reads and desktop UI isolation in the ProcessContainer settings, as PowerShell under MXC needs', () => {
    expect(mxcRequestOf(PLAN, COMMAND, 'c').processContainer).toStrictEqual({ capabilities: ['registryRead'], ui: { isolation: 'desktop' } });
    expect(mxcRequestOf({ ...PLAN, network: 'allow' }, COMMAND, 'c').processContainer).toStrictEqual({ capabilities: ['registryRead'], ui: { isolation: 'desktop' } });
  });

  it('allows all three network directions for an allowing plan', () => {
    expect(mxcRequestOf({ ...PLAN, network: 'allow' }, COMMAND, 'c').network).toStrictEqual({ egress: { default: 'allow' }, ingress: { default: 'allow', hostLoopback: 'allow' } });
  });

  it('emits empty lists as empty arrays', () => {
    const request = mxcRequestOf({ readwritePaths: [], readonlyPaths: [], deniedPaths: [], pins: [], network: 'deny' }, COMMAND, 'c');
    expect(request.filesystem).toStrictEqual({ readwritePaths: [], readonlyPaths: [], deniedPaths: [] });
  });

  it('accepts the required variables in any letter case', () => {
    const request = mxcRequestOf(PLAN, { ...COMMAND, env: { SystemRoot: 'C:\\Windows', LocalAppData: 'L' } }, 'c');
    expect(request.process.env).toStrictEqual(['LocalAppData=L', 'SystemRoot=C:\\Windows']);
  });

  it.each([
    ['SYSTEMROOT', { LOCALAPPDATA: 'L' }],
    ['LOCALAPPDATA', { SYSTEMROOT: 'S' }],
  ])('refuses an environment without %s', (name, env) => {
    const error = refusalOf(() => mxcRequestOf(PLAN, { ...COMMAND, env }, 'c'));
    expect(error).toBeInstanceOf(SandboxPolicyError);
    expect((error as Error).message).toContain(name);
  });

  it.each([
    ['an empty key', '', 'v', ''],
    ['a key with =', 'A=B', 'v', 'A=B'],
    ['a key with NUL', 'A\0B', 'v', 'A\0B'],
    ['a value with NUL', 'BAD', 'x\0y', 'BAD'],
  ])('refuses %s', (_name, key, value, named) => {
    const error = refusalOf(() => mxcRequestOf(PLAN, { ...COMMAND, env: { ...ENV, [key]: value } }, 'c'));
    expect(error).toBeInstanceOf(SandboxPolicyError);
    if (named !== '') expect((error as Error).message).toContain(named);
  });

  it('refuses an empty container id', () => {
    expect(refusalOf(() => mxcRequestOf(PLAN, COMMAND, ''))).toBeInstanceOf(SandboxPolicyError);
  });

  it('refuses two variable names that differ only in letter case and names both', () => {
    const error = refusalOf(() => mxcRequestOf(PLAN, { ...COMMAND, env: { ...ENV, Path: 'a', PATH: 'b' } }, 'c'));
    expect(error).toMatchObject({ name: 'SandboxPolicyError', code: 'mxc_request_invalid' });
    expect((error as Error).message).toContain('Path');
    expect((error as Error).message).toContain('PATH');
  });

  it.each([
    ['an empty working directory', ''],
    ['a working directory with NUL', 'C:\\w\0s'],
  ])('refuses %s', (_name, cwd) => {
    expect(refusalOf(() => mxcRequestOf(PLAN, { ...COMMAND, cwd }, 'c'))).toMatchObject({ name: 'SandboxPolicyError', code: 'mxc_request_invalid' });
  });

  it('reports a command line that cannot be built as a policy refusal with the original cause', () => {
    const error = refusalOf(() => mxcRequestOf(PLAN, { ...COMMAND, argv: ['p', 'a\0b'] }, 'c'));
    expect(error).toMatchObject({ name: 'SandboxPolicyError', code: 'mxc_request_invalid' });
    expect((error as Error).cause).toBeInstanceOf(WindowsCommandLineError);
    expect((error as Error).message).toBe(((error as Error).cause as Error).message);
  });
});
