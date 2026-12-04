import { Box, Text } from 'ink';
import { escapeTerminalLine } from '@momonga/protocol';
import type { SessionActivity, SessionSummary } from '../session-list.ts';
import type { Subagent } from '../transcript.ts';
import type { ViewTarget } from './subagents.tsx';
import { spanAt, topFor } from '../select.tsx';
import { fillOf, selectionOver, styleOf } from './theme.ts';
import { cutToWidth, displayWidth } from './wrap.ts';

export type SidebarAction = 'new' | 'resume' | 'settings';

export type SidebarSectionName = 'sessions' | 'agents';

export type SidebarTarget =
  | { readonly kind: 'action'; readonly action: SidebarAction }
  | { readonly kind: 'session'; readonly id: string }
  | { readonly kind: 'agent'; readonly target: ViewTarget }
  | { readonly kind: 'more'; readonly section: SidebarSectionName; readonly direction: 'up' | 'down' };

export type SidebarRow = {
  readonly left: string;
  readonly right?: string;
  readonly rightToken?: 'accent' | 'dim';
  readonly bold?: boolean;
  readonly dim?: boolean;
  readonly selected?: boolean;
  readonly target?: SidebarTarget;
};

export type SidebarScroll = { readonly sessions: number; readonly agents: number };

export type SidebarFacts = {
  readonly width: number;
  readonly rows: number;
  readonly folder: string;
  readonly currentSessionId: string | undefined;
  readonly currentCreatedAt: number | undefined;
  readonly currentTitle: string | undefined;
  readonly currentLive: boolean;
  readonly currentAwaiting?: boolean;
  readonly currentHasRuns: boolean;
  readonly sessions: readonly SessionSummary[];
  readonly sessionActivity?: ReadonlyMap<string, SessionActivity>;
  readonly subagents: readonly Subagent[];
  readonly shownAgentId: string | undefined;
  readonly version: string | undefined;
  readonly filled: boolean;
  readonly scroll: SidebarScroll;
};

export type SidebarSection = { readonly count: number; readonly capacity: number; readonly top: number };

export type SidebarTargetEntry = { readonly target: SidebarTarget; readonly section: 'fixed' | SidebarSectionName; readonly index: number };

const SIDEBAR_TITLE = 'MomongaCode';
const SEARCH_GLYPH = '⌕';
const LIVE_DOT = '●';
const WAITING_MARK = '!';
const SESSIONS_HEADING_ROW = 6;
const MARKS_MIN_ROWS = 3;

const ACTIONS: readonly { readonly label: string; readonly action: SidebarAction }[] = [
  { label: '+  New conversation', action: 'new' },
  { label: '◇  Settings', action: 'settings' },
];

const SEARCH_TARGET: SidebarTarget = { kind: 'action', action: 'resume' };

const FIXED_TARGETS: readonly SidebarTarget[] = [SEARCH_TARGET, ...ACTIONS.map((item) => ({ kind: 'action', action: item.action }) as const)];

type SessionItem = { readonly id: string; readonly title: string; readonly selected: boolean; readonly activity: SessionActivity | undefined };
type AgentItem = { readonly label: string; readonly active: boolean; readonly target: ViewTarget };

export const openSessionIndexOf = (sessions: readonly SessionSummary[], id: string, createdAt: number | undefined): number => {
  const listed = sessions.findIndex((session) => session.id === id);
  if (listed !== -1) return listed;
  const before = createdAt === undefined ? -1 : sessions.findIndex((session) => session.createdAt < createdAt);
  return before === -1 ? sessions.length : before;
};

const sessionItemsOf = (facts: SidebarFacts): SessionItem[] => {
  const { currentSessionId, currentCreatedAt, currentTitle, currentLive, currentAwaiting, currentHasRuns, sessions, sessionActivity } = facts;
  const currentActivity: SessionActivity | undefined = currentAwaiting === true ? 'waiting' : currentLive ? 'running' : undefined;
  const openItem = (id: string): SessionItem => ({ id, title: currentTitle || 'Current session', selected: true, activity: currentActivity });
  const items: SessionItem[] = sessions.map((session) =>
    session.id === currentSessionId
      ? openItem(session.id)
      : { id: session.id, title: session.firstPrompt || session.id.slice(0, 8), selected: false, activity: sessionActivity?.get(session.id) ?? session.activity },
  );
  if (currentSessionId !== undefined && !sessions.some((session) => session.id === currentSessionId) && (currentHasRuns || currentTitle !== undefined)) {
    items.splice(openSessionIndexOf(sessions, currentSessionId, currentCreatedAt), 0, openItem(currentSessionId));
  }
  return items;
};

