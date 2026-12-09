import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { makeBuiltins, range, resultOf } from './fixtures.ts';

const ACCEPT = { mode: 'acceptEdits' } as const;

describe('Edit whitespace normalization and failure feedback', () => {
  it('applies a unique trailing-whitespace normalized match and notes the strategy', async () => {
    const tools = await makeBuiltins();
    const file = tools.write('trail.ts', 'export function greet() {   \n  return "hi";\t\n}\n');
    tools.markRead(file);

    const result = resultOf(
      await tools.run(
        'Edit',
        {
          file_path: file,
          old_string: 'export function greet() {\n  return "hi";\n}',
          new_string: 'export function greet() {\n  return "hello";\n}',
        },
        ACCEPT,
      ),
    );

    expect(result.status).toBe('completed');
    expect(fs.readFileSync(file, 'utf8')).toBe('export function greet() {\n  return "hello";\n}\n');
    expect(result.output).toContain('Matched with normalized whitespace (trailing_whitespace).');
  });

  it('refuses ambiguous trailing-whitespace matches with line numbers when replace_all is unset', async () => {
    const tools = await makeBuiltins();
    const file = tools.write('dup-trail.ts', 'const x = 1;  \nconst y = 2;\nconst x = 1;\t\n');
    tools.markRead(file);

    const result = resultOf(
      await tools.run('Edit', { file_path: file, old_string: 'const x = 1;', new_string: 'const x = 9;' }, ACCEPT),
    );

    expect(result.status).toBe('failed');
    expect(result.output).toContain('found 2 matches; add surrounding context to make old_string unique or set replace_all (lines 1, 3)');
    expect(fs.readFileSync(file, 'utf8')).toBe('const x = 1;  \nconst y = 2;\nconst x = 1;\t\n');
  });

  it('applies a unique common-indent shifted match while preserving relative indentation', async () => {
    const tools = await makeBuiltins();
    const file = tools.write(
      'indent.ts',
      [
        'export function outer() {',
        '    if (ready) {',
        '        const val = 1;',
        '        return val;',
        '    }',
        '}',
        '',
      ].join('\n'),
    );
    tools.markRead(file);

    const result = resultOf(
      await tools.run(
        'Edit',
        {
          file_path: file,
          old_string: ['if (ready) {', '    const val = 1;', '    return val;', '}'].join('\n'),
          new_string: ['if (ready) {', '    const val = 2;', '    return val + 1;', '}'].join('\n'),
        },
        ACCEPT,
      ),
    );

    expect(result.status).toBe('completed');
    expect(fs.readFileSync(file, 'utf8')).toBe(
      [
        'export function outer() {',
        '    if (ready) {',
        '        const val = 2;',
        '        return val + 1;',
        '    }',
        '}',
        '',
      ].join('\n'),
    );
    expect(result.output).toContain('Matched with normalized whitespace (indent_shifted).');
    expect(result).toMatchObject({ added: 2, removed: 2 });
  });

  it('refuses ambiguous indent-shifted matches with line numbers', async () => {
    const tools = await makeBuiltins();
    const file = tools.write(
      'dup-indent.ts',
      ['function a() {', '    return 1;', '}', 'function b() {', '        return 1;', '}', ''].join('\n'),
    );
    tools.markRead(file);

    const result = resultOf(
      await tools.run('Edit', { file_path: file, old_string: '  return 1;', new_string: '  return 2;' }, ACCEPT),
    );

    expect(result.status).toBe('failed');
    expect(result.output).toContain('found 2 matches');
    expect(result.output).toContain('lines 2, 5');
  });

  it('includes nearest numbered lines (capped at 12 lines) when old_string misses', async () => {
    const tools = await makeBuiltins();
    const padding = range(1, 20).map((n) => `const line${n} = ${n};`);
    const file = tools.write(
      'near.ts',
      [
        ...padding,
        'export function computeTotal(items: number[]) {',
        '  const baseSum = items.reduce((a, b) => a + b, 0);',
        '  return baseSum * 1.1;',
        '}',
        '',
      ].join('\n'),
    );
    tools.markRead(file);

    const result = resultOf(
      await tools.run(
        'Edit',
        {
          file_path: file,
          old_string: 'export function computeTotal(items: number[]) {\n  return 0;\n}',
          new_string: 'export function computeTotal() { return 1; }',
        },
        ACCEPT,
      ),
    );

    expect(result.status).toBe('failed');
    expect(result.output).toContain('Closest lines in');
    expect(result.output).toContain('export function computeTotal(items: number[]) {');
    expect(result.output).toContain('Retry Edit using the exact lines above.');
    const numbered = result.output.split('\n').filter((line) => /^\s+\d+\t/.test(line));
    expect(numbered.length).toBeGreaterThan(0);
    expect(numbered.length).toBeLessThanOrEqual(12);
  });

  it('omits nearest-line snippet when file has no meaningful token or line overlap', async () => {
    const tools = await makeBuiltins();
    const file = tools.write('unrelated.txt', 'alpha\nbeta\ngamma\n');
    tools.markRead(file);

    const result = resultOf(
      await tools.run(
        'Edit',
        { file_path: file, old_string: 'completelyUnrelatedIdentifier', new_string: 'other' },
        ACCEPT,
      ),
    );

    expect(result.status).toBe('failed');
    expect(result.output).toContain('It must match the file exactly, including whitespace and indentation.');
    expect(result.output).not.toContain('Closest lines');
  });
});
