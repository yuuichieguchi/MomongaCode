import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { acquireProcessLock, kernelLockNamed, listHeldTerminalHosts, terminalHostPathsOf } from '@momonga/foundation';
import { terminalHostVersionOfLockName } from '../src/momonga-paths.ts';
import type { KernelLockMechanism } from '@momonga/foundation';
import { REAL_PROCESS_TEST_TIMEOUT_MS, startLockHolder, testKernelLock, withTempDir } from '@momonga/testkit';
import type { CleanupContext } from '@momonga/testkit';
import { exitOf } from './support/lock-processes.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const holding = async (run: string, version: string): Promise<void> => {
  const held = await acquireProcessLock(terminalHostPathsOf({ run }, version).lockPath, undefined, { mechanism: testKernelLock() });
  registered.push(() => held.release());
};

const registered: Array<() => void> = [];

const FILE_LOCK = testKernelLock().name === 'file-lock';

const heldBy = async (context: CleanupContext, run: string, version: string, name: KernelLockMechanism['name']) =>
  startLockHolder(context, terminalHostPathsOf({ run }, version).lockPath, name);

describe('terminalHostVersionOfLockName', () => {
  it.for([
    ['terminal-host-v1.2.3.lock', '1.2.3'],
    ['terminal-host-v1.2.3-rc.1.lock', '1.2.3-rc.1'],
    ['terminal-host-v1.2.3.sock.lock', undefined],
    ['terminal-host-v1.2.3.sock', undefined],
    ['terminal-host-v.lock', undefined],
    ['terminal-host-v.sock.lock', undefined],
    ['terminal-host-1.2.3.lock', undefined],
    ['g1', undefined],
    ['terminal-host-v1.2.3.lock.tmp', undefined],
  ] as const)('%s gives %s', ([name, version]) => {
    expect(terminalHostVersionOfLockName(name)).toBe(version);
  });

  it('is the inverse of terminalHostPathsOf', () => {
    expect(terminalHostVersionOfLockName(path.basename(terminalHostPathsOf({ run: '/r' }, '0.9.0-beta.2').lockPath))).toBe('0.9.0-beta.2');
  });
});

