import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { DEFAULT_UPDATE_STALL_TIMEOUT_MS } from '@momonga/config';
import { ensureMomongaDirs, momongaPaths, resolveLayoutLocks } from '@momonga/foundation';
import type { OutboundNetwork } from '@momonga/foundation';
import { pollUntil, registerCleanup, testKernelLock, withTempDir } from '@momonga/testkit';
import { spawn } from '@momonga/testkit/child-process';
import { describe, expect, it } from 'vitest';
import { readActiveUpdateProgress, runBackgroundCheck } from '../src/update/background.ts';
import { PROGRESS_WRITE_INTERVAL_MS, installRelease, resolveUpdateTarget } from '../src/update/install.ts';
import { leasedUpdateHttp, nodeUpdateLock, nodeUpdateProgress, nodeUpdateWatch, transferOptionsOf } from '../src/update/node-ports.ts';
import type { HttpResponse } from '../src/update/ports.ts';
import { downloadPercentOf, parseUpdateProgress } from '../src/update/progress.ts';
import { assetNameFor } from '../src/update/source.ts';
import { parseReleaseTag } from '../src/update/version.ts';
import { NEW_BINARY, setupUpdate } from './update-harness.ts';

const DIRECT_NETWORK: OutboundNetwork = { config: { caFiles: [] }, trust: { sources: [], failures: [] } };

describe('parseUpdateProgress and downloadPercentOf', () => {
  it('parses valid downloading and installing payloads and rejects malformed ones', () => {
    expect(parseUpdateProgress(JSON.stringify({ phase: 'downloading', version: '2.0.0', downloadedBytes: 0 }))).toEqual({
      phase: 'downloading',
      version: '2.0.0',
      downloadedBytes: 0,
    });
    expect(parseUpdateProgress(JSON.stringify({ phase: 'downloading', version: '2.0.0', downloadedBytes: 42, totalBytes: 100 }))).toEqual({
      phase: 'downloading',
      version: '2.0.0',
      downloadedBytes: 42,
      totalBytes: 100,
    });
    expect(parseUpdateProgress(JSON.stringify({ phase: 'installing', version: '2.0.0' }))).toEqual({
      phase: 'installing',
      version: '2.0.0',
    });

    expect(parseUpdateProgress('{bad json')).toBeUndefined();
    expect(parseUpdateProgress('null')).toBeUndefined();
    expect(parseUpdateProgress(JSON.stringify({ phase: 'downloading', version: '', downloadedBytes: 0 }))).toBeUndefined();
    expect(parseUpdateProgress(JSON.stringify({ phase: 'downloading', version: '2.0.0', downloadedBytes: -1 }))).toBeUndefined();
    expect(parseUpdateProgress(JSON.stringify({ phase: 'downloading', version: '2.0.0', downloadedBytes: 0, totalBytes: 0 }))).toBeUndefined();
    expect(parseUpdateProgress(JSON.stringify({ phase: 'unknown', version: '2.0.0' }))).toBeUndefined();
  });

  it('computes clamped integer percentages when totalBytes is positive', () => {
    expect(downloadPercentOf({ phase: 'downloading', version: '2.0.0', downloadedBytes: 50 })).toBeUndefined();
    expect(downloadPercentOf({ phase: 'downloading', version: '2.0.0', downloadedBytes: 0, totalBytes: 100 })).toBe(0);
    expect(downloadPercentOf({ phase: 'downloading', version: '2.0.0', downloadedBytes: 42, totalBytes: 100 })).toBe(42);
    expect(downloadPercentOf({ phase: 'downloading', version: '2.0.0', downloadedBytes: 150, totalBytes: 100 })).toBe(100);
  });
});

