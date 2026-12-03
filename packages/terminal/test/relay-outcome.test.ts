import { describe, expect, it } from 'vitest';
import { encodeFrame, signalNameIn, startRelay } from '@momonga/terminal';
import type { RelayEnd } from '@momonga/terminal';
import { createFakeRelay, dataFrame, exitFrame } from './fake-relay.ts';

const OPTIONS = { relayPath: '/fake/relay', cols: 80, rows: 24, file: '/bin/sh', args: [], cwd: '/work', env: {} };

const started = (): { fake: ReturnType<typeof createFakeRelay>; relay: ReturnType<typeof startRelay> } => {
  const fake = createFakeRelay();
  return { fake, relay: startRelay(fake.ports, OPTIONS) };
};

describe('the relay refuses a size it cannot represent', () => {
  it.each([0, 65_536, 70_000, 80.5])('refuses to start at %s columns or rows, before spawning', (bad) => {
    for (const size of [{ cols: bad, rows: 24 }, { cols: 80, rows: bad }]) {
      const fake = createFakeRelay();
      expect(() => startRelay(fake.ports, { ...OPTIONS, ...size })).toThrow(RangeError);
      expect(fake.spawned()).toBe(0);
    }
  });

  it.each([0, 65_536, 70_000, 80.5])('refuses a resize to %s columns or rows and sends nothing', (bad) => {
    const { fake, relay } = started();
    expect(() => relay.resize(bad, 24)).toThrow(RangeError);
    expect(() => relay.resize(80, bad)).toThrow(RangeError);
    expect(fake.writes).toEqual([]);
  });

  it('sends a resize at the edges of 1..65535', () => {
    const { fake, relay } = started();
    relay.resize(1, 65_535);
    expect([...(fake.writes[0] ?? [])]).toEqual([2, 0, 0, 0, 4, 0, 1, 255, 255]);
  });
});

describe('the start of a relay settles before its end', () => {
  it('fails the start before the end when the relay closes before it was spawned', async () => {
    const { fake, relay } = started();
    const order: string[] = [];
    void relay.ended.then(() => order.push('ended'));
    void relay.started.then(() => order.push('started'));
    fake.events().closed(1, null);
    expect(await relay.started).toEqual({ kind: 'failed', cause: 'the relay ended with status 1 before it was spawned' });
    expect(await relay.ended).toEqual<RelayEnd>({ kind: 'failed', cause: "the relay ended with status 1 before the program's exit" });
    expect(order).toEqual(['started', 'ended']);
  });

  it('keeps a start that was spawned when the relay closes', async () => {
    const { fake, relay } = started();
    fake.events().spawned();
    fake.events().closed(0, null);
    expect(await relay.started).toEqual({ kind: 'started' });
    expect((await relay.ended).kind).toBe('failed');
  });
});

describe('the outcome of a relay is decided by its exit frame first', () => {
  it('ends with the exit frame when an input write fails between the exit frame and the close', async () => {
    const { fake, relay } = started();
    fake.events().output(exitFrame(0, -1));
    fake.events().inputFailed(new Error('write EPIPE'));
    fake.events().closed(0, null);
    expect(await relay.ended).toEqual<RelayEnd>({ kind: 'exit', code: 0, signal: null });
  });

  it('stops writing input once an input pipe fails, and keeps reading output', async () => {
    const { fake, relay } = started();
    fake.events().inputFailed(new Error('write EPIPE'));
    const before = fake.writes.length;
    relay.write(Uint8Array.from([97]));
    relay.resize(100, 30);
    expect(fake.writes).toHaveLength(before);
    const seen: number[] = [];
    relay.onOutput((bytes) => seen.push(...bytes));
    fake.events().output(dataFrame(Uint8Array.from([98])));
    fake.events().output(exitFrame(3, -1));
    fake.events().closed(0, null);
    expect(seen).toEqual([98]);
    expect(await relay.ended).toEqual<RelayEnd>({ kind: 'exit', code: 3, signal: null });
  });

  it('ends with the relay status, not the input error, when no exit frame arrived', async () => {
    const { fake, relay } = started();
    fake.events().inputFailed(new Error('write EPIPE'));
    fake.events().diagnostics(new TextEncoder().encode('relay: cannot open a terminal\n'));
    fake.events().closed(126, null);
    expect(await relay.ended).toEqual<RelayEnd>({ kind: 'failed', cause: "the relay ended with status 126 before the program's exit: relay: cannot open a terminal" });
  });

  it('ends as failed with the spawn error when the relay cannot start', async () => {
    const { fake, relay } = started();
    fake.events().failed(new Error('spawn ENOENT'));
    fake.events().closed(-2, null);
    expect(await relay.ended).toEqual<RelayEnd>({ kind: 'failed', cause: 'spawn ENOENT' });
  });

  it('ends as failed on a frame of an unknown type, and reads nothing after it', async () => {
    const { fake, relay } = started();
    fake.events().output(encodeFrame(9, Uint8Array.from([1])));
    fake.events().output(exitFrame(0, -1));
    fake.events().closed(0, null);
    expect(await relay.ended).toEqual<RelayEnd>({ kind: 'failed', cause: 'the relay wrote a frame of unknown type 9 and length 1' });
  });

  it.each([
    ['neither a code nor a signal', -1, -1],
    ['both a code and a signal', 0, 1],
  ] as const)('ends as failed on an exit frame with %s, as a broken frame', async (_name, code, signal) => {
    const { fake, relay } = started();
    fake.events().output(exitFrame(code, signal));
    fake.events().closed(0, null);
    expect(await relay.ended).toEqual<RelayEnd>({ kind: 'failed', cause: `the relay wrote an exit frame with code ${code} and signal ${signal}` });
  });

  it('ends as failed on an exit frame of the wrong length', async () => {
    const { fake, relay } = started();
    fake.events().output(encodeFrame(2, new Uint8Array(4)));
    fake.events().closed(0, null);
    expect((await relay.ended).kind).toBe('failed');
  });

  it('ends with the exit frame even when a protocol violation follows it', async () => {
    const { fake, relay } = started();
    fake.events().output(exitFrame(-1, 1));
    fake.events().output(encodeFrame(9, new Uint8Array(0)));
    fake.events().closed(0, null);
    expect(await relay.ended).toEqual<RelayEnd>({ kind: 'exit', code: null, signal: 'SIG1' });
  });
});

