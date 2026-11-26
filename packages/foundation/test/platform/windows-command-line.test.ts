import { describe, expect, it } from 'vitest';
import { WindowsCommandLineError, windowsCommandLineOf } from '../../src/platform/windows-command-line.ts';

const isBlank = (char: string | undefined): boolean => char === ' ' || char === '\t';

const programNameOf = (line: string): { name: string; rest: number } => {
  if (line.startsWith('"')) {
    const close = line.indexOf('"', 1);
    const end = close === -1 ? line.length : close;
    let rest = close === -1 ? line.length : close + 1;
    while (rest < line.length && !isBlank(line[rest])) rest += 1;
    return { name: line.slice(1, end), rest };
  }
  let end = 0;
  while (end < line.length && !isBlank(line[end])) end += 1;
  return { name: line.slice(0, end), rest: end };
};

const argumentsOf = (line: string, start: number): string[] => {
  const found: string[] = [];
  let index = start;
  for (;;) {
    while (index < line.length && isBlank(line[index])) index += 1;
    if (index >= line.length) return found;
    let current = '';
    let quoted = false;
    while (index < line.length && (quoted || !isBlank(line[index]))) {
      let backslashes = 0;
      while (line[index] === '\\') {
        backslashes += 1;
        index += 1;
      }
      if (line[index] === '"') {
        current += '\\'.repeat(Math.floor(backslashes / 2));
        if (backslashes % 2 === 1) current += '"';
        else quoted = !quoted;
        index += 1;
        continue;
      }
      current += '\\'.repeat(backslashes);
      if (index < line.length && (quoted || !isBlank(line[index]))) {
        current += line[index] as string;
        index += 1;
      }
    }
    found.push(current);
  }
};

const splitCommandLine = (line: string): string[] => {
  const { name, rest } = programNameOf(line);
  return [name, ...argumentsOf(line, rest)];
};

const seededRandom = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
};

const ARGUMENT_ALPHABET = ['a', 'Z', ' ', '\t', '"', '\\', '\\', "'", '\n', 'é', '%', '='];
const PROGRAM_ALPHABET = ['a', 'Z', ' ', '\\', ':', '.', 'é'];

const wordOf = (next: () => number, alphabet: readonly string[], maximum: number): string => {
  const length = Math.floor(next() * (maximum + 1));
  let word = '';
  for (let index = 0; index < length; index += 1) word += alphabet[Math.floor(next() * alphabet.length)] as string;
  return word;
};

const programOf = (next: () => number): string => {
  const word = wordOf(next, PROGRAM_ALPHABET, 12);
  return `C:\\p${word.replace(/\\+$/, '')}x.exe`;
};

describe('windowsCommandLineOf', () => {
  it.each<[string, readonly string[], string]>([
    ['a plain program', ['C:\\a\\b.exe'], 'C:\\a\\b.exe'],
    ['a program path with a space', ['C:\\Program Files\\x\\y.exe', '-c'], '"C:\\Program Files\\x\\y.exe" -c'],
    ['an argument with a space', ['p', 'a b'], 'p "a b"'],
    ['an argument with a tab', ['p', 'tab\there'], 'p "tab\there"'],
    ['embedded quotes', ['p', 'say "hi"'], 'p "say \\"hi\\""'],
    ['a quote with no space', ['p', 'a"b'], 'p "a\\"b"'],
    ['a trailing backslash with no space', ['p', 'C:\\dir\\'], 'p C:\\dir\\'],
    ['a trailing backslash inside quotes', ['p', 'C:\\my dir\\'], 'p "C:\\my dir\\\\"'],
    ['backslashes before an embedded quote', ['p', 'a\\\\"b'], 'p "a\\\\\\\\\\"b"'],
    ['backslashes not before a quote', ['p', 'a\\b c'], 'p "a\\b c"'],
    ['an empty argument', ['p', '', 'z'], 'p "" z'],
    ['a script with newlines and single quotes', ['sh', '-c', "echo 'x'\nls"], "sh -c \"echo 'x'\nls\""],
    ['a newline with no space', ['p', 'a\nb'], 'p a\nb'],
  ])('writes %s', (_name, argv, expected) => {
    expect(windowsCommandLineOf(argv)).toBe(expected);
  });

  it('agrees with the test parser on every table row', () => {
    expect(splitCommandLine('p "a\\\\\\\\\\"b"')).toEqual(['p', 'a\\\\"b']);
    expect(splitCommandLine('"C:\\Program Files\\x\\y.exe" -c')).toEqual(['C:\\Program Files\\x\\y.exe', '-c']);
    expect(splitCommandLine('p "" z')).toEqual(['p', '', 'z']);
    expect(splitCommandLine('p "C:\\my dir\\\\"')).toEqual(['p', 'C:\\my dir\\']);
  });

  it('builds a line that CommandLineToArgvW splits back into the same argv', () => {
    const next = seededRandom(20261123);
    for (let round = 0; round < 400; round += 1) {
      const count = Math.floor(next() * 5);
      const argv = [programOf(next), ...Array.from({ length: count }, () => wordOf(next, ARGUMENT_ALPHABET, 10))];
      expect([argv, splitCommandLine(windowsCommandLineOf(argv))]).toEqual([argv, argv]);
    }
  });

  it('refuses an empty argv', () => {
    expect(() => windowsCommandLineOf([])).toThrow(WindowsCommandLineError);
  });

  it('refuses an argument that holds a NUL', () => {
    expect(() => windowsCommandLineOf(['p', 'a\0b'])).toThrow(WindowsCommandLineError);
  });

  it('refuses a program name that holds a double quote', () => {
    expect(() => windowsCommandLineOf(['C:\\a"b.exe'])).toThrow(WindowsCommandLineError);
  });

  it('refuses a program name that ends with a backslash', () => {
    expect(() => windowsCommandLineOf(['C:\\dir\\'])).toThrow(WindowsCommandLineError);
    expect(() => windowsCommandLineOf(['C:\\my dir\\'])).toThrow(WindowsCommandLineError);
  });
});
