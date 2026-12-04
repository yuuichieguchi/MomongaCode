import { describe, expect, it } from 'vitest';
import type { SessionSummary } from '../../src/tui/session-list.ts';
import { sidebarRowsOf, sidebarSectionsOf } from '../../src/tui/screen/sidebar.tsx';
import type { SidebarFacts, SidebarRow } from '../../src/tui/screen/sidebar.tsx';
import type { Subagent } from '../../src/tui/transcript.ts';

const summary = (id: string, createdAt: number, firstPrompt: string): SessionSummary => ({ id, createdAt, runs: 1, firstPrompt });

const NEWEST = summary('s-new', 3000, 'third task');
const MIDDLE = summary('s-mid', 2000, 'second task');
const OLDEST = summary('s-old', 1000, 'first task');
const LISTED = [NEWEST, MIDDLE, OLDEST];

const factsOf = (overrides: Partial<SidebarFacts>): SidebarFacts => ({
  width: 30,
  rows: 30,
  folder: 'project',
  currentSessionId: undefined,
  currentCreatedAt: undefined,
  currentTitle: undefined,
  currentLive: false,
  currentHasRuns: false,
  sessions: LISTED,
  subagents: [],
  shownAgentId: undefined,
  version: '0.5.1',
  filled: false,
  scroll: { sessions: 0, agents: 0 },
  ...overrides,
});

const sessionRowsOf = (rows: readonly SidebarRow[]): SidebarRow[] => rows.filter((row) => row.target?.kind === 'session');

const idsOf = (rows: readonly SidebarRow[]): string[] => sessionRowsOf(rows).map((row) => (row.target?.kind === 'session' ? row.target.id : ''));

describe('the sessions of the sidebar keep the newest-first order whichever one is open', () => {
  it('lists the sessions newest first when none of them is open', () => {
    expect(idsOf(sidebarRowsOf(factsOf({})))).toEqual(['s-new', 's-mid', 's-old']);
  });

  it.each([
    ['the newest', NEWEST],
    ['the middle', MIDDLE],
    ['the oldest', OLDEST],
  ])('keeps %s session in its own place when it is open, marked as selected and live there', (_, open) => {
    const rows = sessionRowsOf(sidebarRowsOf(factsOf({ currentSessionId: open.id, currentCreatedAt: open.createdAt, currentTitle: open.firstPrompt, currentLive: true, currentHasRuns: true })));
    expect(rows.map((row) => (row.target?.kind === 'session' ? row.target.id : ''))).toEqual(['s-new', 's-mid', 's-old']);
    expect(rows.map((row) => row.left)).toEqual(['third task', 'second task', 'first task']);
    expect(rows.map((row) => row.selected === true)).toEqual(LISTED.map((session) => session.id === open.id));
    expect(rows.map((row) => row.right)).toEqual(LISTED.map((session) => (session.id === open.id ? '●' : undefined)));
  });

  it('places an open session the list does not hold yet by when it was created: a new conversation is the newest', () => {
    const rows = sidebarRowsOf(factsOf({ currentSessionId: 's-fresh', currentCreatedAt: 4000, currentTitle: 'fresh task', currentLive: true, currentHasRuns: true }));
    expect(idsOf(rows)).toEqual(['s-fresh', 's-new', 's-mid', 's-old']);
    expect(sessionRowsOf(rows)[0]).toMatchObject({ left: 'fresh task', selected: true, right: '●' });
  });

  it('places an older open session the list does not hold yet at its own place, not on top', () => {
    const rows = sidebarRowsOf(factsOf({ currentSessionId: 's-between', currentCreatedAt: 1500, currentTitle: 'between task', currentHasRuns: true }));
    expect(idsOf(rows)).toEqual(['s-new', 's-mid', 's-between', 's-old']);
  });

  it('shows no row for an open session that has no run and no title, as before', () => {
    expect(idsOf(sidebarRowsOf(factsOf({ currentSessionId: 's-empty', currentCreatedAt: 4000 })))).toEqual(['s-new', 's-mid', 's-old']);
  });

  it('shows one selected row, no duplicate, for an open session with no run that the list holds for its live terminal', () => {
    const live: SessionSummary = { id: 's-live', createdAt: 2500, runs: 0, firstPrompt: '' };
    const rows = sessionRowsOf(sidebarRowsOf(factsOf({ sessions: [NEWEST, live, MIDDLE, OLDEST], currentSessionId: 's-live', currentCreatedAt: 2500, currentLive: true })));
    expect(rows.map((row) => (row.target?.kind === 'session' ? row.target.id : ''))).toEqual(['s-new', 's-live', 's-mid', 's-old']);
    expect(rows.map((row) => row.selected === true)).toEqual([false, true, false, false]);
  });

  it('shows only the sessions that fit, newest first, so an open session past the fit has no row', () => {
    const many = Array.from({ length: 40 }, (_, index) => summary(`s-${index}`, 10_000 - index, `task ${index}`));
    const open = many[35];
    const rows = sidebarRowsOf(factsOf({ rows: 20, sessions: many, currentSessionId: open?.id, currentCreatedAt: open?.createdAt, currentTitle: open?.firstPrompt, currentHasRuns: true }));
    const shown = idsOf(rows);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown).toEqual(many.slice(0, shown.length).map((session) => session.id));
    expect(shown).not.toContain(open?.id);
  });
});

