import { describe, expect, it } from 'vitest';
import type { SessionView } from '../src/client/views.ts';
import { messageOf, reopenSessionCommand } from '@momonga/protocol';
import { SessionRefused, continuedSession, continuedSessionWithTerminal, resolveSession } from '../src/run/resolve-session.ts';
import { SESSION } from './fake-backend.ts';
import { continuedWithTerminalAsTyped } from '../src/run/open-session.ts';

const stored = (sessions: readonly SessionView[]) => ({ listSessions: async (cwd?: string) => sessions.filter((session) => cwd === undefined || session.cwd === cwd) });

const session = (id: string, overrides: Partial<SessionView> = {}): SessionView => ({ ...SESSION, id, latestRunId: `run-of-${id}`, latestRunAt: 1, ...overrides });

const HERE = '/work/project';

const FOLDERS_EXIST = async (): Promise<boolean> => true;

describe('the reopen command (9.1)', () => {
  it('is momonga --resume with the full id', () => {
    expect(reopenSessionCommand('0123456789abcdef')).toBe('momonga --resume 0123456789abcdef');
  });

  it('opens the session with exactly that id', async () => {
    const sessions = stored([session('0123456789abcdef'), session('0123456789abcdef-2')]);

    expect((await resolveSession(sessions, HERE, '0123456789abcdef', 'linux', FOLDERS_EXIST)).id).toBe('0123456789abcdef');
  });

  it('opens the one session a prefix of at least 8 characters names', async () => {
    const sessions = stored([session('0123456789abcdef'), session('fedcba9876543210')]);

    expect((await resolveSession(sessions, HERE, '01234567', 'linux', FOLDERS_EXIST)).id).toBe('0123456789abcdef');
  });

  it('refuses an id no session has, and a prefix shorter than 8 characters', async () => {
    const sessions = stored([session('0123456789abcdef')]);

    await expect(resolveSession(sessions, HERE, 'ffffffff', 'linux', FOLDERS_EXIST)).rejects.toThrow(new SessionRefused('No session has the id ffffffff.'));
    await expect(resolveSession(sessions, HERE, '0123456', 'linux', FOLDERS_EXIST)).rejects.toThrow(new SessionRefused('No session has the id 0123456. A shortened id needs at least 8 characters.'));
  });

  it('refuses an ambiguous prefix with the matching ids', async () => {
    const sessions = stored([session('0123456789abcdef'), session('0123456700000000'), session('fedcba9876543210')]);

    await expect(resolveSession(sessions, HERE, '01234567', 'linux', FOLDERS_EXIST)).rejects.toThrow(new SessionRefused('01234567 matches more than one session: 0123456789abcdef, 0123456700000000'));
  });

  it('opens the one session of this folder a prefix names, whatever sessions of other folders share it, after one read of the list', async () => {
    const lists: (string | undefined)[] = [];
    const all = [session('0123456789abcdef'), session('0123456700000000', { cwd: '/work/other' })];
    const sessions = { listSessions: async (cwd?: string) => (lists.push(cwd), all.filter((each) => cwd === undefined || each.cwd === cwd)) };

    expect((await resolveSession(sessions, HERE, '01234567', 'linux', FOLDERS_EXIST)).id).toBe('0123456789abcdef');
    expect(lists).toEqual([HERE]);
  });

  it('opens the one session of another folder that a full id names, after checking that its folder exists', async () => {
    const asked: string[] = [];
    const sessions = stored([session('0123456789abcdef', { cwd: '/work/other' })]);

    const resolved = await resolveSession(sessions, HERE, '0123456789abcdef', 'linux', async (folder) => (asked.push(folder), true));

    expect(resolved.id).toBe('0123456789abcdef');
    expect(resolved.cwd).toBe('/work/other');
    expect(asked).toEqual(['/work/other']);
  });

  it('opens the one session of another folder that a unique prefix of at least 8 characters names', async () => {
    const sessions = stored([session('0123456789abcdef', { cwd: '/work/other' }), session('fedcba9876543210', { cwd: '/work/third' })]);

    const resolved = await resolveSession(sessions, HERE, '01234567', 'linux', FOLDERS_EXIST);

    expect(resolved.id).toBe('0123456789abcdef');
    expect(resolved.cwd).toBe('/work/other');
  });

  it('refuses a session of another folder whose folder no longer exists', async () => {
    const sessions = stored([session('0123456789abcdef', { cwd: '/work/other' })]);

    await expect(resolveSession(sessions, HERE, '01234567', 'linux', async () => false)).rejects.toThrow(new SessionRefused('The folder /work/other of that session no longer exists.'));
  });

  it('refuses a prefix that names sessions of more than one other folder, as today', async () => {
    const sessions = stored([session('0123456789abcdef', { cwd: '/work/other' }), session('0123456700000000', { cwd: '/work/third' })]);

    await expect(resolveSession(sessions, HERE, '01234567', 'linux', FOLDERS_EXIST)).rejects.toThrow(new SessionRefused('01234567 matches more than one session: 0123456789abcdef, 0123456700000000'));
  });

  it('refuses a prefix shorter than 8 characters of a session of another folder, as today', async () => {
    const sessions = stored([session('0123456789abcdef', { cwd: '/work/other' })]);

    await expect(resolveSession(sessions, HERE, '0123456', 'linux', FOLDERS_EXIST)).rejects.toThrow(new SessionRefused('No session has the id 0123456. A shortened id needs at least 8 characters.'));
  });

  it('does not check any folder for a session of this folder', async () => {
    const sessions = stored([session('0123456789abcdef')]);

    const resolved = await resolveSession(sessions, HERE, '01234567', 'linux', async () => {
      throw new Error('the folder of a session of this folder is not checked');
    });

    expect(resolved.cwd).toBe(HERE);
  });
});

