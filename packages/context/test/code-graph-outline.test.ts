import { describe, expect, it } from 'vitest';
import { outlineSourceFile } from '../src/code-graph.ts';

describe('outlineSourceFile', () => {
  it('extracts exported and local symbols with 1-based line ranges for TypeScript files', () => {
    const source = [
      'export interface UserConfig {',
      '  name: string;',
      '}',
      '',
      'function helper(x: number): number {',
      '  return x + 1;',
      '}',
      '',
      'export async function loadUser(id: string): Promise<UserConfig> {',
      '  return { name: id + String(helper(1)) };',
      '}',
    ].join('\n');

    const outline = outlineSourceFile('src/user.ts', source);
    expect(outline).toBeDefined();
    expect(outline).toContain('export interface UserConfig [L1-L3]');
    expect(outline).toContain('function helper [L5-L7]');
    expect(outline).toContain('export function loadUser [L9-L11]');
  });

  it('caps output at maxLines and reports remaining symbol count', () => {
    const fns = Array.from({ length: 12 }, (_, idx) => `export function fn${idx}(): number {\n  return ${idx};\n}`).join('\n');
    const outline = outlineSourceFile('src/many.ts', fns, 5);
    expect(outline).toBeDefined();
    const lines = outline!.split('\n');
    expect(lines).toHaveLength(5);
    expect(lines[4]).toBe('... (+8 more symbols)');
  });

  it('returns undefined for unsupported extensions or files without symbols', () => {
    expect(outlineSourceFile('notes.txt', 'hello world')).toBeUndefined();
    expect(outlineSourceFile('config.json', '{"a": 1}')).toBeUndefined();
    expect(outlineSourceFile('src/empty.ts', '// just a comment\n')).toBeUndefined();
  });
});
