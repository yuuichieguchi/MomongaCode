import fs from 'node:fs';
import path from 'node:path';
import Ajv from 'ajv';
import { describe, expect, it } from 'vitest';
import { mxcRequestOf } from '@momonga/sandbox';
import type { MxcPlan } from '@momonga/sandbox';

const SCHEMA = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'fixtures', 'mxc-config.schema.1.0.0.json'), 'utf8')) as object;

const validate = new Ajv.default({ allErrors: true, strict: true, strictTypes: false, strictRequired: false }).compile(SCHEMA);

const ENV = { SYSTEMROOT: 'C:\\Windows', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' };

const COMMAND = { argv: ['C:\\Program Files\\Git\\bin\\bash.exe', '-c', 'echo hi'], cwd: 'C:\\ws', env: ENV };

const DENYING: MxcPlan = {
  readwritePaths: ['C:\\ws'],
  readonlyPaths: ['C:\\', 'C:\\ws\\.git\\config'],
  deniedPaths: ['C:\\ws\\.git\\commondir'],
  pins: ['C:\\ws\\.git\\objects'],
  network: 'deny',
};

const PLANS: readonly (readonly [string, MxcPlan])[] = [
  ['denied paths, pins, read-only paths and the network denied', DENYING],
  ['the same plan with the network open', { ...DENYING, network: 'allow' }],
  ['no denied paths and no pins', { readwritePaths: ['C:\\ws'], readonlyPaths: ['C:\\'], deniedPaths: [], pins: [], network: 'deny' }],
  ['only read-only paths', { readwritePaths: [], readonlyPaths: ['C:\\', 'D:\\data'], deniedPaths: [], pins: [], network: 'allow' }],
  ['every list empty', { readwritePaths: [], readonlyPaths: [], deniedPaths: [], pins: [], network: 'deny' }],
];

const verdictOf = (request: unknown) => ({ valid: validate(request), errors: validate.errors ?? null });

describe('the MXC request against the published MXC 1.0.0 configuration schema', () => {
  it.each(PLANS)('is valid for a plan with %s', (_name, plan) => {
    expect(verdictOf(mxcRequestOf(plan, { ...COMMAND, env: { ...ENV, TEMP: 'C:\\s', A: '2' } }, 'momonga-1'))).toStrictEqual({ valid: true, errors: null });
  });

  it('rejects the same request with a member the schema does not know', () => {
    expect(verdictOf({ ...mxcRequestOf(DENYING, COMMAND, 'momonga-1'), unknownMember: true }).valid).toBe(false);
  });

  it('rejects the same request with a ProcessContainer UI isolation the schema does not list', () => {
    const request = mxcRequestOf(DENYING, COMMAND, 'momonga-1');
    expect(verdictOf({ ...request, processContainer: { ...request.processContainer, ui: { isolation: 'window' } } }).valid).toBe(false);
  });
});