describe('a signal is named from the host table, or by its number alone', () => {
  const TABLE: ReadonlyMap<number, string> = new Map([[15, 'SIGTERM']]);

  it('names a signal the table holds', () => {
    expect(signalNameIn(TABLE, 15)).toBe('SIGTERM');
  });

  it('gives the decimal number alone for a signal the table lacks', () => {
    expect(signalNameIn(TABLE, 34)).toBe('34');
  });
});

describe('the relay gives the host a bounded end, its input backlog and its start', () => {
  it('sends a kill to the relay through the port, and still ends through the close', async () => {
    const { fake, relay } = started();
    relay.kill();
    expect(fake.kills()).toBe(1);
    fake.events().closed(null, 'SIGKILL');
    expect(await relay.ended).toEqual<RelayEnd>({ kind: 'failed', cause: "the relay ended with SIGKILL before the program's exit" });
  });

  it('passes the data pipe backlog and its drain through', () => {
    const { fake, relay } = started();
    expect(relay.inputBacklogBytes()).toBe(0);
    fake.setDataBacklog(2_000_000);
    expect(relay.inputBacklogBytes()).toBe(2_000_000);
    let drained = 0;
    const remove = relay.onInputDrain(() => {
      drained += 1;
    });
    fake.drainData();
    expect(drained).toBe(1);
    remove();
    fake.drainData();
    expect(drained).toBe(1);
    expect(fake.drainListeners()).toBe(0);
  });

  it('ignores writes after input has ended', () => {
    const { fake, relay } = started();
    fake.events().inputFailed(new Error('write EPIPE'));
    const before = fake.writes.length;
    relay.write(Uint8Array.from([97]));
    expect(fake.writes).toHaveLength(before);
  });

  it('stops by one hangup frame on the control channel and keeps the input open', async () => {
    const { fake, relay } = started();
    fake.events().spawned();
    const ending = relay.stop();
    expect(fake.controlWrites.map((bytes) => [...bytes])).toEqual([[3, 0, 0, 0, 0]]);
    expect(fake.dataWrites).toEqual([]);
    expect(fake.dataEnds()).toBe(0);
    expect(fake.controlEnds()).toBe(0);
    relay.write(Uint8Array.from([97]));
    relay.resize(100, 30);
    expect(fake.dataWrites.map((bytes) => [...bytes])).toEqual([[1, 0, 0, 0, 1, 97]]);
    expect(fake.controlWrites.map((bytes) => [...bytes])).toEqual([[3, 0, 0, 0, 0], [2, 0, 0, 0, 4, 0, 100, 0, 30]]);
    fake.events().output(exitFrame(-1, 1));
    fake.events().closed(0, null);
    expect(await ending).toEqual<RelayEnd>({ kind: 'exit', code: null, signal: 'SIG1' });
    expect(await relay.ended).toEqual<RelayEnd>({ kind: 'exit', code: null, signal: 'SIG1' });
  });

  it('reports started once the relay has spawned', async () => {
    const { fake, relay } = started();
    fake.events().spawned();
    expect(await relay.started).toEqual({ kind: 'started' });
  });

  it('reports failed when the relay fails before it spawned, and still ends', async () => {
    const { fake, relay } = started();
    fake.events().failed(new Error('spawn /fake/relay ENOENT'));
    fake.events().closed(-2, null);
    expect(await relay.started).toEqual({ kind: 'failed', cause: 'spawn /fake/relay ENOENT' });
    expect((await relay.ended).kind).toBe('failed');
  });

  it('keeps started when an error comes after the spawn', async () => {
    const { fake, relay } = started();
    fake.events().spawned();
    fake.events().failed(new Error('later'));
    expect(await relay.started).toEqual({ kind: 'started' });
  });
});
