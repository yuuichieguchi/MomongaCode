import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { ConfigError } from '@momonga/config';
import { CLIENT_ID_HEADER } from '@momonga/protocol';
import type * as runtime from '@momonga/runtime';
import { TerminalStartError } from '../../src/terminal-start-error.ts';
import { PERSON_CAPABILITY_TEST_HEADER, personCapabilityFileOf, startService } from './helpers.ts';
import type { JsonResponse } from './helpers.ts';

const PLACE: runtime.TerminalPlace = { terminalId: 't1', sessionId: 's1', socket: '/run/terminal-host-v2.0.0.sock', version: '2.0.0' };
const VIEW = { terminalId: 't1', socket: '/run/terminal-host-v2.0.0.sock', version: '2.0.0' };
const SIZE = { cols: 80, rows: 24 };
const WINDOWS_TEXT = 'The terminal pane is not available on Windows yet';

const refused = (what: string) => () => Promise.reject(new Error(`this test does not ${what}`));

const fakePort = (overrides: Partial<runtime.TerminalPort> = {}): runtime.TerminalPort => ({
  find: vi.fn(overrides.find ?? refused('find')),
  findAll: vi.fn(overrides.findAll ?? refused('find all')),
  all: vi.fn(overrides.all ?? refused('list')),
  open: vi.fn(overrides.open ?? refused('open')),
  close: vi.fn(overrides.close ?? refused('close')),
});

const errorOf = (response: JsonResponse) => ({ status: response.status, error: response.json?.error });

const withSession = async (terminal: runtime.TerminalPort, platform: NodeJS.Platform = 'darwin') => {
  const env = await startService({ fakeTimers: true, terminal, platform });
  const session = await env.createSession();
  return { env, session };
};

