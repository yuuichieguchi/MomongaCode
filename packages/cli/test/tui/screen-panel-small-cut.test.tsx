import { Box, Text } from 'ink';
import { render } from 'ink-testing-library';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { panelRowsCap } from '../../src/tui/screen/layout.ts';
import type { RowAllocation } from '../../src/tui/screen/layout.ts';
import { Screen } from '../../src/tui/screen/screen.tsx';

const COLUMNS = 30;
const PANEL_MARK = /[╭╮│╰╯]|panel row/;

const emptyAllocation: RowAllocation = { header: 0, viewport: 0, waiting: 0, invitation: 0, top: 0, menu: 0, lines: 0, chips: 0, input: 0, spacer: 0, info: 0, bottom: 0, footer: 0, subagents: 0, suggestionHint: 0 };

const borderedPanel = (): ReactNode => (
  <Box flexDirection="column" borderStyle="round" width={COLUMNS}>
    {['panel row 1', 'panel row 2', 'panel row 3', 'panel row 4'].map((text) => (
      <Text key={text}>{text}</Text>
    ))}
  </Box>
);

const regions = { header: null, transcript: null, waiting: null, invitation: null, chips: null, card: null, keptDraft: null, footer: <Text>the footer</Text>, subagents: null };

const panelRowsOf = (frame: string): string[] => frame.split('\n').filter((line) => PANEL_MARK.test(line));

const fullscreenRowsFor = (place: number): number => {
  let rows = 1;
  while (panelRowsCap(rows) < place) rows += 1;
  return rows;
};

const throughFullscreen = (place: number): string[] => {
  const rows = fullscreenRowsFor(place);
  const { lastFrame, unmount } = render(<Screen view="fullscreen" columns={COLUMNS} rows={rows} host="conversation" allocation={{ ...emptyAllocation, footer: 1 }} paneRows={0} regions={regions} panel={borderedPanel()} panelFollows={undefined} />);
  const frame = lastFrame() ?? '';
  unmount();
  return panelRowsOf(frame);
};

const throughScrollback = (place: number): string[] => {
  const { lastFrame, unmount } = render(<Screen view="scrollback" columns={COLUMNS} rows={place + 2} host="conversation" allocation={{ ...emptyAllocation, input: place, footer: 1 }} paneRows={0} regions={regions} panel={borderedPanel()} panelFollows={undefined} />);
  const frame = lastFrame() ?? '';
  unmount();
  return panelRowsOf(frame);
};

describe('a bordered panel taller than a place of 1 or 2 rows is cut in scrollback mode as in fullscreen mode (S4)', () => {
  it.each([1, 2])('a place of %i rows', (place) => {
    expect(panelRowsCap(fullscreenRowsFor(place))).toBe(place);
    const fullscreen = throughFullscreen(place);
    expect(fullscreen).toHaveLength(place);
    expect(throughScrollback(place)).toEqual(fullscreen);
  });
});
