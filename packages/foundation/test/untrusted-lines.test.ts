import { describe, expect, it } from 'vitest';
import { UNTRUSTED_MESSAGE_MAX_BYTES, untrustedLineSplitter } from '@momonga/foundation';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

describe('the line framing of what an untrusted child writes on its output', () => {
  it('gives each complete line as text, joins a line split across reads, and keeps an unterminated line until its newline', () => {
    const lines = untrustedLineSplitter();
    expect(lines.push(bytes('{"a":1}\n{"b"'))).toEqual({ lines: ['{"a":1}'], overLimit: false });
    expect(lines.push(bytes(':2}'))).toEqual({ lines: [], overLimit: false });
    expect(lines.push(bytes('\n'))).toEqual({ lines: ['{"b":2}'], overLimit: false });
  });

  it('removes only one trailing carriage return and gives empty and whitespace-only lines as they are', () => {
    const lines = untrustedLineSplitter();
    expect(lines.push(bytes('one\r\n\n  \t\ntwo\r\r\n'))).toEqual({ lines: ['one', '', '  \t', 'two\r'], overLimit: false });
  });

  it('decodes bytes that are not UTF-8 to the replacement character', () => {
    expect(untrustedLineSplitter().push(new Uint8Array([0x61, 0xff, 0x0a]))).toEqual({ lines: ['a�'], overLimit: false });
  });

  it('gives a line of exactly the bound, and reports a line over it as its own outcome after the lines before it, dropping what it held', () => {
    const atBound = 'x'.repeat(UNTRUSTED_MESSAGE_MAX_BYTES);
    expect(untrustedLineSplitter().push(bytes(`${atBound}\n`)).lines).toEqual([atBound]);
    const lines = untrustedLineSplitter();
    expect(lines.push(bytes('first\n'))).toEqual({ lines: ['first'], overLimit: false });
    expect(lines.push(bytes(`before\n${'y'.repeat(UNTRUSTED_MESSAGE_MAX_BYTES)}`))).toEqual({ lines: ['before'], overLimit: false });
    expect(lines.push(bytes('y'))).toEqual({ lines: [], overLimit: true });
  });

  it('drops an unterminated line when cleared, so a final line without a newline is never given', () => {
    const lines = untrustedLineSplitter();
    expect(lines.push(bytes('{"partial":'))).toEqual({ lines: [], overLimit: false });
    lines.clear();
    expect(lines.push(bytes('true}\n'))).toEqual({ lines: ['true}'], overLimit: false });
  });
});
