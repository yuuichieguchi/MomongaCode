import { describe, expect, it } from 'vitest';
import type { SessionSummary } from '../../src/tui/session-list.ts';
import { sidebarRowsOf } from '../../src/tui/screen/sidebar.tsx';
import type { SidebarFacts, SidebarRow } from '../../src/tui/screen/sidebar.tsx';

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
  modelLabel: 'model',
  filled: false,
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
