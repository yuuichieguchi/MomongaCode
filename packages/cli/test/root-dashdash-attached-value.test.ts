import { describe, expect, it } from 'vitest';
import { splitAtRootDashDash } from '../src/root-dashdash.ts';
import { rootProgram } from './root-program-harness.ts';

const split = (...argv: string[]) => splitAtRootDashDash(argv, rootProgram().program);

describe('the split is withheld only when an option takes the word -- as its value (design §12)', () => {
  it.each([['--model=--'], ['-p--'], ['--print=--'], ['--resume=--']])('%s carries -- inside its own word and still splits', (attached) => {
    expect(split(attached, '--')).toEqual({ options: [attached], prompt: undefined });
    expect(split(attached, '--', 'status')).toEqual({ options: [attached], prompt: 'status' });
  });

  it('--model -- x does not split, as --model takes the word --', () => {
    expect(split('--model', '--', 'x')).toBeUndefined();
  });
});
