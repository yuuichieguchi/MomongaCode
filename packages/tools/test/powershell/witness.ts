import type { CommandReading } from '@momonga/policy';
import { expectPaths, paths, seg, w } from './reading-view.ts';
import type { PathSegment } from './reading-view.ts';

const WITNESS = 'Get-Content C:\\z.txt';

const findsNothing = (segments: readonly PathSegment[], redirects: ReadonlyArray<readonly [string, number]>): boolean =>
  redirects.length === 0 && segments.every((segment) => (segment.reads ?? []).length === 0 && (segment.writes ?? []).length === 0);

export const expectWitnessed = (read: (command: string) => CommandReading, command: string, segments: readonly PathSegment[], redirects: ReadonlyArray<readonly [string, number]> = []): void => {
  if (!findsNothing(segments, redirects)) {
    expectPaths(read(command), segments, redirects);
    return;
  }
  expectPaths(read(`${command}; ${WITNESS}`), [...segments, paths(seg(WITNESS, [w('get-content'), w('C:\\z.txt')]), { reads: ['C:\\z.txt'] })]);
};
