import { Box, Text } from 'ink';
import type { ReactNode } from 'react';
import { OnSurface } from './on-surface.ts';
import { edgeText } from './row-text.tsx';
import { borderOf, fillOf } from './theme.ts';

export type CardForm = 'filled' | 'outlined' | 'bare';

export type CardPart = 'menu' | 'lines' | 'input' | 'spacer' | 'info';

export type CardRows = Readonly<Record<CardPart, number>>;

export type CardParts = Readonly<Record<CardPart, ReactNode>>;

const CARD_SIDE_COLUMNS = 2;

export const CARD_TEXT_LEFT = CARD_SIDE_COLUMNS;

export const cardInnerWidth = (width: number): number => Math.max(1, width - 2 * CARD_SIDE_COLUMNS);

const CARD_PARTS: readonly CardPart[] = ['menu', 'lines', 'input', 'spacer', 'info'];

export type CardLimit = 'exact' | 'atMost';

function Part({ rows, limit, children }: { rows: number; limit: CardLimit; children: ReactNode }) {
  if (rows === 0) return null;
  if (limit === 'atMost') {
    return (
      <Box maxHeight={rows} flexShrink={0} flexDirection="column" overflow="hidden">
        <Box flexDirection="column" flexShrink={0}>
          {children}
        </Box>
      </Box>
    );
  }
  return (
    <Box height={rows} flexShrink={0} flexDirection="column" overflow="hidden">
      {children}
    </Box>
  );
}

function Parts({ parts, rows, limit }: { parts: CardParts; rows: CardRows; limit: CardLimit }) {
  return CARD_PARTS.map((part) => (
    <Part key={part} rows={rows[part]} limit={limit}>
      {parts[part]}
    </Part>
  ));
}

export type CardProps = { readonly form: CardForm; readonly width: number; readonly rows: CardRows; readonly limit: CardLimit; readonly parts: CardParts };

export function Card({ form, width, rows, limit, parts }: CardProps) {
  if (form === 'bare') {
    return (
      <Box flexDirection="column" width={width}>
        <Parts parts={parts} rows={rows} limit={limit} />
      </Box>
    );
  }
  if (form === 'outlined') {
    return (
      <Box flexDirection="column" width={width} borderStyle="round" {...borderOf('border')} paddingX={CARD_SIDE_COLUMNS - 1}>
        <Parts parts={parts} rows={rows} limit={limit} />
      </Box>
    );
  }
  const fill = fillOf('surface.input');
  if (fill === undefined) throw new Error('a filled card is drawn only over a reported background');
  return (
    <OnSurface value="surface.input">
      <Box flexDirection="column" width={width}>
        <Text color={fill}>{edgeText('top', width)}</Text>
        <Box flexDirection="column" paddingX={CARD_SIDE_COLUMNS} backgroundColor={fill}>
          <Parts parts={parts} rows={rows} limit={limit} />
        </Box>
        <Text color={fill}>{edgeText('bottom', width)}</Text>
      </Box>
    </OnSurface>
  );
}
