import { describe, expectTypeOf, it } from 'vitest';
import type { PtyRelaySource, StartRuntimeProcessOptions } from '@momonga/runtime';
import type { RuntimeEntryDeps } from '../../src/process/entry.ts';

describe('the relay source of the terminal pane reaches the runtime', () => {
  it('RuntimeEntryDeps and StartRuntimeProcessOptions accept ptyRelay', () => {
    expectTypeOf<Pick<RuntimeEntryDeps, 'ptyRelay'>>().toEqualTypeOf<{ ptyRelay?: PtyRelaySource }>();
    expectTypeOf<Pick<StartRuntimeProcessOptions, 'ptyRelay'>>().toEqualTypeOf<{ ptyRelay?: PtyRelaySource }>();
  });
});
