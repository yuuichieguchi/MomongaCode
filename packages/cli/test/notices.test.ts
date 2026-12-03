import { PLAN_PROFILES } from '@momonga/config';
import path from 'node:path';
import { testKernelLock } from '@momonga/testkit';
import { describe, expect, it } from 'vitest';
import type { RuntimeClient } from '../src/client/runtime-client.ts';
import { defaultNoticeSources, updateNoticeSource } from '../src/tui/notices.ts';
import { fakeRuntime } from './acp-harness.ts';
import { SESSION } from './fake-backend.ts';
import { freshPlace, writeSettings } from './tui/settings-harness.tsx';
import { setupUpdate } from './update-harness.ts';

describe('startup notice sources', () => {
  it('shows an update result once and marks it announced', async (context) => {
    const harness = await setupUpdate(context);
    harness.state.value = { checkedAt: 0, outcome: { kind: 'installed', version: '2.0.0' }, announced: false };
    const runtime = fakeRuntime();
    const source = updateNoticeSource(harness.wiring);

    expect(await source({ runtime, session: runtime.session })).toEqual(['momonga: momonga 2.0.0 was installed in the background; you are running 1.0.0']);
    expect(await source({ runtime, session: runtime.session })).toEqual([]);
  });
});

describe('the start sources leave the file facts to the start route (warnings once, design 3.5, 5)', () => {
  it('gives no settings, skill, agent or MCP warning and asks the runtime for none of them', async () => {
    const place = freshPlace();
    writeSettings(path.join(place.home, '.momonga', 'settings.json'), { colourScheme: 'dark' });
    const asked: string[] = [];
    const runtime = {
      skills: async () => (asked.push('skills'), { skills: [], warnings: ['Project skills were skipped because the folder is not trusted'] }),
      agents: async () => (asked.push('agents'), { agents: [], warnings: ['Project agents in /p/.momonga/agents were skipped because the folder is not trusted'] }),
      mcpWarnings: async () => (asked.push('mcpWarnings'), ['Ignored /h/.momonga/mcp/bad.json: Unexpected end of JSON input']),
      memories: async () => [],
    } as unknown as RuntimeClient;
    const sources = defaultNoticeSources({ planProfiles: PLAN_PROFILES, env: {}, home: place.home, interrupt: new AbortController().signal }, {} as never, () => testKernelLock(), { updateSource: async () => ['momonga: momonga 2.0.0 was installed'] });

    const shown = (await Promise.all(sources.map((source) => source({ runtime, session: { ...SESSION, model: null } as never })))).flat();

    expect(shown).toEqual(['momonga: momonga 2.0.0 was installed']);
    expect(asked).toEqual([]);
  });
});
