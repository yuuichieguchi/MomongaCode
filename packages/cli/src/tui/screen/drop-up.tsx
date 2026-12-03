import { Box, Text } from 'ink';
import { escapeTerminalLine } from '@momonga/protocol';
import type { MomongaModelEntry } from '@momonga/protocol';
import { entryNotListed } from '../../commands/models.ts';
import type { ServerModelAvailability } from '../../commands/models.ts';
import { NOT_ON_SERVER_WORD } from '../models/model-list.ts';
import { spanAt } from '../select.tsx';
import { CARD_TEXT_LEFT, cardInnerWidth } from './card.tsx';
import { borderOf, fillOf, selectionOver, styleOf } from './theme.ts';
import { cutToWidth, displayWidth } from './wrap.ts';

export type DropUpKind = 'mode' | 'model' | 'effort';

export type DropUpAlign = 'left' | 'right';

export type DropUpItem = { readonly id: string; readonly label: string; readonly active: boolean; readonly disabled?: boolean };

export const firstEnabledDropUpIndex = (items: readonly DropUpItem[], preferred?: number): number | undefined => {
  if (preferred !== undefined && preferred >= 0 && preferred < items.length && items[preferred]?.disabled !== true) return preferred;
  const found = items.findIndex((item) => item.disabled !== true);
  return found >= 0 ? found : undefined;
};

export const nextEnabledDropUpIndex = (items: readonly DropUpItem[], current: number, direction: 'up' | 'down'): number => {
  const count = items.length;
  if (count === 0) return current;
  const step = direction === 'up' ? -1 : 1;
  for (let offset = 1; offset <= count; offset += 1) {
    const candidate = (current + step * offset + count) % count;
    if (items[candidate]?.disabled !== true) return candidate;
  }
  return current;
};

/** Filter and label model drop-up entries according to live server availability. */
export const modelDropUpItems = (
  entries: readonly MomongaModelEntry[],
  current: string | undefined,
  shownModel: (id: string) => string,
  availability: ServerModelAvailability,
): DropUpItem[] => {
  if (entries.length === 0) return current === undefined ? [] : [{ id: current, label: shownModel(current), active: true }];
  return entries.flatMap((entry): DropUpItem[] => {
    if (entryNotListed(entry, availability)) {
      return entry.id === current ? [{ id: entry.id, label: `${shownModel(entry.id)} (${NOT_ON_SERVER_WORD})`, active: true, disabled: true }] : [];
    }
    return [{ id: entry.id, label: shownModel(entry.id), active: entry.id === current }];
  });
};

export type DropUpPlacement = {
  readonly rowFrom: number;
  readonly rowTo: number;
  readonly leftOffset: number;
  readonly boxWidth: number;
  readonly colFrom: number;
  readonly colTo: number;
  readonly visibleRows: number;
  readonly totalRows: number;
  readonly framed: boolean;
};

export type DropUpHit = 'outside' | 'frame' | 'more-up' | 'more-down' | { readonly kind: 'item'; readonly index: number };

const MIN_DROP_UP_WIDTH = 14;
const ACTIVE_MARK = '✓ ';
const INACTIVE_MARK = '  ';
const SIDE_CHROME_WIDTH = 4;
const MARK_WIDTH = 2;

export const dropUpPlacement = (items: readonly DropUpItem[], columns: number, anchor: number, anchorRow: number, maxRows: number, align: DropUpAlign = 'right'): DropUpPlacement => {
  const inner = cardInnerWidth(columns);
  const maxLabel = Math.max(0, ...items.map((item) => displayWidth(escapeTerminalLine(item.label))));
  const boxWidth = Math.min(inner, Math.max(MIN_DROP_UP_WIDTH, maxLabel + SIDE_CHROME_WIDTH + MARK_WIDTH));
  const leftOffset =
    align === 'left'
      ? Math.min(Math.max(0, inner - boxWidth), Math.max(0, anchor - (1 + CARD_TEXT_LEFT)))
      : Math.max(0, Math.min(inner, Math.max(boxWidth, anchor - (1 + CARD_TEXT_LEFT))) - boxWidth);
  const colFrom = 1 + CARD_TEXT_LEFT + leftOffset;
  const colTo = colFrom + boxWidth;
  const availableRows = Math.max(0, Math.min(maxRows, anchorRow - 1));
  const framed = availableRows >= 3;
  const visibleRows = availableRows <= 0 || items.length === 0 ? 0 : framed ? Math.max(1, Math.min(items.length, availableRows - 2)) : Math.max(1, Math.min(items.length, availableRows));
  const totalRows = visibleRows === 0 ? 0 : visibleRows + (framed ? 2 : 0);
  const rowTo = totalRows === 0 ? 0 : anchorRow - 1;
  const rowFrom = totalRows === 0 ? 0 : rowTo - totalRows + 1;
  return { rowFrom, rowTo, leftOffset, boxWidth, colFrom, colTo, visibleRows, totalRows, framed };
};

