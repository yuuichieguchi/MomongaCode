import { PLAN_PROFILES } from '@momonga/config';
import { testKernelLock } from '@momonga/testkit';
import { messageOf } from '@momonga/protocol';
import { describe, expect, it } from 'vitest';
import type { RuntimeClient } from '../src/client/runtime-client.ts';
import { defaultNoticeSources, resumedInNoticeSource } from '../src/tui/notices.ts';
import type { NoticeContext, NoticeSource } from '../src/tui/notices.ts';
import { SESSION } from './fake-backend.ts';
import { freshHome } from './fresh-home.ts';

const FOLDER = '/work/other';

const quietRuntime = {
  skills: async () => ({ skills: [], warnings: [] }),
  agents: async () => ({ agents: [], warnings: [] }),
  memories: async () => [],
} as unknown as RuntimeClient;

const context: NoticeContext = { runtime: quietRuntime, session: { ...SESSION, cwd: FOLDER, model: null } as never };

const shown = async (sources: readonly NoticeSource[]): Promise<string[]> => (await Promise.all(sources.map((source) => source(context)))).flat();

const sourcesOf = (resumedIn: string | undefined): readonly NoticeSource[] =>
  defaultNoticeSources({ planProfiles: PLAN_PROFILES, env: {}, home: freshHome(), interrupt: new AbortController().signal }, {} as never, () => testKernelLock(), {
    updateSource: async () => [],
    ...(resumedIn === undefined ? {} : { resumedIn }),
  });

describe('Resumed in <folder>. is a notice source of the terminal UI (11)', () => {
  it('resumedInNoticeSource gives the protocol message for the folder', async () => {
    expect(await resumedInNoticeSource(FOLDER)(context)).toEqual([messageOf('resumedInFolder', 'cli', { folder: FOLDER })]);
    expect(await resumedInNoticeSource(FOLDER)(context)).toEqual([`Resumed in ${FOLDER}.`]);
  });

  it('is one of the default sources, shown once, when the start resumed in another folder', async () => {
    const without = sourcesOf(undefined);
    const resumed = sourcesOf(FOLDER);

    expect(resumed).toHaveLength(without.length + 1);
    expect((await shown(resumed)).filter((text) => text === `Resumed in ${FOLDER}.`)).toHaveLength(1);
  });

  it('is not among the default sources when the start resumed in no other folder', async () => {
    expect((await shown(sourcesOf(undefined))).some((text) => text.startsWith('Resumed in '))).toBe(false);
  });
});
