import { Box, renderToString, useStdout } from 'ink';
import { useEffectEvent, useInsertionEffect, useReducer, useRef } from 'react';
import type { Due, HistoryFeed } from './history-feed.ts';
import { cutLive } from './layout.ts';
import { RowText } from './row-text.tsx';
import type { TranscriptStore } from './store.ts';
import { earlierLinesRows } from './thought.ts';
import type { ViewSource } from './viewport.ts';
import type { Row } from './wrap.ts';

function Rows({ rows }: { rows: readonly Row[] }) {
  return (
    <Box flexDirection="column">
      {rows.map((row, index) => (
        <RowText key={index} row={row} />
      ))}
    </Box>
  );
}

export const cutRows = (rows: readonly Row[], budget: number | undefined, columns: number): readonly Row[] => {
  if (budget === undefined) return rows;
  const { first, earlier } = cutLive(rows.length, budget, earlierLinesRows(rows.length, columns).length);
  return earlier === 0 ? rows.slice(first) : [...earlierLinesRows(earlier, columns), ...rows.slice(first)];
};

export type HistoryViewProps = { store: Pick<TranscriptStore, 'settledAt'>; source: ViewSource; feed: HistoryFeed; frames: (listener: () => void) => () => void; columns: number; budget?: number };

type Committed = { source: ViewSource; plan: readonly Due[] };

export function HistoryView({ store, source, feed, frames, columns, budget }: HistoryViewProps) {
  const { write } = useStdout();
  const [, handed] = useReducer((count: number) => count + 1, 0);
  const plan = feed.plan(source, store.settledAt);
  const committed = useRef<Committed>({ source, plan });
  useInsertionEffect(() => {
    committed.current = { source, plan };
  });
  const handNext = useEffectEvent((taken: Committed): void => {
    if (taken.plan.length === 0) return;
    const chunk = feed.next(taken.source, store.settledAt, taken.plan);
    if (chunk.length > 0) write(`${renderToString(<Rows rows={chunk} />, { columns })}\n`);
    handed();
  });
  useInsertionEffect(
    () =>
      frames(() => {
        const taken = committed.current;
        queueMicrotask(() => handNext(taken));
      }),
    [frames],
  );
  return <Rows rows={cutRows(feed.live(source, store.settledAt), budget, columns)} />;
}
