const ANSI_PATTERN = /\u001b\[[0-9;]*[A-Za-z]/g;

const stripAnsi = (line: string): string => line.replace(ANSI_PATTERN, '');

const FAILURE_LINE_PATTERNS: readonly RegExp[] = [
  /^\s*(?:FAIL|FAILED)\s+/,
  /^FAIL\t/,
  /^\s*---\s*FAIL:/,
  /^\s*[❯×✕]\s/,
  /\b(?:AssertionError|TypeError|ReferenceError|SyntaxError|RangeError|Error):\s/,
  /^\s*(?:Expected|Received):/,
  /error TS\d+:/,
  /error\[E\d+\]:/,
  /^=+\s*FAILURES\s*=+$/,
  /^=+\s*short test summary info\s*=+$/,
  /^test result:\s*FAILED/,
  /^\s*failures:\s*$/,
];

const SUMMARY_LINE_PATTERNS: readonly RegExp[] = [
  /^\s*(?:Test Files|Tests|Snapshots|Errors|Duration|Start at)\s/,
  /^test result:/,
  /^Found \d+ error/,
  /^=+\s*\d+ failed/,
];

const matchesAny = (line: string, patterns: readonly RegExp[]): boolean => patterns.some((pattern) => pattern.test(line));

const FAILURE_CONTEXT_BEFORE = 1;
const FAILURE_CONTEXT_AFTER = 8;

/**
 * Extracts failing test cases, compiler errors, and summary lines verbatim from execute-tool output.
 * Returns undefined when no failure/error markers are found or when compression would not reduce size.
 */
export const formatTestOutput = (raw: string): string | undefined => {
  const rawLines = raw.split('\n');
  if (rawLines.length < 4) return undefined;
  const cleanLines = rawLines.map(stripAnsi);

  const failureIndices: number[] = [];
  for (let i = 0; i < cleanLines.length; i += 1) {
    if (matchesAny(cleanLines[i]!, FAILURE_LINE_PATTERNS)) failureIndices.push(i);
  }
  if (failureIndices.length === 0) return undefined;

  const keep = new Set<number>();
  for (const idx of failureIndices) {
    const start = Math.max(0, idx - FAILURE_CONTEXT_BEFORE);
    const end = Math.min(rawLines.length - 1, idx + FAILURE_CONTEXT_AFTER);
    for (let j = start; j <= end; j += 1) keep.add(j);
  }
  for (let i = 0; i < cleanLines.length; i += 1) {
    if (matchesAny(cleanLines[i]!, SUMMARY_LINE_PATTERNS)) keep.add(i);
  }

  if (keep.size === 0 || keep.size >= rawLines.length) return undefined;
  const keptLines = [...keep]
    .sort((a, b) => a - b)
    .map((index) => rawLines[index]!);
  return keptLines.join('\n');
};
