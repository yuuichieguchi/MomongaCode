import { describe, expect, it } from 'vitest';
import type { SandboxExit } from '@momonga/sandbox';
import { createFakeRandom } from '@momonga/testkit';
import { MxcFailureError, mxcArgumentsOf, mxcContainerIdOf, mxcEnvironmentOf, mxcFailureOf } from '../src/mxc.ts';
import { mxcRequestOf } from '../src/mxc-request.ts';
import type { MxcPlan } from '../src/mxc-plan.ts';
import { WINDOWS_NEEDS, envelope } from './mxc-stand-ins.ts';

const MXC_EXIT_MINUS_ONE = 4294967295;

const exitWith = (code: number | null, extra: Partial<SandboxExit> = {}): SandboxExit => ({ code, signal: null, stop: 'confirmed', ...extra });

const PLAN: MxcPlan = { readwritePaths: ['C:\\ws', 'C:\\t'], readonlyPaths: ['C:\\'], deniedPaths: [], pins: [], network: 'deny' };

describe('the arguments given to wxc-exec', () => {
  it('(㊱j) are exactly --config and the path of the configuration file, nothing else', () => {
    expect(mxcArgumentsOf('C:\\Users\\me\\AppData\\Local\\momonga\\tmp\\spawn\\mxc-ab\\request.json')).toStrictEqual(['--config', 'C:\\Users\\me\\AppData\\Local\\momonga\\tmp\\spawn\\mxc-ab\\request.json']);
  });

  it('(㊱j) carry no debug, log-file, dry-run or command separator', () => {
    const args = mxcArgumentsOf('/t/mxc-1/request.json');
    for (const flag of ['--debug', '--log-file', '--dry-run', '--experimental', '--config-base64', '--']) expect(args).not.toContain(flag);
    expect(args).toHaveLength(2);
  });
});

describe('the environment inside the sandbox', () => {
  it('(㊱g) drops every TEMP and TMP of any letter case and sets TEMP and TMP to the temporary folder', () => {
    expect(mxcEnvironmentOf({ ...WINDOWS_NEEDS, Temp: 'C:\\a', tmp: 'C:\\b', TMP: 'C:\\c', tEmP: 'C:\\d', PATH: 'C:\\bin' }, 'C:\\session')).toStrictEqual({
      ...WINDOWS_NEEDS,
      PATH: 'C:\\bin',
      TEMP: 'C:\\session',
      TMP: 'C:\\session',
    });
  });

  it('(㊱g) adds TEMP and TMP when the command had neither, and changes nothing else', () => {
    expect(mxcEnvironmentOf({ ...WINDOWS_NEEDS, TEMPLATE: 'x', MYTMP: 'y' }, 'C:\\s')).toStrictEqual({ ...WINDOWS_NEEDS, TEMPLATE: 'x', MYTMP: 'y', TEMP: 'C:\\s', TMP: 'C:\\s' });
  });

  it('(㊱g) gives an environment the request accepts although the command had TEMP in two letter cases', () => {
    const env = mxcEnvironmentOf({ ...WINDOWS_NEEDS, Temp: 'C:\\a', TEMP: 'C:\\b', tmp: 'C:\\c' }, 'C:\\t');
    const request = mxcRequestOf(PLAN, { argv: ['C:\\pwsh.exe'], cwd: 'C:\\ws', env }, 'momonga-1');
    expect(request.process.env).toStrictEqual(['LOCALAPPDATA=C:\\Users\\me\\AppData\\Local', 'SYSTEMROOT=C:\\Windows', 'TEMP=C:\\t', 'TMP=C:\\t']);
  });

  it('(㊱g) does not change the environment it was given', () => {
    const given = { ...WINDOWS_NEEDS, Temp: 'C:\\a' };
    mxcEnvironmentOf(given, 'C:\\t');
    expect(given).toStrictEqual({ ...WINDOWS_NEEDS, Temp: 'C:\\a' });
  });
});

describe('the container id', () => {
  it('is momonga- and hex from the random port, different for two runs, with no NUL', () => {
    const random = createFakeRandom(11);
    const first = mxcContainerIdOf(random);
    const second = mxcContainerIdOf(random);
    for (const id of [first, second]) {
      expect(id).toMatch(/^momonga-[0-9a-f]+$/);
      expect(id.length).toBeGreaterThan('momonga-'.length);
      expect(id).not.toContain('\0');
    }
    expect(first).not.toBe(second);
  });

  it('takes its hex from the random port it is given', () => {
    const handed: string[] = [];
    const inner = createFakeRandom(5);
    const id = mxcContainerIdOf({
      ...inner,
      hex: (bytes) => {
        const value = inner.hex(bytes);
        handed.push(value);
        return value;
      },
    });
    expect(handed).toHaveLength(1);
    expect(id).toBe(`momonga-${handed[0]}`);
  });
});

