import { describe, expect, it } from 'vitest';
import { mxcEnvironmentOf } from '../src/mxc.ts';
import { mxcRequestOf } from '../src/mxc-request.ts';
import type { MxcPlan } from '../src/mxc-plan.ts';

const PLAN: MxcPlan = { readwritePaths: ['C:\\ws', 'C:\\t'], readonlyPaths: ['C:\\'], deniedPaths: [], pins: [], network: 'deny' };

describe('(R1) the MXC environment holds what Node gives a Windows child', () => {
  it('(R1) keeps one name per case-insensitive group, the first in the default sort order, with its value', () => {
    expect(mxcEnvironmentOf({ Path: 'a', PATH: 'b', SystemRoot: 'x', SYSTEMROOT: 'y', LOCALAPPDATA: 'L' }, 'C:\\t')).toStrictEqual({ PATH: 'b', SYSTEMROOT: 'y', LOCALAPPDATA: 'L', TEMP: 'C:\\t', TMP: 'C:\\t' });
  });

  it('(R1) a request built from a host Path and a settings PATH does not throw and carries one entry per group', () => {
    const env = mxcEnvironmentOf({ SystemRoot: 'C:\\Windows', LOCALAPPDATA: 'L', Path: 'C:\\host', PATH: 'C:\\settings' }, 'C:\\t');
    const request = mxcRequestOf(PLAN, { argv: ['C:\\pwsh.exe'], cwd: 'C:\\ws', env }, 'momonga-1');
    expect(request.process.env).toStrictEqual(['LOCALAPPDATA=L', 'PATH=C:\\settings', 'SystemRoot=C:\\Windows', 'TEMP=C:\\t', 'TMP=C:\\t']);
  });
});
