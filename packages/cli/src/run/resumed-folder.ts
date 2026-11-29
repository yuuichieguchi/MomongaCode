import type { MomongaPaths } from '@momonga/foundation';
import { ensureSessionDaemon } from '../daemon/ensure-daemon.ts';
import type { DaemonPorts } from '../daemon/ensure-daemon.ts';
import { newerListenerOf } from '../handover/stream.ts';
import type { CliPorts } from '../ports.ts';
import { folderExistsIn } from './folder-exists.ts';
import { connectSessionRuntime } from './open-session.ts';
import { sessionMatchOf } from './resolve-session.ts';
import type { Reopen } from './resolve-session.ts';

export type ResumedFolderPorts = DaemonPorts & Pick<CliPorts, 'cwd' | 'interrupt' | 'personCapability' | 'handover' | 'process' | 'files'>;

export type InResumedFolder<P> = { ports: P; resumedIn: string | undefined };

export const inResumedFolder = async <P extends ResumedFolderPorts>(ports: P, paths: MomongaPaths, reopen: Reopen | undefined): Promise<InResumedFolder<P>> => {
  const unmoved = { ports, resumedIn: undefined };
  if (reopen?.kind !== 'id') return unmoved;
  const onNewer = newerListenerOf(ports);
  await ensureSessionDaemon(ports, paths, { signal: ports.interrupt, onNewer });
  const client = connectSessionRuntime(ports, paths, 'cli', onNewer);
  try {
    if (sessionMatchOf(await client.listSessions(ports.cwd), reopen.id).kind !== 'none') return unmoved;
    const elsewhere = sessionMatchOf(await client.listSessions(), reopen.id);
    if (elsewhere.kind !== 'one' || !(await folderExistsIn(ports.files)(elsewhere.session.cwd))) return unmoved;
    ports.process.chdir(elsewhere.session.cwd);
    return { ports: { ...ports, cwd: elsewhere.session.cwd }, resumedIn: elsewhere.session.cwd };
  } finally {
    await client.close();
  }
};
