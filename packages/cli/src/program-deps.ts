import type { EntryIo } from '@momonga/foundation';
import type { DaemonEntries } from './daemon/entries.ts';
import type { HelperMode } from './helper-mode.ts';
import type { CliPorts } from './ports.ts';
import type { UpdateWiring } from './update/background.ts';

export type ProgramDeps = {
  ports: CliPorts;
  interrupt: AbortSignal;
  entryIo(args: readonly string[]): EntryIo;
  entries: DaemonEntries;
  helper: HelperMode;
  update(): UpdateWiring | Promise<UpdateWiring>;
  complete(code: number): void;
  markWarningsShown?(messages: readonly string[]): Promise<readonly string[]>;
};
