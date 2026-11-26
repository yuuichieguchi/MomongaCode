import { describe, expect, it } from 'vitest';
import type { CommandShell, Sandbox, SandboxedProcess } from '@momonga/sandbox';
import type { SandboxBindings } from '../../src/ports.ts';
import { holdSandbox } from '../../src/worker/held-sandbox.ts';

type Exit = { resolve(): void; reject(): void; settled: Promise<void> };

const shellNamed = (description: string): CommandShell => ({ description, argvOf: async (script) => [`/${description}`, script], envOf: (env) => ({ ...env }), builtins: new Set<string>() });

const childSandbox = (kind: Sandbox['kind'], exits: Exit[]): Sandbox => ({
  kind,
  spawn: async () => {
    let resolveExit: () => void = () => undefined;
    let rejectExit: () => void = () => undefined;
    const exited = new Promise<unknown>((resolve, reject) => {
      resolveExit = () => resolve({ code: 0 });
      rejectExit = () => reject(new Error('the child was lost'));
    });
    exited.catch(() => undefined);
    exits.push({ resolve: resolveExit, reject: rejectExit, get settled() { return exited.then(() => undefined, () => undefined); } });
    return { exited } as unknown as SandboxedProcess;
  },
});

const ENV = { PATH: '/usr/bin:/bin' };

type Fixture = { bindings: SandboxBindings; released: () => number; releasedOnce: Promise<void>; shellOfCalls: () => unknown[]; boundExits: Exit[]; powershellExits: Exit[]; powershellShell: CommandShell };

const fixture = (powershellShellOf?: () => Promise<CommandShell>): Fixture => {
  let released = 0;
  let markReleased: () => void = () => undefined;
  const releasedOnce = new Promise<void>((resolve) => {
    markReleased = resolve;
  });
  const shellOfCalls: unknown[] = [];
  const boundExits: Exit[] = [];
  const powershellExits: Exit[] = [];
  const powershellShell = shellNamed('powershell-shell');
  const bindings = {
    acquire: async () => ({
      value: {
        sandbox: childSandbox('none', boundExits),
        ruleEnforcement: 'exact-paths',
        shellOf: () => shellNamed('bound-shell'),
        powershell: {
          sandbox: childSandbox('mxc', powershellExits),
          shellOf: async (env: unknown) => {
            shellOfCalls.push(env);
            return powershellShellOf === undefined ? powershellShell : powershellShellOf();
          },
        },
      },
      release: () => {
        released += 1;
        markReleased();
      },
    }),
  } as unknown as SandboxBindings;
  return { bindings, released: () => released, releasedOnce, shellOfCalls: () => shellOfCalls, boundExits, powershellExits, powershellShell };
};

const POLICY = {} as never;

type PowershellHeld = { powershell?: { sandbox: Sandbox; shell(): Promise<CommandShell> } };

const powershellOf = (held: unknown): { sandbox: Sandbox; shell(): Promise<CommandShell> } => {
  const slot = (held as PowershellHeld).powershell;
  if (slot === undefined) throw new Error('the hold has no powershell slot');
  return slot;
};

describe('a hold counts the children of the powershell slot (P6)', () => {
  it('a child spawned through the powershell slot keeps the lease after done() until it exits (P6, PinsCoverRun)', async () => {
    const world = fixture();
    const held = await holdSandbox(world.bindings, ENV, new AbortController().signal);
    const slot = powershellOf(held);
    expect(slot.sandbox.kind).toBe('mxc');
    await slot.sandbox.spawn({ argv: ['x'], env: {}, cwd: '/' } as never, POLICY, new AbortController().signal);
    held.done();
    expect(world.released()).toBe(0);
    world.powershellExits[0]?.resolve();
    await world.releasedOnce;
    expect(world.released()).toBe(1);
  });

  it('children of both slots: the lease is released once, after the last exit (P6)', async () => {
    const world = fixture();
    const held = await holdSandbox(world.bindings, ENV, new AbortController().signal);
    await held.sandbox.spawn({ argv: ['x'], env: {}, cwd: '/' } as never, POLICY, new AbortController().signal);
    await powershellOf(held).sandbox.spawn({ argv: ['y'], env: {}, cwd: '/' } as never, POLICY, new AbortController().signal);
    held.done();
    world.boundExits[0]?.resolve();
    await world.boundExits[0]?.settled;
    expect(world.released()).toBe(0);
    world.powershellExits[0]?.resolve();
    await world.releasedOnce;
    expect(world.released()).toBe(1);
    held.done();
    await world.powershellExits[0]?.settled;
    expect(world.released()).toBe(1);
  });

  it('a powershell child whose exit rejects also releases the lease (P6)', async () => {
    const world = fixture();
    const held = await holdSandbox(world.bindings, ENV, new AbortController().signal);
    await powershellOf(held).sandbox.spawn({ argv: ['y'], env: {}, cwd: '/' } as never, POLICY, new AbortController().signal);
    held.done();
    world.powershellExits[0]?.reject();
    await world.releasedOnce;
    expect(world.released()).toBe(1);
  });
});

describe('the powershell shell of a hold is resolved on demand, once (P6)', () => {
  it('holdSandbox does not resolve it; the first shell() calls shellOf once with the env and every later shell() gets the same shell (P6, P1)', async () => {
    const world = fixture();
    const held = await holdSandbox(world.bindings, ENV, new AbortController().signal);
    expect(world.shellOfCalls()).toEqual([]);
    const slot = powershellOf(held);
    const first = await slot.shell();
    const second = await slot.shell();
    expect(first).toBe(world.powershellShell);
    expect(second).toBe(world.powershellShell);
    expect(world.shellOfCalls()).toEqual([ENV]);
    held.done();
  });

  it('a powershell shellOf that rejects neither rejects the hold nor releases the lease, and every shell() gets the same rejection from one call (P6)', async () => {
    const failure = new Error('PowerShell was not found');
    const world = fixture(async () => {
      throw failure;
    });
    const held = await holdSandbox(world.bindings, ENV, new AbortController().signal);
    expect(world.released()).toBe(0);
    const slot = powershellOf(held);
    const caught: unknown[] = [];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await slot.shell();
        caught.push('resolved');
      } catch (error) {
        caught.push(error);
      }
    }
    expect(caught.length).toBe(2);
    expect(caught[0]).toBe(failure);
    expect(caught[1]).toBe(failure);
    expect(world.shellOfCalls()).toHaveLength(1);
    expect(world.released()).toBe(0);
    held.done();
    await world.releasedOnce;
    expect(world.released()).toBe(1);
  });

  it('a binding without the powershell slot holds as today, with no powershell slot (P6, unchanged)', async () => {
    let released = 0;
    let markReleased: () => void = () => undefined;
    const releasedOnce = new Promise<void>((resolve) => {
      markReleased = resolve;
    });
    const exits: Exit[] = [];
    const bindings = {
      acquire: async () => ({
        value: { sandbox: childSandbox('seatbelt', exits), ruleEnforcement: 'seatbelt-profile', shellOf: () => shellNamed('bound-shell') },
        release: () => {
          released += 1;
          markReleased();
        },
      }),
    } as unknown as SandboxBindings;
    const held = await holdSandbox(bindings, ENV, new AbortController().signal);
    expect((held as PowershellHeld).powershell).toBeUndefined();
    expect(held.sandbox.kind).toBe('seatbelt');
    expect((await held.shell()).description).toBe('bound-shell');
    held.done();
    await releasedOnce;
    expect(released).toBe(1);
  });
});
