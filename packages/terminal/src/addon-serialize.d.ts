declare module '@xterm/addon-serialize/lib/addon-serialize.js' {
  import type { ITerminalAddon, Terminal } from '@xterm/headless';

  export class SerializeAddon implements ITerminalAddon {
    activate(terminal: Terminal): void;
    dispose(): void;
    serialize(): string;
  }
}
