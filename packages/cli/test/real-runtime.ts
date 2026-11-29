import { ensureMomongaDirs, momongaPaths, publishCurrentGeneration } from '@momonga/foundation';
import type { MomongaPaths } from '@momonga/foundation';
import { testKernelLock, testEndpointScope } from '@momonga/testkit';
import fs from 'node:fs';
import path from 'node:path';
import { personCapabilityFileOf, startService } from '../../runtime/test/service/helpers.ts';
import { createRuntimeClient } from '../src/client/runtime-client.ts';
import type { RuntimeClient } from '../src/client/runtime-client.ts';
import { nodeFiles, nodeProcess } from '../src/node-ports.ts';
import type { CliPorts } from '../src/ports.ts';
import { terminalPorts } from '../src/terminal-writer.ts';
import { fakeHandoverHost } from './fake-handover-host.ts';

export const REAL_RUNTIME_VERSION = '9.9.9';

export type RealRuntime = {
  service: Awaited<ReturnType<typeof startService>>;
  paths: MomongaPaths;
  client: RuntimeClient;
  ports: CliPorts;
  stdout: string[];
  stderr: string[];
  changedFolders: readonly string[];
  portsIn(cwd: string): CliPorts;
};

export const startRealRuntime = async (overrides: Parameters<typeof startService>[0] = {}): Promise<RealRuntime> => {
  const service = await startService(overrides);
  const { layout } = service;
  const paths = momongaPaths(layout.home, process.platform, {});
  await ensureMomongaDirs(paths);
  const sockets = { runtime: layout.socketPath, gateway: path.join(layout.runDir, 'g.sock'), supervisor: path.join(layout.runDir, 's.sock') };
  const published = await publishCurrentGeneration(paths, { generation: 1, version: REAL_RUNTIME_VERSION, sockets }, { lock: testKernelLock() });
  if (published !== 'published') throw new Error(`the generation of the test runtime was not published: ${published}`);
  const client = createRuntimeClient({ personCapability: async () => fs.promises.readFile(personCapabilityFileOf(layout.home), 'utf8'), resolveSocket: async () => layout.socketPath, clock: { now: () => service.clock.now(), sleep: async () => undefined } });
  const stdout: string[] = [];
  const stderr: string[] = [];
  const changedFolders: string[] = [];
  const portsIn = (cwd: string): CliPorts =>
    terminalPorts({
      version: REAL_RUNTIME_VERSION,
      home: layout.home,
      cwd,
      env: {},
      platform: process.platform,
      process: { ...nodeProcess, chdir: (folder: string) => void changedFolders.push(folder) },
      files: nodeFiles,
      handover: fakeHandoverHost(),
      interrupt: new AbortController().signal,
      clock: { now: () => service.clock.now(), sleep: async () => undefined },
      endpointScope: testEndpointScope,
      random: () => 0.5,
      personCapability: async () => fs.promises.readFile(personCapabilityFileOf(layout.home), 'utf8'),
      stdout: { write: (text: string) => (stdout.push(text), true) },
      stderr: { write: (text: string) => (stderr.push(text), true) },
    } as unknown as CliPorts);
  return { service, paths, client, ports: portsIn(layout.project), stdout, stderr, changedFolders, portsIn };
};