describe('telling a failure of MXC from a failure of the command', () => {
  it('reads a policy_validation envelope as the last line after exit 1 as a failure of MXC', () => {
    expect(mxcFailureOf(exitWith(1), `${envelope('policy_validation', 'readwritePaths[0] does not exist')}\n`)).toStrictEqual({ kind: 'policy_validation', message: 'readwritePaths[0] does not exist' });
  });

  it('reads a backend_unavailable envelope after a blank line and other stderr, exit 4294967295, as a failure of MXC', () => {
    const tail = `some log line\n\n${envelope('backend_unavailable', 'Windows ProcessContainer is unavailable: PSEC is not enabled')}\n`;
    expect(mxcFailureOf(exitWith(MXC_EXIT_MINUS_ONE), tail)).toStrictEqual({ kind: 'backend_unavailable', message: 'Windows ProcessContainer is unavailable: PSEC is not enabled' });
  });

  it.each([['malformed_request'], ['policy_validation'], ['unsupported_containment'], ['backend_unavailable']])('reads %s with exit 1 and with exit 4294967295 as a failure of MXC', (code) => {
    for (const exit of [1, MXC_EXIT_MINUS_ONE]) expect(mxcFailureOf(exitWith(exit), `${envelope(code, 'm')}\n`)).toStrictEqual({ kind: code, message: 'm' });
  });

  it('accepts an envelope with members beyond code and message, and a last line ending in CRLF', () => {
    const line = JSON.stringify({ error: { code: 'malformed_request', message: 'bad', details: 'x', operation: 'parse', nativeCode: 5, remediation: 'fix' } });
    expect(mxcFailureOf(exitWith(1), `${line}\r\n`)).toStrictEqual({ kind: 'malformed_request', message: 'bad' });
  });

  it('ignores empty lines after the envelope', () => {
    expect(mxcFailureOf(exitWith(1), `${envelope('policy_validation', 'p')}\n\n\n`)).toStrictEqual({ kind: 'policy_validation', message: 'p' });
  });

  it('reads an envelope followed by blank CRLF lines, after other CRLF lines, as a failure of MXC', () => {
    expect(mxcFailureOf(exitWith(MXC_EXIT_MINUS_ONE), `log\r\n${envelope('unsupported_containment', 'u')}\r\n\r\n  \r\n`)).toStrictEqual({ kind: 'unsupported_containment', message: 'u' });
  });

  it('reads an envelope without a line end as a failure of MXC', () => {
    expect(mxcFailureOf(exitWith(1), envelope('malformed_request', 'no newline'))).toStrictEqual({ kind: 'malformed_request', message: 'no newline' });
  });

  it.each<[string, SandboxExit, string]>([
    ['exit 3 with an envelope last', exitWith(3), `${envelope('policy_validation', 'm')}\n`],
    ['exit 0 with an envelope last', exitWith(0), `${envelope('policy_validation', 'm')}\n`],
    ['exit 1 without an envelope', exitWith(1), 'Get-Item: Cannot find path\n'],
    ['exit 1 with empty stderr', exitWith(1), ''],
    ['exit 1 with the envelope not last', exitWith(1), `${envelope('policy_validation', 'm')}\nlater output\n`],
    ['backend_error, which MXC can report after the command ran', exitWith(MXC_EXIT_MINUS_ONE), `${envelope('backend_error', 'wait failed: 6')}\n`],
    ['backend_error with exit 1', exitWith(1), `${envelope('backend_error', 'wait failed: 6')}\n`],
    ['an unknown error code', exitWith(1), `${envelope('lifecycle_failed', 'm')}\n`],
    ['a warning last', exitWith(1), `${envelope('policy_validation', 'm')}\n{"warning":{"message":"telemetry: ETW provider registration failed"}}\n`],
    ['a message that is not a string', exitWith(1), `${JSON.stringify({ error: { code: 'policy_validation', message: 5 } })}\n`],
    ['an error that is not an object', exitWith(1), '{"error":"policy_validation"}\n'],
    ['a last line that is not JSON', exitWith(1), '{"error":{"code":"policy_validation"\n'],
    ['a last line that is a JSON array', exitWith(1), '[{"error":{"code":"policy_validation","message":"m"}}]\n'],
    ['a process ended by the abort', exitWith(1, { killedBy: 'abort' }), `${envelope('policy_validation', 'm')}\n`],
    ['a process ended after the grace', exitWith(1, { killedBy: 'grace-kill' }), `${envelope('policy_validation', 'm')}\n`],
    ['a process ended by a signal', exitWith(null, { signal: 'SIGKILL' }), `${envelope('policy_validation', 'm')}\n`],
  ])('does not read %s as a failure of MXC', (_name, exit, tail) => {
    expect(mxcFailureOf(exit, tail)).toBeUndefined();
  });

  it('does not read an envelope nested deeper than the parser allows as a failure of MXC', () => {
    const deep = `{"error":{"code":"policy_validation","message":"m","details":${'['.repeat(300)}${']'.repeat(300)}}}`;
    expect(mxcFailureOf(exitWith(1), `${deep}\n`)).toBeUndefined();
  });
});

describe('the text of a failure of MXC', () => {
  it('is the approved sentence with the kind and the message of MXC, and exposes both', () => {
    const error = new MxcFailureError({ kind: 'policy_validation', message: 'readwritePaths[0] does not exist' });
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('the Windows sandbox (MXC) failed with policy_validation: readwritePaths[0] does not exist, so the command was not started');
    expect(error.kind).toBe('policy_validation');
    expect(error.mxcMessage).toBe('readwritePaths[0] does not exist');
    expect(error.name).toBe('MxcFailureError');
  });

  it.each([['malformed_request'], ['policy_validation'], ['unsupported_containment'], ['backend_unavailable']])('is the approved sentence for what mxcFailureOf reads from a %s envelope', (code) => {
    const failure = mxcFailureOf(exitWith(1), `${envelope(code, 'the reason')}\n`);
    expect(failure).toStrictEqual({ kind: code, message: 'the reason' });
    const error = new MxcFailureError(failure as { kind: string; message: string });
    expect(error.message).toBe(`the Windows sandbox (MXC) failed with ${code}: the reason, so the command was not started`);
    expect(error.kind).toBe(code);
    expect(error.mxcMessage).toBe('the reason');
  });
});
