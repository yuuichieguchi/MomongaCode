import { Box, Text } from 'ink';
import { escapeTerminalLine } from '@momonga/protocol';
import type { MomongaModelEntry } from '@momonga/protocol';
import { entryNotListed } from '../../commands/models.ts';
import type { ServerModelAvailability } from '../../commands/models.ts';
import { NOT_ON_SERVER_WORD } from '../models/model-list.ts';
import { spanAt } from '../select.tsx';
import type { ModelDropUpModelItem, ModelDropUpProvider } from './model-drop-up.ts';
import { CARD_TEXT_LEFT, cardInnerWidth } from './card.tsx';
import { borderOf, fillOf, selectionOver, styleOf } from './theme.ts';
import { cutMiddleToWidth, cutToWidth, displayWidth, wrapLine } from './wrap.ts';

export type DropUpKind = 'mode' | 'model' | 'effort';

export type DropUpAlign = 'left' | 'right';

export type DropUpTruncate = 'end' | 'middle';

export type DropUpItem = { readonly id: string; readonly label: string; readonly active: boolean; readonly mark?: string; readonly disabled?: boolean; readonly truncate?: DropUpTruncate };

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
const MIN_RIGHT_PANE_WIDTH = 18;
const MIN_TWO_PANE_INNER = 30;
const MIN_CLAMPED_RIGHT_WIDTH = 12;
const ACTIVE_MARK = '✓ ';
const INACTIVE_MARK = '  ';
const SUBMENU_ARROW = ' ›';
const NO_SUBMENU_ARROW = '  ';
const SIDE_CHROME_WIDTH = 4;
const MARK_WIDTH = 2;
const ARROW_WIDTH = 2;

const placementAt = (itemCount: number, colFrom: number, boxWidth: number, anchorRow: number, maxRows: number): DropUpPlacement => {
  const availableRows = Math.max(0, Math.min(maxRows, anchorRow - 1));
  const framed = availableRows >= 3;
  const visibleRows = availableRows <= 0 || itemCount === 0 ? 0 : framed ? Math.max(1, Math.min(itemCount, availableRows - 2)) : Math.max(1, Math.min(itemCount, availableRows));
  const totalRows = visibleRows === 0 ? 0 : visibleRows + (framed ? 2 : 0);
  const rowTo = totalRows === 0 ? 0 : anchorRow - 1;
  const rowFrom = totalRows === 0 ? 0 : rowTo - totalRows + 1;
  return { rowFrom, rowTo, leftOffset: colFrom - (1 + CARD_TEXT_LEFT), boxWidth, colFrom, colTo: colFrom + boxWidth, visibleRows, totalRows, framed };
};

const selectedProviderRowOf = (providerCount: number, providerIndex: number, providerTop: number, placement: DropUpPlacement): number => {
  const baseRow = placement.rowFrom + (placement.framed ? 1 : 0);
  if (placement.visibleRows === 0) return baseRow;
  const span = spanAt(providerCount, providerTop, placement.visibleRows);
  const lead = span.start > 0 ? 1 : 0;
  if (providerIndex >= span.start && providerIndex < span.end) {
    return baseRow + lead + (providerIndex - span.start);
  }
  return baseRow;
};

