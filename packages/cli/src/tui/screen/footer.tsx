import { Text } from 'ink';
import { escapeTerminalLine } from '@momonga/protocol';
import { formatTokens } from '../../format-tokens.ts';
import type { KeyTable } from '../keys/table.ts';
import { cutToWidth, displayWidth } from './wrap.ts';
import { modelWithEffort } from '../effort.ts';

export type FooterModel = { readonly name: string; readonly effort?: string };

export type FooterFacts = { mode: string | undefined; tokens: number; contextPercent: number | undefined; imageInput: boolean; answer: string | undefined; newline: string | undefined; update?: readonly string[] | undefined; model?: FooterModel };

const SHORTEST_CUT_WIDTH = 2;

const cutNameForms = (name: string): string[] => {
  const cuts = Array.from({ length: Math.max(displayWidth(name) - SHORTEST_CUT_WIDTH, 0) }, (_, offset) => cutToWidth(name, displayWidth(name) - 1 - offset));
  return [...new Set(cuts)].filter((cut) => displayWidth(cut) > 1);
};

export const modelForms = ({ name, effort }: FooterModel): string[] => [...(effort === undefined ? [] : [modelWithEffort(name, effort)]), name, ...cutNameForms(name)];

const bareEffort = (effort: string): string => effort.replace(/^effort:\s*/, '');

export const cardModelForms = ({ name, effort }: FooterModel): string[] => [...(effort === undefined ? [] : [`${name}  ${bareEffort(effort)}`]), name, ...cutNameForms(name)];

export { contextPercentOf } from './context-percent.ts';

export const newlineHintText = (hint: string): string | undefined => (hint === '' ? undefined : `${hint}: new line`);

const SEPARATOR = ' · ';

const IMAGE_HINT = 'image input: paste a file path';

export const suggestionHintText = (keys: KeyTable): string => `${keys.hintFor('suggestion.accept')} accept suggestion`;

export type RowSegment = { side: 'left' | 'right'; forms: readonly string[] };

const drawnOf = (shown: readonly string[], sides: readonly RowSegment['side'][], width: number): string | undefined => {
  const left = shown.filter((_, index) => sides[index] === 'left').join(SEPARATOR);
  const right = shown.filter((_, index) => sides[index] === 'right').join(SEPARATOR);
  if (left === '' || right === '') return displayWidth(left) + displayWidth(right) <= width ? `${left}${right}` : undefined;
  const gap = width - displayWidth(left) - displayWidth(right);
  return gap >= 1 ? `${left}${' '.repeat(gap)}${right}` : undefined;
};

export const fit = (segments: readonly RowSegment[], width: number): string => {
  const [first] = segments;
  if (first === undefined) return '';
  const kept: { side: RowSegment['side']; form: string }[] = [];
  const fits = (side: RowSegment['side'], candidate: string): boolean => drawnOf([...kept.map((taken) => taken.form), candidate], [...kept.map((taken) => taken.side), side], width) !== undefined;
  for (const segment of segments) {
    const form = segment.forms.find((candidate) => fits(segment.side, candidate));
    if (form === undefined && segment === first) return first.forms.at(-1) ?? '';
    if (form !== undefined) kept.push({ side: segment.side, form });
  }
  return drawnOf(kept.map((taken) => taken.form), kept.map((taken) => taken.side), width) ?? '';
};

const modeForms = (mode: string, cycle: string): string[] => [...(cycle === '' ? [] : [`mode: ${mode} (${cycle})`]), `mode: ${mode}`, mode];

