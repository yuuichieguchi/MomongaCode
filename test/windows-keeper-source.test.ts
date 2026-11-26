import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { SOURCE_SCAN_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { KEEPER_EXIT_CODES } from '../packages/foundation/src/process-contract.ts';
import { KEEPER_FAILURE_REASONS } from '../packages/foundation/src/platform/windows-keeper.ts';
import { ROOT } from './support/source-scan.ts';

vi.setConfig({ testTimeout: SOURCE_SCAN_TEST_TIMEOUT_MS });

const SOURCE = fs.readFileSync(path.join(ROOT, 'native/windows-keeper/keeper.c'), 'utf8');

const CONTRACT: ReadonlyArray<readonly [string, number]> = [
  ['usage', 0x4d4b0001],
  ['pipe-unavailable', 0x4d4b0002],
  ['name-taken', 0x4d4b0003],
  ['containment-unavailable', 0x4d4b0004],
  ['marker-unavailable', 0x4d4b0005],
  ['launch-failed', 0x4d4b0006],
  ['job-absent', 0x4d4b0007],
  ['owner-lost', 0x4d4b0008],
  ['terminated', 0x4d4b0009],
  ['pin-unavailable', 0x4d4b000a],
];

const SENT_REASONS = ['name-taken', 'containment-unavailable', 'marker-unavailable', 'launch-failed', 'job-absent', 'pin-unavailable'];

const constantOf = (name: string): string => `EXIT_${name.toUpperCase().replaceAll('-', '_')}`;

const exitDefinitions = (): Array<readonly [string, number]> =>
  [...SOURCE.matchAll(/^#define (EXIT_[A-Z_]+) 0x([0-9A-Fa-f]{8})u?\s*$/gm)].map((match) => [match[1] ?? '', Number.parseInt(match[2] ?? '', 16)] as const);

const closingParenthesis = (text: string, open: number): number => {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '(') depth += 1;
    if (text[index] === ')') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  throw new Error(`no closing parenthesis after offset ${open} of keeper.c`);
};

const closingBrace = (text: string, open: number): number => {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '{') depth += 1;
    if (text[index] === '}') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  throw new Error(`no closing brace after offset ${open} of keeper.c`);
};

const topLevelArguments = (inside: string): string[] => {
  const words: string[] = [];
  let depth = 0;
  let current = '';
  for (const character of inside) {
    if (character === '(') depth += 1;
    if (character === ')') depth -= 1;
    if (character === ',' && depth === 0) {
      words.push(current.trim());
      current = '';
    } else current += character;
  }
  words.push(current.trim());
  return words;
};

type Call = { start: number; args: string[] };

const callsOf = (name: string, text: string = SOURCE): Call[] =>
  [...text.matchAll(new RegExp(`\\b${name}\\(`, 'g'))].flatMap((match) => {
    const open = (match.index ?? 0) + name.length;
    const close = closingParenthesis(text, open);
    if (/^\s*\{/.test(text.slice(close + 1))) return [];
    return [{ start: match.index ?? 0, args: topLevelArguments(text.slice(open + 1, close)) }];
  });

type CFunction = { name: string; start: number; body: string };

const functions = (): CFunction[] =>
  [...SOURCE.matchAll(/^(?:static\s+)?[A-Za-z_][\w\s*]*?\b(\w+)\([^;{]*\)\s*\{/gm)].map((match) => {
    const brace = (match.index ?? 0) + match[0].length - 1;
    return { name: match[1] ?? '', start: match.index ?? 0, body: SOURCE.slice(brace, closingBrace(SOURCE, brace) + 1) };
  });

const calledIn = (text: string, known: ReadonlySet<string>): string[] => [...text.matchAll(/\b(\w+)\(/g)].map((match) => match[1] ?? '').filter((name) => known.has(name));

const reachableFrom = (text: string): Set<string> => {
  const all = functions();
  const byName = new Map(all.map((entry) => [entry.name, entry.body]));
  const known = new Set(byName.keys());
  const seen = new Set<string>();
  const waiting = calledIn(text, known);
  for (let name = waiting.pop(); name !== undefined; name = waiting.pop()) {
    if (seen.has(name)) continue;
    seen.add(name);
    waiting.push(...calledIn(byName.get(name) ?? '', known));
  }
  return seen;
};

const pinOpenings = (): Call[] => callsOf('CreateFileW').filter((call) => call.args.some((arg) => arg.includes('FILE_FLAG_OPEN_REPARSE_POINT')));

const flagsOf = (arg: string | undefined): string[] => (arg ?? '').split('|').map((flag) => flag.trim()).sort();

describe('keeper.c names the exit codes and reason words of the TypeScript contract', () => {
  it('defines one EXIT_ constant per keeper exit code, with the same number, in the same order', () => {
    expect(exitDefinitions()).toEqual(CONTRACT.map(([name, code]) => [constantOf(name), code]));
    expect(Object.entries(KEEPER_EXIT_CODES)).toEqual(CONTRACT.map(([name, code]) => [name, code]));
  });

  it('sends each failure under the reason word whose exit code it ends with, and every reason word the client knows is sent', () => {
    const sent = new Map<string, string[]>();
    for (const [name] of CONTRACT) {
      for (const match of SOURCE.matchAll(new RegExp(`"${name}"`, 'g'))) {
        const statementEnd = SOURCE.indexOf(';', match.index ?? 0);
        const statement = SOURCE.slice(match.index ?? 0, statementEnd);
        const constants = [...statement.matchAll(/\bEXIT_[A-Z_]+\b/g)].map((found) => found[0]);
        sent.set(name, [...(sent.get(name) ?? []), ...constants]);
      }
    }
    expect([...sent.keys()].sort()).toEqual([...SENT_REASONS].sort());
    for (const [name, constants] of sent) expect({ name, constants: [...new Set(constants)] }).toEqual({ name, constants: [constantOf(name)] });
    expect([...KEEPER_FAILURE_REASONS].sort()).toEqual([...SENT_REASONS].sort());
  });
});

describe('keeper.c holds each pin in a way that protects it', () => {
  it('opens a pin with read access that takes part in share checks, read and write sharing but no delete sharing, as a directory or a link itself, not inheritable', () => {
    const openings = pinOpenings();
    expect(openings).toHaveLength(1);
    const args = openings[0]?.args ?? [];
    expect(args).toHaveLength(7);
    expect(flagsOf(args[1]).some((flag) => flag === 'FILE_READ_DATA' || flag === 'FILE_LIST_DIRECTORY')).toBe(true);
    expect(flagsOf(args[2])).toEqual(['FILE_SHARE_READ', 'FILE_SHARE_WRITE']);
    expect(args[3]).toBe('NULL');
    expect(args[4]).toBe('OPEN_EXISTING');
    expect(flagsOf(args[5])).toEqual(['FILE_FLAG_BACKUP_SEMANTICS', 'FILE_FLAG_OPEN_REPARSE_POINT']);
  });

  it('opens the pins before it starts the command', () => {
    const openings = pinOpenings();
    expect(openings).toHaveLength(1);
    const at = openings[0]?.start ?? -1;
    const opener = functions().find((entry) => entry.start <= at && at < SOURCE.indexOf(entry.body, entry.start) + entry.body.length);
    expect(opener).toBeDefined();
    const launch = functions().find((entry) => entry.name === 'launch');
    expect(launch).toBeDefined();
    const body = launch?.body ?? '';
    const commandStart = callsOf('start_command', body)[0]?.start ?? -1;
    expect(commandStart).toBeGreaterThan(0);
    const beforeTheCommand = body.slice(0, commandStart);
    const reached = reachableFrom(beforeTheCommand);
    const openedInLaunch = opener?.name === 'launch' && at < (launch?.start ?? 0) + SOURCE.slice(launch?.start ?? 0).indexOf(body) + commandStart;
    expect(openedInLaunch || reached.has(opener?.name ?? '')).toBe(true);
  });

  it('puts no pin handle into the handle list the command inherits', () => {
    expect(pinOpenings()).toHaveLength(1);
    expect(callsOf('add_inherited').map((call) => call.args[2]).sort()).toEqual(['handle', 'marker', 'startup.StartupInfo.hStdError', 'startup.StartupInfo.hStdInput', 'startup.StartupInfo.hStdOutput']);
  });
});