const submenuPlacementAt = (itemCount: number, colFrom: number, boxWidth: number, targetRow: number, anchorRow: number, maxRows: number): DropUpPlacement => {
  const availableRows = Math.max(0, Math.min(maxRows, anchorRow - 1));
  const framed = availableRows >= 3;
  const visibleRows = availableRows <= 0 || itemCount === 0 ? 0 : framed ? Math.max(1, Math.min(itemCount, availableRows - 2)) : Math.max(1, Math.min(itemCount, availableRows));
  const totalRows = visibleRows === 0 ? 0 : visibleRows + (framed ? 2 : 0);
  if (totalRows === 0) {
    return { rowFrom: 0, rowTo: 0, leftOffset: colFrom - (1 + CARD_TEXT_LEFT), boxWidth, colFrom, colTo: colFrom + boxWidth, visibleRows: 0, totalRows: 0, framed };
  }
  const maxRowTo = anchorRow - 1;
  const minRowFrom = maxRowTo - availableRows + 1;
  const idealRowFrom = targetRow - (framed ? 1 : 0);
  const rowFrom = Math.max(minRowFrom, Math.min(idealRowFrom, maxRowTo - totalRows + 1));
  const rowTo = rowFrom + totalRows - 1;
  return { rowFrom, rowTo, leftOffset: colFrom - (1 + CARD_TEXT_LEFT), boxWidth, colFrom, colTo: colFrom + boxWidth, visibleRows, totalRows, framed };
};

export const dropUpPlacement = (items: readonly DropUpItem[], columns: number, anchor: number, anchorRow: number, maxRows: number, align: DropUpAlign = 'right'): DropUpPlacement => {
  const inner = cardInnerWidth(columns);
  const maxLabel = Math.max(0, ...items.map((item) => displayWidth(escapeTerminalLine(item.label))));
  const boxWidth = Math.min(inner, Math.max(MIN_DROP_UP_WIDTH, maxLabel + SIDE_CHROME_WIDTH + MARK_WIDTH));
  const leftOffset =
    align === 'left'
      ? Math.min(Math.max(0, inner - boxWidth), Math.max(0, anchor - (1 + CARD_TEXT_LEFT)))
      : Math.max(0, Math.min(inner, Math.max(boxWidth, anchor - (1 + CARD_TEXT_LEFT))) - boxWidth);
  const colFrom = 1 + CARD_TEXT_LEFT + leftOffset;
  return placementAt(items.length, colFrom, boxWidth, anchorRow, maxRows);
};

export type ModelDropUpAnchor = { readonly from: number; readonly to: number };

export type CascadingDropUpPlacement =
  | { readonly mode: 'two-pane'; readonly providers: DropUpPlacement; readonly models: DropUpPlacement | undefined }
  | { readonly mode: 'single-pane'; readonly showing: 'providers' | 'models'; readonly pane: DropUpPlacement };

export type CascadingDropUpHit =
  | 'outside'
  | { readonly pane: 'providers'; readonly hit: Exclude<DropUpHit, 'outside'> }
  | { readonly pane: 'models'; readonly hit: Exclude<DropUpHit, 'outside'> | 'back' };

export const singlePaneModelItems = (provider: ModelDropUpProvider | undefined): readonly DropUpItem[] => [
  { id: '__back__', label: `← ${provider?.label ?? ''}`, active: false },
  ...(provider?.models ?? []),
];

const clampedSinglePaneModelTop = (items: readonly DropUpItem[], top: number, visibleRows: number): number =>
  Math.min(Math.max(0, top), Math.max(0, items.length - Math.max(1, visibleRows)));

