import { Text } from 'ink';
import { useContext } from 'react';
import { OnSurface } from './on-surface.ts';
import { controlFillOf, selectionOver } from './theme.ts';
import type { TextStyle } from './theme.ts';

export type ControlProps = { readonly label: string; readonly lit: boolean };

const restStyle = (): TextStyle => {
  const fill = controlFillOf();
  return fill === undefined ? {} : { backgroundColor: fill };
};

export function Control({ label, lit }: ControlProps) {
  const surface = useContext(OnSurface);
  return <Text {...(lit ? selectionOver(surface) : restStyle())}>{label}</Text>;
}
