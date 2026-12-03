import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { ensureMomongaDirs, inspectProcessLock, isProcessAlive, momongaPaths, nodeFileSystem, personCapabilityOf, systemRandom, terminalHostPathsOf } from '@momonga/foundation';
import { connectTerminalHost, nodeClientPorts } from '@momonga/terminal';
import { REAL_PROCESS_TEST_TIMEOUT_MS, createTempDir, killGroupsForCleanup, pollUntil, realProcessTestSignal, registerCleanup, removeTempDir, testKernelLock } from '@momonga/testkit';
import { execFile } from '@momonga/testkit/child-process';
import { terminalHostLauncher } from '../../src/process/terminal-host-launch.ts';
import type { TerminalHostExit } from '../../src/process/terminal-host-launch.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const CLI = path.resolve(import.meta.dirname, '..', '..', '..', 'cli');
const PRODUCT_ENTRY = path.join(CLI, 'src', 'main.ts');
const VERSION = (JSON.parse(fs.readFileSync(path.join(CLI, 'package.json'), 'utf8')) as { version: string }).version;
const WAIT_MS = 20_000;
const run = promisify(execFile);

const openNamesOf = async (pid: number): Promise<string[]> => {
  if (process.platform === 'linux') {
    const directory = `/proc/${pid}/fd`;
    return fs.readdirSync(directory).map((fd) => {
      try {
        return fs.readlinkSync(path.join(directory, fd));
      } catch {
        return '';
      }
    });
  }
  const { stdout } = await run('/usr/sbin/lsof', ['-a', '-p', String(pid), '-Fn']);
  return stdout.split('\n').filter((line) => line.startsWith('n')).map((line) => line.slice(1));
};

const groupOf = async (pid: number): Promise<number> => Number((await run('/bin/ps', ['-o', 'pgid=', '-p', String(pid)])).stdout.trim());

describe.runIf(process.platform === 'darwin' || process.platform === 'linux')('the terminal host started by the runtime (real process)', () => {
  it('holds no inherited descriptor, leads its own group, and exits by the exit rule after the last connection', async (context) => {
    const home = createTempDir({ asHome: true });
    const held = [0, 1, 2].map((index) => path.join(home, `held-${index}`));
    const descriptors = held.map((file) => fs.openSync(file, 'w'));
    const pids: number[] = [];
    registerCleanup(
      context,
      async () => {
        try {
          for (const descriptor of descriptors) fs.closeSync(descriptor);
          await killGroupsForCleanup(pids);
        } finally {
          await removeTempDir(home);
        }
      },
      REAL_PROCESS_TEST_TIMEOUT_MS,
    );
    const paths = momongaPaths(home, process.platform, {});
    await ensureMomongaDirs(paths);
    const { socketPath, lockPath } = terminalHostPathsOf(paths, VERSION);

    const started = terminalHostLauncher({ execPath: process.execPath, script: PRODUCT_ENTRY }, process.env, home)(path.join(home, 'no-relay-needed'));
    let exit: TerminalHostExit | undefined;
    void started.exited.then((given) => {
      exit = given;
    });
    await pollUntil(async () => exit !== undefined || (fs.existsSync(socketPath) && (await inspectProcessLock(lockPath, { mechanism: testKernelLock() })).state === 'held'), { description: 'the terminal host listens', boundMs: WAIT_MS });
    expect(exit).toBeUndefined();
    const holder = await inspectProcessLock(lockPath, { mechanism: testKernelLock() });
    if (holder.state !== 'held') throw new Error(`the host lock reads ${holder.state}`);
    pids.push(holder.pid);

    const names = await openNamesOf(holder.pid);
    for (const file of held) expect(names).not.toContain(fs.realpathSync(file));
    expect(await groupOf(holder.pid)).toBe(holder.pid);

    const capability = await personCapabilityOf({ files: nodeFileSystem, random: systemRandom, lock: testKernelLock() }, home);
    const client = await connectTerminalHost(nodeClientPorts, { socketPath, capability }, realProcessTestSignal());
    expect(client.version).toBe(VERSION);
    client.dispose();
    await pollUntil(() => exit !== undefined, { description: 'the terminal host exits after its last connection', boundMs: WAIT_MS });
    expect(exit).toEqual({ kind: 'exited', code: 0, signal: null });
    expect(isProcessAlive(holder.pid)).toBe(false);
  });
});