const agentItemsOf = (facts: SidebarFacts): AgentItem[] => [
  { label: `${facts.shownAgentId === undefined ? '◆' : '◇'}  main`, active: facts.shownAgentId === undefined, target: { kind: 'main' } },
  ...facts.subagents.map((subagent) => {
    const doing = subagent.awaitingApproval ? 'waiting for approval' : (subagent.title ?? 'starting');
    const active = facts.shownAgentId === subagent.runId;
    return { label: `${active ? '◆' : '◇'}  ${escapeTerminalLine(subagent.agent)}: ${escapeTerminalLine(doing)}`, active, target: { kind: 'agent', runId: subagent.runId } as const };
  }),
];

type SectionWindow = SidebarSection & { readonly start: number; readonly end: number; readonly marks: boolean; readonly maxTop: number };

const windowOf = (count: number, capacity: number, stored: number): SectionWindow => {
  if (count <= capacity) return { count, capacity, top: 0, start: 0, end: count, marks: false, maxTop: 0 };
  if (capacity < MARKS_MIN_ROWS) {
    const maxTop = Math.max(0, count - capacity);
    const top = Math.max(0, Math.min(stored, maxTop));
    return { count, capacity, top, start: top, end: top + capacity, marks: false, maxTop };
  }
  const span = spanAt(count, stored, capacity);
  return { count, capacity, top: span.start, start: span.start, end: span.end, marks: true, maxTop: count - (capacity - 1) };
};

const capacitiesOf = (rows: number, agentCount: number): { readonly sessions: number; readonly agents: number } => {
  const versionRow = rows - 2;
  const body = versionRow - 2 - SESSIONS_HEADING_ROW - 3;
  if (body <= 0) return { sessions: 0, agents: 0 };
  const agents = Math.min(agentCount, Math.max(1, Math.floor(body / 2)));
  return { sessions: body - agents, agents };
};

type SidebarLayout = {
  readonly sessionItems: readonly SessionItem[];
  readonly agentItems: readonly AgentItem[];
  readonly sessions: SectionWindow;
  readonly agents: SectionWindow;
};

const layoutOf = (facts: SidebarFacts): SidebarLayout => {
  const sessionItems = sessionItemsOf(facts);
  const agentItems = agentItemsOf(facts);
  const capacity = capacitiesOf(facts.rows, agentItems.length);
  return {
    sessionItems,
    agentItems,
    sessions: windowOf(sessionItems.length, capacity.sessions, facts.scroll.sessions),
    agents: windowOf(agentItems.length, capacity.agents, facts.scroll.agents),
  };
};

const sectionOf = (window: SectionWindow): SidebarSection => ({ count: window.count, capacity: window.capacity, top: window.top });

export const sidebarSectionsOf = (facts: SidebarFacts): { readonly sessions: SidebarSection; readonly agents: SidebarSection } => {
  const layout = layoutOf(facts);
  return { sessions: sectionOf(layout.sessions), agents: sectionOf(layout.agents) };
};

export const sidebarShownItemsOf = (facts: SidebarFacts, section: SidebarSectionName): { readonly start: number; readonly end: number } => {
  const window = layoutOf(facts)[section];
  return { start: window.start, end: window.end };
};

export const sidebarWheelTopOf = (facts: SidebarFacts, section: SidebarSectionName, rows: number): number => {
  const window = layoutOf(facts)[section];
  return Math.max(0, Math.min(window.top + rows, window.maxTop));
};

export const sidebarTopShowing = (facts: SidebarFacts, section: SidebarSectionName, index: number): number => {
  const window = layoutOf(facts)[section];
  if (index >= window.start && index < window.end) return window.top;
  if (!window.marks) return Math.max(0, Math.min(index < window.start ? index : index - window.capacity + 1, window.maxTop));
  return topFor(index, window.top, window.count, window.capacity);
};

export const sidebarTargetsOf = (facts: SidebarFacts): SidebarTargetEntry[] => {
  const layout = layoutOf(facts);
  return [
    ...FIXED_TARGETS.map((target, index) => ({ target, section: 'fixed' as const, index })),
    ...layout.sessionItems.map((item, index) => ({ target: { kind: 'session', id: item.id } as const, section: 'sessions' as const, index })),
    ...layout.agentItems.map((item, index) => ({ target: { kind: 'agent', target: item.target } as const, section: 'agents' as const, index })),
  ];
};

