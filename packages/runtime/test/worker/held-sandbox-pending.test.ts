import { describe, expect, it } from 'vitest';
import type { CommandShell, Sandbox, SandboxExit } from '@momonga/sandbox';
import type { SandboxBindings } from '../../src/ports.ts';
import { holdSandbox } from '../../src/worker/held-sandbox.ts';

type Deferred<T> = { promise: Promise<T>; resolve(value: T): void; reject(error: unknown): void };

const deferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
};

const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
};

type SpawnedChild = Awaited<ReturnType<Sandbox['spawn']>>;

const SHELL: CommandShell = { description: 'fake', argvOf: (script: string) => ['sh', '-c', script], envOf: (env: NodeJS.ProcessEnv) => ({ ...env }), builtins: new Set<string>(), syntax: 'posix' } as unknown as CommandShell;

const bindingsWith = (sandbox: Sandbox, shellOf: () => CommandShell | Promise<CommandShell>) => {
  const counts = { released: 0, shellAsked: 0 };
  const bindings: SandboxBindings = {
    acquire: async () => ({
      value: {
        sandbox,
        ruleEnforcement: 'seatbelt-profile',
        shellOf: () => {
          counts.shellAsked += 1;
          return shellOf();
        },
      },
      release: () => {
        counts.released += 1;
      },
    }),
  };
  return { bindings, counts };
};

const pendingSandbox = () => {
  const spawned = deferred<SpawnedChild>();
  const sandbox: Sandbox = { kind: 'seatbelt', spawn: () => spawned.promise };
  return { sandbox, spawned };
};

describe('(R7) the hold counts a spawn from its start', () => {
  it('(R7) done() while a spawn is pending does not release until the spawn settled and its child exited', async () => {
    const { sandbox, spawned } = pendingSandbox();
    const { bindings, counts } = bindingsWith(sandbox, () => SHELL);
    const held = await holdSandbox(bindings, { PATH: '/usr/bin' }, new AbortController().signal);
    const spawning = held.sandbox.spawn({ argv: ['true'], cwd: '/', env: {} } as never, {} as never, new AbortController().signal);
    held.done();
    await settled();
    expect(counts.released).toBe(0);
    const exited = deferred<SandboxExit>();
    spawned.resolve({ exited: exited.promise } as unknown as SpawnedChild);
    await spawning;
    await settled();
    expect(counts.released).toBe(0);
    exited.resolve({ code: 0, signal: null, stop: 'confirmed' } as SandboxExit);
    await settled();
    expect(counts.released).toBe(1);
  });

  it('(R7) a spawn that rejects after done() lets go of its hold, and the lease is released once', async () => {
    const { sandbox, spawned } = pendingSandbox();
    const { bindings, counts } = bindingsWith(sandbox, () => SHELL);
    const held = await holdSandbox(bindings, { PATH: '/usr/bin' }, new AbortController().signal);
    const failure = new Error('spawn failed');
    const spawning = held.sandbox.spawn({ argv: ['true'], cwd: '/', env: {} } as never, {} as never, new AbortController().signal);
    held.done();
    await settled();
    expect(counts.released).toBe(0);
    spawned.reject(failure);
    await expect(spawning).rejects.toBe(failure);
    await settled();
    expect(counts.released).toBe(1);
  });

  it('(R7) a spawn that rejects before done() does not release; done() then releases once', async () => {
    const { sandbox, spawned } = pendingSandbox();
    const { bindings, counts } = bindingsWith(sandbox, () => SHELL);
    const held = await holdSandbox(bindings, { PATH: '/usr/bin' }, new AbortController().signal);
    const spawning = held.sandbox.spawn({ argv: ['true'], cwd: '/', env: {} } as never, {} as never, new AbortController().signal);
    spawned.reject(new Error('spawn failed'));
    await expect(spawning).rejects.toThrow('spawn failed');
    await settled();
    expect(counts.released).toBe(0);
    held.done();
    expect(counts.released).toBe(1);
  });
});

type LazyHeld = { shell: () => Promise<CommandShell> };

describe('(R8) the bound shell is found lazily', () => {
  it('(R8) a shell that cannot be built does not fail the hold, and a batch that runs no shell never asks for it', async () => {
    const { sandbox } = pendingSandbox();
    const { bindings, counts } = bindingsWith(sandbox, () => {
      throw new Error('EACCES: /locked on PATH');
    });
    const held = await holdSandbox(bindings, { PATH: '/locked' }, new AbortController().signal);
    expect(counts.shellAsked).toBe(0);
    held.done();
    expect(counts.released).toBe(1);
  });

  it('(R8) the shell is built at its first use, once, and its failure surfaces there', async () => {
    const { sandbox } = pendingSandbox();
    const failure = new Error('EACCES: /locked on PATH');
    const { bindings, counts } = bindingsWith(sandbox, () => {
      throw failure;
    });
    const held = (await holdSandbox(bindings, { PATH: '/locked' }, new AbortController().signal)) as unknown as LazyHeld & { done(): void };
    await expect(held.shell()).rejects.toBe(failure);
    await expect(held.shell()).rejects.toBe(failure);
    expect(counts.shellAsked).toBe(1);
    held.done();
  });

  it('(R8) a shell that can be built is the one the binding gives, asked once', async () => {
    const { sandbox } = pendingSandbox();
    const { bindings, counts } = bindingsWith(sandbox, () => SHELL);
    const held = (await holdSandbox(bindings, { PATH: '/usr/bin' }, new AbortController().signal)) as unknown as LazyHeld & { done(): void };
    expect(await held.shell()).toBe(SHELL);
    expect(await held.shell()).toBe(SHELL);
    expect(counts.shellAsked).toBe(1);
    held.done();
  });
});
