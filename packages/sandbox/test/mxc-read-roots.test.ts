import { describe, expect, it } from 'vitest';
import type { MxcFilesystemPort } from '../src/mxc-plan.ts';
import { mxcReadRootsOf } from '../src/mxc-read-roots.ts';

const ROOTS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((letter) => `${letter}:\\`);

type Answer = 'directory' | 'file' | undefined | 'unreachable' | Error;

const unused = (): never => {
  throw new Error('the read roots ask kindOf only');
};

type AskingPort = { port: MxcFilesystemPort; asked: string[]; askedWhen(predicate: (asked: readonly string[]) => boolean): Promise<void> };

const askingPort = (kindOf: MxcFilesystemPort['kindOf']): AskingPort => {
  const asked: string[] = [];
  const waiting: Array<{ predicate: (asked: readonly string[]) => boolean; resolve(): void }> = [];
  return {
    asked,
    askedWhen: (predicate) =>
      predicate(asked)
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            waiting.push({ predicate, resolve });
          }),
    port: {
      kindOf: (target) => {
        asked.push(target);
        for (const waiter of [...waiting]) {
          if (!waiter.predicate(asked)) continue;
          waiting.splice(waiting.indexOf(waiter), 1);
          waiter.resolve();
        }
        return kindOf(target);
      },
      children: unused,
      realpath: unused,
      isSymbolicLink: unused,
    },
  };
};

const portAnswering = (answers: () => Readonly<Record<string, Answer>>): { port: MxcFilesystemPort; asked: string[] } =>
  askingPort(async (target) => {
    const answer = answers()[target];
    if (answer instanceof Error) throw answer;
    return answer;
  });

const failureOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

describe('the read roots of the Windows sandbox are the existing drive roots (㊱f 拒否した場所以外は読める)', () => {
  it('keeps only the letters answered directory, in drive order, and leaves out a file, a missing letter and an unreachable one', async () => {
    const { port } = portAnswering(() => ({ 'C:\\': 'directory', 'D:\\': 'file', 'F:\\': 'unreachable', 'Z:\\': 'directory' }));
    expect(await mxcReadRootsOf(port)(new AbortController().signal)).toStrictEqual(['C:\\', 'Z:\\']);
  });

  it('asks every letter A:\\ to Z:\\ once per launch', async () => {
    const { port, asked } = portAnswering(() => ({ 'C:\\': 'directory' }));
    await mxcReadRootsOf(port)(new AbortController().signal);
    expect([...asked].sort()).toStrictEqual(ROOTS);
  });

  it('asks again at the next launch, so a drive plugged in later is readable', async () => {
    let plugged = false;
    const { port, asked } = portAnswering(() => (plugged ? { 'C:\\': 'directory', 'E:\\': 'directory' } : { 'C:\\': 'directory' }));
    const readRoots = mxcReadRootsOf(port);
    expect(await readRoots(new AbortController().signal)).toStrictEqual(['C:\\']);
    plugged = true;
    expect(await readRoots(new AbortController().signal)).toStrictEqual(['C:\\', 'E:\\']);
    expect(asked).toHaveLength(2 * ROOTS.length);
  });

  it('a letter whose check fails is left out, and the other roots stay', async () => {
    const { port } = portAnswering(() => ({ 'C:\\': 'directory', 'M:\\': new Error('EIO: i/o error, stat \'M:\\\''), 'N:\\': 'directory' }));
    expect(await mxcReadRootsOf(port)(new AbortController().signal)).toStrictEqual(['C:\\', 'N:\\']);
  });

  it('checks the letters in parallel: all 26 are asked before any answers', async () => {
    const answers: (() => void)[] = [];
    const { port, askedWhen } = askingPort((target) => new Promise((resolve) => answers.push(() => resolve(target === 'C:\\' ? 'directory' : undefined))));
    const reading = mxcReadRootsOf(port)(new AbortController().signal);
    await askedWhen((asked) => asked.length === ROOTS.length);
    for (const answer of answers) answer();
    expect(await reading).toStrictEqual(['C:\\']);
  });

  it('waits for an unanswered letter only as long as the given signal: its abort rejects with the abort reason', async () => {
    const { port, askedWhen } = askingPort((target) => (target === 'Q:\\' ? new Promise(() => undefined) : undefined));
    const launch = new AbortController();
    const reading = failureOf(Promise.resolve(mxcReadRootsOf(port)(launch.signal)));
    await askedWhen((asked) => asked.includes('Q:\\'));
    const stopped = new Error('the launch was cancelled');
    launch.abort(stopped);
    expect(await reading).toBe(stopped);
  });
});
