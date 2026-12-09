import { describe, expect, it } from 'vitest';
import { makeBuiltins, range, resultOf } from './fixtures.ts';

const stubOutline = (filePath: string, content: string): string | undefined => {
  if (!filePath.endsWith('.ts')) return undefined;
  const lines = content.split('\n');
  const syms = lines.flatMap((line, index) =>
    line.startsWith('export function ') ? [`- export function ${line.slice('export function '.length, line.indexOf('('))} [L${index + 1}-L${index + 1}]`] : [],
  );
  return syms.length === 0 ? undefined : syms.join('\n');
};

describe('Read L0 outline and truncation outline', () => {
  it('returns only L0 outline when outline: true and does not mark file as read for Edit', async () => {
    const tools = await makeBuiltins();
    const file = tools.write('src/app.ts', 'export function alpha() {\n  return 1;\n}\nexport function beta() {\n  return 2;\n}\n');

    const outlined = resultOf(await tools.run('Read', { file_path: file, outline: true }, { outlineFile: stubOutline }));
    expect(outlined.status).toBe('completed');
    expect(outlined.output).toContain('[L0 outline of');
    expect(outlined.output).toContain('- export function alpha [L1-L1]');
    expect(outlined.output).toContain('- export function beta [L4-L4]');
    expect(outlined.output).not.toContain('return 1;');
    expect(tools.session.readLedger.has(file)).toBe(false);

    const editAttempt = resultOf(
      await tools.run('Edit', { file_path: file, old_string: 'return 1;', new_string: 'return 9;' }, { mode: 'acceptEdits' }),
    );
    expect(editAttempt.status).toBe('failed');
    expect(editAttempt.output).toMatch(/Read/i);
  });

  it('auto-appends L0 outline when a large AST-supported file is truncated within budget', async () => {
    const tools = await makeBuiltins({ outputLimitChars: 2400 });
    const body = range(1, 200)
      .map((n) => `export function fn${n}() { return ${n}; /* padding padding padding */ }`)
      .join('\n');
    const file = tools.write('src/big.ts', body);

    const result = resultOf(await tools.run('Read', { file_path: file }, { outlineFile: stubOutline }));
    expect(result.status).toBe('completed');
    expect(result.output.length).toBeLessThanOrEqual(2400);
    expect(result.output).toContain('[Showed lines 1–');
    expect(result.output).toContain('[File L0 outline (200 lines):]');
    expect(result.output).toContain('- export function fn1 [L1-L1]');
  });

  it('does not append a redundant L0 outline when the whole file fits in one Read', async () => {
    const tools = await makeBuiltins({ outputLimitChars: 10_000 });
    const file = tools.write('src/small.ts', 'export function tiny() {\n  return 42;\n}\n');

    const result = resultOf(await tools.run('Read', { file_path: file }, { outlineFile: stubOutline }));
    expect(result.status).toBe('completed');
    expect(result.output).not.toContain('[File L0 outline');
  });

  it('returns a clear note when outline: true is used on an unsupported file type', async () => {
    const tools = await makeBuiltins();
    const file = tools.write('notes.txt', 'plain text\nline two\n');

    const result = resultOf(await tools.run('Read', { file_path: file, outline: true }, { outlineFile: stubOutline }));
    expect(result.status).toBe('completed');
    expect(result.output).toContain('[No AST outline available for notes.txt (2 lines); pass offset and limit to Read]');
  });
});
