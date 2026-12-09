import { Text } from 'ink';
import { formatTokens } from '../../format-tokens.ts';
import type { KeyTable } from '../keys/table.ts';
import { cutMiddleToWidth, displayWidth } from './wrap.ts';
import { modelWithEffort } from '../effort.ts';

export type FooterModel = { readonly name: string; readonly effort?: string };

export type FooterFacts = {
  mode: string | undefined;
  tokens: number;
  contextPercent: number | undefined;
  plan?: string | undefined;
  answer: string | undefined;
  statusHint?: readonly string[] | undefined;
  newline: string | undefined;
  update?: readonly string[] | undefined;
  model?: FooterModel;
};

const SHORTEST_CUT_WIDTH = 2;

const cutNameForms = (name: string): string[] => {
  const cuts = Array.from({ length: Math.max(displayWidth(name) - SHORTEST_CUT_WIDTH, 0) }, (_, offset) => cutMiddleToWidth(name, displayWidth(name) - 1 - offset));
  return [...new Set(cuts)].filter((cut) => displayWidth(cut) > 1);
};

export const modelForms = ({ name, effort }: FooterModel): string[] => [...(effort === undefined ? [] : [modelWithEffort(name, effort)]), name, ...cutNameForms(name)];

const bareEffort = (effort: string): string => effort.replace(/^effort:\s*/, '');

export const cardModelForms = ({ name, effort }: FooterModel): string[] => [...(effort === undefined ? [] : [`${name}  ${bareEffort(effort)}`]), name, ...cutNameForms(name)];

export { contextPercentOf } from './context-percent.ts';

export const newlineHintText = (hint: string): string | undefined => (hint === '' ? undefined : `${hint}: new line`);

export const planBadgeOf = (planInUseLabel: string): string => planInUseLabel.replace(/^Using\s+/i, '').trim();

const SEPARATOR = ' · ';

export const suggestionHintText = (keys: KeyTable): string => {
  const hint = keys.hintFor('suggestion.accept');
  return hint === '' ? '' : `${hint} accept suggestion`;
};

export const suggestionHintForms = (keys: KeyTable): readonly string[] => {
  const full = suggestionHintText(keys);
  const primary = keys.keyHint('suggestion.accept');
  return [...new Set([full, primary === '' ? '' : `${primary} accept`])].filter((form) => form !== '');
};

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

type ActiveRight = { kind: 'answer' | 'status' | 'update' | 'newline'; forms: readonly string[] };

const activeRightOf = (facts: FooterFacts): ActiveRight | undefined => {
  if (facts.answer !== undefined) return { kind: 'answer', forms: [facts.answer] };
  if (facts.statusHint !== undefined && facts.statusHint.length > 0) return { kind: 'status', forms: facts.statusHint };
  if (facts.update !== undefined && facts.update.length > 0) return { kind: 'update', forms: facts.update };
  if (facts.newline !== undefined) return { kind: 'newline', forms: [facts.newline] };
  return undefined;
};

const leftSegments = (facts: FooterFacts, showModel: boolean) => {
  const tokensSegment: RowSegment = { side: 'left', forms: [`tokens: ${formatTokens(facts.tokens)}`] };
  const contextSegment: RowSegment = { side: 'left', forms: [`context: ${facts.contextPercent === undefined ? 'unknown' : `${facts.contextPercent}%`}`] };
  const tailSegments: RowSegment[] = [
    ...(showModel && facts.model !== undefined ? [{ side: 'left' as const, forms: modelForms(facts.model) }] : []),
    ...(facts.plan !== undefined && facts.plan !== '' ? [{ side: 'left' as const, forms: [facts.plan] }] : []),
  ];
  return { tokensSegment, contextSegment, tailSegments };
};

const orderedSegments = (facts: FooterFacts, showModel: boolean, rightPlacement: 'afterContext' | 'beforeContext' | 'first'): RowSegment[] => {
  const right = activeRightOf(facts);
  const { tokensSegment, contextSegment, tailSegments } = leftSegments(facts, showModel);
  if (right === undefined) return [tokensSegment, contextSegment, ...tailSegments];
  const rightSegment: RowSegment = { side: 'right', forms: right.forms };
  if (right.kind === 'answer' || rightPlacement === 'first') return [rightSegment, tokensSegment, contextSegment, ...tailSegments];
  if (right.kind === 'newline') return [tokensSegment, contextSegment, ...tailSegments, rightSegment];
  return rightPlacement === 'beforeContext' ? [tokensSegment, rightSegment, contextSegment, ...tailSegments] : [tokensSegment, contextSegment, rightSegment, ...tailSegments];
};

export const footerSegments = (facts: FooterFacts, _keys: KeyTable, showModel = false): RowSegment[] => orderedSegments(facts, showModel, 'afterContext');

const fitFooter = (facts: FooterFacts, showModel: boolean, rightPlacement: 'afterContext' | 'beforeContext' | 'first', width: number): string => {
  const chosen = fit(orderedSegments(facts, showModel, rightPlacement), width);
  if (facts.plan === undefined || facts.plan === '' || chosen.includes('context:') || !chosen.includes(facts.plan)) return chosen;
  return fit(orderedSegments({ ...facts, plan: undefined }, showModel, rightPlacement), width);
};

export const footerRow = (facts: FooterFacts, width: number, _keys: KeyTable, showModel = false): string => {
  const right = activeRightOf(facts);
  const primary = fitFooter(facts, showModel, 'afterContext', width);
  if (right === undefined || right.kind === 'answer' || right.kind === 'newline') return primary;
  if (right.forms.some((form) => primary.includes(form))) return primary;
  const withoutContext = fitFooter(facts, showModel, 'beforeContext', width);
  if (right.forms.some((form) => withoutContext.includes(form))) return withoutContext;
  return fitFooter(facts, showModel, 'first', width);
};

export const infoSegments = (facts: FooterFacts, keys: KeyTable): RowSegment[] => [
  ...(facts.mode === undefined ? [] : [{ side: 'left' as const, forms: modeForms(facts.mode, keys.keyHint('mode.cycle')) }]),
  ...(facts.model === undefined ? [] : [{ side: 'right' as const, forms: modelForms(facts.model) }]),
];

export const infoRow = (facts: FooterFacts, width: number, keys: KeyTable): string => fit(infoSegments(facts, keys), width);

export const UNCONNECTED_FOOTER = 'no model connected · /login';

export type FooterProps = { facts: FooterFacts | undefined; panelModel?: FooterModel | undefined; showModel?: boolean; hint: string | undefined; update?: readonly string[] | undefined; unconnected: boolean; width: number; keys: KeyTable };

const loneUpdateRow = (connection: string | undefined, update: readonly string[], width: number): string => {
  if (connection !== undefined) {
    const combined = fit([{ side: 'left', forms: [connection] }, { side: 'right', forms: update }], width);
    if (update.some((form) => combined.includes(form))) return combined;
  }
  const single = fit([{ side: 'right', forms: update }], width);
  const pad = Math.max(0, width - displayWidth(single));
  return `${' '.repeat(pad)}${single}`;
};

export function Footer({ facts, panelModel, showModel = false, hint, update, unconnected, width, keys }: FooterProps) {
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
      {lone === undefined ? null : (
        <Text dimColor wrap="truncate">
          {lone}
        </Text>
      )}
    </>
  );
}
