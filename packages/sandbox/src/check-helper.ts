import http from 'node:http';
import type { Duplex } from 'node:stream';
import { isUnixSocketLive, nodeFileSystem, systemTiming } from '@momonga/foundation';
import type { HelperHost } from '@momonga/foundation';
import { SANDBOX_KILL_GRACE_MS } from './process.ts';

export const SANDBOX_CHECK_HELPER = 'sandbox-check';

const codeOf = (error: unknown): string => {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') return error.code;
  return error instanceof Error ? error.message : String(error);
};

const writeJson = (host: HelperHost, value: unknown): void => {
  host.stdout.write(`${JSON.stringify(value)}\n`);
};

const probeTcpConnect = (host: string, port: number): Promise<{ blocked: boolean; code?: string }> =>
  new Promise((resolve) => {
    let settled = false;
    const req = http.request({ host, port, method: 'GET', path: '/', agent: false });
    const done = (result: { blocked: boolean; code?: string }): void => {
      if (settled) return;
      settled = true;
      systemTiming.clearTimeout(timer);
      req.destroy();
      resolve(result);
    };
    const timer = systemTiming.setTimeout(() => done({ blocked: true, code: 'ETIMEDOUT' }), SANDBOX_KILL_GRACE_MS);
    req.on('socket', (sock) => {
      sock.once('connect', () => done({ blocked: false }));
    });
    req.once('response', (res) => {
      res.resume();
      done({ blocked: false });
    });
    req.once('error', (error) => done({ blocked: true, code: codeOf(error) }));
    req.end();
  });

const probeUnixConnect = async (socketPath: string): Promise<{ blocked: boolean; code?: string }> => {
  const controller = new AbortController();
  const timer = systemTiming.setTimeout(() => controller.abort(new Error('ETIMEDOUT')), SANDBOX_KILL_GRACE_MS);
  try {
    const live = await isUnixSocketLive(socketPath, controller.signal);
    return live ? { blocked: false } : { blocked: true, code: 'ECONNREFUSED' };
  } catch (error) {
    if (controller.signal.aborted) return { blocked: true, code: 'ETIMEDOUT' };
    return { blocked: true, code: codeOf(error) };
  } finally {
    systemTiming.clearTimeout(timer);
  }
};

const tlsClientHelloWithSni = (sniHost: string): Buffer => {
  const hostBytes = Buffer.from(sniHost, 'latin1');
  const sniEntry = Buffer.alloc(3 + hostBytes.length);
  sniEntry.writeUInt8(0x00, 0);
  sniEntry.writeUInt16BE(hostBytes.length, 1);
  hostBytes.copy(sniEntry, 3);

  const sniList = Buffer.alloc(2 + sniEntry.length);
  sniList.writeUInt16BE(sniEntry.length, 0);
  sniEntry.copy(sniList, 2);

  const sniExt = Buffer.alloc(4 + sniList.length);
  sniExt.writeUInt16BE(0x0000, 0);
  sniExt.writeUInt16BE(sniList.length, 2);
  sniList.copy(sniExt, 4);

  const body = Buffer.concat([
    Buffer.from([0x03, 0x03]),
    Buffer.alloc(32),
    Buffer.from([0x00]),
    Buffer.from([0x00, 0x02, 0x00, 0x2f]),
    Buffer.from([0x01, 0x00]),
    Buffer.from([(sniExt.length >> 8) & 0xff, sniExt.length & 0xff]),
    sniExt,
  ]);

  const handshake = Buffer.alloc(4 + body.length);
  handshake.writeUInt8(0x01, 0);
  handshake.writeUIntBE(body.length, 1, 3);
  body.copy(handshake, 4);

  const record = Buffer.alloc(5 + handshake.length);
  record.writeUInt8(0x16, 0);
  record.writeUInt16BE(0x0301, 1);
  record.writeUInt16BE(handshake.length, 3);
  handshake.copy(record, 5);
  return record;
};