describe('background and install progress emissions', () => {
  it('writes no progress when already up to date', async (context) => {
    const harness = await setupUpdate(context, { version: '2.0.0' });
    harness.server.publish('v2.0.0', { [assetNameFor(harness.ports.platform, harness.ports.arch)]: NEW_BINARY });

    await runBackgroundCheck(harness.wiring, new AbortController().signal);

    expect(harness.progress.writes).toEqual([]);
    expect(harness.progress.clears).toBe(1);
    expect(harness.released.count).toBe(1);
  });

  it('writes downloading (with percent) and installing phases, then clears progress before releasing lock', async (context) => {
    const harness = await setupUpdate(context, { version: '1.0.0' });
    const asset = assetNameFor(harness.ports.platform, harness.ports.arch);
    const body = Buffer.alloc(1000, 0x61);
    harness.server.publish('v2.0.0', { [asset]: body });

    let nowMs = 1_000;
    harness.ports.clock = { ...harness.ports.clock, now: () => nowMs };
    const events: string[] = [];
    const baseGet = harness.ports.http.get;
    harness.ports.http.get = async (url, req): Promise<HttpResponse> => {
      const response = await baseGet(url, req);
      if (!url.endsWith(`/${asset}`)) return response;
      const chunks = [body.subarray(0, 250), body.subarray(250, 500), body.subarray(500, 1000)];
      return {
        status: response.status,
        contentLength: body.length,
        body: (async function* () {
          nowMs += PROGRESS_WRITE_INTERVAL_MS;
          yield chunks[0] as Uint8Array;
          // Too soon for throttled mid-download write: skipped
          nowMs += 10;
          yield chunks[1] as Uint8Array;
          // Reaches totalBytes: always written
          nowMs += 10;
          yield chunks[2] as Uint8Array;
        })(),
      };
    };

    const origWrite = harness.ports.progress!.write;
    harness.ports.progress!.write = async (value) => {
      events.push(`write:${(value as { phase: string }).phase}`);
      await origWrite(value);
    };
    const origClear = harness.ports.progress!.clear;
    harness.ports.progress!.clear = async () => {
      events.push(`clear:released=${harness.released.count}`);
      await origClear();
    };
    const origStateWrite = harness.ports.state.write;
    harness.ports.state.write = async (value) => {
      events.push('state');
      await origStateWrite(value);
    };
    const origAcquire = harness.ports.lock.acquire;
    harness.ports.lock.acquire = async () => {
      const handle = await origAcquire();
      if (handle === undefined) return undefined;
      return {
        release: () => {
          handle.release();
          events.push('release');
        },
      };
    };

    await runBackgroundCheck(harness.wiring, new AbortController().signal);

    expect(harness.progress.writes).toEqual([
      { phase: 'downloading', version: '2.0.0', downloadedBytes: 0 },
      { phase: 'downloading', version: '2.0.0', downloadedBytes: 0, totalBytes: 1000 },
      { phase: 'downloading', version: '2.0.0', downloadedBytes: 250, totalBytes: 1000 },
      { phase: 'downloading', version: '2.0.0', downloadedBytes: 1000, totalBytes: 1000 },
      { phase: 'installing', version: '2.0.0' },
    ]);
    expect(harness.progress.value).toBeUndefined();
    expect(events.slice(-3)).toEqual(['state', 'clear:released=0', 'release']);
  });

  it('writes downloading without percentage when contentLength is absent and clears on failure before releasing lock', async (context) => {
    const harness = await setupUpdate(context, { version: '1.0.0' });
    const asset = assetNameFor(harness.ports.platform, harness.ports.arch);
    const body = Buffer.from('bad-binary');
    harness.server.publish('v2.0.0', { [asset]: body });
    const baseGet = harness.ports.http.get;
    harness.ports.http.get = async (url, req): Promise<HttpResponse> => {
      const response = await baseGet(url, req);
      if (!url.endsWith(`/${asset}`)) return response;
      return {
        status: response.status,
        body: (async function* () {
          yield body;
        })(),
      };
    };
    harness.control.reportedVersion = '9.9.9';

    const target = resolveUpdateTarget(harness.ports, harness.wiring.build, harness.wiring.endpoints);
    await expect(installRelease(harness.ports, target, { tag: 'v2.0.0', version: parseReleaseTag('v2.0.0') }, { signal: new AbortController().signal })).rejects.toThrow();

    expect(harness.progress.writes).toEqual([
      { phase: 'downloading', version: '2.0.0', downloadedBytes: 0 },
      { phase: 'installing', version: '2.0.0' },
    ]);
    expect(harness.progress.clears).toBe(1);
    expect(harness.progress.value).toBeUndefined();
    expect(harness.released.count).toBe(1);
  });
});

describe('readActiveUpdateProgress', () => {
  it('returns progress only when enabled, lock is held, payload is valid, and version is newer', async (context) => {
    const harness = await setupUpdate(context, { version: '1.0.0' });
    harness.progress.value = { phase: 'downloading', version: '2.0.0', downloadedBytes: 20, totalBytes: 100 };

    // Lock not held -> stale progress ignored
    expect(await readActiveUpdateProgress(harness.wiring)).toBeUndefined();

    // Lock held -> active progress returned
    harness.control.lockHeld = true;
    expect(await readActiveUpdateProgress(harness.wiring)).toEqual({
      phase: 'downloading',
      version: '2.0.0',
      downloadedBytes: 20,
      totalBytes: 100,
    });

    // Same/older version -> ignored
    harness.progress.value = { phase: 'downloading', version: '1.0.0', downloadedBytes: 20, totalBytes: 100 };
    expect(await readActiveUpdateProgress(harness.wiring)).toBeUndefined();

    // autoUpdates off -> ignored
    harness.progress.value = { phase: 'installing', version: '2.0.0' };
    harness.control.autoUpdates = false;
    expect(await readActiveUpdateProgress(harness.wiring)).toBeUndefined();

    // Scripted build -> ignored
    const scripted = await setupUpdate(context, { version: '1.0.0', scripted: true });
    scripted.control.lockHeld = true;
    scripted.progress.value = { phase: 'installing', version: '2.0.0' };
    expect(await readActiveUpdateProgress(scripted.wiring)).toBeUndefined();
  });
});

