import { Text } from 'ink';
import { useContext } from 'react';
import { OnSurface } from './on-surface.ts';
import { controlFillOf, controlTextOf, fillOf, selectionOver } from './theme.ts';
import type { TextStyle } from './theme.ts';

export type ControlVariant = 'accent' | 'secondary';

export type ControlProps = { readonly label: string; readonly lit: boolean; readonly variant?: ControlVariant };

const restStyle = (variant: ControlVariant): TextStyle => {
  if (variant === 'secondary') {
    const bg = fillOf('surface.cardHi');
    return bg === undefined ? {} : { backgroundColor: bg };
  }
  const fill = controlFillOf();
  if (fill === undefined) return {};
  const fg = controlTextOf();
  return { backgroundColor: fill, ...(fg === undefined ? {} : { color: fg }), bold: true };
};

export function Control({ label, lit, variant = 'accent' }: ControlProps) {
  const surface = useContext(OnSurface);
  return <Text {...(lit ? selectionOver(variant === 'secondary' ? 'surface.cardHi' : surface) : restStyle(variant))}>{label}</Text>;
}