const FORTY = Array.from({ length: 40 }, (_, index) => summary(`s-${index}`, 10_000 - index, `task ${index}`));
const subagentsOf = (count: number): Subagent[] => Array.from({ length: count }, (_, index) => ({ runId: `a-${index}`, agent: `agent${index}`, title: `doing ${index}`, startedAt: index, awaitingApproval: false }));
const lefts = (rows: readonly SidebarRow[]): string[] => rows.map((row) => row.left);
const marksOf = (rows: readonly SidebarRow[]): string[] => rows.flatMap((row) => (row.left.startsWith('↑') || row.left.startsWith('↓') ? [row.left] : []));

const SHORT_ROWS = 24;
const SHORT_VERSION_ROW = SHORT_ROWS - 2;
const SHORT_BODY = SHORT_VERSION_ROW - 2 - 6 - 3;

describe('the sidebar sections scroll on their own', () => {
  it('draws everything as before when it all fits: no marks, Agents right under the sessions', () => {
    const rows = sidebarRowsOf(factsOf({}));
    const expected = Array.from({ length: 30 }, () => '');
    expected[1] = 'MomongaCode';
    expected[3] = '+  New conversation';
    expected[4] = '◇  Settings';
    expected[6] = 'Sessions in project';
    expected[7] = 'third task';
    expected[8] = 'second task';
    expected[9] = 'first task';
    expected[11] = 'Agents';
    expected[12] = '◆  main';
    expected[28] = 'v0.5.1';
    expect(lefts(rows)).toEqual(expected);
    expect(marksOf(rows)).toEqual([]);
  });

  it('shows the first sessions and how many are below when the sessions overflow, and keeps the Agents section', () => {
    expect(SHORT_BODY).toBe(11);
    const rows = sidebarRowsOf(factsOf({ rows: SHORT_ROWS, sessions: FORTY }));
    expect(rows[6]?.left).toBe('Sessions in project');
    expect(lefts(rows.slice(7, 16))).toEqual(FORTY.slice(0, 9).map((session) => session.firstPrompt));
    expect(rows[16]).toMatchObject({ left: '↓ 31 more below', dim: true, target: { kind: 'more', section: 'sessions', direction: 'down' } });
    expect(rows[17]?.left).toBe('');
    expect(rows[18]?.left).toBe('Agents');
    expect(rows[19]?.left).toBe('◆  main');
    expect(rows[22]?.left).toBe('v0.5.1');
    expect(marksOf(rows)).toEqual(['↓ 31 more below']);
  });

  it('shows marks on both sides when the Sessions section is scrolled to the middle', () => {
    const rows = sidebarRowsOf(factsOf({ rows: SHORT_ROWS, sessions: FORTY, scroll: { sessions: 12, agents: 0 } }));
    expect(rows[7]).toMatchObject({ left: '↑ 12 more above', dim: true, target: { kind: 'more', section: 'sessions', direction: 'up' } });
    expect(lefts(rows.slice(8, 16))).toEqual(FORTY.slice(12, 20).map((session) => session.firstPrompt));
    expect(rows[16]).toMatchObject({ left: '↓ 20 more below', dim: true, target: { kind: 'more', section: 'sessions', direction: 'down' } });
    expect(rows[18]?.left).toBe('Agents');
  });

  it('shows the last page when the stored top is past the end', () => {
    const rows = sidebarRowsOf(factsOf({ rows: SHORT_ROWS, sessions: FORTY, scroll: { sessions: 999, agents: 0 } }));
    expect(rows[7]).toMatchObject({ left: '↑ 31 more above', target: { kind: 'more', section: 'sessions', direction: 'up' } });
    expect(lefts(rows.slice(8, 17))).toEqual(FORTY.slice(31).map((session) => session.firstPrompt));
    expect(marksOf(rows)).toEqual(['↑ 31 more above']);
    expect(rows[18]?.left).toBe('Agents');
  });

  it('gives the Agents at most half of the body rows, with their own marks, and the Sessions the rest', () => {
    const rows = sidebarRowsOf(factsOf({ rows: SHORT_ROWS, subagents: subagentsOf(15) }));
    expect(lefts(rows.slice(6, 17))).toEqual([
      'Sessions in project',
      'third task',
      'second task',
      'first task',
      '',
      'Agents',
      '◆  main',
      '◇  agent0: doing 0',
      '◇  agent1: doing 1',
      '◇  agent2: doing 2',
      '↓ 12 more below',
    ]);
    expect(rows[16]).toMatchObject({ dim: true, target: { kind: 'more', section: 'agents', direction: 'down' } });
    expect(marksOf(rows)).toEqual(['↓ 12 more below']);
  });

  it('scrolls each section without moving the other', () => {
    const base = { rows: SHORT_ROWS, sessions: FORTY, subagents: subagentsOf(15) };
    const at = (sessions: number, agents: number) => lefts(sidebarRowsOf(factsOf({ ...base, scroll: { sessions, agents } })));
    expect(at(0, 0).slice(6, 20)).toEqual([
      'Sessions in project',
      'task 0',
      'task 1',
      'task 2',
      'task 3',
      'task 4',
      '↓ 35 more below',
      '',
      'Agents',
      '◆  main',
      '◇  agent0: doing 0',
      '◇  agent1: doing 1',
      '◇  agent2: doing 2',
      '↓ 12 more below',
    ]);
    expect(at(0, 8).slice(6, 14)).toEqual(at(0, 0).slice(6, 14));
    expect(at(0, 8).slice(14, 20)).toEqual(['Agents', '↑ 8 more above', '◇  agent7: doing 7', '◇  agent8: doing 8', '◇  agent9: doing 9', '↓ 5 more below']);
    expect(at(20, 0).slice(14, 20)).toEqual(at(0, 0).slice(14, 20));
    expect(at(20, 0).slice(6, 14)).toEqual(['Sessions in project', '↑ 20 more above', 'task 20', 'task 21', 'task 22', 'task 23', '↓ 16 more below', '']);
  });

  it('shrinks each section to its heading and one row on a very short terminal, with no marks', () => {
    const rows = sidebarRowsOf(factsOf({ rows: 15, sessions: FORTY, subagents: subagentsOf(15), scroll: { sessions: 5, agents: 3 } }));
    expect(lefts(rows.slice(6, 14))).toEqual(['Sessions in project', 'task 5', '', 'Agents', '◇  agent2: doing 2', '', '', 'v0.5.1']);
    expect(marksOf(rows)).toEqual([]);
  });

  it('tells per section how many items it has, how many rows it gives them, and the top it shows', () => {
    expect(sidebarSectionsOf(factsOf({ rows: SHORT_ROWS, sessions: FORTY, scroll: { sessions: 999, agents: 4 } }))).toEqual({
      sessions: { count: 40, capacity: 10, top: 31 },
      agents: { count: 1, capacity: 1, top: 0 },
    });
    expect(sidebarSectionsOf(factsOf({ rows: SHORT_ROWS, sessions: FORTY, subagents: subagentsOf(15), scroll: { sessions: 12, agents: 2 } }))).toEqual({
      sessions: { count: 40, capacity: 6, top: 12 },
      agents: { count: 16, capacity: 5, top: 2 },
    });
  });
});

