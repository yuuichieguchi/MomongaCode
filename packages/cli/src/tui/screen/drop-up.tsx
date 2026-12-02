import { Box, Text } from 'ink';
import { escapeTerminalLine } from '@momonga/protocol';
import { spanAt } from '../select.tsx';
import { CARD_TEXT_LEFT, cardInnerWidth } from './card.tsx';
import { edgeText } from './row-text.tsx';
import { borderOf, fillOf, selectionOver, styleOf } from './theme.ts';
import { cutToWidth, displayWidth } from './wrap.ts';

export type DropUpKind = 'model' | 'effort';

export type DropUpItem = { readonly id: string; readonly label: string; readonly active: boolean };

export type DropUpPlacement = {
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

export const dropUpPlacement = (items: readonly DropUpItem[], columns: number, anchorEnd: number, maxRows: number): DropUpPlacement => {
  const inner = cardInnerWidth(columns);
  const maxLabel = Math.max(0, ...items.map((item) => displayWidth(escapeTerminalLine(item.label))));
  const boxWidth = Math.min(inner, Math.max(MIN_DROP_UP_WIDTH, maxLabel + SIDE_CHROME_WIDTH + MARK_WIDTH));
  const anchorRight = Math.min(inner, Math.max(boxWidth, anchorEnd - (1 + CARD_TEXT_LEFT)));
  const leftOffset = Math.max(0, anchorRight - boxWidth);
  const colFrom = 1 + CARD_TEXT_LEFT + leftOffset;
  const colTo = colFrom + boxWidth;
  const framed = maxRows >= 3;
  const visibleRows = maxRows <= 0 || items.length === 0 ? 0 : framed ? Math.max(1, Math.min(items.length, maxRows - 2)) : Math.max(1, Math.min(items.length, maxRows));
  const totalRows = visibleRows === 0 ? 0 : visibleRows + (framed ? 2 : 0);
  return { leftOffset, boxWidth, colFrom, colTo, visibleRows, totalRows, framed };
};

export const dropUpHitAt = (items: readonly DropUpItem[], top: number, placement: DropUpPlacement, row: number, col: number): DropUpHit => {
  if (row < 0 || row >= placement.totalRows || col < placement.colFrom || col >= placement.colTo) return 'outside';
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
  readonly filled: boolean;
};

export function DropUpView({ items, index, top, placement, filled }: DropUpViewProps) {
  if (placement.visibleRows === 0) return null;
  const span = spanAt(items.length, top, placement.visibleRows);
  const fill = filled ? fillOf('surface.card') : undefined;
  const contentWidth = Math.max(1, placement.boxWidth - SIDE_CHROME_WIDTH);
  const textWidth = Math.max(1, contentWidth - MARK_WIDTH);
  const renderMore = (direction: 'up' | 'down', count: number) => {
    const label = paddedText(`${direction === 'up' ? '↑' : '↓'} ${count} more`, contentWidth);
    if (fill !== undefined) {
      return (
        <Text key={`more-${direction}`} dimColor backgroundColor={fill} wrap="truncate">
          {`  ${label}  `}
        </Text>
      );
    }
    return (
      <Text key={`more-${direction}`} wrap="truncate">
        <Text {...borderOf('border')}>│</Text>
        <Text dimColor>{` ${label} `}</Text>
        <Text {...borderOf('border')}>│</Text>
      </Text>
    );
  };
  const edgeWidth = Math.max(0, placement.boxWidth - 2);
  return (
    <Box flexDirection="column" marginLeft={placement.leftOffset} width={placement.boxWidth} overflow="hidden">
      {placement.framed ? (
        fill !== undefined ? (
          <Text color={fill} wrap="truncate">
            {edgeText('top', placement.boxWidth)}
          </Text>
        ) : (
          <Text {...borderOf('border')} wrap="truncate">{`╭${'─'.repeat(edgeWidth)}╮`}</Text>
        )
      ) : null}
      {span.start > 0 ? renderMore('up', span.start) : null}
      {items.slice(span.start, span.end).map((item, offset) => {
        const at = span.start + offset;
        const selected = at === index;
        const body = `${item.active ? ACTIVE_MARK : INACTIVE_MARK}${paddedText(escapeTerminalLine(item.label), textWidth)}`;
        const line = paddedText(body, contentWidth);
        if (fill !== undefined) {
          return (
            <Text key={item.id} wrap="truncate" {...(selected ? selectionOver('surface.card') : { backgroundColor: fill })}>
              {`  ${line}  `}
            </Text>
          );
        }
        return (
          <Text key={item.id} wrap="truncate">
            <Text {...borderOf('border')}>│</Text>
            <Text {...(selected ? styleOf(['selection']) : {})}>{` ${line} `}</Text>
            <Text {...borderOf('border')}>│</Text>
          </Text>
        );
      })}
      {span.end < items.length ? renderMore('down', items.length - span.end) : null}
      {placement.framed ? (
        fill !== undefined ? (
          <Text color={fill} wrap="truncate">
            {edgeText('bottom', placement.boxWidth)}
          </Text>
        ) : (
          <Text {...borderOf('border')} wrap="truncate">{`╰${'─'.repeat(edgeWidth)}╯`}</Text>
        )
      ) : null}
    </Box>
  );
}
