import { displayWidth } from '../screen/wrap.ts';

const LABEL_GAP = 2;
const VALUE_INDENT = '    ';

export const rowLines = (label: string, value: string, valueColumn: number, width: number): readonly string[] => {
  if (value === '') return [label];
  const labelWidth = displayWidth(label);
  const valueWidth = displayWidth(value);
  if (labelWidth + LABEL_GAP + valueWidth > width) return [label, `${VALUE_INDENT}${value}`];
  const start = labelWidth + LABEL_GAP <= valueColumn && valueColumn + valueWidth <= width ? valueColumn : labelWidth + LABEL_GAP;
  return [`${label}${' '.repeat(start - labelWidth)}${value}`];
};