export const dropUpHitAt = (items: readonly DropUpItem[], top: number, placement: DropUpPlacement, screenRow: number, col: number): DropUpHit => {
  if (placement.totalRows === 0 || screenRow < placement.rowFrom || screenRow > placement.rowTo || col < placement.colFrom || col >= placement.colTo) return 'outside';
  const row = screenRow - placement.rowFrom;
  if (placement.framed && (row === 0 || row === placement.totalRows - 1)) return 'frame';
  const innerRow = placement.framed ? row - 1 : row;
  const span = spanAt(items.length, top, placement.visibleRows);
  const lead = span.start > 0 ? 1 : 0;
  if (innerRow < lead) return 'more-up';
  const at = span.start + innerRow - lead;
  if (at >= span.end) return 'more-down';
  return { kind: 'item', index: at };
};

const paddedText = (text: string, width: number): string => {
  const cut = cutToWidth(text, width);
  return `${cut}${' '.repeat(Math.max(0, width - displayWidth(cut)))}`;
};

export type DropUpViewProps = {
  readonly items: readonly DropUpItem[];
  readonly index: number;
  readonly top: number;
  readonly placement: DropUpPlacement;
  readonly screenOffset: number;
  readonly filled: boolean;
};

export function DropUpView({ items, index, top, placement, screenOffset, filled }: DropUpViewProps) {
  if (placement.visibleRows === 0) return null;
  const span = spanAt(items.length, top, placement.visibleRows);
  const fill = filled ? fillOf('surface.cardHi') : undefined;
  const frameStyle = fill === undefined ? borderOf('border') : { ...borderOf('border'), backgroundColor: fill };
  const bodyStyle = fill === undefined ? {} : { backgroundColor: fill };
  const selectedStyle = fill === undefined ? styleOf(['selection']) : selectionOver('surface.cardHi');
  const contentWidth = Math.max(1, placement.boxWidth - SIDE_CHROME_WIDTH);
  const textWidth = Math.max(1, contentWidth - MARK_WIDTH);
  const renderMore = (direction: 'up' | 'down', count: number) => {
    const label = paddedText(`${direction === 'up' ? '↑' : '↓'} ${count} more`, contentWidth);
    return (
      <Text key={`more-${direction}`} wrap="truncate">
        <Text {...frameStyle}>│</Text>
        <Text dimColor {...bodyStyle}>{` ${label} `}</Text>
        <Text {...frameStyle}>│</Text>
      </Text>
    );
  };
  const edgeWidth = Math.max(0, placement.boxWidth - 2);
  return (
    <Box position="absolute" left={screenOffset + placement.colFrom - 1} top={placement.rowFrom - 1} flexDirection="column" width={placement.boxWidth} height={placement.totalRows} overflow="hidden">
      {placement.framed ? (
        <Text {...frameStyle} wrap="truncate">{`╭${'─'.repeat(edgeWidth)}╮`}</Text>
      ) : null}
      {span.start > 0 ? renderMore('up', span.start) : null}
      {items.slice(span.start, span.end).map((item, offset) => {
        const at = span.start + offset;
        const selected = at === index && item.disabled !== true;
        const textStyle = item.disabled === true ? { dimColor: true, ...bodyStyle } : selected ? selectedStyle : bodyStyle;
        const body = `${item.active ? ACTIVE_MARK : INACTIVE_MARK}${paddedText(escapeTerminalLine(item.label), textWidth)}`;
        const line = paddedText(body, contentWidth);
        return (
          <Text key={item.id} wrap="truncate">
            <Text {...frameStyle}>│</Text>
            <Text {...textStyle}>{` ${line} `}</Text>
            <Text {...frameStyle}>│</Text>
          </Text>
        );
      })}
      {span.end < items.length ? renderMore('down', items.length - span.end) : null}
      {placement.framed ? (
        <Text {...frameStyle} wrap="truncate">{`╰${'─'.repeat(edgeWidth)}╯`}</Text>
      ) : null}
    </Box>
  );
}
