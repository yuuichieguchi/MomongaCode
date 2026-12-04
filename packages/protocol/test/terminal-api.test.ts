import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import { RUN_API_SCHEMAS, TERMINAL_DIMENSION_MAX, TERMINAL_START_FAILED_CODE, TERMINAL_UNSUPPORTED_PLATFORM_CODE } from '@momonga/protocol';

const ajv = new Ajv2020.default({ strict: true, allErrors: true });
addFormats.default(ajv);

const VIEW = { terminalId: 't-1', socket: '/home/run/terminal-host-v1.0.0.sock', version: '1.0.0' };

const SCHEMAS = [
  { name: 'OpenTerminalRequest', valid: [{ cols: 80, rows: 24 }, { cols: 1, rows: TERMINAL_DIMENSION_MAX }], base: { cols: 80, rows: 24 } },
  { name: 'TerminalResponse', valid: [{ terminal: null }, { terminal: VIEW }], base: { terminal: VIEW } },
  { name: 'OpenTerminalResponse', valid: [{ terminal: VIEW }, { terminal: VIEW, notices: { rules: true } }, { terminal: VIEW, notices: { rules: true, unprotected: 'no launcher' } }], base: { terminal: VIEW } },
  { name: 'CloseTerminalResponse', valid: [{ closed: true }, { closed: false }], base: { closed: true } },
  { name: 'TerminalsResponse', valid: [{ terminals: [] }, { terminals: [{ ...VIEW, sessionId: 's1' }] }], base: { terminals: [] } },
] as const;

describe('terminal api schemas', () => {
  it('names the codes and the dimension limit', () => {
    expect(TERMINAL_UNSUPPORTED_PLATFORM_CODE).toBe('terminal_unsupported_platform');
    expect(TERMINAL_START_FAILED_CODE).toBe('terminal_start_failed');
    expect(TERMINAL_DIMENSION_MAX).toBe(65_535);
  });

  it.for(SCHEMAS)('$name accepts its bodies and refuses an extra field', ({ name, valid, base }) => {
    const accepts = ajv.compile(RUN_API_SCHEMAS[name]);
    for (const body of valid) expect(accepts(body)).toBe(true);
    expect(accepts({ ...base, extra: 1 })).toBe(false);
  });

  it.for([
    { cols: 0, rows: 24 },
    { cols: 80, rows: 0 },
    { cols: TERMINAL_DIMENSION_MAX + 1, rows: 24 },
    { cols: 80, rows: TERMINAL_DIMENSION_MAX + 1 },
    { cols: 80.5, rows: 24 },
    { cols: 80 },
  ])('OpenTerminalRequest refuses %o', (body) => {
    expect(ajv.compile(RUN_API_SCHEMAS.OpenTerminalRequest)(body)).toBe(false);
  });

  it('a terminal view and a notice refuse extra fields', () => {
    expect(ajv.compile(RUN_API_SCHEMAS.TerminalResponse)({ terminal: { ...VIEW, extra: 1 } })).toBe(false);
    expect(ajv.compile(RUN_API_SCHEMAS.OpenTerminalResponse)({ terminal: VIEW, notices: { rules: true, extra: 1 } })).toBe(false);
    expect(ajv.compile(RUN_API_SCHEMAS.OpenTerminalResponse)({ terminal: VIEW, notices: { rules: false } })).toBe(false);
    expect(ajv.compile(RUN_API_SCHEMAS.TerminalsResponse)({ terminals: [VIEW] })).toBe(false);
  });
});
