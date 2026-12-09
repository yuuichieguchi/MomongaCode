import { describe, expect, it } from 'vitest';
import { formatTestOutput, formatToolOutput } from '@momonga/context';

const BASH = { name: 'Bash', kind: 'execute' } as const;

const vitestFailureRaw = (): string =>
  [
    ...Array.from({ length: 60 }, (_unused, idx) => ` ✓ |unit| test/pass-${idx + 1}.test.ts (12 tests) ${10 + idx}ms`),
    '',
    ' FAIL  |unit| packages/tools/test/math.test.ts:14 > adds numbers correctly',
    'AssertionError: expected 5 to be 6',
    '    at packages/tools/test/math.test.ts:14:21',
    'Expected: 6',
    'Received: 5',
    '',
    ...Array.from({ length: 40 }, (_unused, idx) => ` ✓ |unit| test/more-${idx + 1}.test.ts (5 tests) 8ms`),
    ' Test Files  1 failed | 99 passed (100)',
    '      Tests  1 failed | 919 passed (920)',
    '   Duration  4.21s',
  ].join('\n');

const pytestFailureRaw = (): string =>
  [
    ...Array.from({ length: 50 }, (_unused, idx) => `tests/test_mod_${idx}.py::test_ok PASSED`),
    '=================================== FAILURES ===================================',
    '_______________________________ test_discount ________________________________',
    '    def test_discount():',
    '>       assert price(100) == 80',
    'E       AssertionError: assert 90 == 80',
    'tests/test_billing.py:22: AssertionError',
    '=========================== short test summary info ============================',
    'FAILED tests/test_billing.py::test_discount - AssertionError: assert 90 == 80',
    '========================= 1 failed, 50 passed in 0.85s =========================',
  ].join('\n');

const tscErrorRaw = (): string =>
  [
    ...Array.from({ length: 30 }, (_unused, idx) => `Checking file src/module-${idx}.ts...`),
    "src/service/auth.ts(42,15): error TS2345: Argument of type 'string | undefined' is not assignable to parameter of type 'string'.",
    '  Type \'undefined\' is not assignable to type \'string\'.',
    'Found 1 error in src/service/auth.ts:42',
  ].join('\n');

describe('formatTestOutput', () => {
  it('compresses vitest failure output to failing assertions and summary while satisfying T4-1 and T4-3', () => {
    const raw = vitestFailureRaw();
    const formatted = formatToolOutput({
      status: 'failed',
      output: raw,
      tool: BASH,
      enabled: ['test', 'log'],
      reader: 'ReadOutput',
      terms: [],
    });
    expect(formatted?.formatter).toBe('test');
    expect(formatted?.output).toContain('FAIL  |unit| packages/tools/test/math.test.ts:14');
    expect(formatted?.output).toContain('AssertionError: expected 5 to be 6');
    expect(formatted?.output).toContain('Test Files  1 failed | 99 passed (100)');
    expect(formatted?.output).not.toContain('test/pass-1.test.ts');
  });

  it('compresses pytest failure output', () => {
    const raw = pytestFailureRaw();
    const formatted = formatToolOutput({
      status: 'failed',
      output: raw,
      tool: BASH,
      enabled: ['test'],
      reader: 'ReadOutput',
      terms: [],
    });
    expect(formatted?.formatter).toBe('test');
    expect(formatted?.output).toContain('FAILED tests/test_billing.py::test_discount');
    expect(formatted?.output).not.toContain('test_mod_0.py::test_ok PASSED');
  });

  it('compresses tsc error output', () => {
    const raw = tscErrorRaw();
    const formatted = formatToolOutput({
      status: 'failed',
      output: raw,
      tool: BASH,
      enabled: ['test'],
      reader: 'ReadOutput',
      terms: [],
    });
    expect(formatted?.formatter).toBe('test');
    expect(formatted?.output).toContain('error TS2345');
    expect(formatted?.output).toContain('Found 1 error in src/service/auth.ts:42');
    expect(formatted?.output).not.toContain('Checking file src/module-0.ts');
  });

  it('returns undefined when no failure is present and falls back to log when enabled', () => {
    const passing = Array.from({ length: 60 }, () => 'warning: unused variable').join('\n');
    expect(formatTestOutput(passing)).toBeUndefined();
    const result = formatToolOutput({
      status: 'completed',
      output: passing,
      tool: BASH,
      enabled: ['test', 'log'],
      reader: 'ReadOutput',
      terms: [],
    });
    expect(result?.formatter).toBe('log');
  });

  it('does not apply test formatter when test is disabled in enabled list', () => {
    const raw = vitestFailureRaw();
    const result = formatToolOutput({
      status: 'failed',
      output: raw,
      tool: BASH,
      enabled: ['log'],
      reader: 'ReadOutput',
      terms: [],
    });
    expect(result?.formatter).not.toBe('test');
  });
});
