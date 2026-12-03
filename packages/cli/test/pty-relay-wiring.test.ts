import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.join(import.meta.dirname, '..', '..', '..');

const spanOf = (text: string, from: string, to: string): string => {
  const begin = text.indexOf(from);
  if (begin === -1) return `missing ${from}`;
  const end = text.indexOf(to, begin + from.length);
  if (end === -1) return `unterminated ${from}`;
  return text.slice(begin, end + to.length).replace(/\s+/g, ' ');
};

describe('daemonEntries hands the runtime entry the relay source of the terminal pane', () => {
  const entries = fs.readFileSync(path.join(ROOT, 'packages/cli/src/daemon/entries.ts'), 'utf8');
  const handed = spanOf(entries, 'return runRuntimeEntry(io, {', '});');

  it('the relay source is hostPtyRelaySource', () => {
    expect(entries.includes('const ptyRelay = hostPtyRelaySource();')).toBe(true);
    expect(entries.includes("import { hostPtyRelaySource } from '../pty-relay/host.ts';")).toBe(true);
  });

  it('ptyRelay is passed when present', () => {
    expect(handed.includes(' ...(ptyRelay === undefined ? {} : { ptyRelay }), ')).toBe(true);
  });
});