const SECTION_ORDER: readonly SidebarTargetEntry['section'][] = ['fixed', 'sessions', 'agents'];

export const resolvedSidebarFocus = (entries: readonly SidebarTargetEntry[], focus: SidebarTargetEntry | undefined): SidebarTargetEntry | undefined => {
  if (focus === undefined) return undefined;
  const same = entries.find((entry) => sameSidebarTarget(entry.target, focus.target));
  if (same !== undefined) return same;
  const inSection = entries.filter((entry) => entry.section === focus.section);
  const slid = inSection[Math.min(focus.index, inSection.length - 1)];
  if (slid !== undefined) return slid;
  const order = SECTION_ORDER.indexOf(focus.section);
  return entries.filter((entry) => SECTION_ORDER.indexOf(entry.section) < order).at(-1);
};

export const sameSidebarTarget = (a: SidebarTarget, b: SidebarTarget): boolean => {
  switch (a.kind) {
    case 'action':
      return b.kind === 'action' && a.action === b.action;
    case 'session':
      return b.kind === 'session' && a.id === b.id;
    case 'agent':
      return b.kind === 'agent' && (a.target.kind === 'main' ? b.target.kind === 'main' : b.target.kind === 'agent' && a.target.runId === b.target.runId);
    case 'more':
      return b.kind === 'more' && a.section === b.section && a.direction === b.direction;
  }
};

export const sidebarSectionAt = (facts: SidebarFacts, row: number): SidebarSectionName | undefined => {
  const spans = sectionRowsOf(facts);
  if (row >= spans.sessions.from && row <= spans.sessions.to) return 'sessions';
  if (row >= spans.agents.from && row <= spans.agents.to) return 'agents';
  return undefined;
};

type RowSpan = { readonly from: number; readonly to: number };

const usedRowsOf = (window: SectionWindow): number => (window.count <= window.capacity ? window.count : window.capacity);

const sectionRowsOf = (facts: SidebarFacts): { readonly sessions: RowSpan; readonly agents: RowSpan } => {
  const layout = layoutOf(facts);
  const areaEnd = facts.rows - 2 - 3;
  const sessionsTo = SESSIONS_HEADING_ROW + usedRowsOf(layout.sessions);
  const agentsFrom = sessionsTo + 2;
  const agentsTo = agentsFrom + usedRowsOf(layout.agents);
  return {
    sessions: { from: SESSIONS_HEADING_ROW, to: Math.min(sessionsTo, areaEnd) },
    agents: { from: agentsFrom, to: Math.min(agentsTo, areaEnd) },
  };
};

const sectionRows = <T,>(items: readonly T[], window: SectionWindow, section: SidebarSectionName, rowOf: (item: T) => SidebarRow): SidebarRow[] => {
  const shown = items.slice(window.start, window.end).map(rowOf);
  if (!window.marks) return shown;
  const above = window.start;
  const below = window.count - window.end;
  return [
    ...(above > 0 ? [{ left: `↑ ${above} more above`, dim: true, target: { kind: 'more', section, direction: 'up' } } as const] : []),
    ...shown,
    ...(below > 0 ? [{ left: `↓ ${below} more below`, dim: true, target: { kind: 'more', section, direction: 'down' } } as const] : []),
  ];
};

