import { Text, useCursor } from 'ink';
import type { PaneRun } from './pane-rows.ts';

export type TerminalPaneRegionProps = { border: { left: string; right: string }; lines: readonly (readonly PaneRun[])[] };

export function TerminalPaneRegion({ border, lines }: TerminalPaneRegionProps) {
  return (
    <>
      <Text wrap="truncate">
        {border.left}
        {border.right}
      </Text>
      {lines.map((runs, row) => (
        <Text key={row} wrap="truncate">
          {runs.map((run, index) => (
            <Text key={index} {...run.style}>
              {run.text}
            </Text>
          ))}
        </Text>
      ))}
    </>
  );
}

export function PaneCursor({ at }: { at: { x: number; y: number } }) {
  const { setCursorPosition } = useCursor();
  setCursorPosition(at);
  return null;
}