describe('the line printed after resuming in another folder (11)', () => {
  it('is Resumed in <folder>.', () => {
    expect(messageOf('resumedInFolder', 'cli', { folder: '/work/other' } as never)).toBe('Resumed in /work/other.');
  });
});

describe('--continue (9.1)', () => {
  it('opens the session of this folder whose run is the latest, whenever the session was made', async () => {
    const sessions = stored([
      session('worked-in-last', { createdAt: 1, latestRunAt: 9 }),
      session('made-last', { createdAt: 3, latestRunAt: 4 }),
      session('empty', { createdAt: 5, latestRunId: null, latestRunAt: null }),
      session('elsewhere', { createdAt: 6, latestRunAt: 10, cwd: '/work/other' }),
    ]);

    expect((await continuedSession(sessions, HERE)).id).toBe('worked-in-last');
  });

  it('refuses when this folder has no session', async () => {
    await expect(continuedSession(stored([session('empty', { latestRunId: null, latestRunAt: null })]), HERE)).rejects.toThrow(new SessionRefused('No session to continue in the folder /work/project.'));
  });
});

describe('a session with a live terminal and no run (terminal-pane H3, D19)', () => {
  const runless = (id: string, createdAt: number, cwd = HERE): SessionView => session(id, { createdAt, cwd, latestRunId: null, latestRunAt: null });

  it('H3 a run-less session is resolved by id', async () => {
    expect((await resolveSession(stored([runless('0123456789abcdef', 1)]), HERE, '01234567', 'linux', FOLDERS_EXIST)).id).toBe('0123456789abcdef');
  });

  it('H4 a run-less session with a live terminal ranks by createdAt against the latest run of the others', async () => {
    const sessions = stored([session('worked', { createdAt: 1, latestRunAt: 9 }), runless('live-later', 10), runless('dead-latest', 20), runless('live-elsewhere', 30, '/work/other')]);
    const live = new Set(['live-later', 'live-elsewhere']);

    expect((await continuedSessionWithTerminal(sessions, HERE, live)).id).toBe('live-later');
    expect((await continuedSessionWithTerminal(stored([session('worked', { createdAt: 1, latestRunAt: 9 }), runless('live-earlier', 5)]), HERE, live.add('live-earlier'))).id).toBe('worked');
  });

  it('refuses when this folder has neither a run nor a live terminal', async () => {
    await expect(continuedSessionWithTerminal(stored([runless('dead', 1)]), HERE, new Set(['other']))).rejects.toThrow(new SessionRefused('No session to continue in the folder /work/project.'));
  });

  it('-p --continue ignores terminals: continuedSession takes no live set and skips a run-less session', async () => {
    expect((await continuedSession(stored([session('worked', { createdAt: 1, latestRunAt: 9 }), runless('live-later', 10)]), HERE)).id).toBe('worked');
  });

  it('the TUI continue applies the typed options to the run-less session it chose', async () => {
    const updates: unknown[] = [];
    const client = { ...stored([runless('live', 10)]), updateSession: async (id: string, update: { model?: string }) => {
      updates.push({ id, update });
      return { ...runless(id, 10), ...(update.model === undefined ? {} : { model: update.model }) };
    } };

    expect((await continuedWithTerminalAsTyped(client, HERE, new Set(['live']), { model: 'other-model' }, 'new')).model).toBe('other-model');
    expect(updates).toEqual([{ id: 'live', update: { model: 'other-model', screen: 'new' } }]);
  });
});