describe('background and awaiting indicators in sidebar sessions', () => {
  it('shows ● for running background sessions and ! for awaiting sessions, with live sessionActivity taking precedence', () => {
    const bgRun: SessionSummary = { id: 's-bg-run', createdAt: 3000, runs: 1, firstPrompt: 'bg run', activity: 'running' };
    const bgWait: SessionSummary = { id: 's-bg-wait', createdAt: 2000, runs: 1, firstPrompt: 'bg wait', activity: 'running' };
    const open: SessionSummary = { id: 's-open', createdAt: 1000, runs: 1, firstPrompt: 'open session' };
    const rows = sessionRowsOf(
      sidebarRowsOf(
        factsOf({
          sessions: [bgRun, bgWait, open],
          currentSessionId: open.id,
          currentCreatedAt: open.createdAt,
          currentTitle: open.firstPrompt,
          currentLive: true,
          currentAwaiting: true,
          currentHasRuns: true,
          sessionActivity: new Map([['s-bg-wait', 'waiting']]),
        }),
      ),
    );
    expect(rows.map((row) => ({ id: row.target?.kind === 'session' ? row.target.id : '', right: row.right, rightToken: row.rightToken }))).toEqual([
      { id: 's-bg-run', right: '●', rightToken: 'accent' },
      { id: 's-bg-wait', right: '!', rightToken: 'accent' },
      { id: 's-open', right: '!', rightToken: 'accent' },
    ]);
  });
});

describe('sidebar bottom version row', () => {
  it('shows v<version> as passive dim text at rows - 2', () => {
    const rows = sidebarRowsOf(factsOf({ rows: 20, version: '0.5.1' }));
    expect(rows[18]).toEqual({ left: 'v0.5.1', dim: true });
  });

  it('leaves rows - 2 blank when version is undefined or empty', () => {
    expect(sidebarRowsOf(factsOf({ rows: 20, version: undefined }))[18]).toEqual({ left: '' });
    expect(sidebarRowsOf(factsOf({ rows: 20, version: '' }))[18]).toEqual({ left: '' });
  });

  it('keeps the title row intact and skips the version row when rows <= 3', () => {
    const rows = sidebarRowsOf(factsOf({ rows: 3, version: '0.5.1' }));
    expect(rows[1]?.left).toBe('MomongaCode');
    expect(rows.some((row) => row.left.includes('0.5.1'))).toBe(false);
  });

  it('sanitizes control sequences in version', () => {
    const rows = sidebarRowsOf(factsOf({ rows: 20, version: '0.5.1\u001b[31m\n-evil' }));
    expect(rows[18]?.left).toBe('v0.5.1\\u001b[31m\\u000a-evil');
  });
});
