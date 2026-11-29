import { describe, expectTypeOf, it } from 'vitest';
import type { WorkerOptions } from '../../src/worker/types.ts';
import type { hookRunContextFor } from '../../src/worker/hook-step.ts';

describe('the worker is given its hook facts on every path', () => {
  it('requires hookOutboundNetwork in the worker options', () => {
    expectTypeOf<Pick<WorkerOptions, 'hookOutboundNetwork'>>().toEqualTypeOf<Required<Pick<WorkerOptions, 'hookOutboundNetwork'>>>();
  });

  it('has no default for the facts of hookRunContextFor', () => {
    expectTypeOf<Parameters<typeof hookRunContextFor>['length']>().toEqualTypeOf<9>();
  });
});
