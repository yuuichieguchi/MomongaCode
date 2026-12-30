import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const CHROME_READY_TIMEOUT_MS = 20_000;

const DEFAULT_CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
] as const;

/** Locate Google Chrome or Chromium executable from environment or standard paths. */
export const resolveChromeBinary = (env: Readonly<Record<string, string | undefined>> = process.env): string | undefined => {
  const override = env['CHROME_PATH'];
  if (override !== undefined && override !== '' && fs.existsSync(override)) return override;
  for (const candidate of DEFAULT_CHROME_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  for (const name of ['google-chrome', 'chromium', 'chromium-browser']) {
    for (const dir of (env['PATH'] ?? '').split(path.delimiter)) {
      if (dir === '') continue;
      const full = path.join(dir, name);
      if (fs.existsSync(full)) return full;
    }
  }
  return undefined;
};

export type CdpClient = {
  call(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  close(): void;
};

/** Connect a lightweight Chrome DevTools Protocol client over WebSocket. */
export const connectCdp = (wsUrl: string): Promise<CdpClient> =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (err: Error) => void }>();

    ws.addEventListener('open', () => {
      resolve({
        call: (method, params = {}) =>
          new Promise((res, rej) => {
            const id = nextId;
            nextId += 1;
            pending.set(id, { resolve: res, reject: rej });
            ws.send(JSON.stringify({ id, method, params }));
          }),
        close: () => {
          ws.close();
        },
      });
    });

    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data)) as { id?: number; result?: Record<string, unknown>; error?: { message?: string } };
      if (msg.id === undefined) return;
      const entry = pending.get(msg.id);
      if (entry === undefined) return;
      pending.delete(msg.id);
      if (msg.error !== undefined) entry.reject(new Error(msg.error.message ?? `CDP error on ${msg.id}`));
      else entry.resolve(msg.result ?? {});
    });

    ws.addEventListener('error', (event) => {
      reject(new Error(`CDP WebSocket error: ${String(event)}`));
    });
  });

/** Wait until Chrome prints its DevTools WebSocket URL to stderr and return the bound port. */
export const waitForDevToolsPort = (stderrStream: NodeJS.ReadableStream, timeoutMs: number): Promise<number> =>
  new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Chrome DevTools did not start within ${timeoutMs}ms\n${buffer}`));
    }, timeoutMs);

    const onData = (chunk: string): void => {
      buffer += chunk;
      const match = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(buffer);
      if (match?.[1] !== undefined) {
        cleanup();
        resolve(Number(match[1]));
      }
    };

    const cleanup = (): void => {
      clearTimeout(timer);
      stderrStream.off('data', onData);
    };

    stderrStream.on('data', onData);
  });

/** Launch a headless Chrome instance and connect CDP to its primary page target. */
export const launchHeadlessChromeCdp = async (options: {
  readonly chrome: string;
  readonly profileDir: string;
  readonly windowWidth: number;
  readonly windowHeight: number;
}): Promise<{ child: ReturnType<typeof spawn>; cdp: CdpClient }> => {
  const child = spawn(
    options.chrome,
    [
      '--headless=new',
      '--use-mock-keychain',
      '--password-store=basic',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-sync',
      '--disable-extensions',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--force-color-profile=srgb',
      '--remote-debugging-port=0',
      `--window-size=${options.windowWidth},${options.windowHeight}`,
      '--hide-scrollbars',
      `--user-data-dir=${options.profileDir}`,
      'about:blank',
    ],
    {
      stdio: ['ignore', 'ignore', 'pipe'],
      env: {
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        HOME: options.profileDir,
        TMPDIR: options.profileDir,
      },
    },
  );
  child.stderr.setEncoding('utf8');

  try {
    const debugPort = await waitForDevToolsPort(child.stderr, CHROME_READY_TIMEOUT_MS);
    const targetsRes = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
    const targets = (await targetsRes.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl !== undefined) ?? targets[0];
    if (pageTarget?.webSocketDebuggerUrl === undefined) {
      throw new Error('Chrome DevTools exposed no page target');
    }
    const cdp = await connectCdp(pageTarget.webSocketDebuggerUrl);
    await cdp.call('Page.enable');
    return { child, cdp };
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    throw error;
  }
};
