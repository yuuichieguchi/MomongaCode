import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMover } from '../../src/handover/mover.ts';
import type { MoveSurface } from '../../src/handover/mover.ts';
import { HANDOVER_FORMAT, encodeRecord, parseRecord, recordFileOf, recordNameOf } from '../../src/handover/record.ts';
import type { AcpRecord, HandoverRecord, StreamRecord, TuiRecord } from '../../src/handover/record.ts';

const RUN = { run: '/home/u/.momonga/run' };
const HANDOVER = path.join('/home/u/.momonga/run', 'handover');
const COMMON = { format: HANDOVER_FORMAT, fromVersion: '1.2.3', toVersion: '1.2.4', session: 'session-1', lastSeq: { 'run-1': 9 } } as const;

const TUI = { ...COMMON, kind: 'tui', neg: 'kitty', hint: 'shift+enter', size: { columns: 120, rows: 40 }, input: { text: '', cursor: 0, historyIndex: null }, attachments: [], notes: [], clientId: 'client-1' } as unknown as TuiRecord;
const HEADLESS = { ...COMMON, kind: 'headless', runId: 'run-1', output: 'json', verbose: false, clientId: 'client-3' } as unknown as StreamRecord;
const ACP = { ...COMMON, session: 'acp-41', kind: 'acp', initialize: { protocolVersion: 1 }, sessions: ['session-1', 'session-2'], clientIds: ['client-5', 'client-6'], input: '' } as unknown as AcpRecord;

const textOf = (record: HandoverRecord): string => {
  const encoded = encodeRecord(record, { writer: 4242, reader: 4242, namespace: 'single' });
  if (encoded.kind !== 'fits') throw new Error('the record did not fit');
  return encoded.text;
};

const named = recordFileOf as (...given: unknown[]) => string;

describe('the handover record carries the client ids (design §3.3 (e), D18)', () => {
  it.each([
    ['tui', TUI],
    ['headless', HEADLESS],
    ['acp', ACP],
  ] as const)('reads back the client ids of a %s record', (_kind, record) => {
    expect(parseRecord(textOf(record))).toEqual({ kind: 'record', record });
  });

  it('refuses an acp record whose clientIds do not match its sessions in length', () => {
    const uneven = { ...ACP, clientIds: ['client-5'] } as unknown as AcpRecord;
    expect(parseRecord(textOf(uneven)).kind).toBe('refused');
  });
});

describe('the record of a tui or headless client is named by session, kind and clientId (design §3.3 (e), D18)', () => {
  it.each(['tui', 'headless'] as const)('names a %s record <session>.<kind>.<clientId>.json and reads the name back', (kind) => {
    const file = named(RUN, kind, 'session-1', 'client-1');
    expect(file).toBe(path.join(HANDOVER, `session-1.${kind}.client-1.json`));
    expect(recordNameOf(file)).toEqual({ session: 'session-1', kind, clientId: 'client-1' });
  });

  it('gives two terminal UIs of one session two names', () => {
    expect(named(RUN, 'tui', 'session-1', 'client-1')).not.toBe(named(RUN, 'tui', 'session-1', 'client-2'));
  });

});

describe('the mover announces the move before the process is replaced (design §3.3 (e))', () => {
  it('calls the surface\'s announcement once, before replace', async () => {
    const log: string[] = [];
    const mover = createMover({
      version: '1.2.3',
      parties: async () => ({ writer: 4242, reader: 4242, namespace: 'single' }),
      write: () => void log.push('write'),
      remove: () => void log.push('remove'),
      handOver: () => void log.push('hand over'),
      target: (recordFile) => ({ file: '/opt/momonga', args: ['--handover', recordFile], env: {} }),
      replace: (_target, hooks) => {
        log.push('replace');
        hooks.release();
        hooks.relayed(5151);
        return new Promise(() => undefined);
      },
    });
    const surface = {
      surface: 'tui',
      kept: () => ({ kind: 'sessions', sessionIds: ['session-1'] }),
      recordFile: () => path.join(HANDOVER, 'session-1.tui.client-1.json'),
      quiet: () => true,
      snapshot: () => TUI,
      terminal: () => undefined,
      suspend: async () => void log.push('suspend'),
      release: () => void log.push('release'),
      resume: () => void log.push('resume'),
      say: () => undefined,
      announceMove: async () => void log.push('announce'),
    } as unknown as MoveSurface;
    mover.attach(surface);
    void mover.learned('1.2.4', 'live');
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    expect(log.filter((entry) => entry === 'announce')).toEqual(['announce']);
    expect(log.indexOf('announce')).toBeLessThan(log.indexOf('replace'));
  });
});
