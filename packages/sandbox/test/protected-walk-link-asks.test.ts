import { describe, expect, it } from 'vitest';
import { NEVER_CANCELLED } from '@momonga/testkit';
import { walkArea } from '../src/protected-walk.ts';
import type { DirectoryEntry, EntryKind, LinkInspector } from '../src/protected-walk.ts';

type Layout = Readonly<Record<string, EntryKind | 'link'>>;

const countingPort = (layout: Layout): { port: LinkInspector; linkAsks: string[] } => {
  const linkAsks: string[] = [];
  const port: LinkInspector = {
    kindOf: async (target) => {
      const kind = layout[target];
      return kind === 'file' || kind === 'directory' ? kind : undefined;
    },
    children: async (directory) =>
      Object.entries(layout)
        .filter(([entry]) => entry.startsWith(`${directory}/`) && !entry.slice(directory.length + 1).includes('/'))
        .map(([entry, kind]): DirectoryEntry => ({ path: entry, kind: kind === 'link' ? 'other' : kind })),
    isSymbolicLink: async (target) => {
      linkAsks.push(target);
      return layout[target] === 'link';
    },
  };
  return { port, linkAsks };
};

describe('(R6) the walk of the areas asks about links only for entries that are neither file nor directory', () => {
  it('(R6) a tree of plain files and directories is walked with no link question', async () => {
    const { port, linkAsks } = countingPort({ '/ws': 'directory', '/ws/a.txt': 'file', '/ws/src': 'directory', '/ws/src/main.ts': 'file', '/ws/src/deep': 'directory', '/ws/src/deep/b.ts': 'file' });
    const walk = await walkArea([], ['/ws'], port, 'posix', NEVER_CANCELLED);
    expect(walk.links).toEqual([]);
    expect(linkAsks).toEqual([]);
  });

  it('(R6) a link in the tree is still found, and it is the only entry asked about', async () => {
    const { port, linkAsks } = countingPort({ '/ws': 'directory', '/ws/a.txt': 'file', '/ws/src': 'directory', '/ws/src/out': 'link', '/ws/src/main.ts': 'file' });
    const walk = await walkArea([], ['/ws'], port, 'posix', NEVER_CANCELLED);
    expect(walk.links).toEqual(['/ws/src/out']);
    expect(linkAsks).toEqual(['/ws/src/out']);
  });
});
