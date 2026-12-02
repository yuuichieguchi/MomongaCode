import type { Emulator } from './emulator.ts';
import type { RelayProcess } from './relay-process.ts';

export const EMULATOR_HIGH_WATERMARK_BYTES = 100_000;
export const EMULATOR_LOW_WATERMARK_BYTES = 10_000;

export const connectRelayToEmulator = (relay: Pick<RelayProcess, 'onOutput' | 'pauseOutput' | 'resumeOutput'>, emulator: Pick<Emulator, 'write'>): (() => void) => {
  let unparsed = 0;
  let paused = false;
  let connected = true;
  const resume = (): void => {
    paused = false;
    relay.resumeOutput();
  };
  const parsed = (length: number): void => {
    unparsed -= length;
    if (connected && paused && unparsed <= EMULATOR_LOW_WATERMARK_BYTES) resume();
  };
  const removeListener = relay.onOutput((bytes) => {
    unparsed += bytes.length;
    void emulator.write(bytes).then(() => parsed(bytes.length));
    if (!paused && unparsed > EMULATOR_HIGH_WATERMARK_BYTES) {
      paused = true;
      relay.pauseOutput();
    }
  });
  return () => {
    connected = false;
    removeListener();
    if (paused) resume();
  };
};
