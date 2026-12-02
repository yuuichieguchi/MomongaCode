import { Box, Text } from 'ink';
import { useContext, useSyncExternalStore } from 'react';
import { escapeTerminalLine } from '@momonga/protocol';
import { ART_WIDTH, FIGURE } from '../figure.ts';
import type { ArtPart } from '../figure.ts';
import { edgeText } from './row-text.tsx';
import { TailPoseContext } from './tail-wag.ts';
import { borderOf, fillOf, styleOf } from './theme.ts';
import type { StyleToken } from './tokens.ts';
import { cutToWidth, displayWidth, wrapLine } from './wrap.ts';

export type HomeSuggestion = {
  readonly icon: string;
  readonly token: StyleToken;
  readonly label: string;
};

export const HOME_SUGGESTIONS: readonly HomeSuggestion[] = [
  { icon: '⌕', token: 'accent', label: 'Explore and understand the code' },
  { icon: '✎', token: 'banner.fur', label: 'Build a new feature, app or tool' },
  { icon: '✓', token: 'success', label: 'Review code and suggest changes' },
  { icon: '!', token: 'warning', label: 'Fix a problem or an error' },
] as const;

const CARDS_HEIGHT = 6;
const CARD_GAP = 2;
const MIN_CARDS_WIDTH = 48;
const CARD_PADDING = 2;
const FIGURE_GAP = 1;
const HEADING_PREFIX = 'What shall we build in ';
const HEADING_SUFFIX = '?';

export type HomeLayout = {
  readonly showFigure: boolean;
  readonly showCards: boolean;
  readonly topPad: number;
  readonly cardsGap: number;
  readonly cardsTop: number;
  readonly cardWidth: number;
  readonly folder: string;
};

export const homeHeadingText = (folder: string): string => `${HEADING_PREFIX}${folder}${HEADING_SUFFIX}`;

export const homeNoticeLines = (notices: readonly string[], width: number): string[] =>
  notices.flatMap((notice) => wrapLine(`! ${escapeTerminalLine(notice)}`, Math.max(1, width), { links: false }).map((line) => line.text));

export const homeLayout = (width: number, height: number, folder: string, noticesCount: number): HomeLayout => {
  const safeFolder = escapeTerminalLine(folder);
  const noticeRows = noticesCount > 0 ? noticesCount + 1 : 0;
  const cardWidth = Math.floor((width - CARD_GAP * (HOME_SUGGESTIONS.length - 1)) / HOME_SUGGESTIONS.length);
  const cardsFitWidth = width >= MIN_CARDS_WIDTH && cardWidth >= 10;
  const headingRows = 1;
  const fullHeight = FIGURE.length + FIGURE_GAP + headingRows + 2 + CARDS_HEIGHT + noticeRows;
  const tightHeight = FIGURE.length + FIGURE_GAP + headingRows + 1 + CARDS_HEIGHT + noticeRows;
  const showCards = cardsFitWidth && height >= tightHeight;
  const cardsGap = height >= fullHeight ? 2 : 1;
  const figureAndHeading = FIGURE.length + FIGURE_GAP + headingRows + noticeRows;
  const showFigure = width >= ART_WIDTH + 2 && (showCards || height >= figureAndHeading);
  const blockHeight = (showFigure ? FIGURE.length + FIGURE_GAP : 0) + headingRows + (showCards ? cardsGap + CARDS_HEIGHT : 0) + noticeRows;
  const topPad = Math.max(0, Math.floor((height - blockHeight) / 2));
  const cardsTop = topPad + (showFigure ? FIGURE.length + FIGURE_GAP : 0) + headingRows + cardsGap + 1;
  return { showFigure, showCards, topPad, cardsGap, cardsTop, cardWidth, folder: safeFolder };
};

export const homeCardAt = (width: number, height: number, folder: string, noticesCount: number, row: number, col: number): number | undefined => {
  const layout = homeLayout(width, height, folder, noticesCount);
  if (!layout.showCards) return undefined;
  if (row < layout.cardsTop || row >= layout.cardsTop + CARDS_HEIGHT) return undefined;
  for (let index = 0; index < HOME_SUGGESTIONS.length; index += 1) {
    const start = 1 + index * (layout.cardWidth + CARD_GAP);
    if (col >= start && col < start + layout.cardWidth) return index;
  }
  return undefined;
};