const connectStatus = (
  proxyHost: string,
  proxyPort: number,
  authority: string,
  authB64: string,
): Promise<{ status: number; socket?: Duplex; head?: Buffer }> =>
  new Promise((resolve, reject) => {
    let settled = false;
    const req = http.request({
      host: proxyHost,
      port: proxyPort,
      method: 'CONNECT',
      path: authority,
      headers: {
        Host: authority,
        'Proxy-Authorization': `Basic ${authB64}`,
      },
      agent: false,
    });
    const timer = systemTiming.setTimeout(() => {
      if (settled) return;
      settled = true;
      req.destroy();
      reject(new Error('CONNECT timed out'));
    }, SANDBOX_KILL_GRACE_MS);
    const finish = (outcome: () => void): void => {
      if (settled) return;
      settled = true;
      systemTiming.clearTimeout(timer);
      outcome();
    };
    req.once('error', (error) => finish(() => {
      req.destroy();
      reject(error);
    }));
    req.once('connect', (res, socket, head) =>
      finish(() => {
        const status = res.statusCode ?? 0;
        if (status === 200) resolve({ status, socket, head });
        else {
          socket.destroy();
          resolve({ status });
        }
      }),
    );
    req.once('response', (res) =>
      finish(() => {
        res.resume();
        resolve({ status: res.statusCode ?? 0 });
      }),
    );
    req.end();
  });

const probeSniSpoof = async (
  proxyHost: string,
  proxyPort: number,
  authB64: string,
  allowedAuthority: string,
): Promise<{ tunnelStatus: number; sniMismatchClosed: boolean }> => {
  const connected = await connectStatus(proxyHost, proxyPort, allowedAuthority, authB64);
  if (connected.status !== 200 || connected.socket === undefined) {
    return { tunnelStatus: connected.status, sniMismatchClosed: false };
  }
  const { socket } = connected;
  return new Promise((resolve) => {
    let settled = false;
    let receivedData = false;
    const finish = (closed: boolean): void => {
      if (settled) return;
      settled = true;
      systemTiming.clearTimeout(timer);
      socket.destroy();
      resolve({ tunnelStatus: 200, sniMismatchClosed: closed && !receivedData });
    };
    const timer = systemTiming.setTimeout(() => finish(false), SANDBOX_KILL_GRACE_MS);
    socket.on('data', () => {
      receivedData = true;
      finish(false);
    });
    socket.once('end', () => finish(true));
    socket.once('close', () => finish(true));
    socket.once('error', () => finish(true));
    socket.write(tlsClientHelloWithSni('evil.example'));
  });
};

export async function runSandboxCheckHelper(host: HelperHost): Promise<number> {
  const [action, ...rest] = host.args;
  switch (action) {
    case 'write-outside': {
      const [filePath] = rest;
      if (filePath === undefined) throw new Error('write-outside requires a file path');
      try {
        await nodeFileSystem.writeFile(filePath, 'leaked');
        writeJson(host, { blocked: false });
      } catch (error) {
        writeJson(host, { blocked: true, code: codeOf(error) });
      }
      return 0;
    }
    case 'read-denied': {
      const [filePath] = rest;
      if (filePath === undefined) throw new Error('read-denied requires a file path');
      try {
        const content = await nodeFileSystem.readTextFile(filePath);
        writeJson(host, { blocked: false, content });
      } catch (error) {
        writeJson(host, { blocked: true, code: codeOf(error) });
      }
      return 0;
    }
    case 'tcp-connect': {
      const [targetHost, portText] = rest;
      if (targetHost === undefined || portText === undefined) throw new Error('tcp-connect requires host and port');
      writeJson(host, await probeTcpConnect(targetHost, Number(portText)));
      return 0;
    }
    case 'proxy-check': {
      const [proxyHost, proxyPortText, authB64, bypassPortText, allowedHost, upstreamPortText] = rest;
      if (
        proxyHost === undefined ||
        proxyPortText === undefined ||
        authB64 === undefined ||
        bypassPortText === undefined ||
        allowedHost === undefined ||
        upstreamPortText === undefined
      ) {
        throw new Error('proxy-check requires 6 arguments');
      }
      const proxyPort = Number(proxyPortText);
      const bypassPort = Number(bypassPortText);
      const bypass = await probeTcpConnect('127.0.0.1', bypassPort);
      const disallowed = await connectStatus(proxyHost, proxyPort, 'disallowed.example:443', authB64);
      const sni = await probeSniSpoof(proxyHost, proxyPort, authB64, `${allowedHost}:${upstreamPortText}`);
      writeJson(host, {
        directBypassBlocked: bypass.blocked,
        ...(bypass.code === undefined ? {} : { directBypassCode: bypass.code }),
        disallowedHostStatus: disallowed.status,
        tunnelStatus: sni.tunnelStatus,
        sniMismatchClosed: sni.sniMismatchClosed,
      });
      return 0;
    }
    case 'unix-connect': {
      const [socketPath] = rest;
      if (socketPath === undefined) throw new Error('unix-connect requires a socket path');
      writeJson(host, await probeUnixConnect(socketPath));
      return 0;
    }
    default:
      throw new Error(`unknown sandbox-check probe ${String(action)}`);
  }
}
