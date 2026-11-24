import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { EMPTY_FILE_RULES, EMPTY_PROTECTED_SET, createKeptGroupControl, createProcessGroupPort, nodeCommandRunner } from '@momonga/foundation';
import type { ProcessGroupPort, Random } from '@momonga/foundation';
import type { SandboxPolicy } from '@momonga/sandbox';
import { createFakeRandom, createTempDir } from '@momonga/testkit';
import type { LaunchOptions } from '../src/process.ts';
import { answeringMembers, fakeKeeperHost } from '../../foundation/test/support/fake-keeper.ts';
import type { FakeKeeper, FakeKeeperHost } from '../../foundation/test/support/fake-keeper.ts';
import { virtualTiming } from '../../foundation/test/support/probe-fakes.ts';
import type { VirtualTiming } from '../../foundation/test/support/probe-fakes.ts';

export const KILL_GRACE_MS = 300;

export const WINDOWS_NEEDS = { SYSTEMROOT: 'C:\\Windows', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' } as const;

export type MxcWorld = {
  base: string;
  work: string;
  tmpRoot: string;
  sessionsRoot: string;
  sessionTmp: string;
  log: string;
  standIn(body: string): string;
  policy(overrides?: Partial<SandboxPolicy>): SandboxPolicy;
  sessionPolicy(overrides?: Partial<SandboxPolicy>): SandboxPolicy;
  leftIn(directory: string): string[];
  logged(name: string): string | undefined;
  dispose(): void;
};

export const mxcWorld = (): MxcWorld => {
  const base = fs.realpathSync(createTempDir());
  const work = path.join(base, 'work');
  const tmpRoot = path.join(base, 'spawn');
  const sessionsRoot = path.join(base, 'sessions');
  const sessionTmp = path.join(sessionsRoot, 'session-1');
  const log = path.join(base, 'log');
  for (const directory of [work, tmpRoot, sessionsRoot, sessionTmp, log]) fs.mkdirSync(directory);
  const policy = (overrides: Partial<SandboxPolicy> = {}): SandboxPolicy => ({
    writableRoots: [work],
    writeDenied: [sessionsRoot],
    writeDeniedLiterals: [],
    protectedSet: EMPTY_PROTECTED_SET,
    fileRules: EMPTY_FILE_RULES,
    readDenied: [sessionsRoot],
    readAllowed: [],
    network: 'deny',
    unixSocketAllow: [],
    ...overrides,
  });
  return {
    base,
    work,
    tmpRoot,
    sessionsRoot,
    sessionTmp,
    log,
    standIn: (body) => {
      const file = path.join(base, 'wxc-exec');
      fs.writeFileSync(file, `#!/bin/sh\nLOG='${log}'\n${body}\n`, { mode: 0o755 });
      return file;
    },
    policy,
    sessionPolicy: (overrides = {}) => policy({ writableRoots: [work, sessionTmp], writeDenied: [sessionsRoot], readDenied: [sessionsRoot], readAllowed: [sessionTmp], ...overrides }),
    leftIn: (directory) => (fs.existsSync(directory) ? fs.readdirSync(directory).sort() : ['<missing>']),
    logged: (name) => {
      const file = path.join(log, name);
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
    },
    dispose: () => {
      fs.chmodSync(tmpRoot, 0o700);
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
};

export const RECORDING_BODY = [
  'printf "%s\\n" "$@" > "$LOG/args"',
  'cp "$2" "$LOG/request.json"',
  'ls -A "$(dirname "$2")" > "$LOG/config-folder"',
  'ls -ld "$(dirname "$2")" > "$LOG/directory-mode"',
  'ls -l "$2" > "$LOG/file-mode"',
  'printf "%s" "$TEMP" > "$LOG/TEMP"',
  'printf "%s" "$TMP" > "$LOG/TMP"',
  'if [ -d "$TEMP" ]; then echo yes > "$LOG/temp-existed"; fi',
].join('\n');

export const recordingRandom = (seed: number): { random: Random; handed: string[] } => {
  const inner = createFakeRandom(seed);
  const handed: string[] = [];
  return {
    handed,
    random: {
      ...inner,
      hex: (byteLength) => {
        const value = inner.hex(byteLength);
        handed.push(value);
        return value;
      },
    },
  };
};

export type KeptSpawn = { file: string; args: readonly string[]; options: { cwd?: string; env?: Record<string, string> }; stdout: PassThrough; stderr: PassThrough };

export type KeptWorld = {
  fake: FakeKeeperHost;
  port: ProcessGroupPort;
  timing: VirtualTiming;
  spawned: KeptSpawn[];
  controller: AbortController;
  spawnProcess: NonNullable<LaunchOptions['spawnProcess']>;
};

export const KEEPER_PID = 9_999_981;
export const COMMAND_PID = 9_999_982;

export const keptWorld = (script: (keeper: FakeKeeper, index: number) => void): KeptWorld => {
  const fake = fakeKeeperHost(script);
  const port = createProcessGroupPort('win32', { run: nodeCommandRunner, env: {}, kept: createKeptGroupControl(fake.host) });
  const spawned: KeptSpawn[] = [];
  const spawnProcess = ((file: string, args: readonly string[], options: KeptSpawn['options']) => {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    spawned.push({ file, args, options, stdout, stderr });
    fake.start(file, args);
    return Object.assign(new EventEmitter(), { pid: KEEPER_PID, stdout, stderr, stdin: null });
  }) as unknown as NonNullable<LaunchOptions['spawnProcess']>;
  return { fake, port, timing: virtualTiming(), spawned, controller: new AbortController(), spawnProcess };
};

export const runningKeeper =
  (members: () => readonly number[]) =>
  (keeper: FakeKeeper): void => {
    answeringMembers(members)(keeper);
    keeper.say(`started ${COMMAND_PID}\n`);
  };

export const envelope = (code: string, message: string): string => JSON.stringify({ error: { code, message } });