function FigureView({ width }: { width: number }) {
  const pose = useContext(TailPoseContext);
  const swung = useSyncExternalStore(pose.subscribe, pose.swung);
  return (
    <Box justifyContent="center" width={width}>
      <Box flexDirection="column" width={ART_WIDTH}>
        {FIGURE.map((row, index) => {
          const parts: readonly ArtPart[] = swung && row.swing !== undefined ? row.swing : row.rest;
          return (
            <Text key={index} wrap="truncate">
              {parts.map((part, partIndex) => (
                <Text key={partIndex} {...(part.token === undefined ? {} : styleOf([part.token]))}>
                  {part.text}
                </Text>
              ))}
            </Text>
          );
        })}
      </Box>
    </Box>
  );
}

function SuggestionCard({ item, width, filled, active }: { item: HomeSuggestion; width: number; filled: boolean; active: boolean }) {
  const inner = Math.max(1, width - 2 * CARD_PADDING);
  const lines = wrapLine(item.label, inner, { links: false }).slice(0, 2);
  if (!filled) {
    return (
      <Box flexDirection="column" width={width} height={CARDS_HEIGHT} borderStyle="round" {...borderOf(active ? 'accent' : 'border')} paddingX={1} overflow="hidden">
        <Text {...styleOf([item.token])} wrap="truncate">
          {item.icon}
        </Text>
        <Text> </Text>
        {Array.from({ length: 2 }, (_, idx) => (
          <Text key={idx} {...(active ? styleOf(['selection']) : {})} wrap="truncate">
            {lines[idx]?.text ?? ' '}
          </Text>
        ))}
      </Box>
    );
  }
  const bg = fillOf(active ? 'surface.cardHi' : 'surface.card');
  if (bg === undefined) return null;
  return (
    <Box flexDirection="column" width={width} height={CARDS_HEIGHT} overflow="hidden">
      <Text color={bg}>{edgeText('top', width)}</Text>
      <Box flexDirection="column" paddingX={CARD_PADDING} backgroundColor={bg}>
        <Text {...styleOf([item.token])} backgroundColor={bg} wrap="truncate">
          {item.icon}
        </Text>
        <Text backgroundColor={bg}> </Text>
        {Array.from({ length: 2 }, (_, idx) => (
          <Text key={idx} backgroundColor={bg} wrap="truncate">
            {lines[idx]?.text ?? ' '}
          </Text>
        ))}
      </Box>
      <Text color={bg}>{edgeText('bottom', width)}</Text>
    </Box>
  );
}

export type HomeViewProps = {
  readonly width: number;
  readonly height: number;
  readonly folder: string;
  readonly notices: readonly string[];
  readonly filled: boolean;
  readonly highlighted: number | undefined;
};

export function HomeView({ width, height, folder, notices, filled, highlighted }: HomeViewProps) {
  const noticeLines = homeNoticeLines(notices, width);
  const layout = homeLayout(width, height, folder, noticeLines.length);
  const headingWidth = displayWidth(homeHeadingText(layout.folder));
  const headingFitsOneLine = headingWidth <= width;
  return (
    <Box flexDirection="column" width={width} height={height} overflow="hidden">
      {Array.from({ length: layout.topPad }, (_, idx) => (
        <Text key={`pad-${idx}`}> </Text>
      ))}
      {layout.showFigure ? (
        <>
          <FigureView width={width} />
          <Text> </Text>
        </>
      ) : null}
      <Box justifyContent="center" width={width}>
        {headingFitsOneLine ? (
          <Text bold wrap="truncate">
            {HEADING_PREFIX}
            <Text bold underline>
              {layout.folder}
            </Text>
            {HEADING_SUFFIX}
          </Text>
        ) : (
          <Text bold wrap="truncate">
            {cutToWidth(homeHeadingText(layout.folder), width)}
          </Text>
        )}
      </Box>
      {layout.showCards ? (
        <>
          {Array.from({ length: layout.cardsGap }, (_, idx) => (
            <Text key={`gap-${idx}`}> </Text>
          ))}
          <Box flexDirection="row" width={width}>
            {HOME_SUGGESTIONS.map((item, index) => (
              <Box key={index} marginLeft={index === 0 ? 0 : CARD_GAP}>
                <SuggestionCard item={item} width={layout.cardWidth} filled={filled} active={highlighted === index} />
              </Box>
            ))}
          </Box>
        </>
      ) : null}
      {noticeLines.length > 0 ? (
        <>
          <Text> </Text>
          {noticeLines.map((line, index) => (
            <Text key={`notice-${index}`} {...styleOf(['warning'])} wrap="truncate">
              {line}
            </Text>
          ))}
        </>
      ) : null}
    </Box>
  );
}
