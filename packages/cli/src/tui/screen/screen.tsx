import { Box } from 'ink';
import type { ReactNode } from 'react';
import { hostPlace } from './host.ts';
import type { ScreenHost } from './host.ts';
import { VIEWPORT_ROWS, panelRowsCap } from './layout.ts';
import type { RowAllocation } from './layout.ts';

export type ScreenRegions = {
  header: ReactNode;
  transcript: ReactNode;
  waiting: ReactNode;
  invitation: ReactNode;
  card: ReactNode;
  keptDraft: ReactNode;
  footer: ReactNode;
  subagents: ReactNode;
  suggestionHint?: ReactNode;
};

export type ScreenView = 'fullscreen' | 'scrollback' | 'blank';

export type ScreenProps = {
  view: ScreenView;
  columns: number;
  rows: number;
  host: ScreenHost;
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

function PanelRows({ rows, width, children }: { rows: number; width: number; children: ReactNode }) {
  return (
    <Box maxHeight={panelRowsCap(rows)} flexShrink={0} flexDirection="column" overflow="hidden">
      <Box flexDirection="column" flexShrink={0} width={width}>
        {children}
      </Box>
    </Box>
  );
}

const cardRowsOf = (allocation: RowAllocation): number => allocation.top + allocation.menu + allocation.lines + allocation.chips + allocation.input + allocation.bottom;

export function Screen({ view, columns, rows, host, allocation, regions, panel, panelFollows, settings }: ScreenProps) {
  if (view === 'blank') return <Box />;
  const place = hostPlace(host, { size: { columns, rows }, screen: view });
  if (settings !== undefined) {
    return (
      <Box flexDirection="column" width={place.width} {...(view === 'fullscreen' ? { height: rows, overflow: 'hidden' } : {})}>
        {settings}
        {panel === undefined ? null : (
          <PanelRows rows={rows} width={place.width}>
            {panel}
          </PanelRows>
        )}
      </Box>
    );
  }
  if (view === 'scrollback') {
    return (
      <Box flexDirection="column">
        <Limited rows={allocation.header}>{regions.header}</Limited>
        {regions.transcript}
        <Limited rows={allocation.waiting}>{regions.waiting}</Limited>
        <Limited rows={allocation.invitation}>{regions.invitation}</Limited>
        {panel === undefined ? (
          <Limited rows={cardRowsOf(allocation)}>{regions.card}</Limited>
        ) : (
          <>
            <Limited rows={allocation.lines}>{regions.keptDraft}</Limited>
            <Limited rows={allocation.input}>{panel}</Limited>
          </>
        )}
        <Limited rows={allocation.footer}>{regions.footer}</Limited>
        <Limited rows={allocation.subagents}>{regions.subagents}</Limited>
        <Limited rows={allocation.suggestionHint}>{regions.suggestionHint}</Limited>
      </Box>
    );
  }
  return (
    <Box width={columns} height={rows} overflow="hidden">
      <Box flexDirection="column" marginLeft={place.offset} width={place.width} height={rows} flexShrink={0} overflow="hidden">
        <Region rows={allocation.header}>{regions.header}</Region>
        {panel === undefined ? <Region rows={allocation.viewport}>{regions.transcript}</Region> : panelFollows === undefined ? <NewestRows>{regions.transcript}</NewestRows> : <Region rows={panelFollows}>{regions.transcript}</Region>}
        <Region rows={allocation.waiting}>{regions.waiting}</Region>
        <Region rows={allocation.invitation}>{regions.invitation}</Region>
        {panel === undefined ? (
          <Region rows={cardRowsOf(allocation)}>{regions.card}</Region>
        ) : (
          <>
            <Region rows={allocation.lines}>{regions.keptDraft}</Region>
            <PanelRows rows={rows} width={place.width}>
              {panel}
            </PanelRows>
          </>
        )}
        {panelFollows === undefined ? null : <Box flexGrow={1} flexShrink={1} />}
        <Region rows={allocation.footer}>{regions.footer}</Region>
        <Region rows={allocation.subagents}>{regions.subagents}</Region>
        <Region rows={allocation.suggestionHint}>{regions.suggestionHint}</Region>
      </Box>
    </Box>
  );
}
