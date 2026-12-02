import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { findHolders, groupAlive, nodeFileSystem, readMarkerGroup, systemTiming } from '@momonga/foundation';
import { REAL_PROCESS_TEST_TIMEOUT_MS, TEST_STDIO_LAUNCH, createTempDir, testProcessInspector } from '@momonga/testkit';
import { startAgentProgram } from '../../src/acp-agent/process.ts';
import type { AgentProgramHost } from '../../src/acp-agent/process.ts';
import { onCleanup, trackGroup } from '../process/helpers.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const IGNORES_STOP = "trap '' TERM; while :; do sleep 1; done";
const ENDS_WITH_INPUT = 'cat > /dev/null';

const hostIn = (): AgentProgramHost & { dir: string; warnings: string[] } => {
  const root = createTempDir();
  onCleanup(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'agents');
  fs.mkdirSync(dir, { mode: 0o700 });
  const warnings: string[] = [];
  return {
    dir,
    warnings,
    files: nodeFileSystem,
    launch: TEST_STDIO_LAUNCH,
    markers: { dir, inspector: testProcessInspector(), onWarning: (message) => void warnings.push(message) },
    env: { PATH: '/usr/bin:/bin' },
    timing: systemTiming,
  };
};

describe('an agent program is launched as an MCP stdio server is: its own process group, held by a marker of kind agents', () => {
  it('puts the program in its own group, passes the marker as its descriptor 3 and records the group in the marker', async () => {
    const host = hostIn();
    const program = await startAgentProgram(host, { file: '/bin/sh', args: ['-c', IGNORES_STOP], cwd: host.dir });
    trackGroup(program.pgid);
    expect(program.pgid).toBe(program.child.pid);
    expect(fs.readdirSync(host.dir)).toEqual([path.basename(program.marker)]);
    expect(path.dirname(program.marker)).toBe(host.dir);
    expect(fs.statSync(program.marker).mode & 0o777).toBe(0o600);
    expect(await readMarkerGroup(program.marker)).toBe(program.pgid);
    expect(await findHolders(program.marker, { inspector: testProcessInspector(), signal: new AbortController().signal })).toContain(program.pgid);
    await program.stop();
  });

  it('the stop of a program that ignores the end of its input and SIGTERM kills its whole group and removes the marker', async () => {
    const host = hostIn();
    const program = await startAgentProgram(host, { file: '/bin/sh', args: ['-c', IGNORES_STOP], cwd: host.dir });
    trackGroup(program.pgid);
    await program.stop();
    expect(await program.exited).toEqual({ code: null, signal: 'SIGKILL' });
    expect(await groupAlive(program.pgid)).toBe(false);
    expect(fs.readdirSync(host.dir)).toEqual([]);
    expect(host.warnings).toEqual([]);
  });

  it('the stop of a program that ends with its input waits for nothing more than its exit', async () => {
    const host = hostIn();
    const program = await startAgentProgram(host, { file: '/bin/sh', args: ['-c', ENDS_WITH_INPUT], cwd: host.dir });
    trackGroup(program.pgid);
    await program.stop();
    expect(await program.exited).toEqual({ code: 0, signal: null });
    expect(await groupAlive(program.pgid)).toBe(false);
    expect(fs.readdirSync(host.dir)).toEqual([]);
  });

  it('the stop of a program that already ended by itself returns and removes the marker', async () => {
    const host = hostIn();
    const program = await startAgentProgram(host, { file: '/bin/sh', args: ['-c', 'exit 0'], cwd: host.dir });
    trackGroup(program.pgid);
    expect(await program.exited).toEqual({ code: 0, signal: null });
    await program.stop();
    expect(fs.readdirSync(host.dir)).toEqual([]);
  });

  it('removes the marker when the program cannot be spawned', async () => {
    const host = hostIn();
    await expect(startAgentProgram(host, { file: '/bin/sh', args: ['-c', IGNORES_STOP], cwd: path.join(host.dir, 'missing-working-directory') })).rejects.toThrow();
    expect(fs.readdirSync(host.dir)).toEqual([]);
  });

  it('gives the program exactly the environment it is handed', async () => {
    const host = hostIn();
    const out = path.join(path.dirname(host.dir), 'env.txt');
    const program = await startAgentProgram({ ...host, env: { PATH: '/usr/bin:/bin', AGENT_PROGRAM_PROBE: 'seen' } }, { file: '/bin/sh', args: ['-c', `env > ${out}`], cwd: host.dir });
    trackGroup(program.pgid);
    expect(await program.exited).toEqual({ code: 0, signal: null });
    await program.stop();
    const names = fs.readFileSync(out, 'utf8').split('\n').filter((line) => line.includes('=')).map((line) => line.slice(0, line.indexOf('=')));
    expect(names.filter((name) => !['PWD', 'SHLVL', '_', 'OLDPWD'].includes(name)).sort()).toEqual(['AGENT_PROGRAM_PROBE', 'PATH']);
  });
});
