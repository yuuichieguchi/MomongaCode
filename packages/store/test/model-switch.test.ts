import { describe, expect, it } from 'vitest';
import { netModelSwitch } from '../src/model-switch.ts';

const ch = (previousModel: string, model: string) => ({ previousModel, model });

type Row = [changes: ReadonlyArray<{ previousModel: string; model: string }>, expected: { from: string; to: string } | undefined];

const ROWS: readonly Row[] = [
  [[], undefined],
  [[ch('a', 'b')], { from: 'a', to: 'b' }],
  [[ch('a', 'c')], { from: 'a', to: 'c' }],
  [[ch('b', 'a')], { from: 'b', to: 'a' }],
  [[ch('b', 'c')], { from: 'b', to: 'c' }],
  [[ch('c', 'a')], { from: 'c', to: 'a' }],
  [[ch('c', 'b')], { from: 'c', to: 'b' }],
  [[ch('a', 'b'), ch('b', 'a')], undefined],
  [[ch('a', 'b'), ch('b', 'c')], { from: 'a', to: 'c' }],
  [[ch('a', 'c'), ch('c', 'a')], undefined],
  [[ch('a', 'c'), ch('c', 'b')], { from: 'a', to: 'b' }],
  [[ch('b', 'a'), ch('a', 'b')], undefined],
  [[ch('b', 'a'), ch('a', 'c')], { from: 'b', to: 'c' }],
  [[ch('b', 'c'), ch('c', 'a')], { from: 'b', to: 'a' }],
  [[ch('b', 'c'), ch('c', 'b')], undefined],
  [[ch('c', 'a'), ch('a', 'b')], { from: 'c', to: 'b' }],
  [[ch('c', 'a'), ch('a', 'c')], undefined],
  [[ch('c', 'b'), ch('b', 'a')], { from: 'c', to: 'a' }],
  [[ch('c', 'b'), ch('b', 'c')], undefined],
  [[ch('a', 'b'), ch('b', 'a'), ch('a', 'b')], { from: 'a', to: 'b' }],
  [[ch('a', 'b'), ch('b', 'a'), ch('a', 'c')], { from: 'a', to: 'c' }],
  [[ch('a', 'b'), ch('b', 'c'), ch('c', 'a')], undefined],
  [[ch('a', 'b'), ch('b', 'c'), ch('c', 'b')], { from: 'a', to: 'b' }],
  [[ch('a', 'c'), ch('c', 'a'), ch('a', 'b')], { from: 'a', to: 'b' }],
  [[ch('a', 'c'), ch('c', 'a'), ch('a', 'c')], { from: 'a', to: 'c' }],
  [[ch('a', 'c'), ch('c', 'b'), ch('b', 'a')], undefined],
  [[ch('a', 'c'), ch('c', 'b'), ch('b', 'c')], { from: 'a', to: 'c' }],
  [[ch('b', 'a'), ch('a', 'b'), ch('b', 'a')], { from: 'b', to: 'a' }],
  [[ch('b', 'a'), ch('a', 'b'), ch('b', 'c')], { from: 'b', to: 'c' }],
  [[ch('b', 'a'), ch('a', 'c'), ch('c', 'a')], { from: 'b', to: 'a' }],
  [[ch('b', 'a'), ch('a', 'c'), ch('c', 'b')], undefined],
  [[ch('b', 'c'), ch('c', 'a'), ch('a', 'b')], undefined],
  [[ch('b', 'c'), ch('c', 'a'), ch('a', 'c')], { from: 'b', to: 'c' }],
  [[ch('b', 'c'), ch('c', 'b'), ch('b', 'a')], { from: 'b', to: 'a' }],
  [[ch('b', 'c'), ch('c', 'b'), ch('b', 'c')], { from: 'b', to: 'c' }],
  [[ch('c', 'a'), ch('a', 'b'), ch('b', 'a')], { from: 'c', to: 'a' }],
  [[ch('c', 'a'), ch('a', 'b'), ch('b', 'c')], undefined],
  [[ch('c', 'a'), ch('a', 'c'), ch('c', 'a')], { from: 'c', to: 'a' }],
  [[ch('c', 'a'), ch('a', 'c'), ch('c', 'b')], { from: 'c', to: 'b' }],
  [[ch('c', 'b'), ch('b', 'a'), ch('a', 'b')], { from: 'c', to: 'b' }],
  [[ch('c', 'b'), ch('b', 'a'), ch('a', 'c')], undefined],
  [[ch('c', 'b'), ch('b', 'c'), ch('c', 'a')], { from: 'c', to: 'a' }],
  [[ch('c', 'b'), ch('b', 'c'), ch('c', 'b')], { from: 'c', to: 'b' }],
];

describe('netModelSwitch is the change of model a run of model.changed events makes on balance (cli-tui.md 6.4 Hand-over line)', () => {
  it.each(ROWS)('%j is %j', (changes, expected) => {
    expect(netModelSwitch(changes)).toEqual(expected);
  });

  it('reads only the first previousModel and the last model, whatever lies between', () => {
    expect(netModelSwitch([ch('a', 'x'), ch('y', 'z'), ch('q', 'b')])).toEqual({ from: 'a', to: 'b' });
    expect(netModelSwitch([ch('a', 'x'), ch('y', 'a')])).toBeUndefined();
  });
});