describe('POST /v1/sessions/:id/terminal (table P)', () => {
  it('P2 a client record never issued is refused before the handler runs', async () => {
    const terminal = fakePort();
    const { env, session } = await withSession(terminal);
    const response = await env.http('POST', `/v1/sessions/${session.id}/terminal`, { body: SIZE, headers: { [CLIENT_ID_HEADER]: 'never-issued' } });
    expect(errorOf(response)).toMatchObject({ status: 404, error: { code: 'client_unknown' } });
    expect(terminal.open).not.toHaveBeenCalled();
  });

  it('P6 unknown session', async () => {
    const terminal = fakePort();
    const env = await startService({ fakeTimers: true, terminal });
    expect(errorOf(await env.http('POST', '/v1/sessions/nope/terminal', { body: SIZE }))).toEqual({ status: 404, error: { type: 'not_found', code: 'not_found', message: 'session nope does not exist' } });
    expect(terminal.open).not.toHaveBeenCalled();
  });

  it.for([
    ['a missing body', {}, 415],
    ['an empty object', { body: {} }, 400],
    ['a body that is not JSON', { raw: '{', contentType: 'application/json' }, 400],
    ['a wrong media type', { raw: '{}', contentType: 'text/plain' }, 415],
    ['a body too large', { body: { cols: 80, rows: 24, pad: 'x'.repeat(4 * 1024 * 1024) } }, 413],
    ['cols zero', { body: { cols: 0, rows: 24 } }, 400],
    ['rows over 65535', { body: { cols: 80, rows: 65_536 } }, 400],
  ] as const)('P7 each invalid body: %s', async ([, init, status]) => {
    const terminal = fakePort();
    const { env, session } = await withSession(terminal);
    expect((await env.http('POST', `/v1/sessions/${session.id}/terminal`, init)).status).toBe(status);
    expect(terminal.open).not.toHaveBeenCalled();
  });

  it('P7 a dimension out of range is named in the message validateBody gives', async () => {
    const { env, session } = await withSession(fakePort());
    const { error } = errorOf(await env.http('POST', `/v1/sessions/${session.id}/terminal`, { body: { cols: 80, rows: 0 } }));
    expect(error).toMatchObject({ type: 'invalid_request', code: 'invalid_request' });
    expect(error.message).toContain('/rows');
  });

  it('P8 windows: terminal_unsupported_platform, nothing looked up or launched', async () => {
    const terminal = fakePort();
    const { env, session } = await withSession(terminal, 'win32');
    expect(errorOf(await env.http('POST', `/v1/sessions/${session.id}/terminal`, { body: SIZE }))).toEqual({ status: 501, error: { type: 'server_error', code: 'terminal_unsupported_platform', message: WINDOWS_TEXT } });
    expect(terminal.open).not.toHaveBeenCalled();
  });

  it('P9 an existing terminal is returned as it is, without notices', async () => {
    const { env, session } = await withSession(fakePort({ open: async () => ({ place: PLACE, existing: true }) }));
    const response = await env.http('POST', `/v1/sessions/${session.id}/terminal`, { body: SIZE });
    expect({ status: response.status, body: response.json }).toEqual({ status: 200, body: { terminal: VIEW } });
  });

  it('P10 no terminal goes on to create: the port gets the session and the size', async () => {
    const open = vi.fn(async () => ({ place: PLACE, existing: false }));
    const { env, session } = await withSession(fakePort({ open }));
    await env.http('POST', `/v1/sessions/${session.id}/terminal`, { body: SIZE });
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ id: session.id }), SIZE, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it('P11 a failing lookup is a 500, logged', async () => {
    const failure = new Error('readdir EIO');
    const { env, session } = await withSession(fakePort({ open: () => Promise.reject(failure) }));
    expect(errorOf(await env.http('POST', `/v1/sessions/${session.id}/terminal`, { body: SIZE }))).toMatchObject({ status: 500, error: { code: 'internal_error' } });
    expect(env.errors).toEqual([failure]);
  });

  it.for([
    ['P12 no shell', 'Bash needs bash at /bin/bash or /usr/bin/bash; install bash'],
    ['P13 settings error', 'settings.json is not valid JSON'],
    ['P20 create refused by the host', 'the program ended with status 127 before the terminal started'],
  ] as const)('%s: terminal_start_failed with the cause', async ([, cause]) => {
    const { env, session } = await withSession(fakePort({ open: () => Promise.reject(new TerminalStartError(cause)) }));
    expect(errorOf(await env.http('POST', `/v1/sessions/${session.id}/terminal`, { body: SIZE }))).toEqual({ status: 502, error: { type: 'server_error', code: 'terminal_start_failed', message: `Could not start a terminal: ${cause}` } });
    expect(env.errors).toEqual([]);
  });

  it('P14 unexpected launch error: 500, logged', async () => {
    const failure = new ConfigError('not mapped by the route');
    const { env, session } = await withSession(fakePort({ open: () => Promise.reject(failure) }));
    expect((await env.http('POST', `/v1/sessions/${session.id}/terminal`, { body: SIZE })).status).toBe(500);
    expect(env.errors).toEqual([failure]);
  });

  it('P15 abort before create: the abort of the request reaches the port and nothing is logged', async () => {
    const reached = Promise.withResolvers<AbortSignal>();
    const ended = Promise.withResolvers<void>();
    const open = (_session: unknown, _size: unknown, io: { signal: AbortSignal }) =>
      new Promise<runtime.OpenedTerminal>((_, reject) => {
        reached.resolve(io.signal);
        io.signal.addEventListener('abort', () => {
          reject(io.signal.reason);
          ended.resolve();
        });
      });
    const { env, session } = await withSession(fakePort({ open }));
    const controller = new AbortController();
    const asked = env.service.askAsPerson('POST', `/v1/sessions/${session.id}/terminal`, SIZE, controller.signal).catch((error: unknown) => error);
    const signal = await reached.promise;
    const reason = new Error('gone');
    controller.abort(reason);
    await ended.promise;
    expect(signal.reason).toBe(reason);
    await asked;
    expect(env.errors).toEqual([]);
  });

  it('P15 a client that disconnects aborts the handler\'s signal', async () => {
    const reached = Promise.withResolvers<AbortSignal>();
    const aborted = Promise.withResolvers<void>();
    const open = (_session: unknown, _size: unknown, io: { signal: AbortSignal }) =>
      new Promise<runtime.OpenedTerminal>((_, reject) => {
        reached.resolve(io.signal);
        io.signal.addEventListener('abort', () => {
          reject(io.signal.reason);
          aborted.resolve();
        });
      });
    const { env, session } = await withSession(fakePort({ open }));
    const controller = new AbortController();
    const request = env.client
      .request({
        method: 'POST',
        path: `/v1/sessions/${session.id}/terminal`,
        headers: { 'content-type': 'application/json', [PERSON_CAPABILITY_TEST_HEADER]: fs.readFileSync(personCapabilityFileOf(env.layout.home), 'utf8') },
        body: JSON.stringify(SIZE),
        signal: controller.signal,
      })
      .catch((error: unknown) => error);
    const signal = await reached.promise;
    controller.abort();
    await request;
    await aborted.promise;
    expect(signal.aborted).toBe(true);
    expect(env.errors).toEqual([]);
  });

  it('P16 the close signal aborts: 500, logged', async () => {
    const reached = Promise.withResolvers<void>();
    const open = (_session: unknown, _size: unknown, io: { signal: AbortSignal }) =>
      new Promise<runtime.OpenedTerminal>((_, reject) => {
        io.signal.addEventListener('abort', () => reject(io.signal.reason));
        reached.resolve();
      });
    const { env, session } = await withSession(fakePort({ open }));
    const response = env.service.askAsPerson('POST', `/v1/sessions/${session.id}/terminal`, SIZE, new AbortController().signal);
    await reached.promise;
    const closing = env.closeService();
    expect((await response).status).toBe(500);
    await closing;
    expect(env.errors).toHaveLength(1);
  });

  it('P18 created: the terminal and the notices of a create; unprotected exactly when the launch had it', async () => {
    const opened: runtime.OpenedTerminal[] = [
      { place: PLACE, existing: false },
      { place: PLACE, existing: false, unprotected: 'bubblewrap is not installed' },
    ];
    const { env, session } = await withSession(fakePort({ open: async () => opened.shift() ?? Promise.reject(new Error('asked once too often')) }));
    expect((await env.http('POST', `/v1/sessions/${session.id}/terminal`, { body: SIZE })).json).toEqual({ terminal: VIEW, notices: { rules: true } });
    expect((await env.http('POST', `/v1/sessions/${session.id}/terminal`, { body: SIZE })).json).toEqual({ terminal: VIEW, notices: { rules: true, unprotected: 'bubblewrap is not installed' } });
  });

  it('P19 created by another request carries no notices', async () => {
    const { env, session } = await withSession(fakePort({ open: async () => ({ place: PLACE, existing: true }) }));
    expect((await env.http('POST', `/v1/sessions/${session.id}/terminal`, { body: SIZE })).json).toEqual({ terminal: VIEW });
  });
});

