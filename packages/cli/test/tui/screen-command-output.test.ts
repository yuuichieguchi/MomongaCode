import { describe, expect, it } from 'vitest';
import { rowsOfEntry } from '../../src/tui/screen/entry-rows.ts';
import { ROW_FACTS } from './screen-fakes.ts';

describe('slash command output styling vs background info notes', () => {
  it('keeps background info notes dimmed while rendering command output at normal contrast', () => {
    const dimRows = rowsOfEntry({ kind: 'info', text: 'tools loaded: Read' }, 80, ROW_FACTS);
    expect(dimRows.map((row) => row.spans)).toEqual([[[0, 18, 'dim']]]);

    const outputRows = rowsOfEntry({ kind: 'info', tone: 'output', text: '{"ok":true,"probes":5}' }, 80, ROW_FACTS);
    expect(outputRows.map((row) => row.text)).toEqual(['{"ok":true,"probes":5}']);
    expect(outputRows.map((row) => row.spans)).toEqual([[]]);
  });

  it('highlights /policy verify, /sandbox check, /skills inspect, /trace verify, and /memory verify outputs semantically', () => {
    const text = [
      'policy verification of 4 rule(s) in auto mode with Z3 5.3.3',
      '[PROVED ] Deny precedence (4 rule(s))',
      '[REFUTED] Secret reachability (path)',
      '    counterexample: Read ~/.ssh/id_ed25519',
      '    replay: the decision code agrees (allow)',
      '[NOTES  ] notes on rules that change no decision',
      'Outside the proof:',
      'No rule is refuted',
      'Refuted: the property that secret-reach',
      'sandbox check on darwin (mechanism: seatbelt)',
      '[BLOCKED] Write outside workspace (12 ms)',
      '[LEAKED ] Direct outbound network (deny)',
      '[SKIPPED] Unix domain socket access',
      '[N/A    ] Egress proxy & TLS SNI enforcement',
      '5/5 boundaries verified in 86 ms',
      'folder: /tmp/proj',
      'security: vigil=on, skillGuard=fractional',
      '- deploy-check (project) [contracted]',
      '- helper (user) [plain]',
      'status: valid',
      'status: tampered',
      'checked: 8 (6 valid, 0 tampered)',
      '/sandbox exited with code 1',
    ].join('\n');

    const rows = rowsOfEntry({ kind: 'info', tone: 'output', text }, 120, ROW_FACTS);
    expect(rows[0]?.spans).toEqual([[0, rows[0]!.text.length, 'bold']]);
    expect(rows[1]?.spans).toEqual([[0, 9, 'success'], [0, 9, 'bold']]);
    expect(rows[2]?.spans).toEqual([[0, 9, 'error'], [0, 9, 'bold']]);
    expect(rows[3]?.spans).toEqual([[4, 19, 'accent'], [20, 42, 'error'], [20, 42, 'bold']]);
    expect(rows[4]?.spans).toEqual([[4, 11, 'accent'], [12, 44, 'warning']]);
    expect(rows[5]?.spans).toEqual([[0, 9, 'warning'], [0, 9, 'bold']]);
    expect(rows[6]?.spans).toEqual([[0, 18, 'accent'], [0, 18, 'bold']]);
    expect(rows[7]?.spans).toEqual([[0, 18, 'success'], [0, 18, 'bold']]);
    expect(rows[8]?.spans).toEqual([[0, 39, 'error'], [0, 39, 'bold']]);
    expect(rows[9]?.spans).toEqual([[0, rows[9]!.text.length, 'bold']]);
    expect(rows[10]?.spans).toEqual([[0, 9, 'success'], [0, 9, 'bold']]);
    expect(rows[11]?.spans).toEqual([[0, 9, 'error'], [0, 9, 'bold']]);
    expect(rows[12]?.spans).toEqual([[0, 9, 'warning'], [0, 9, 'bold']]);
    expect(rows[13]?.spans).toEqual([[0, 9, 'warning'], [0, 9, 'bold']]);
    expect(rows[14]?.spans).toEqual([[0, 32, 'success'], [0, 32, 'bold']]);
    expect(rows[15]?.spans).toEqual([[0, 7, 'accent']]);
    expect(rows[16]?.spans).toEqual([[0, 9, 'accent']]);
    expect(rows[17]?.spans).toEqual([[25, 37, 'success'], [25, 37, 'bold']]);
    expect(rows[18]?.spans).toEqual([[16, 23, 'dim']]);
    expect(rows[19]?.spans).toEqual([[0, 7, 'accent'], [8, 13, 'success'], [8, 13, 'bold']]);
    expect(rows[20]?.spans).toEqual([[0, 7, 'accent'], [8, 16, 'error'], [8, 16, 'bold']]);
    expect(rows[21]?.spans).toEqual([[0, 8, 'accent']]);
    expect(rows[22]?.spans).toEqual([[0, 27, 'error'], [0, 27, 'bold']]);
  });

  it('maps inline spans safely across wrapped lines on narrow terminals', () => {
    const rows = rowsOfEntry({ kind: 'info', tone: 'output', text: '[BLOCKED] Write outside' }, 6, ROW_FACTS);
    expect(rows.length).toBeGreaterThan(1);
    expect(rows[0]?.spans).toEqual([[0, rows[0]!.text.length, 'success'], [0, rows[0]!.text.length, 'bold']]);
    expect(rows[1]?.spans).toEqual([[0, 3, 'success'], [0, 3, 'bold']]);
    for (const row of rows) {
      for (const [start, end] of row.spans) {
        expect(start).toBeGreaterThanOrEqual(0);
        expect(end).toBeLessThanOrEqual(row.text.length);
      }
    }
  });
});
