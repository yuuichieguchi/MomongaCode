import { SWITCH_CHUNK_ROWS } from './constants.ts';
import { isSettled } from './store.ts';
import type { StoreEntry } from './store.ts';
import type { ViewSource } from './viewport.ts';
import type { Row } from './wrap.ts';

export type SettledAt = (index: number) => boolean;

export type Due = { readonly index: number; readonly from: number; readonly to: number };

export type HistoryFeed = {
  pending(source: ViewSource, settled: SettledAt): boolean;
  plan(source: ViewSource, settled: SettledAt): readonly Due[];
  next(source: ViewSource, settled: SettledAt, within?: readonly Due[]): Row[];
  handed(): number;
  live(source: ViewSource, settled: SettledAt): Row[];
  unbroken(): boolean;
  outdated(source: ViewSource): boolean;
  partlyHanded(): number | undefined;
};

export const handOut = (final: number, offset: number, room: number): { from: number; to: number } => {
  const from = Math.min(offset, final);
  return { from, to: Math.min(final, from + room) };
};

type PartlyHanded = { index: number; offset: number; parse: object | undefined };

const keepsWithdrawable = (stored: StoreEntry): boolean => stored.entry.kind === 'assistant' || stored.entry.kind === 'thought';

export const createHistoryFeed = (printed = 0): HistoryFeed => {
  let floor = printed;
  const above = new Set<number>();
  const withRows = new Set<number>();
  let partial: PartlyHanded | undefined;
  const isHanded = (index: number): boolean => index < floor || above.has(index);
  const markHanded = (index: number): void => {
    above.add(index);
    while (above.has(floor)) {
      above.delete(floor);
      floor += 1;
    }
  };
  const offsetOf = (index: number): number => (partial?.index === index ? partial.offset : 0);
  const finalOf = (source: ViewSource, stored: StoreEntry, rows: readonly Row[], whole: boolean): number => {
    if (whole) return rows.length;
    return isSettled(stored.entry) ? 0 : source.finalRows(stored);
  };
  const plan = (source: ViewSource, settled: SettledAt): Due[] => {
    const due: Due[] = [];
    let held = partial?.index;
    for (let index = floor; index < source.count(); index += 1) {
      if (isHanded(index) || (held !== undefined && held !== index)) continue;
      const stored = source.at(index);
      const rows = source.rowsOf(stored);
      const whole = settled(index);
      if (whole && !source.parsed(stored)) break;
      const { from, to } = handOut(finalOf(source, stored, rows, whole), offsetOf(index), Number.POSITIVE_INFINITY);
      const finishes = whole && to >= rows.length;
      if (to > from || finishes) due.push({ index, from, to });
      if (finishes) held = undefined;
      else if (to > 0) break;
    }
    return due;
  };
  const waiting = (source: ViewSource, settled: SettledAt): boolean => {
    for (let index = floor; index < source.count(); index += 1) if (!isHanded(index) && settled(index)) return true;
    return false;
  };
  return {
    pending: (source, settled) => waiting(source, settled) || plan(source, settled).length > 0,
    plan,
    next: (source, settled, within = plan(source, settled)) => {
      const chunk: Row[] = [];
      for (const { index, from, to } of within) {
        if (chunk.length >= SWITCH_CHUNK_ROWS) break;
        if (isHanded(index) || (partial !== undefined && partial.index !== index)) continue;
        const stored = source.at(index);
        const rows = source.rowsOf(stored);
        const stands = Math.max(from, offsetOf(index));
        const range = handOut(Math.min(to, rows.length), stands, SWITCH_CHUNK_ROWS - chunk.length);
        const hands = range.to > range.from;
        if (hands) {
          chunk.push(...rows.slice(range.from, range.to));
          if (keepsWithdrawable(stored)) withRows.add(index);
        }
        const reached = hands ? range.to : stands;
        if (settled(index) && reached >= rows.length) {
          partial = undefined;
          markHanded(index);
        } else if (reached > 0) partial = { index, offset: reached, parse: source.parseOf(stored) };
      }
      return chunk;
    },
    handed: () => floor,
    live: (source, settled) => {
      const dueTo = new Map(plan(source, settled).map(({ index, to }) => [index, to]));
      const unhanded = (index: number): readonly Row[] => source.rowsOf(source.at(index)).slice(Math.max(offsetOf(index), dueTo.get(index) ?? 0));
      const rows: Row[] = [];
      if (partial !== undefined) rows.push(...unhanded(partial.index));
      for (let index = floor; index < source.count(); index += 1) if (index !== partial?.index && !isHanded(index)) rows.push(...unhanded(index));
      return rows;
    },
    unbroken: () => partial === undefined && above.size === 0,
    partlyHanded: () => partial?.index,
    outdated: (source) => {
      const count = source.count();
      for (const index of withRows) if (index >= count || source.at(index).entry.kind === 'retired') return true;
      if (partial === undefined) return false;
      if (partial.index >= count) return true;
      const stored = source.at(partial.index);
      return source.parseOf(stored) !== partial.parse || source.rowsOf(stored).length < partial.offset;
    },
  };
};
