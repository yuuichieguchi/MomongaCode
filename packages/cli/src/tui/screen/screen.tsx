import { Box } from 'ink';
import type { ReactNode } from 'react';
import { VIEWPORT_ROWS, panelRowsCap } from './layout.ts';
import type { RowAllocation } from './layout.ts';

export type ScreenRegions = {
  header: ReactNode;
  transcript: ReactNode;
  menu: ReactNode;
  waiting: ReactNode;
  lines: ReactNode;
  input: ReactNode;
  footer: ReactNode;
  subagents: ReactNode;
  suggestionHint?: ReactNode;
};

export type ScreenView = 'fullscreen' | 'scrollback' | 'blank';

export type ScreenProps = {
  view: ScreenView;
  columns: number;
  rows: number;
  allocation: RowAllocation;
  regions: ScreenRegions;
  panel: ReactNode | undefined;
  panelFollows: number | undefined;
  settings?: ReactNode;
};

function Region({ rows, children }: { rows: number; children: ReactNode }) {
  if (rows === 0) return null;
  return (
    <Box height={rows} flexShrink={0} flexDirection="column" overflow="hidden">
      {children}
    </Box>
  );
}

function Limited({ rows, children }: { rows: number; children: ReactNode }) {
  if (rows === 0) return null;
  return (
    <Box maxHeight={rows} flexShrink={0} flexDirection="column" overflow="hidden">
      <Box flexDirection="column" flexShrink={0}>
        {children}
      </Box>
    </Box>
  );
}

function NewestRows({ children }: { children: ReactNode }) {
  return (
    <Box flexGrow={1} flexShrink={1} flexBasis={0} minHeight={VIEWPORT_ROWS} flexDirection="column" justifyContent="flex-end" overflow="hidden">
      <Box flexShrink={0} flexDirection="column">
        {children}
      </Box>
      <Box flexGrow={1} flexShrink={1} flexBasis={0} />
    </Box>
  );
}

export function Screen({ view, columns, rows, allocation, regions, panel, panelFollows, settings }: ScreenProps) {
  if (view === 'blank') return <Box />;
  if (settings !== undefined) {
    return (
      <Box flexDirection="column" width={columns} {...(view === 'fullscreen' ? { height: rows, overflow: 'hidden' } : {})}>
        {settings}
        {panel === undefined ? null : (
          <Box maxHeight={panelRowsCap(rows)} flexShrink={0} flexDirection="column" overflow="hidden">
            <Box flexDirection="column" flexShrink={0} width={columns}>
              {panel}
            </Box>
          </Box>
        )}
      </Box>
    );
  }
  if (view === 'scrollback') {
    return (
      <Box flexDirection="column">
        <Limited rows={allocation.header}>{regions.header}</Limited>
        {regions.transcript}
        <Limited rows={allocation.menu}>{regions.menu}</Limited>
        <Limited rows={allocation.waiting}>{regions.waiting}</Limited>
        <Limited rows={allocation.lines}>{regions.lines}</Limited>
        <Limited rows={allocation.input}>{panel ?? regions.input}</Limited>
        <Limited rows={allocation.footer}>{regions.footer}</Limited>
        <Limited rows={allocation.subagents}>{regions.subagents}</Limited>
        <Limited rows={allocation.suggestionHint}>{regions.suggestionHint}</Limited>
      </Box>
    );
  }
  return (
    <Box flexDirection="column" width={columns} height={rows} overflow="hidden">
      <Region rows={allocation.header}>{regions.header}</Region>
      {panel === undefined ? <Region rows={allocation.viewport}>{regions.transcript}</Region> : panelFollows === undefined ? <NewestRows>{regions.transcript}</NewestRows> : <Region rows={panelFollows}>{regions.transcript}</Region>}
      <Region rows={allocation.menu}>{regions.menu}</Region>
      <Region rows={allocation.waiting}>{regions.waiting}</Region>
      <Region rows={allocation.lines}>{regions.lines}</Region>
      {panel === undefined ? (
        <Region rows={allocation.input}>{regions.input}</Region>
      ) : (
        <Box maxHeight={panelRowsCap(rows)} flexShrink={0} flexDirection="column" overflow="hidden">
          <Box flexDirection="column" flexShrink={0} width={columns}>
            {panel}
          </Box>
        </Box>
      )}
      {panelFollows === undefined ? null : <Box flexGrow={1} flexShrink={1} />}
      <Region rows={allocation.footer}>{regions.footer}</Region>
      <Region rows={allocation.subagents}>{regions.subagents}</Region>
      <Region rows={allocation.suggestionHint}>{regions.suggestionHint}</Region>
    </Box>
  );
}
