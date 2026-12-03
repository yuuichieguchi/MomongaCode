import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SOURCE_ROOT = path.resolve(import.meta.dirname, '../src');
const READER = 'plan/account-list.ts';
const CLIENT = 'client/gateway-client.ts';

const sourceFiles = (directory: string): string[] =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });

describe('the gateway account list is read only by the one account-list reader', () => {
  it('no source file but the reader and the client that serves it reads the raw gateway account list', () => {
    const readers = sourceFiles(SOURCE_ROOT)
      .map((file) => path.relative(SOURCE_ROOT, file))
      .filter((file) => file !== READER && file !== CLIENT)
      .filter((file) => {
        const text = fs.readFileSync(path.join(SOURCE_ROOT, file), 'utf8');
        return /\.plan\.accounts\(\)/.test(text) || /\bGATEWAY_ACCOUNTS\b/.test(text);
      });
    expect(readers).toEqual([]);
  });
});