const segmentsOf = (facts: FooterFacts, showModel: boolean, updateBeforeContext: boolean): RowSegment[] => {
  const update = facts.answer === undefined && facts.update !== undefined && facts.update.length > 0 ? facts.update : undefined;
  const contextSegment: RowSegment = { side: 'left', forms: [`context: ${facts.contextPercent === undefined ? 'unknown' : `${facts.contextPercent}%`}`] };
  const updateSegment: RowSegment[] = update === undefined ? [] : [{ side: 'right', forms: update }];
  return [
    ...(facts.answer === undefined ? [] : [{ side: 'right' as const, forms: [facts.answer] }]),
    { side: 'left', forms: [`tokens: ${formatTokens(facts.tokens)}`] },
    ...(updateBeforeContext ? [...updateSegment, contextSegment] : [contextSegment, ...updateSegment]),
    ...(showModel && facts.model !== undefined ? [{ side: 'left' as const, forms: modelForms(facts.model) }] : []),
    ...(facts.imageInput ? [{ side: 'left' as const, forms: [IMAGE_HINT] }] : []),
    ...(facts.answer !== undefined || update !== undefined || facts.newline === undefined ? [] : [{ side: 'right' as const, forms: [facts.newline] }]),
  ];
};

export const footerSegments = (facts: FooterFacts, _keys: KeyTable, showModel = false): RowSegment[] => segmentsOf(facts, showModel, false);

export const footerRow = (facts: FooterFacts, width: number, _keys: KeyTable, showModel = false): string => {
  const update = facts.answer === undefined && facts.update !== undefined && facts.update.length > 0 ? facts.update : undefined;
  const primary = fit(segmentsOf(facts, showModel, false), width);
  if (update === undefined || update.some((form) => primary.includes(form))) return primary;
  return fit(segmentsOf(facts, showModel, true), width);
};

export const infoSegments = (facts: FooterFacts, keys: KeyTable): RowSegment[] => [
  ...(facts.mode === undefined ? [] : [{ side: 'left' as const, forms: modeForms(facts.mode, keys.keyHint('mode.cycle')) }]),
  ...(facts.model === undefined ? [] : [{ side: 'right' as const, forms: modelForms(facts.model) }]),
];

export const infoRow = (facts: FooterFacts, width: number, keys: KeyTable): string => fit(infoSegments(facts, keys), width);

export const UNCONNECTED_FOOTER = 'no model connected · /login';

export type FooterProps = { facts: FooterFacts | undefined; panelModel?: FooterModel | undefined; showModel?: boolean; hint: string | undefined; update?: readonly string[] | undefined; unconnected: boolean; planRow: string | undefined; width: number; rows: number; keys: KeyTable };

export const planRowFits = (planRow: string | undefined, width: number): boolean => planRow !== undefined && displayWidth(escapeTerminalLine(planRow)) <= width;

const loneUpdateRow = (connection: string | undefined, update: readonly string[], width: number): string => {
  if (connection !== undefined) {
    const combined = fit([{ side: 'left', forms: [connection] }, { side: 'right', forms: update }], width);
    if (update.some((form) => combined.includes(form))) return combined;
  }
  const single = fit([{ side: 'right', forms: update }], width);
  const pad = Math.max(0, width - displayWidth(single));
  return `${' '.repeat(pad)}${single}`;
};

export function Footer({ facts, panelModel, showModel = false, hint, update, unconnected, planRow, width, rows, keys }: FooterProps) {
  const connection = panelModel === undefined ? (unconnected ? UNCONNECTED_FOOTER : undefined) : fit([{ side: 'left', forms: modelForms(panelModel) }], width);
  const activeUpdate = update !== undefined && update.length > 0 ? update : undefined;
  const lone = facts === undefined ? (hint ?? (activeUpdate !== undefined ? loneUpdateRow(connection, activeUpdate, width) : connection)) : undefined;
  return (
    <>
      {facts === undefined ? null : (
        <Text dimColor wrap="truncate">
          {footerRow(facts, width, keys, showModel)}
        </Text>
      )}
      {planRow !== undefined && rows > 1 ? (
        <Text dimColor wrap="truncate">
          {escapeTerminalLine(planRow)}
        </Text>
      ) : null}
      {lone === undefined ? null : (
        <Text dimColor wrap="truncate">
          {lone}
        </Text>
      )}
    </>
  );
}
