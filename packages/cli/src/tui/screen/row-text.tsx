import { Text } from 'ink';
import { useContext, useSyncExternalStore } from 'react';
import { TailPoseContext } from './tail-wag.ts';
import { fillOf, selectionOver } from './theme.ts';
import type { FillName } from './theme.ts';
import { styleOf } from './tokens.ts';
import type { StyleToken, TextStyle } from './tokens.ts';
import { displayWidth, segmentsOf } from './wrap.ts';
import type { EdgeSide, Row, RowFill } from './wrap.ts';

const OSC = '\u001b]';
const BEL = '\u0007';

export const hyperlink = (url: string, text: string): string => `${OSC}8;;${url}${BEL}${text}${OSC}8;;${BEL}`;

export type Piece = { text: string; style: TextStyle; url: string | undefined };

const indexAtColumn = (text: string, column: number): number => {
  let cells = 0;
  for (const { index, width } of segmentsOf(text)) {
    if (cells >= column) return index;
    cells += width;
  }
  return text.length;
};

const NO_FILLS: readonly RowFill[] = [];

const surfaceAt = (fills: readonly RowFill[], column: number): FillName | undefined => fills.find((run) => column >= run.from && column < run.to)?.surface;

const filledStyle = (surface: FillName | undefined): TextStyle => {
  const backgroundColor = surface === undefined ? undefined : fillOf(surface);
  return backgroundColor === undefined ? {} : { backgroundColor };
};

export const piecesOf = (row: Row, selected: readonly [number, number] | undefined): Piece[] => {
  const links = row.links ?? [];
  const fills = row.fills ?? NO_FILLS;
  const edges = new Set<number>([0, row.text.length]);
  for (const [start, end] of [...row.spans, ...links, ...(selected === undefined ? [] : [selected])]) {
    edges.add(Math.min(start, row.text.length));
    edges.add(Math.min(end, row.text.length));
  }
  for (const run of fills) for (const column of [run.from, run.to]) edges.add(indexAtColumn(row.text, column));
  const sorted = [...edges].sort((a, b) => a - b);
  return sorted.slice(0, -1).map((from, index) => {
    const to = sorted[index + 1] ?? row.text.length;
    const covers = ([start, end]: readonly [number, number, ...unknown[]]): boolean => start <= from && end >= to;
    const link = links.find(covers);
    const tokens: StyleToken[] = [...(link === undefined ? [] : ['link' as const]), ...row.spans.filter(covers).map((span) => span[2])];
    const surface = surfaceAt(fills, displayWidth(row.text.slice(0, from)));
    const base = { ...styleOf(tokens), ...filledStyle(surface) };
    return { text: row.text.slice(from, to), style: selected !== undefined && covers(selected) ? { ...base, ...selectionOver(surface) } : base, url: link?.[2] };
  });
};

const EDGE_GLYPHS: Readonly<Record<EdgeSide, readonly [string, string, string]>> = { top: ['▗', '▄', '▖'], bottom: ['▝', '▀', '▘'] };

export const edgeText = (side: EdgeSide, width: number): string => {
  const [left, middle, right] = EDGE_GLYPHS[side];
  return width < 2 ? middle.repeat(Math.max(0, width)) : `${left}${middle.repeat(width - 2)}${right}`;
};

type RowTextProps = { row: Row; selected?: readonly [number, number] | undefined };

function SwingingRowText({ row, swing, selected }: RowTextProps & { swing: Row }) {
  const pose = useContext(TailPoseContext);
  const swung = useSyncExternalStore(pose.subscribe, pose.swung);
  return <DrawnRowText row={swung ? swing : row} selected={selected} />;
}

export function RowText({ row, selected }: RowTextProps) {
  return row.swing === undefined ? <DrawnRowText row={row} selected={selected} /> : <SwingingRowText row={row} swing={row.swing} selected={selected} />;
}

function EdgeRowText({ row, fill, side }: { row: Row; fill: RowFill; side: EdgeSide }) {
  const color = fillOf(fill.surface);
  const { fills: _fills, ...gutterRow } = row;
  const gap = Math.max(0, fill.from - displayWidth(row.text));
  return (
    <Text wrap="truncate">
      {row.text === ''
        ? null
        : piecesOf(gutterRow, undefined).map((piece, index) => (
            <Text key={index} {...piece.style}>
              {piece.text}
            </Text>
          ))}
      {gap > 0 ? ' '.repeat(gap) : null}
      <Text {...(color === undefined ? {} : { color })}>{edgeText(side, fill.to - fill.from)}</Text>
    </Text>
  );
}

type Padding = { readonly cells: number; readonly surface: FillName | undefined };

const paddingOf = (row: Row): Padding[] => {
  let column = displayWidth(row.text);
  const padding: Padding[] = [];
  for (const run of [...(row.fills ?? NO_FILLS)].sort((first, second) => first.from - second.from)) {
    if (run.to <= column) continue;
    const start = Math.max(column, run.from);
    if (start > column) padding.push({ cells: start - column, surface: undefined });
    padding.push({ cells: run.to - start, surface: run.surface });
    column = run.to;
  }
  return padding;
};

function DrawnRowText({ row, selected }: RowTextProps) {
  if (row.kind === 'edge') {
    const [fill] = row.fills ?? NO_FILLS;
    if (fill === undefined || row.edge === undefined) throw new Error('an edge row carries its side and its one run');
    return <EdgeRowText row={row} fill={fill} side={row.edge} />;
  }
  if (row.text === '' && row.fills === undefined) return <Text> </Text>;
  return (
    <Text wrap="truncate">
      {piecesOf(row, selected).map((piece, index) => (
        <Text key={index} {...piece.style}>
          {piece.url === undefined ? piece.text : hyperlink(piece.url, piece.text)}
        </Text>
      ))}
      {paddingOf(row).map((pad, index) => (
        <Text key={`pad-${index}`} {...filledStyle(pad.surface)}>
          {' '.repeat(pad.cells)}
        </Text>
      ))}
    </Text>
  );
}
