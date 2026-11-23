import { describe, expect, it } from 'vitest';
import { inertSandbox } from './helpers.ts';
import { fixedSandboxBindings } from '../../src/process/sandbox-bindings.ts';

describe('fixedSandboxBindings', () => {
  it('hands out one binding with the same sandbox on every acquire', async () => {
    const sandbox = inertSandbox;
    const bindings = fixedSandboxBindings(sandbox);
    const signal = new AbortController().signal;
    const first = await bindings.acquire(signal);
    const second = await bindings.acquire(signal);
    expect(first.value.sandbox).toBe(sandbox);
    expect(second.value).toBe(first.value);
  });
});
