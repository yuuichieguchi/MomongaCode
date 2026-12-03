import { describe, expect, it } from 'vitest';
import type { RuntimeClient, SessionUpdate } from '../src/client/runtime-client.ts';
import type { SessionView } from '../src/client/views.ts';
import { reopenedAsTyped } from '../src/run/open-session.ts';
import { SESSION } from './fake-backend.ts';

const STORED: SessionView = { ...SESSION, id: 'aaaaaaaa11111111', latestRunId: 'run-1', latestRunAt: 5 };

const recordingClient = () => {
  const patches: { id: string; body: SessionUpdate }[] = [];
  const client: Pick<RuntimeClient, 'listSessions' | 'updateSession'> = {
    listSessions: async () => [STORED],
    updateSession: async (id, body) => {
      patches.push({ id, body });
      return { ...STORED, ...(body.model === undefined ? {} : { model: body.model }) };
    },
  };
  return { client, patches };
};

describe('reopening a session sends the screen boundary with the session update (warnings once, design 3.5)', () => {
  it('always patches a reopened session with a new screen, even when nothing typed differs, and patches nothing for a handover adoption', async () => {
    const atLaunch = recordingClient();
    const adoption = recordingClient();

    await reopenedAsTyped(atLaunch.client, STORED.cwd, process.platform, { kind: 'id', id: 'aaaaaaaa' }, {}, 'new');
    await reopenedAsTyped(adoption.client, STORED.cwd, process.platform, { kind: 'id', id: STORED.id }, {}, undefined);

    expect(atLaunch.patches).toEqual([{ id: STORED.id, body: { screen: 'new' } }]);
    expect(adoption.patches).toEqual([]);
  });

  it('patches the newest worked session with a new screen at --continue', async () => {
    const { client, patches } = recordingClient();

    const reopened = await reopenedAsTyped(client, STORED.cwd, process.platform, { kind: 'newest' }, {}, 'new');

    expect(reopened.id).toBe(STORED.id);
    expect(patches).toEqual([{ id: STORED.id, body: { screen: 'new' } }]);
  });

  it('sends the screen with what was typed in one update, and carries the screen a running UI leaves at /resume', async () => {
    const typed = recordingClient();
    const carried = recordingClient();

    await reopenedAsTyped(typed.client, STORED.cwd, process.platform, { kind: 'id', id: STORED.id }, { model: 'other-model' }, 'new');
    await reopenedAsTyped(carried.client, STORED.cwd, process.platform, { kind: 'id', id: STORED.id }, {}, { carry: 'session-1' });

    expect(typed.patches).toEqual([{ id: STORED.id, body: { model: 'other-model', screen: 'new' } }]);
    expect(carried.patches).toEqual([{ id: STORED.id, body: { screen: { carry: 'session-1' } } }]);
  });

  it('applies what was typed and no screen at a handover adoption', async () => {
    const adoption = recordingClient();
    const atLaunch = recordingClient();

    await reopenedAsTyped(adoption.client, STORED.cwd, process.platform, { kind: 'id', id: STORED.id }, { model: 'other-model' }, undefined);
    await reopenedAsTyped(atLaunch.client, STORED.cwd, process.platform, { kind: 'id', id: STORED.id }, { model: 'other-model' }, 'new');

    expect(adoption.patches).toEqual([{ id: STORED.id, body: { model: 'other-model' } }]);
    expect(atLaunch.patches).toEqual([{ id: STORED.id, body: { model: 'other-model', screen: 'new' } }]);
  });
});