export const cascadingDropUpPlacement = (
  providers: readonly ModelDropUpProvider[],
  providerIndex: number,
  providerTop: number,
  activePane: 'providers' | 'models',
  modelsOpen: boolean,
  columns: number,
  screenColumns: number,
  screenOffset: number,
  anchor: ModelDropUpAnchor,
  anchorRow: number,
  maxRows: number,
): CascadingDropUpPlacement => {
  const inner = cardInnerWidth(columns);
  const selected = providers[providerIndex];
  const modelItems: readonly ModelDropUpModelItem[] = selected?.models ?? [];

  const cardLeftCol = 1 + CARD_TEXT_LEFT;
  const cardRightCol = cardLeftCol + inner;
  const terminalRightCol = Math.max(cardRightCol, screenColumns - screenOffset + 1);

  const maxProviderLabel = Math.max(0, ...providers.map((provider) => displayWidth(escapeTerminalLine(provider.label))));
  const leftWidth = Math.min(inner, Math.max(MIN_DROP_UP_WIDTH, maxProviderLabel + SIDE_CHROME_WIDTH + MARK_WIDTH + ARROW_WIDTH));
  const leftColFrom = Math.max(cardLeftCol, Math.min(cardRightCol - leftWidth, Math.min(anchor.from, anchor.to - leftWidth)));
  const providersPlacement = placementAt(providers.length, leftColFrom, leftWidth, anchorRow, maxRows);
  const rightRoom = terminalRightCol - providersPlacement.colTo;

  if (inner < MIN_TWO_PANE_INNER || rightRoom < MIN_CLAMPED_RIGHT_WIDTH) {
    if (activePane === 'models' && modelsOpen) {
      return { mode: 'single-pane', showing: 'models', pane: dropUpPlacement(singlePaneModelItems(selected), columns, anchor.to, anchorRow, maxRows, 'right') };
    }
    return { mode: 'single-pane', showing: 'providers', pane: providersPlacement };
  }

  if (!modelsOpen) {
    return { mode: 'two-pane', providers: providersPlacement, models: undefined };
  }

  const maxModelLabel = Math.max(0, ...modelItems.map((item) => displayWidth(escapeTerminalLine(item.label))));
  const idealRightWidth = Math.max(MIN_RIGHT_PANE_WIDTH, maxModelLabel + SIDE_CHROME_WIDTH + MARK_WIDTH);
  const rightWidth = Math.min(idealRightWidth, rightRoom);
  const targetRow = selectedProviderRowOf(providers.length, providerIndex, providerTop, providersPlacement);
  const modelsPlacement = submenuPlacementAt(modelItems.length, providersPlacement.colTo, rightWidth, targetRow, anchorRow, maxRows);

  return {
    mode: 'two-pane',
    providers: providersPlacement,
    models: modelsPlacement,
  };
};

