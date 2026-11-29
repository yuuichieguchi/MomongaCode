import { describe, expect, expectTypeOf, it } from 'vitest';
import type { McpAdminOptions } from '@momonga/runtime';

type WithoutHelper = Omit<McpAdminOptions, 'helper'>;

const asAdminOptions = (options: WithoutHelper): McpAdminOptions =>
  // @ts-expect-error
  options;

describe('createMcpAdmin always gets the headersHelper runner (10.1)', () => {
  it('requires the helper option in its type', () => {
    expectTypeOf<McpAdminOptions>().toHaveProperty('helper');
    expectTypeOf<McpAdminOptions['helper']>().not.toEqualTypeOf<McpAdminOptions['helper'] | undefined>();
    expect(asAdminOptions).toBeTypeOf('function');
  });
});
