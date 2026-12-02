import { afterEach, describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS, pollUntil } from '@momonga/testkit';
import { EMULATOR_HIGH_WATERMARK_BYTES, EMULATOR_LOW_WATERMARK_BYTES, TERMINAL_SCROLLBACK_LINES, connectRelayToEmulator, createEmulator, createOutputGate, startRelay } from '@momonga/terminal';
import type { Emulator } from '@momonga/terminal';
import { createFakeRelay, dataFrame } from './fake-relay.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const OPTIONS = { relayPath: '/fake/relay', cols: 80, rows: 24, file: '/bin/sh', args: [], cwd: '/work', env: {} };
const STEP_BYTES = 10_000;
const MIB = 1_048_576;
const FRAME_PAYLOAD_BYTES = 65_536;
const RESUME_WAIT_MS = 20_000;

type HeldEmulator = { emulator: Pick<Emulator, 'write'>; parseOne(): Promise<void>; held(): number };

const heldEmulator = (): HeldEmulator => {
  const waiting: Array<() => void> = [];
  return {
    emulator: {
      write: () => {
        const { promise, resolve } = Promise.withResolvers<void>();
        waiting.push(resolve);
        return promise;
      },
    },
    parseOne: async () => {
      const next = waiting.shift();
      if (next === undefined) throw new Error('no write is waiting to be parsed');
      next();
      await Promise.resolve();
      await Promise.resolve();
    },
    held: () => waiting.length,
  };
};

describe('the relay output feeds the emulator under flow control', () => {
  let disposables: Emulator[] = [];

  afterEach(() => {
    for (const emulator of disposables) emulator.dispose();
    disposables = [];
  });

  it("takes xterm.js's flow-control watermarks", () => {
    expect(EMULATOR_HIGH_WATERMARK_BYTES).toBe(100_000);
    expect(EMULATOR_LOW_WATERMARK_BYTES).toBe(10_000);
  });

  it('pauses the relay output once the unparsed bytes pass the high watermark, and resumes it when they fall to the low one', async () => {
    const fake = createFakeRelay();
    const relay = startRelay(fake.ports, OPTIONS);
    const held = heldEmulator();
    connectRelayToEmulator(relay, held.emulator);
    const atHigh = EMULATOR_HIGH_WATERMARK_BYTES / STEP_BYTES;
    for (let step = 0; step < atHigh; step += 1) fake.events().output(dataFrame(new Uint8Array(STEP_BYTES)));
    expect(fake.paused()).toBe(false);
    fake.events().output(dataFrame(new Uint8Array(STEP_BYTES)));
    expect(fake.paused()).toBe(true);
    expect(fake.pauses()).toBe(1);
    const toLow = held.held() - EMULATOR_LOW_WATERMARK_BYTES / STEP_BYTES;
    for (let step = 0; step < toLow - 1; step += 1) await held.parseOne();
    expect(fake.paused()).toBe(true);
    await held.parseOne();
    expect(fake.paused()).toBe(false);
    expect([fake.pauses(), fake.resumes()]).toEqual([1, 1]);
    await held.parseOne();
    expect(fake.resumes()).toBe(1);
  });

  it('pauses once for far more output than the high watermark in one push', () => {
    const fake = createFakeRelay();
    const relay = startRelay(fake.ports, OPTIONS);
    connectRelayToEmulator(relay, heldEmulator().emulator);
    const frames = Array.from({ length: 30 }, () => dataFrame(new Uint8Array(FRAME_PAYLOAD_BYTES)));
    fake.events().output(Uint8Array.from(frames.flatMap((frame) => [...frame])));
    expect(fake.pauses()).toBe(1);
    expect(fake.paused()).toBe(true);
  });

  it('resumes a paused relay on disconnect and then stops counting', async () => {
    const fake = createFakeRelay();
    const relay = startRelay(fake.ports, OPTIONS);
    const held = heldEmulator();
    const disconnect = connectRelayToEmulator(relay, held.emulator);
    fake.events().output(dataFrame(new Uint8Array(EMULATOR_HIGH_WATERMARK_BYTES + 1)));
    expect(fake.paused()).toBe(true);
    disconnect();
    expect(fake.paused()).toBe(false);
    fake.events().output(dataFrame(new Uint8Array(EMULATOR_HIGH_WATERMARK_BYTES + 1)));
    await held.parseOne();
    expect([fake.pauses(), fake.resumes(), held.held()]).toEqual([1, 1, 0]);
  });

  it('carries 60 MiB of output into the real emulator without xterm discarding any', async () => {
    const fake = createFakeRelay();
    const relay = startRelay(fake.ports, OPTIONS);
    const emulator = createEmulator({ cols: 80, rows: 24, scrollback: TERMINAL_SCROLLBACK_LINES });
    disposables.push(emulator);
    connectRelayToEmulator(relay, emulator);
    const frame = dataFrame(new Uint8Array(FRAME_PAYLOAD_BYTES).fill(97));
    for (let sent = 0; sent < 60 * MIB; sent += FRAME_PAYLOAD_BYTES) {
      if (fake.paused()) await pollUntil(() => !fake.paused(), { description: 'the relay output resumed', boundMs: RESUME_WAIT_MS });
      fake.events().output(frame);
    }
    await emulator.settled();
    expect(fake.pauses()).toBeGreaterThan(0);
    expect(fake.paused()).toBe(false);
  });
});

describe('the output gate', () => {
  it('pauses once for the first reason held and resumes only when no reason is held', () => {
    const fake = createFakeRelay();
    const relay = startRelay(fake.ports, OPTIONS);
    const gate = createOutputGate(relay);
    gate.hold('emulator');
    gate.hold('input');
    gate.hold('emulator');
    expect([fake.pauses(), fake.paused()]).toEqual([1, true]);
    gate.release('emulator');
    expect([fake.resumes(), fake.paused()]).toEqual([0, true]);
    gate.release('emulator');
    expect(fake.resumes()).toBe(0);
    gate.release('input');
    expect([fake.pauses(), fake.resumes(), fake.paused()]).toEqual([1, 1, false]);
  });

  it('does not resume for a reason that was never held', () => {
    const fake = createFakeRelay();
    const gate = createOutputGate(startRelay(fake.ports, OPTIONS));
    gate.release('input');
    expect([fake.pauses(), fake.resumes()]).toEqual([0, 0]);
  });
});