describe('GET /v1/sessions/:id/terminal (table G)', () => {
  it('G2 GET unknown session', async () => {
    const env = await startService({ fakeTimers: true, terminal: fakePort() });
    expect((await env.http('GET', '/v1/sessions/nope/terminal')).status).toBe(404);
  });

  it('G3 GET windows', async () => {
    const terminal = fakePort({ find: async () => PLACE });
    const { env, session } = await withSession(terminal, 'win32');
    expect((await env.http('GET', `/v1/sessions/${session.id}/terminal`)).json).toEqual({ terminal: null });
    expect(terminal.find).not.toHaveBeenCalled();
  });

  it('G4 GET none', async () => {
    const { env, session } = await withSession(fakePort({ find: async () => undefined }));
    const response = await env.http('GET', `/v1/sessions/${session.id}/terminal`);
    expect({ status: response.status, body: response.json }).toEqual({ status: 200, body: { terminal: null } });
  });

  it('G5 GET found', async () => {
    const find = vi.fn(async () => PLACE);
    const { env, session } = await withSession(fakePort({ find }));
    expect((await env.http('GET', `/v1/sessions/${session.id}/terminal`)).json).toEqual({ terminal: VIEW });
    expect(find).toHaveBeenCalledWith(session.id, expect.any(AbortSignal));
  });

  it('G7 GET lookup failure', async () => {
    const failure = new Error('readdir EIO');
    const { env, session } = await withSession(fakePort({ find: () => Promise.reject(failure) }));
    expect((await env.http('GET', `/v1/sessions/${session.id}/terminal`)).status).toBe(500);
    expect(env.errors).toEqual([failure]);
  });
});

describe('DELETE /v1/sessions/:id/terminal (table D)', () => {
  it('D2 DELETE unknown session', async () => {
    const env = await startService({ fakeTimers: true, terminal: fakePort() });
    expect((await env.http('DELETE', '/v1/sessions/nope/terminal')).status).toBe(404);
  });

  it('D3 DELETE none', async () => {
    const { env, session } = await withSession(fakePort({ close: async () => false }));
    expect((await env.http('DELETE', `/v1/sessions/${session.id}/terminal`)).json).toEqual({ closed: false });
    const windows = fakePort({ close: async () => true });
    const other = await withSession(windows, 'win32');
    expect((await other.env.http('DELETE', `/v1/sessions/${other.session.id}/terminal`)).json).toEqual({ closed: false });
    expect(windows.close).not.toHaveBeenCalled();
  });

  it('D4 DELETE found: closed', async () => {
    const close = vi.fn(async () => true);
    const { env, session } = await withSession(fakePort({ close }));
    const response = await env.http('DELETE', `/v1/sessions/${session.id}/terminal`);
    expect({ status: response.status, body: response.json }).toEqual({ status: 200, body: { closed: true } });
    expect(close).toHaveBeenCalledWith(session.id, expect.any(AbortSignal));
  });
});

describe('GET /v1/terminals (table T)', () => {
  it('T2 GET terminals none', async () => {
    const env = await startService({ fakeTimers: true, terminal: fakePort({ all: async () => [] }) });
    expect((await env.http('GET', '/v1/terminals')).json).toEqual({ terminals: [] });
    const windows = fakePort({ all: async () => [PLACE] });
    const other = await startService({ fakeTimers: true, terminal: windows, platform: 'win32' });
    expect((await other.http('GET', '/v1/terminals')).json).toEqual({ terminals: [] });
    expect(windows.all).not.toHaveBeenCalled();
  });

  it('T3 GET terminals', async () => {
    const other = { terminalId: 't2', sessionId: 's2', socket: '/run/terminal-host-v1.0.0.sock', version: '1.0.0' };
    const env = await startService({ fakeTimers: true, terminal: fakePort({ all: async () => [PLACE, other] }) });
    const response = await env.http('GET', '/v1/terminals');
    expect({ status: response.status, body: response.json }).toEqual({ status: 200, body: { terminals: [{ sessionId: 's1', ...VIEW }, other] } });
  });
});
