import { orderVersions } from '@momonga/foundation';
import type { HandoverRecordParties } from '@momonga/foundation';
import type { CarriedScreen } from '@momonga/protocol';
import type { SelfExecutable } from '../ports.ts';
import { createMover } from './mover.ts';
import type { Mover } from './mover.ts';
import { hostReplace, replaceProcess } from './replace-process.ts';
import { handoverTarget, resumeRelaunchTarget, takeHandoverStart } from './start.ts';
import type { RootOptionShape } from '../root-dashdash.ts';
import type { HandoverStart } from './start.ts';
import { installedNotNewerReason } from './texts.ts';

export type HandoverHost = {
  args: readonly string[];
  started: HandoverStart | undefined;
  screen?: CarriedScreen;
  mover: Mover;
  removeRecord(file: string): void;
  relaunch?(): Promise<'relayed'>;
  relaunchResuming(sessionId: string, rootOptions: readonly RootOptionShape[], screen: CarriedScreen | undefined): Promise<'relayed'>;
};

export type RecordFiles = { read(file: string): string; write(file: string, text: string): void; remove(file: string): void; handOver(file: string): void };

export type HandoverInvocation = { version: string; parties(): Promise<HandoverRecordParties>; self: SelfExecutable; argv: readonly string[]; env: Record<string, string | undefined>; execArgv: readonly string[]; files: RecordFiles };

export const createHandoverHost = ({ version, parties, self, argv, env, execArgv, files }: HandoverInvocation): HandoverHost => {
  const { args, started, screen } = takeHandoverStart(argv, env, files.read);
  const mover = createMover({
    version,
    parties,
    write: files.write,
    remove: files.remove,
    handOver: files.handOver,
    target: (recordFile, terminal) => handoverTarget({ self, execArgv, args, env }, recordFile, terminal),
    replace: (target, hooks) => replaceProcess(target, hostReplace, hooks),
  });
  const record = started?.parsed.kind === 'record' ? started.parsed.record : undefined;
  if (record !== undefined && orderVersions(record.fromVersion, version) !== 'older') mover.refuse(record.toVersion, installedNotNewerReason(version));
  const relaunch = (): Promise<'relayed'> =>
    replaceProcess(
      { file: self.execPath, args: [...(self.kind === 'script' ? [...execArgv, self.script] : []), ...args], env },
      hostReplace,
      { release: () => undefined, relayed: () => undefined },
    );
  const relaunchResuming = (sessionId: string, rootOptions: readonly RootOptionShape[], leaving: CarriedScreen | undefined): Promise<'relayed'> =>
    replaceProcess(resumeRelaunchTarget({ self, execArgv, args, env }, sessionId, rootOptions, leaving), hostReplace, { release: () => undefined, relayed: () => undefined });
  return { args, started, ...(screen === undefined ? {} : { screen }), mover, removeRecord: files.remove, relaunch, relaunchResuming };
};
