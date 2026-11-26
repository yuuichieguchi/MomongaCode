export type PowerShellWordEdition = 'desktop' | 'core';

export type DecodedWord = { readonly value: string; readonly literal: boolean };

type Quoting = 'bare' | 'double' | 'here';

const ESCAPES: Readonly<Record<string, string>> = { '0': '\0', a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };
const CORE_ESCAPES: Readonly<Record<string, string>> = { e: '\x1b' };
const CODE_POINT = /^u\{([0-9A-Fa-f]{1,6})\}/;
const BACKTICK = '`';
const DOLLAR = '$';
const SINGLE = "'";
const DOUBLE = '"';

const escapeAt = (text: string, index: number, edition: PowerShellWordEdition): { value: string; length: number } => {
  const next = text.charAt(index + 1);
  if (Object.hasOwn(ESCAPES, next)) return { value: ESCAPES[next] as string, length: 2 };
  if (edition === 'core' && Object.hasOwn(CORE_ESCAPES, next)) return { value: CORE_ESCAPES[next] as string, length: 2 };
  const codePoint = edition === 'core' ? CODE_POINT.exec(text.slice(index + 1)) : null;
  if (codePoint !== null) return { value: String.fromCodePoint(Number.parseInt(codePoint[1] as string, 16)), length: 1 + codePoint[0].length };
  return { value: next, length: 2 };
};

const decode = (text: string, edition: PowerShellWordEdition, start: Quoting): DecodedWord => {
  let value = '';
  let quoting: Quoting | 'single' = start;
  for (let index = 0; index < text.length; ) {
    const character = text.charAt(index);
    if (quoting === 'single') {
      if (character === SINGLE && text.charAt(index + 1) === SINGLE) {
        value += SINGLE;
        index += 2;
      } else if (character === SINGLE) {
        quoting = 'bare';
        index += 1;
      } else {
        value += character;
        index += 1;
      }
      continue;
    }
    if (character === BACKTICK) {
      const escape = escapeAt(text, index, edition);
      value += escape.value;
      index += escape.length;
      continue;
    }
    if (character === DOLLAR) return { value: text, literal: false };
    if (quoting === 'bare' && character === SINGLE) {
      quoting = 'single';
      index += 1;
      continue;
    }
    if (quoting === 'bare' && character === DOUBLE) {
      quoting = 'double';
      index += 1;
      continue;
    }
    if (quoting === 'double' && character === DOUBLE) {
      if (text.charAt(index + 1) === DOUBLE) {
        value += DOUBLE;
        index += 2;
      } else {
        quoting = 'bare';
        index += 1;
      }
      continue;
    }
    value += character;
    index += 1;
  }
  return { value, literal: true };
};

export const barewordOf = (token: string, edition: PowerShellWordEdition): DecodedWord => decode(token, edition, 'bare');

export const hereStringValueOf = (body: string, edition: PowerShellWordEdition): DecodedWord => decode(body, edition, 'here');

const closingQuoteAt = (text: string): number => {
  const quote = text.charAt(0);
  for (let index = 1; index < text.length; index += 1) {
    const character = text.charAt(index);
    if (quote === DOUBLE && character === BACKTICK) index += 1;
    else if (character === quote && text.charAt(index + 1) === quote) index += 1;
    else if (character === quote) return index;
  }
  return text.length;
};

export const continuesAfterLeadingQuote = (text: string): boolean => (text.startsWith(SINGLE) || text.startsWith(DOUBLE)) && closingQuoteAt(text) < text.length - 1;