export const cascadingDropUpHitAt = (
  providers: readonly ModelDropUpProvider[],
  providerIndex: number,
  providerTop: number,
  modelTop: number,
  placement: CascadingDropUpPlacement,
  screenRow: number,
  col: number,
): CascadingDropUpHit => {
  const selected = providers[providerIndex];
  const modelItems = selected?.models ?? [];

  if (placement.mode === 'two-pane') {
    const providerHit = dropUpHitAt(providers, providerTop, placement.providers, screenRow, col);
    if (providerHit !== 'outside') return { pane: 'providers', hit: providerHit };
    if (placement.models !== undefined) {
      const modelHit = dropUpHitAt(modelItems, modelTop, placement.models, screenRow, col);
      if (modelHit !== 'outside') return { pane: 'models', hit: modelHit };
    }
    return 'outside';
  }

  if (placement.showing === 'providers') {
    const hit = dropUpHitAt(providers, providerTop, placement.pane, screenRow, col);
    return hit === 'outside' ? 'outside' : { pane: 'providers', hit };
  }

  const singleItems = singlePaneModelItems(selected);
  const clampedTop = clampedSinglePaneModelTop(singleItems, modelTop, placement.pane.visibleRows);
  const hit = dropUpHitAt(singleItems, clampedTop, placement.pane, screenRow, col);
  if (hit === 'outside') return 'outside';
  if (typeof hit === 'object' && hit.kind === 'item') {
    return hit.index === 0 ? { pane: 'models', hit: 'back' } : { pane: 'models', hit: { kind: 'item', index: hit.index - 1 } };
  }
  return { pane: 'models', hit };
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

export const dropUpTextWidth = (boxWidth: number, arrows = false): number => {
  const contentWidth = Math.max(1, boxWidth - SIDE_CHROME_WIDTH);
  return Math.max(1, contentWidth - MARK_WIDTH - (arrows ? ARROW_WIDTH : 0));
};

const paddedText = (text: string, width: number, truncate: DropUpTruncate = 'end'): string => {
  const cut = truncate === 'middle' ? cutMiddleToWidth(text, width) : cutToWidth(text, width);
  return `${cut}${' '.repeat(Math.max(0, width - displayWidth(cut)))}`;
};

const dropUpSurfaceStyles = (filled: boolean) => {
  const fill = filled ? fillOf('surface.cardHi') : undefined;
  return {
    fill,
    frameStyle: fill === undefined ? borderOf('border') : { ...borderOf('border'), backgroundColor: fill },
    bodyStyle: fill === undefined ? {} : { backgroundColor: fill },
  };
};

export type DropUpViewProps = {
  readonly items: readonly DropUpItem[];
  readonly index: number;
  readonly top: number;
  readonly placement: DropUpPlacement;
  readonly screenOffset: number;
  readonly filled: boolean;
  readonly arrows?: boolean;
  readonly truncate?: DropUpTruncate;
};

export function DropUpView({ items, index, top, placement, screenOffset, filled, arrows = false, truncate = 'end' }: DropUpViewProps) {
  if (placement.visibleRows === 0) return null;
  const span = spanAt(items.length, top, placement.visibleRows);
  const { fill, frameStyle, bodyStyle } = dropUpSurfaceStyles(filled);
  const selectedStyle = fill === undefined ? styleOf(['selection']) : selectionOver('surface.cardHi');
  const contentWidth = Math.max(1, placement.boxWidth - SIDE_CHROME_WIDTH);
  const textWidth = dropUpTextWidth(placement.boxWidth, arrows);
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
        const suffix = arrows ? (item.disabled === true ? NO_SUBMENU_ARROW : SUBMENU_ARROW) : '';
        const itemTruncate = item.truncate ?? truncate;
        const mark = item.mark ?? (item.active ? ACTIVE_MARK : INACTIVE_MARK);
        const body = `${mark}${paddedText(escapeTerminalLine(item.label), textWidth, itemTruncate)}${suffix}`;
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

export type DropUpHoverTarget =
  | { readonly pane: 'providers'; readonly index: number }
  | { readonly pane: 'models'; readonly index: number }
  | { readonly pane: 'models'; readonly back: true };

export type DropUpTooltipSource =
  | ({ readonly source: 'hover' } & DropUpHoverTarget)
  | { readonly source: 'keyboard' };

export type DropUpTooltipPlacement = {
  readonly left: number;
  readonly rowFrom: number;
  readonly rowTo: number;
  readonly boxWidth: number;
  readonly totalRows: number;
  readonly framed: boolean;
  readonly lines: readonly string[];
};

/** Compute floating tooltip placement directly above an anchor row without overflowing screen bounds. */
export const dropUpTooltipPlacement = (
  text: string,
  preferredLeft: number,
  anchorRowFrom: number,
  screenColumns: number,
): DropUpTooltipPlacement | undefined => {
  const clean = escapeTerminalLine(text);
  const availableRows = Math.max(0, anchorRowFrom - 1);
  if (availableRows === 0 || screenColumns < 3 || clean === '') return undefined;
  const framed = availableRows >= 3 && screenColumns >= 5;
  const sideChrome = framed ? SIDE_CHROME_WIDTH : 2;
  const maxTextWidth = Math.max(1, screenColumns - sideChrome);
  const maxTextRows = framed ? availableRows - 2 : availableRows;
  const wrapped = wrapLine(clean, maxTextWidth, { links: false }).map((row) => row.text);
  const lines =
    wrapped.length <= maxTextRows
      ? wrapped
      : [...wrapped.slice(0, maxTextRows - 1), cutToWidth(wrapped.slice(maxTextRows - 1).join(''), maxTextWidth)];
  const widestLine = Math.max(1, ...lines.map((line) => displayWidth(line)));
  const boxWidth = Math.min(screenColumns, widestLine + sideChrome);
  const left = Math.max(0, Math.min(preferredLeft, screenColumns - boxWidth));
  const totalRows = lines.length + (framed ? 2 : 0);
  const rowTo = anchorRowFrom - 1;
  const rowFrom = rowTo - totalRows + 1;
  return { left, rowFrom, rowTo, boxWidth, totalRows, framed, lines };
};

const visibleLabelAt = (items: readonly DropUpItem[], index: number, top: number, visibleRows: number): string | undefined => {
  if (visibleRows === 0 || index < 0 || index >= items.length) return undefined;
  const span = spanAt(items.length, top, visibleRows);
  return index >= span.start && index < span.end ? items[index]?.label : undefined;
};

/** Compute full-name tooltip placement for a truncated provider/model row in the cascading drop-up. */
export const cascadingDropUpTooltipPlacement = (
  providers: readonly ModelDropUpProvider[],
  providerIndex: number,
  providerTop: number,
  modelIndex: number,
  modelTop: number,
  activePane: 'providers' | 'models',
  placement: CascadingDropUpPlacement,
  tooltipSource: DropUpTooltipSource | undefined,
  screenOffset: number,
  screenColumns: number,
): DropUpTooltipPlacement | undefined => {
  if (tooltipSource === undefined) return undefined;
  const selected = providers[providerIndex];
  const modelItems = selected?.models ?? [];

  const targetKind: 'providers' | 'models' = tooltipSource.source === 'hover' ? tooltipSource.pane : activePane;
  const targetPane =
    placement.mode === 'two-pane'
      ? targetKind === 'providers'
        ? placement.providers
        : placement.models
      : placement.showing === targetKind
        ? placement.pane
        : undefined;
  if (targetPane === undefined || targetPane.visibleRows === 0) return undefined;

  let label: string | undefined;
  const arrows = targetKind === 'providers';
  if (targetKind === 'providers') {
    const index = tooltipSource.source === 'hover' && tooltipSource.pane === 'providers' ? tooltipSource.index : providerIndex;
    label = visibleLabelAt(providers, index, providerTop, targetPane.visibleRows);
  } else if (placement.mode === 'single-pane') {
    const singleItems = singlePaneModelItems(selected);
    const clampedTop = clampedSinglePaneModelTop(singleItems, modelTop, targetPane.visibleRows);
    const singleIndex =
      tooltipSource.source === 'hover'
        ? 'back' in tooltipSource
          ? 0
          : tooltipSource.index + 1
        : modelItems.length === 0
          ? 0
          : modelIndex + 1;
    label = visibleLabelAt(singleItems, singleIndex, clampedTop, targetPane.visibleRows);
  } else {
    if (tooltipSource.source === 'hover' && 'back' in tooltipSource) return undefined;
    const index = tooltipSource.source === 'hover' ? tooltipSource.index : modelIndex;
    label = visibleLabelAt(modelItems, index, modelTop, targetPane.visibleRows);
  }

  if (label === undefined) return undefined;
  const clean = escapeTerminalLine(label);
  if (displayWidth(clean) <= dropUpTextWidth(targetPane.boxWidth, arrows)) return undefined;

  const anchorRowFrom =
    placement.mode === 'two-pane' && placement.models !== undefined && placement.models.visibleRows > 0
      ? Math.min(placement.providers.rowFrom, placement.models.rowFrom)
      : targetPane.rowFrom;
  const preferredLeft = screenOffset + targetPane.colFrom - 1;
  return dropUpTooltipPlacement(clean, preferredLeft, anchorRowFrom, screenColumns);
};

/** Compute full-name tooltip placement above a truncated InfoRow model label. */
export const infoModelTooltipPlacement = (
  fullModelName: string,
  shownLabel: string,
  anchorTo: number,
  anchorRowFrom: number,
  screenOffset: number,
  screenColumns: number,
): DropUpTooltipPlacement | undefined => {
  const clean = escapeTerminalLine(fullModelName);
  if (escapeTerminalLine(shownLabel) === clean) return undefined;
  const probe = dropUpTooltipPlacement(clean, 0, anchorRowFrom, screenColumns);
  if (probe === undefined) return undefined;
  const preferredLeft = screenOffset + anchorTo - 1 - probe.boxWidth;
  return dropUpTooltipPlacement(clean, preferredLeft, anchorRowFrom, screenColumns);
};

/** Render a floating full-name tooltip box above a drop-up pane or InfoRow model button. */
export function DropUpTooltipView({ placement, filled }: { readonly placement: DropUpTooltipPlacement; readonly filled: boolean }) {
  const { frameStyle, bodyStyle } = dropUpSurfaceStyles(filled);
  const contentWidth = Math.max(1, placement.boxWidth - (placement.framed ? SIDE_CHROME_WIDTH : 2));
  const edgeWidth = Math.max(0, placement.boxWidth - 2);
  return (
    <Box position="absolute" left={placement.left} top={placement.rowFrom - 1} flexDirection="column" width={placement.boxWidth} height={placement.totalRows} overflow="hidden">
      {placement.framed ? <Text {...frameStyle} wrap="truncate">{`╭${'─'.repeat(edgeWidth)}╮`}</Text> : null}
      {placement.lines.map((line, index) => {
        const padded = `${line}${' '.repeat(Math.max(0, contentWidth - displayWidth(line)))}`;
        if (!placement.framed) {
          return (
            <Text key={index} {...bodyStyle} wrap="truncate">
              {` ${padded} `}
            </Text>
          );
        }
        return (
          <Text key={index} wrap="truncate">
            <Text {...frameStyle}>│</Text>
            <Text {...bodyStyle}>{` ${padded} `}</Text>
            <Text {...frameStyle}>│</Text>
          </Text>
        );
      })}
      {placement.framed ? <Text {...frameStyle} wrap="truncate">{`╰${'─'.repeat(edgeWidth)}╯`}</Text> : null}
    </Box>
  );
}

export type CascadingDropUpViewProps = {
  readonly providers: readonly ModelDropUpProvider[];
  readonly providerIndex: number;
  readonly providerTop: number;
  readonly modelIndex: number;
  readonly modelTop: number;
  readonly activePane: 'providers' | 'models';
  readonly placement: CascadingDropUpPlacement;
  readonly screenOffset: number;
  readonly filled: boolean;
};

export function CascadingDropUpView({
  providers,
  providerIndex,
  providerTop,
  modelIndex,
  modelTop,
  activePane,
  placement,
  screenOffset,
  filled,
}: CascadingDropUpViewProps) {
  const selected = providers[providerIndex];
  const modelItems = selected?.models ?? [];

  if (placement.mode === 'single-pane') {
    if (placement.showing === 'providers') {
      return (
        <DropUpView
          items={providers}
          index={providerIndex}
          top={providerTop}
          placement={placement.pane}
          screenOffset={screenOffset}
          filled={filled}
          arrows
          truncate="middle"
        />
      );
    }
    const singleItems = singlePaneModelItems(selected);
    const clampedTop = clampedSinglePaneModelTop(singleItems, modelTop, placement.pane.visibleRows);
    const singleIndex = modelItems.length === 0 ? 0 : modelIndex + 1;
    return (
      <DropUpView
        items={singleItems}
        index={singleIndex}
        top={clampedTop}
        placement={placement.pane}
        screenOffset={screenOffset}
        filled={filled}
        truncate="middle"
      />
    );
  }

  if (placement.providers.visibleRows === 0) return null;

  return (
    <>
      <DropUpView
        items={providers}
        index={providerIndex}
        top={providerTop}
        placement={placement.providers}
        screenOffset={screenOffset}
        filled={filled}
        arrows
        truncate="middle"
      />
      {placement.models !== undefined && placement.models.visibleRows > 0 ? (
        <DropUpView
          items={modelItems}
          index={activePane === 'models' ? modelIndex : -1}
          top={modelTop}
          placement={placement.models}
          screenOffset={screenOffset}
          filled={filled}
          truncate="middle"
        />
      ) : null}
    </>
  );
}
