import { Box, Text } from 'ink';
import { escapeTerminalLine } from '@momonga/protocol';
import type { SessionSummary } from '../session-list.ts';
import type { Subagent } from '../transcript.ts';
import type { ViewTarget } from './subagents.tsx';
import { fillOf, selectionOver, styleOf } from './theme.ts';
import { cutToWidth, displayWidth } from './wrap.ts';

export type SidebarAction = 'new' | 'resume' | 'settings';

export type SidebarTarget =
  | { readonly kind: 'action'; readonly action: SidebarAction }
  | { readonly kind: 'session'; readonly id: string }
  | { readonly kind: 'agent'; readonly target: ViewTarget };

export type SidebarRow = {
  readonly left: string;
  readonly right?: string;
  readonly rightToken?: 'accent' | 'dim';
  readonly bold?: boolean;
  readonly dim?: boolean;
  readonly selected?: boolean;
  readonly target?: SidebarTarget;
};

export type SidebarFacts = {
  readonly width: number;
  readonly rows: number;
  readonly folder: string;
  readonly currentSessionId: string | undefined;
  readonly currentCreatedAt: number | undefined;
  readonly currentTitle: string | undefined;
  readonly currentLive: boolean;
  readonly currentHasRuns: boolean;
  readonly sessions: readonly SessionSummary[];
  readonly subagents: readonly Subagent[];
  readonly shownAgentId: string | undefined;
  readonly modelLabel: string;
  readonly filled: boolean;
};

const SIDEBAR_TITLE = 'MomongaCode';
const SEARCH_GLYPH = '⌕';
const LIVE_DOT = '●';

const ACTIONS: readonly { readonly label: string; readonly action: SidebarAction }[] = [
  { label: '+  New conversation', action: 'new' },
  { label: '◇  Settings', action: 'settings' },
];

export const sidebarRowsOf = (facts: SidebarFacts): SidebarRow[] => {
  const { width, rows, folder, currentSessionId, currentCreatedAt, currentTitle, currentLive, currentHasRuns, sessions, subagents, shownAgentId, modelLabel } = facts;
  const blank: SidebarRow = { left: '' };
  const result: SidebarRow[] = Array.from({ length: rows }, () => blank);
  if (rows <= 0 || width < 6) return result;

  const set = (row: number, item: SidebarRow): void => {
    if (row >= 0 && row < rows) result[row] = item;
  };

  set(1, { left: SIDEBAR_TITLE, right: SEARCH_GLYPH, rightToken: 'dim', bold: true, target: { kind: 'action', action: 'resume' } });
  ACTIONS.forEach((item, index) => {
    set(3 + index, { left: item.label, target: { kind: 'action', action: item.action } });
  });

  const safeFolder = escapeTerminalLine(folder);
  const sessionsStart = 6;
  const agentEntries: { readonly label: string; readonly active: boolean; readonly target: ViewTarget }[] = [
    { label: `${shownAgentId === undefined ? '◆' : '◇'}  main`, active: shownAgentId === undefined, target: { kind: 'main' } },
    ...subagents.map((subagent) => {
      const doing = subagent.awaitingApproval ? 'waiting for approval' : (subagent.title ?? 'starting');
      const active = shownAgentId === subagent.runId;
      return { label: `${active ? '◆' : '◇'}  ${escapeTerminalLine(subagent.agent)}: ${escapeTerminalLine(doing)}`, active, target: { kind: 'agent', runId: subagent.runId } as const };
    }),
  ];

  const modelRow = rows - 2;
  const agentsHeight = 2 + agentEntries.length;
  const sessionsEnd = Math.max(sessionsStart, modelRow - 1 - agentsHeight);

  const openItem = (id: string) => ({ id, title: currentTitle || 'Current session', selected: true, live: currentLive });
  const sessionItems: { readonly id: string; readonly title: string; readonly selected: boolean; readonly live: boolean }[] = sessions.map((session) =>
    session.id === currentSessionId ? openItem(session.id) : { id: session.id, title: session.firstPrompt || session.id.slice(0, 8), selected: false, live: false },
  );
  if (currentSessionId !== undefined && !sessions.some((session) => session.id === currentSessionId) && (currentHasRuns || currentTitle !== undefined)) {
    const before = currentCreatedAt === undefined ? -1 : sessions.findIndex((session) => session.createdAt < currentCreatedAt);
    sessionItems.splice(before === -1 ? sessionItems.length : before, 0, openItem(currentSessionId));
  }

  let cursor = sessionsStart;
  if (cursor < sessionsEnd) {
    set(cursor, { left: `Sessions in ${safeFolder}`, dim: true });
    cursor += 1;
    const maxSessions = Math.max(0, sessionsEnd - cursor - 1);
    for (const item of sessionItems.slice(0, maxSessions)) {
      set(cursor, {
        left: escapeTerminalLine(item.title),
        ...(item.live ? { right: LIVE_DOT, rightToken: 'accent' as const } : {}),
        selected: item.selected,
        target: { kind: 'session', id: item.id },
      });
      cursor += 1;
    }
    cursor += 1;
  }

  if (cursor + 1 < modelRow) {
    set(cursor, { left: 'Agents', dim: true });
    cursor += 1;
    for (const entry of agentEntries) {
      if (cursor >= modelRow) break;
      set(cursor, { left: entry.label, dim: !entry.active, target: { kind: 'agent', target: entry.target } });
      cursor += 1;
    }
  }

  if (modelRow > 1) {
    set(modelRow, { left: escapeTerminalLine(modelLabel), dim: true });
  }

  return result;
};

export const sidebarTargetRows = (lines: readonly SidebarRow[]): number[] => lines.flatMap((line, index) => (line.target === undefined ? [] : [index]));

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
