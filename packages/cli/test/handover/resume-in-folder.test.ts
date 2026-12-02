import { describe, expect, it } from 'vitest';
import { resumeRelaunchTarget } from '../../src/handover/start.ts';
import type { Invocation } from '../../src/handover/start.ts';
import { rootProgram } from '../root-program-harness.ts';

const SESSION_ID = '0123456789abcdef';
const ENV = { PATH: '/usr/bin:/bin' };
const SCRIPT = { kind: 'script', execPath: '/node', script: '/main.js' } as const;
const ROOT_OPTIONS = rootProgram().program.options;

const invoked = (args: readonly string[], self: Invocation['self'] = SCRIPT, execArgv: readonly string[] = []): Invocation => ({ self, execArgv, args, env: ENV });

const argsOf = (...args: string[]): readonly string[] => resumeRelaunchTarget(invoked(args), SESSION_ID, ROOT_OPTIONS).args;

describe('the relaunch that resumes a session of another folder from a running TUI (11, C4)', () => {
  it('starts the same script again with --resume and the full id', () => {
    expect(resumeRelaunchTarget(invoked([], SCRIPT, ['--no-warnings']), SESSION_ID, ROOT_OPTIONS)).toEqual({ file: '/node', args: ['--no-warnings', '/main.js', '--resume', SESSION_ID], env: ENV });
  });

  it('starts the same single binary again with --resume and the full id', () => {
    expect(resumeRelaunchTarget(invoked([], { kind: 'single-binary', execPath: '/opt/momonga' }), SESSION_ID, ROOT_OPTIONS)).toEqual({ file: '/opt/momonga', args: ['--resume', SESSION_ID], env: ENV });
  });

  it('keeps an option with its value and leaves out the prompt', () => {
    expect(argsOf('--model', 'devstral-small-2', 'fix the login bug')).toEqual(['/main.js', '--model', 'devstral-small-2', '--resume', SESSION_ID]);
  });

  it('never takes the value of an option for the prompt', () => {
    expect(argsOf('fix it', '--model', 'fix', '--output-format', 'json')).toEqual(['/main.js', '--model', 'fix', '--output-format', 'json', '--resume', SESSION_ID]);
  });

  it('leaves out an earlier --resume with its id', () => {
    expect(argsOf('--resume', 'aaaaaaaa', '--permission-mode', 'plan')).toEqual(['/main.js', '--permission-mode', 'plan', '--resume', SESSION_ID]);
  });

  it('leaves out an earlier --resume=<id>', () => {
    expect(argsOf('--resume=aaaaaaaa', '--effort', 'high')).toEqual(['/main.js', '--effort', 'high', '--resume', SESSION_ID]);
  });

  it('leaves out an earlier --resume without an id', () => {
    expect(argsOf('--resume', '--screen-reader')).toEqual(['/main.js', '--screen-reader', '--resume', SESSION_ID]);
  });

  it('leaves out --continue', () => {
    expect(argsOf('--continue', '--effort', 'high')).toEqual(['/main.js', '--effort', 'high', '--resume', SESSION_ID]);
  });

  it('leaves out -- and the prompt after it, so --resume is never placed after a --', () => {
    expect(argsOf('--model', 'devstral-small-2', '--', 'status', 'of', 'the', 'build')).toEqual(['/main.js', '--model', 'devstral-small-2', '--resume', SESSION_ID]);
  });

  it('moves into no folder itself: the started program resolves the id and moves as at any start', () => {
    expect(resumeRelaunchTarget(invoked([]), SESSION_ID, ROOT_OPTIONS)).not.toHaveProperty('cwd');
  });
});

describe('the relaunch hands the screen of the session the running TUI leaves to the started program (warnings once, design 3.5)', () => {
  it('names the session the screen leaves to the started program, and only when one is given', () => {
    const leaving = 'fedcba9876543210';
    const plain = resumeRelaunchTarget(invoked(['--model', 'devstral-small-2']), SESSION_ID, ROOT_OPTIONS);
    const carried = resumeRelaunchTarget(invoked(['--model', 'devstral-small-2']), SESSION_ID, ROOT_OPTIONS, { carry: leaving });

    const named = [...carried.args, ...Object.values(carried.env)].filter((value) => typeof value === 'string' && value.includes(leaving));
    expect(named).toHaveLength(1);
    expect(carried.file).toBe(plain.file);
    expect(carried.args.slice(0, plain.args.length - 2)).toEqual(plain.args.slice(0, plain.args.length - 2));
    expect(carried.args).toContain(SESSION_ID);
    expect([...plain.args, ...Object.values(plain.env)].some((value) => typeof value === 'string' && value.includes(leaving))).toBe(false);
  });
});
