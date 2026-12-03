import { launchApart } from '@momonga/foundation';
import type { HelperSelf } from '@momonga/foundation';
import { terminalHostArgs, terminalHostEnvOf } from '@momonga/terminal';

export type TerminalHostExit = { kind: 'exited'; code: number | null; signal: NodeJS.Signals | null } | { kind: 'failed'; error: Error };

export type TerminalHostProcess = { readonly exited: Promise<TerminalHostExit> };

export const terminalHostLauncher =
  (self: HelperSelf, env: Readonly<Record<string, string | undefined>>, home: string, launch: typeof launchApart = launchApart): ((relayPath: string) => TerminalHostProcess) =>
  (relayPath) => {
    const args = [...(self.script === undefined ? [] : [self.script]), ...terminalHostArgs(relayPath)];
    const child = launch(self.execPath, args, { env: terminalHostEnvOf(env, home), stdio: ['ignore', 'ignore', 'ignore'] });
    const exited = new Promise<TerminalHostExit>((resolve) => {
      child.once('error', (error) => resolve({ kind: 'failed', error }));
      child.once('exit', (code, signal) => resolve({ kind: 'exited', code, signal }));
    });
    child.unref();
    return { exited };
  };