describe('listHeldTerminalHosts', () => {
  it('a missing run directory lists nothing', async (context) => {
    const run = path.join(withTempDir(context), 'run');
    expect(await listHeldTerminalHosts({ run }, { lock: testKernelLock() })).toEqual([]);
  });

  it('another readdir failure propagates', async () => {
    const failure = Object.assign(new Error('denied'), { code: 'EACCES' });
    await expect(listHeldTerminalHosts({ run: '/r' }, { lock: testKernelLock(), readdir: () => Promise.reject(failure) })).rejects.toBe(failure);
  });

  it('a free lock is left out, a held one is listed with its pid, other names are ignored', async (context) => {
    const run = withTempDir(context);
    context.onTestFinished(() => {
      for (const release of registered.splice(0)) release();
    });
    fs.writeFileSync(terminalHostPathsOf({ run }, '1.0.0').lockPath, '');
    await holding(run, '1.1.0');
    fs.writeFileSync(path.join(run, 'terminal-host-v1.1.0.sock.lock'), '');
    fs.writeFileSync(path.join(run, 'other.lock'), '');
    expect(await listHeldTerminalHosts({ run }, { lock: testKernelLock() })).toEqual([
      { version: '1.1.0', ...terminalHostPathsOf({ run }, '1.1.0'), holder: { kind: 'pid', pid: process.pid } },
    ]);
  });

  it('a held lock with no readable holder is listed as unreadable; versions are ordered newest first', async () => {
    const run = '/r';
    const names = ['terminal-host-v1.0.0.lock', 'terminal-host-v2.0.0.lock', 'terminal-host-v1.10.0.lock'];
    const lock: KernelLockMechanism = { ...testKernelLock(), isHeld: async () => true, readHolder: async (lockPath) => (lockPath.includes('v2.0.0') ? 'not a pid' : '42') };
    const listed = await listHeldTerminalHosts({ run }, { lock, readdir: async () => names });
    expect(listed.map((host) => host.version)).toEqual(['2.0.0', '1.10.0', '1.0.0']);
    expect(listed[0]?.holder).toEqual({ kind: 'unreadable' });
    expect(listed[1]?.holder).toEqual({ kind: 'pid', pid: 42 });
  });

  describe.for([
    ['sqlite-lock', false],
    ['file-lock', !FILE_LOCK],
  ] as const)('with a real lock held through %s', ([name, unsupported]) => {
    it.skipIf(unsupported)('one held host is listed once with its version, lock path and holder, and nothing after release', async (context) => {
      const run = withTempDir(context);
      const lock = kernelLockNamed(name);
      const holder = await heldBy(context, run, '1.2.3', name);
      expect(await listHeldTerminalHosts({ run }, { lock })).toEqual([{ version: '1.2.3', ...terminalHostPathsOf({ run }, '1.2.3'), holder: { kind: 'pid', pid: holder.pid } }]);
      holder.kill('SIGKILL');
      expect(await exitOf(holder)).toEqual({ code: null, signal: 'SIGKILL' });
      expect(fs.readdirSync(run).length).toBeGreaterThan(0);
      expect(await listHeldTerminalHosts({ run }, { lock })).toEqual([]);
    });

    it.skipIf(unsupported)('two held versions give two entries, newest first', async (context) => {
      const run = withTempDir(context);
      const lock = kernelLockNamed(name);
      const older = await heldBy(context, run, '1.9.0', name);
      const newer = await heldBy(context, run, '1.10.0', name);
      expect(await listHeldTerminalHosts({ run }, { lock })).toEqual([
        { version: '1.10.0', ...terminalHostPathsOf({ run }, '1.10.0'), holder: { kind: 'pid', pid: newer.pid } },
        { version: '1.9.0', ...terminalHostPathsOf({ run }, '1.9.0'), holder: { kind: 'pid', pid: older.pid } },
      ]);
    });
  });

  it.for([
    ['sqlite-lock', ['terminal-host-v1.0.0.lock.sqlite', 'terminal-host-v1.0.0.lock.sqlite-journal', 'terminal-host-v1.0.0.lock.sqlite-holder', 'terminal-host-v1.0.0.sock'], ['1.0.0']],
    ['sqlite-lock', ['terminal-host-v1.0.0.lock.sqlite-holder', 'terminal-host-v2.0.0.lock.sqlite-journal', 'terminal-host-v1.0.0.sock.lock.sqlite'], ['2.0.0', '1.0.0']],
    ['sqlite-lock', ['terminal-host-v1.0.0.lock', 'terminal-host-v.lock.sqlite', 'terminal-host-v1.0.0.lock.sqlite.tmp'], ['1.0.0']],
    ['file-lock', ['terminal-host-v1.0.0.lock.sqlite', 'terminal-host-v1.0.0.lock.sqlite-holder', 'terminal-host-v2.0.0.lock'], ['2.0.0']],
  ] as const)('under %s the names %j are inspected as the versions %j, each once', async ([name, names, versions]) => {
    const inspected: string[] = [];
    const lock: KernelLockMechanism = {
      ...kernelLockNamed(name),
      isHeld: async (lockPath) => {
        inspected.push(lockPath);
        return true;
      },
      readHolder: async () => '42',
    };
    const listed = await listHeldTerminalHosts({ run: '/r' }, { lock, readdir: async () => [...names] });
    expect(listed.map((host) => host.version)).toEqual(versions);
    expect(listed.map((host) => host.lockPath)).toEqual(versions.map((version) => terminalHostPathsOf({ run: '/r' }, version).lockPath));
    expect(inspected).toEqual(listed.map((host) => host.lockPath));
  });
});