export const sidebarRowsOf = (facts: SidebarFacts): SidebarRow[] => {
  const { width, rows, folder, version } = facts;
  const blank: SidebarRow = { left: '' };
  const result: SidebarRow[] = Array.from({ length: rows }, () => blank);
  if (rows <= 0 || width < 6) return result;

  const set = (row: number, item: SidebarRow): void => {
    if (row >= 0 && row < rows) result[row] = item;
  };

  set(1, { left: SIDEBAR_TITLE, right: SEARCH_GLYPH, rightToken: 'dim', bold: true, target: SEARCH_TARGET });
  ACTIONS.forEach((item, index) => {
    set(3 + index, { left: item.label, target: { kind: 'action', action: item.action } });
  });

  const versionRow = rows - 2;
  const areaEnd = versionRow - 3;
  const layout = layoutOf(facts);
  const placeInArea = (row: number, item: SidebarRow): void => {
    if (row <= areaEnd) set(row, item);
  };

  const sessionRows = sectionRows(layout.sessionItems, layout.sessions, 'sessions', (item) => ({
    left: escapeTerminalLine(item.title),
    ...(item.activity === 'waiting'
      ? { right: WAITING_MARK, rightToken: 'accent' as const }
      : item.activity === 'running'
        ? { right: LIVE_DOT, rightToken: 'accent' as const }
        : {}),
    selected: item.selected,
    target: { kind: 'session', id: item.id },
  }));
  const agentRows = sectionRows(layout.agentItems, layout.agents, 'agents', (entry) => ({ left: entry.label, dim: !entry.active, target: { kind: 'agent', target: entry.target } }));

  const spans = sectionRowsOf(facts);
  placeInArea(spans.sessions.from, { left: `Sessions in ${escapeTerminalLine(folder)}`, dim: true });
  sessionRows.forEach((row, index) => placeInArea(spans.sessions.from + 1 + index, row));
  placeInArea(spans.agents.from, { left: 'Agents', dim: true });
  agentRows.forEach((row, index) => placeInArea(spans.agents.from + 1 + index, row));

  if (versionRow > 1 && version !== undefined && version !== '') {
    set(versionRow, { left: `v${escapeTerminalLine(version)}`, dim: true });
  }

  return result;
};

export const sidebarHitAt = (lines: readonly SidebarRow[], screenRow: number): { readonly row: number; readonly target: SidebarTarget } | undefined => {
  const index = screenRow - 1;
  const line = lines[index];
  return line?.target === undefined ? undefined : { row: index, target: line.target };
};

export type SidebarViewProps = {
  readonly lines: readonly SidebarRow[];
  readonly width: number;
  readonly filled: boolean;
  readonly focusedRow: number | undefined;
  readonly hoveredRow: number | undefined;
};

const padSpaces = (count: number): string => ' '.repeat(Math.max(0, count));

export function SidebarView({ lines, width, filled, focusedRow, hoveredRow }: SidebarViewProps) {
  const sideBg = filled ? fillOf('surface.side') : undefined;
  const selBg = filled ? fillOf('surface.sideSel') : undefined;
  const divider = sideBg === undefined ? '│' : '';
  const innerWidth = Math.max(1, width - (sideBg === undefined ? 1 : 0));
  const contentWidth = Math.max(1, innerWidth - 4);
  return (
    <Box flexDirection="column" width={width} height={lines.length} overflow="hidden">
      {lines.map((line, index) => {
        const isFocused = focusedRow === index;
        const isHovered = hoveredRow === index;
        const lit = line.selected === true || isFocused || isHovered;
        const bg = sideBg === undefined ? undefined : isFocused || isHovered ? selectionOver('surface.sideSel').backgroundColor ?? selBg : line.selected === true ? selBg : sideBg;
        const rightWidth = line.right === undefined ? 0 : displayWidth(line.right) + 1;
        const leftMax = Math.max(1, contentWidth - rightWidth);
        const leftText = cutToWidth(line.left, leftMax);
        const gap = Math.max(0, contentWidth - displayWidth(leftText) - (line.right === undefined ? 0 : displayWidth(line.right)));
        const rowBgStyle = bg === undefined ? {} : { backgroundColor: bg };
        const outerBgStyle = sideBg === undefined ? {} : { backgroundColor: sideBg };
        const textStyle = {
          ...(line.bold === true ? { bold: true } : {}),
          ...(line.dim === true ? { dimColor: true } : {}),
          ...(sideBg === undefined && lit ? { inverse: true } : {}),
        };
        return (
          <Text key={index} wrap="truncate">
            <Text {...outerBgStyle}> </Text>
            <Text {...rowBgStyle} {...textStyle}>
              {' '}
              {leftText}
              {padSpaces(gap)}
            </Text>
            {line.right === undefined ? (
              <Text {...rowBgStyle} {...textStyle}>
                {' '}
              </Text>
            ) : (
              <>
                <Text {...rowBgStyle} {...(line.rightToken === 'accent' ? styleOf(['accent']) : { dimColor: true })} {...(sideBg === undefined && lit ? { inverse: true } : {})}>
                  {line.right}
                </Text>
                <Text {...rowBgStyle} {...textStyle}>
                  {' '}
                </Text>
              </>
            )}
            <Text {...outerBgStyle}> </Text>
            {divider === '' ? null : <Text dimColor>{divider}</Text>}
          </Text>
        );
      })}
    </Box>
  );
}
