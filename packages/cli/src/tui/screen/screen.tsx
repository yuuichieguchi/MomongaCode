import { Box } from 'ink';
import type { ReactNode } from 'react';
import { hostPlace } from './host.ts';
import type { ScreenHost } from './host.ts';
import { VIEWPORT_ROWS, panelRowsCap } from './layout.ts';
import type { RowAllocation } from './layout.ts';

export type ScreenRegions = {
  sidebar?: ReactNode;
  header: ReactNode;
  transcript: ReactNode;
  waiting: ReactNode;
  invitation: ReactNode;
  chips: ReactNode;
  card: ReactNode;
  keptDraft: ReactNode;
  footer: ReactNode;
  subagents: ReactNode;
  suggestionHint?: ReactNode;
  terminal?: ReactNode;
  terminalCursor?: ReactNode;
  floating?: ReactNode;
};

export type ScreenView = 'fullscreen' | 'scrollback' | 'blank';

export type ScreenProps = {
  view: ScreenView;
  columns: number;
  rows: number;
  host: ScreenHost;
  sidebar?: boolean;
  fullWidthHeader?: boolean;
  fullWidthFooter?: boolean;
  allocation: RowAllocation;
  paneRows: number;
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

const cardRowsOf = (allocation: RowAllocation): number => allocation.top + allocation.menu + allocation.lines + allocation.input + allocation.spacer + allocation.info + allocation.bottom;

export function Screen({ view, columns, rows, host, sidebar = false, fullWidthHeader = false, fullWidthFooter = false, allocation, paneRows, regions, panel, panelFollows, settings }: ScreenProps) {
  if (view === 'blank') return <Box />;
  const place = hostPlace(host, { size: { columns, rows }, screen: view }, sidebar);
  if (settings !== undefined) {
    return (
      <Box flexDirection="column" width={place.width} {...(view === 'fullscreen' ? { height: rows, overflow: 'hidden' } : {})}>
        {settings}
        <Region rows={paneRows}>{regions.terminal}</Region>
        {panel === undefined ? null : (
          <PanelRows rows={rows - paneRows} width={place.width}>
            {panel}
          </PanelRows>
        )}
        {regions.terminalCursor ?? null}
      </Box>
    );
  }
  if (view === 'scrollback') {
    return (
      <Box flexDirection="column">
        <Limited rows={allocation.header}>{regions.header}</Limited>
        {regions.transcript}
        <Limited rows={allocation.waiting}>{regions.waiting}</Limited>
        <Limited rows={allocation.chips}>{regions.chips}</Limited>
        {panel === undefined ? (
          <Limited rows={cardRowsOf(allocation)}>{regions.card}</Limited>
        ) : (
          <>
            <Limited rows={allocation.lines}>{regions.keptDraft}</Limited>
            <Limited rows={allocation.input}>{panel}</Limited>
          </>
        )}
        <Limited rows={allocation.invitation}>{regions.invitation}</Limited>
        <Limited rows={allocation.footer}>{regions.footer}</Limited>
        <Limited rows={allocation.subagents}>{regions.subagents}</Limited>
        <Limited rows={allocation.suggestionHint}>{regions.suggestionHint}</Limited>
      </Box>
    );
  }
  const columnLeft = place.offset - place.mainOffset;
  return (
    <Box width={columns} height={rows} overflow="hidden">
      {place.sidebarWidth > 0 && regions.sidebar !== undefined ? (
        <Box width={place.sidebarWidth} height={rows} flexShrink={0} overflow="hidden">
          {regions.sidebar}
        </Box>
      ) : null}
      <Box flexDirection="column" width={place.mainWidth} height={rows} flexShrink={0} overflow="hidden">
        {allocation.header === 0 ? null : fullWidthHeader ? (
          <Box height={allocation.header} width={place.mainWidth} paddingX={2} flexShrink={0} flexDirection="column" overflow="hidden">
            {regions.header}
          </Box>
        ) : (
          <Box height={allocation.header} marginLeft={columnLeft} width={place.width} flexShrink={0} flexDirection="column" overflow="hidden">
            {regions.header}
          </Box>
        )}
        <Box flexDirection="column" marginLeft={columnLeft} width={place.width} flexGrow={panel === undefined ? 0 : 1} flexShrink={1} overflow="hidden">
          {panel === undefined ? <Region rows={allocation.viewport}>{regions.transcript}</Region> : panelFollows === undefined ? <NewestRows>{regions.transcript}</NewestRows> : <Region rows={panelFollows}>{regions.transcript}</Region>}
          <Region rows={paneRows}>{regions.terminal}</Region>
          <Region rows={allocation.waiting}>{regions.waiting}</Region>
          <Region rows={allocation.chips}>{regions.chips}</Region>
          {panel === undefined ? (
            <Region rows={cardRowsOf(allocation)}>{regions.card}</Region>
          ) : (
            <>
              <Region rows={allocation.lines}>{regions.keptDraft}</Region>
              <PanelRows rows={rows - paneRows} width={place.width}>
                {panel}
              </PanelRows>
            </>
          )}
          <Region rows={allocation.invitation}>{regions.invitation}</Region>
          {panelFollows === undefined ? null : <Box flexGrow={1} flexShrink={1} />}
        </Box>
        {allocation.footer === 0 ? null : fullWidthFooter ? (
          <Box height={allocation.footer} width={place.mainWidth} paddingX={2} flexShrink={0} flexDirection="column" overflow="hidden">
            {regions.footer}
          </Box>
        ) : (
          <Box height={allocation.footer} marginLeft={columnLeft} width={place.width} flexShrink={0} flexDirection="column" overflow="hidden">
            {regions.footer}
          </Box>
        )}
        {allocation.subagents === 0 && !allocation.suggestionHint ? null : (
          <Box flexDirection="column" marginLeft={columnLeft} width={place.width} flexShrink={0} overflow="hidden">
            <Region rows={allocation.subagents}>{regions.subagents}</Region>
            <Region rows={allocation.suggestionHint}>{regions.suggestionHint}</Region>
          </Box>
        )}
      </Box>
      {regions.floating ?? null}
      {regions.terminalCursor ?? null}
    </Box>
  );
}
