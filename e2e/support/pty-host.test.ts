import { isProcessAlive } from '@momonga/foundation';
import { spawn } from '@momonga/testkit/child-process';
import { describe, expect, it } from 'vitest';
import { PTY_HOST, PYTHON_BINARY } from './pty.ts';
import { E2E_KILLED_GONE_BOUND_MS, E2E_RUN_COMPLETED_BOUND_MS, withinBound } from './wait.ts';

const runUnderPty = async (script: string, input: string): Promise<{ output: string; code: number | null }> => {
  const child = spawn(PYTHON_BINARY, [PTY_HOST, '100', '40', '/bin/sh', '-c', script], { stdio: ['pipe', 'pipe', 'ignore'] });
  let output = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    output += chunk;
  });
  const closed = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolve(code));
  });
  child.stdin.write(input);
  const code = await withinBound(closed, E2E_RUN_COMPLETED_BOUND_MS, 'the command under the pty host to exit');
  return { output, code };
};

describe('the pty host of the e2e tests', () => {
  it('gives the command a terminal of the stated size, delivers typed input to it and returns its exit code, on every platform it runs on', async () => {
    const { output, code } = await runUnderPty('stty size; read line; echo "got:$line"; exit 3', 'typed\r');
    expect(output).toContain('40 100');
    expect(output).toContain('got:typed');
    expect(code).toBe(3);
  });

  it('delivers input that arrives after the command started reading', async () => {
    const { output, code } = await runUnderPty('printf "ready\\n"; read first; read second; echo "got:$first+$second"', 'one\rtwo\r');
    expect(output).toContain('got:one+two');
    expect(code).toBe(0);
  });

  it('kills and reaps the command in its own session before exiting on SIGTERM, even when the command ignores SIGHUP', async () => {
    const child = spawn(
      PYTHON_BINARY,
      [PTY_HOST, '100', '40', '/bin/sh', '-c', 'trap "" HUP; printf "pid:%s\\n" "$$"; exec /usr/bin/tail -f /dev/null'],
      { stdio: ['pipe', 'pipe', 'ignore'] },
    );
    let output = '';
    let resolvePid!: (pid: number) => void;
    const pidReady = new Promise<number>((resolve) => {
      resolvePid = resolve;
    });
    const closed = new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code) => resolve(code));
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      output += chunk;
      const match = /pid:(\d+)/.exec(output);
      if (match !== null) resolvePid(Number(match[1]));
    });
    let childPid: number | undefined;
    try {
      childPid = await withinBound(pidReady, E2E_RUN_COMPLETED_BOUND_MS, 'the pty command to report its pid');
      expect(isProcessAlive(childPid)).toBe(true);
      child.kill('SIGTERM');
      await withinBound(closed, E2E_KILLED_GONE_BOUND_MS, 'the pty host to exit on SIGTERM');
      expect(isProcessAlive(childPid)).toBe(false);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      if (childPid !== undefined && isProcessAlive(childPid)) {
        try {
          process.kill(childPid, 'SIGKILL');
        } catch {
          // Process already exited
        }
      }
    }
  });
});