describe('nodeUpdateProgress, nodeUpdateWatch, and contentLength HTTP', () => {
  it('writes, reads, and clears update-progress.json and notifies nodeUpdateWatch', async (context) => {
    const home = withTempDir(context, { asHome: true });
    const paths = momongaPaths(home, process.platform, {});
    await ensureMomongaDirs(paths);
    const store = nodeUpdateProgress(paths, testKernelLock());
    expect(await store.read()).toBeUndefined();

    let changes = 0;
    const stop = nodeUpdateWatch(paths, { pollMs: 50 })(() => {
      changes += 1;
    });
    registerCleanup(context, stop);

    await store.write({ phase: 'downloading', version: '2.0.0', downloadedBytes: 10, totalBytes: 50 });
    expect(parseUpdateProgress((await store.read()) ?? '')).toEqual({
      phase: 'downloading',
      version: '2.0.0',
      downloadedBytes: 10,
      totalBytes: 50,
    });
    await pollUntil(() => changes >= 1, { boundMs: 2000, description: 'nodeUpdateWatch sees write of update-progress.json' });

    const beforeClear = changes;
    await store.clear();
    expect(await store.read()).toBeUndefined();
    await pollUntil(() => changes > beforeClear, { boundMs: 2000, description: 'nodeUpdateWatch sees removal of update-progress.json' });
  });

  it('parses numeric content-length header in leasedUpdateHttp and omits invalid values', async (context) => {
    const payload = Buffer.from('hello-release');
    const server = http.createServer((request, response) => {
      if (request.url === '/chunked') {
        response.writeHead(200, { 'transfer-encoding': 'chunked' });
        response.end(payload);
        return;
      }
      response.writeHead(200, { 'content-length': String(payload.length) });
      response.end(payload);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    registerCleanup(context, () => new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const httpClient = leasedUpdateHttp((_signal, use) => use(DIRECT_NETWORK), transferOptionsOf(DEFAULT_UPDATE_STALL_TIMEOUT_MS), () => undefined);

    const sized = await httpClient.get(`${origin}/sized`, { headers: {}, signal: new AbortController().signal });
    expect(sized.contentLength).toBe(payload.length);
    for await (const _chunk of sized.body) void _chunk;

    const chunked = await httpClient.get(`${origin}/chunked`, { headers: {}, signal: new AbortController().signal });
    expect(chunked.contentLength).toBeUndefined();
    for await (const _chunk of chunked.body) void _chunk;
  });

  it('observes real cross-process update-progress.json via nodeUpdateWatch and nodeUpdateLock.isHeld()', async (context) => {
    const home = withTempDir(context, { asHome: true });
    const paths = momongaPaths(home, process.platform, {});
    await ensureMomongaDirs(paths);
    const lock = resolveLayoutLocks(paths).mechanism;
    const parentLock = nodeUpdateLock(paths, lock);
    const parentProgress = nodeUpdateProgress(paths, lock);

    const observed: Array<ReturnType<typeof parseUpdateProgress>> = [];
    let refreshing = false;
    const sample = async (): Promise<void> => {
      if (refreshing) return;
      refreshing = true;
      try {
        if (!(await parentLock.isHeld())) return;
        const raw = await parentProgress.read();
        const parsed = raw === undefined ? undefined : parseUpdateProgress(raw);
        if (parsed !== undefined) observed.push(parsed);
      } finally {
        refreshing = false;
      }
    };
    const stop = nodeUpdateWatch(paths, { pollMs: 50 })(() => {
      void sample();
    });
    registerCleanup(context, stop);

    const foundationsUrl = new URL('../../foundation/src/index.ts', import.meta.url).href;
    const nodePortsUrl = new URL('../src/update/node-ports.ts', import.meta.url).href;
    const childScript = `
      const { ensureMomongaDirs, momongaPaths, resolveLayoutLocks } = await import(${JSON.stringify(foundationsUrl)});
      const { nodeUpdateLock, nodeUpdateProgress } = await import(${JSON.stringify(nodePortsUrl)});
      const paths = momongaPaths(${JSON.stringify(home)}, process.platform, {});
      await ensureMomongaDirs(paths);
      const lock = resolveLayoutLocks(paths).mechanism;
      const uLock = nodeUpdateLock(paths, lock);
      const uProgress = nodeUpdateProgress(paths, lock);
      const held = await uLock.acquire();
      if (!held) throw new Error('expected free update lock');
      await uProgress.write({ phase: 'downloading', version: '2.0.0', downloadedBytes: 0, totalBytes: 100 });
      await new Promise((r) => setTimeout(r, 150));
      await uProgress.write({ phase: 'downloading', version: '2.0.0', downloadedBytes: 50, totalBytes: 100 });
      await new Promise((r) => setTimeout(r, 150));
      await uProgress.write({ phase: 'installing', version: '2.0.0' });
      await new Promise((r) => setTimeout(r, 150));
      await uProgress.clear();
      held.release();
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', childScript], { stdio: 'inherit' });
    const exited = new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', resolve);
    });

    await pollUntil(() => observed.some((entry) => entry?.phase === 'downloading'), { boundMs: 4000, description: 'parent sees cross-process downloading progress' });
    expect(await exited).toBe(0);
    expect(await parentLock.isHeld()).toBe(false);
    expect(await parentProgress.read()).toBeUndefined();
    expect(observed.some((entry) => entry?.phase === 'installing')).toBe(true);
  });
});
