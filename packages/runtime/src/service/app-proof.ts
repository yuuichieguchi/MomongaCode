import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  MINIMAL_CHILD_PATH,
  launchApart,
  nodeFileSystem,
  nodeFileSystemSync,
  parseOutsideJson,
  sha256Hex,
  systemClock,
} from '@momonga/foundation';
import type { Clock, FileSystem } from '@momonga/foundation';
import type {
  AppProofAssertionView,
  AppProofFrameView,
  AppProofRecordView,
  AppProofStep,
  AppProofViewport,
} from '@momonga/protocol';
import { invalidRequest } from './errors.ts';
import { systemTimers } from './timers.ts';
import type { ServiceTimers } from './timers.ts';

export const APP_PROOF_CHROME_READY_MS = 20_000;
export const APP_PROOF_LOAD_SETTLE_MS = 250;
export const APP_PROOF_STEP_SETTLE_MS = 200;
export const APP_PROOF_WAIT_POLL_MS = 100;
export const APP_PROOF_WAIT_TIMEOUT_MS = 5_000;
export const APP_PROOF_CDP_CALL_MS = 15_000;
export const APP_PROOF_LOAD_TIMEOUT_MS = 10_000;
export const APP_PROOF_MAX_FRAMES = 6;
export const APP_PROOF_MAX_HISTORY = 12;
export const APP_PROOF_SAMPLE_MAX_CHARS = 240;
export const APP_PROOF_DEFAULT_WIDTH = 1280;
export const APP_PROOF_DEFAULT_HEIGHT = 760;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

const CHROME_CANDIDATES: readonly string[] = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

const fileExists = async (files: Pick<FileSystem, 'stat'>, filePath: string): Promise<boolean> =>
  files.stat(filePath).then(() => true, () => false);

export const resolveAppProofChromeBinary = (env: Readonly<Record<string, string | undefined>> = process.env): string | undefined => {
  const override = env['CHROME_PATH'];
  if (override !== undefined && override.trim() !== '') {
    try {
      nodeFileSystemSync.statSync(override.trim());
      return override.trim();
    } catch {
      // fall through
    }
  }
  for (const candidate of CHROME_CANDIDATES) {
    try {
      nodeFileSystemSync.statSync(candidate);
      return candidate;
    } catch {
      // continue
    }
  }
  for (const name of ['google-chrome', 'chromium', 'chromium-browser']) {
    for (const dir of (env['PATH'] ?? '').split(path.delimiter)) {
      if (dir === '') continue;
      const full = path.join(dir, name);
      try {
        nodeFileSystemSync.statSync(full);
        return full;
      } catch {
        // continue
      }
    }
  }
  return undefined;
};

const resolveAppProofChromeBinaryAsync = async (
  files: Pick<FileSystem, 'stat'>,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<string | undefined> => {
  const override = env['CHROME_PATH'];
  if (override !== undefined && override.trim() !== '' && (await fileExists(files, override.trim()))) {
    return override.trim();
  }
  for (const candidate of CHROME_CANDIDATES) {
    if (await fileExists(files, candidate)) return candidate;
  }
  for (const name of ['google-chrome', 'chromium', 'chromium-browser']) {
    for (const dir of (env['PATH'] ?? '').split(path.delimiter)) {
      if (dir === '') continue;
      const full = path.join(dir, name);
      if (await fileExists(files, full)) return full;
    }
  }
  return undefined;
};

export const isLoopbackHttpUrl = (raw: string): boolean => {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
};

const isPathWithinRoot = (root: string, candidate: string): boolean => {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

export const resolveAllowedProofUrl = async (input: {
  readonly cwd: string;
  readonly url?: string;
  readonly htmlFile?: string;
  readonly files?: Pick<FileSystem, 'realpath'>;
}): Promise<string> => {
  const files = input.files ?? nodeFileSystem;
  const realRoot = await files.realpath(input.cwd);
  if (input.htmlFile !== undefined && input.htmlFile.trim() !== '') {
    const rawRel = input.htmlFile.trim();
    if (path.isAbsolute(rawRel)) {
      throw invalidRequest('htmlFile must be a relative path inside the project folder', 'htmlFile');
    }
    const candidate = path.resolve(realRoot, rawRel);
    if (!isPathWithinRoot(realRoot, candidate)) {
      throw invalidRequest('htmlFile escapes the project folder', 'htmlFile');
    }
    const realFile = await files.realpath(candidate).catch(() => undefined);
    if (realFile === undefined || !isPathWithinRoot(realRoot, realFile)) {
      throw invalidRequest(`htmlFile was not found inside the project folder: ${rawRel}`, 'htmlFile');
    }
    return pathToFileURL(realFile).href;
  }
  const rawUrl = (input.url ?? '').trim();
  if (rawUrl === '') {
    throw invalidRequest('Either url or htmlFile is required for AppProof capture', 'url');
  }
  if (rawUrl.startsWith('file://')) {
    let parsedFilePath: string;
    try {
      parsedFilePath = fileURLToPath(rawUrl);
    } catch {
      throw invalidRequest(`Invalid file URL: ${rawUrl}`, 'url');
    }
    const realFile = await files.realpath(parsedFilePath).catch(() => undefined);
    if (realFile === undefined || !isPathWithinRoot(realRoot, realFile)) {
      throw invalidRequest('file:// URL must point to an existing file inside the project folder', 'url');
    }
    return pathToFileURL(realFile).href;
  }
  if (!isLoopbackHttpUrl(rawUrl)) {
    throw invalidRequest(
      'AppProof only allows loopback HTTP URLs (127.0.0.1, localhost, ::1) or workspace file:// paths',
      'url',
    );
  }
  return rawUrl;
};

export type AppProofExecutionInput = {
  readonly cwd: string;
  readonly label: string;
  readonly subjectUrl: string;
  readonly steps: readonly AppProofStep[];
  readonly viewport: Required<AppProofViewport>;
  readonly signal: AbortSignal;
  readonly files?: FileSystem;
  readonly clock?: Clock;
  readonly timers?: ServiceTimers;
};

export type AppProofRunnerResult = {
  readonly frames: AppProofFrameView[];
  readonly assertions: AppProofAssertionView[];
  readonly consoleErrors: string[];
  readonly pageErrors: string[];
  readonly networkFailures: string[];
  readonly durationMs: number;
};

export type AppProofRunner = (input: AppProofExecutionInput) => Promise<AppProofRunnerResult>;

type CdpEventHandler = (params: Record<string, unknown>) => void;

type CdpConnection = {
  call(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  on(method: string, handler: CdpEventHandler): void;
  close(): void;
};

const delay = (timers: ServiceTimers, ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('AppProof aborted'));
      return;
    }
    const timer = timers.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      timers.clearTimeout(timer);
      reject(signal?.reason instanceof Error ? signal.reason : new Error('AppProof aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

const connectCdp = (wsUrl: string, timers: ServiceTimers, signal: AbortSignal): Promise<CdpConnection> =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map<
      number,
      { resolve: (value: Record<string, unknown>) => void; reject: (err: Error) => void; timer: unknown }
    >();
    const listeners = new Map<string, CdpEventHandler[]>();

    const failAll = (err: Error): void => {
      for (const [, entry] of pending) {
        timers.clearTimeout(entry.timer);
        entry.reject(err);
      }
      pending.clear();
    };

    const onAbort = (): void => {
      failAll(signal.reason instanceof Error ? signal.reason : new Error('AppProof aborted'));
      ws.close();
    };
    signal.addEventListener('abort', onAbort, { once: true });

    ws.addEventListener('open', () => {
      resolve({
        call: (method, params = {}) =>
          new Promise((res, rej) => {
            const id = nextId;
            nextId += 1;
            const timer = timers.setTimeout(() => {
              pending.delete(id);
              rej(new Error(`CDP timeout on ${method}`));
            }, APP_PROOF_CDP_CALL_MS);
            pending.set(id, { resolve: res, reject: rej, timer });
            ws.send(JSON.stringify({ id, method, params }));
          }),
        on: (method, handler) => {
          const list = listeners.get(method) ?? [];
          list.push(handler);
          listeners.set(method, list);
        },
        close: () => {
          signal.removeEventListener('abort', onAbort);
          failAll(new Error('CDP connection closed'));
          ws.close();
        },
      });
    });

    ws.addEventListener('message', (event) => {
      const msg = parseOutsideJson(String(event.data)) as {
        id?: number;
        method?: string;
        params?: Record<string, unknown>;
        result?: Record<string, unknown>;
        error?: { message?: string };
      };
      if (msg.method !== undefined && msg.id === undefined) {
        const list = listeners.get(msg.method);
        if (list !== undefined) {
          const payload = msg.params ?? {};
          for (const handler of list) handler(payload);
        }
        return;
      }
      if (msg.id === undefined) return;
      const entry = pending.get(msg.id);
      if (entry === undefined) return;
      pending.delete(msg.id);
      timers.clearTimeout(entry.timer);
      if (msg.error !== undefined) entry.reject(new Error(msg.error.message ?? `CDP error on ${msg.id}`));
      else entry.resolve(msg.result ?? {});
    });

    ws.addEventListener('error', (event) => {
      const err = new Error(`CDP WebSocket error: ${String(event)}`);
      failAll(err);
      reject(err);
    });
  });

const waitForDevToolsPort = (stderrStream: NodeJS.ReadableStream, timers: ServiceTimers, signal: AbortSignal): Promise<number> =>
  new Promise((resolve, reject) => {
    let buffer = '';
    const cleanup = (): void => {
      timers.clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      stderrStream.off('data', onData);
    };
    const timer = timers.setTimeout(() => {
      cleanup();
      reject(new Error(`Headless Chrome DevTools did not start within ${APP_PROOF_CHROME_READY_MS}ms\n${buffer}`));
    }, APP_PROOF_CHROME_READY_MS);
    const onAbort = (): void => {
      cleanup();
      reject(signal.reason instanceof Error ? signal.reason : new Error('AppProof aborted'));
    };
    const onData = (chunk: Buffer | string): void => {
      buffer += String(chunk);
      const match = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(buffer);
      if (match?.[1] !== undefined) {
        cleanup();
        resolve(Number(match[1]));
      }
    };
    signal.addEventListener('abort', onAbort, { once: true });
    stderrStream.on('data', onData);
  });

const fetchDevToolsTargets = (port: number, timers: ServiceTimers, signal: AbortSignal): Promise<Array<{ type?: string; webSocketDebuggerUrl?: string }>> =>
  new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      timers.clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      fn();
    };
    const req = http.get({ hostname: '127.0.0.1', port, path: '/json/list' }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        done(() => {
          try {
            const parsed = parseOutsideJson(Buffer.concat(chunks).toString('utf8')) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
            resolve(parsed);
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        });
      });
      res.on('error', (error) => done(() => reject(error)));
    });
    const onAbort = (): void => {
      req.destroy();
      done(() => reject(signal.reason instanceof Error ? signal.reason : new Error('AppProof aborted')));
    };
    const timer = timers.setTimeout(() => {
      req.destroy();
      done(() => reject(new Error(`Timed out reading Chrome DevTools targets after ${APP_PROOF_CDP_CALL_MS}ms`)));
    }, APP_PROOF_CDP_CALL_MS);
    signal.addEventListener('abort', onAbort, { once: true });
    req.on('error', (error) => done(() => reject(error)));
  });

const evalValue = async <T>(cdp: CdpConnection, expression: string): Promise<T> => {
  const res = await cdp.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  const exc = res['exceptionDetails'] as { text?: string; exception?: { description?: string } } | undefined;
  if (exc !== undefined) {
    throw new Error(exc.exception?.description ?? exc.text ?? 'Runtime.evaluate failed');
  }
  const inner = res['result'] as { value?: T } | undefined;
  return inner?.value as T;
};

const formatConsoleArg = (arg: Record<string, unknown>): string => {
  if (typeof arg['value'] === 'string') return arg['value'];
  if (arg['value'] !== undefined) return String(arg['value']);
  if (typeof arg['description'] === 'string') return arg['description'];
  return String(arg['type'] ?? 'value');
};

const sampleOf = (raw: string): string => {
  const compact = raw.replaceAll(/\s+/g, ' ').trim();
  if (compact.length <= APP_PROOF_SAMPLE_MAX_CHARS) return compact;
  return `${compact.slice(0, APP_PROOF_SAMPLE_MAX_CHARS - 3)}...`;
};

const captureScreenshotFrame = async (
  cdp: CdpConnection,
  index: number,
  label: string,
  viewport: Required<AppProofViewport>,
): Promise<AppProofFrameView> => {
  const shot = await cdp.call('Page.captureScreenshot', { format: 'png' });
  const data = typeof shot['data'] === 'string' ? shot['data'] : '';
  const meta = await evalValue<{ title?: string; url?: string }>(
    cdp,
    '({ title: String(document.title || ""), url: String(location.href || "") })',
  ).catch(() => ({ title: '', url: '' }));
  return {
    index,
    label,
    imageDataUrl: `data:image/png;base64,${data}`,
    title: meta.title ?? '',
    url: meta.url ?? '',
    width: viewport.width,
    height: viewport.height,
  };
};

const waitForDocumentReady = async (cdp: CdpConnection, clock: Clock, timers: ServiceTimers, signal: AbortSignal): Promise<void> => {
  const deadline = clock.now() + APP_PROOF_LOAD_TIMEOUT_MS;
  while (clock.now() < deadline) {
    const state = await evalValue<string>(cdp, 'document.readyState').catch(() => '');
    if (state === 'complete' || state === 'interactive') {
      await delay(timers, APP_PROOF_LOAD_SETTLE_MS, signal);
      return;
    }
    await delay(timers, APP_PROOF_WAIT_POLL_MS, signal);
  }
};

export const buildAppProofChromeArgs = (input: {
  readonly width: number;
  readonly height: number;
  readonly profileDir: string;
}): string[] => [
  '--headless=new',
  '--use-mock-keychain',
  '--password-store=basic',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-sync',
  '--disable-extensions',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-gpu',
  '--no-sandbox',
  '--disable-dev-shm-usage',
  '--force-color-profile=srgb',
  '--remote-debugging-port=0',
  `--window-size=${input.width},${input.height}`,
  `--user-data-dir=${input.profileDir}`,
  'about:blank',
];

export const runHeadlessChromeAppProof: AppProofRunner = async (input) => {
  const files = input.files ?? nodeFileSystem;
  const clock = input.clock ?? systemClock;
  const timers = input.timers ?? systemTimers;
  const chrome = await resolveAppProofChromeBinaryAsync(files);
  if (chrome === undefined) {
    throw new Error('Google Chrome or Chromium is not available on this machine (set CHROME_PATH if installed elsewhere).');
  }
  const startedAt = clock.now();
  const profileDir = await files.mkdtemp(path.join(nodeFileSystemSync.temporaryDirectorySync(), 'momonga-proof-'));
  const child = launchApart(
    chrome,
    buildAppProofChromeArgs({
      width: input.viewport.width,
      height: input.viewport.height,
      profileDir,
    }),
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: MINIMAL_CHILD_PATH,
        HOME: profileDir,
        TMPDIR: profileDir,
      },
    },
  );

  let cdp: CdpConnection | undefined;
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const networkFailures: string[] = [];
  const assertions: AppProofAssertionView[] = [];
  const frames: AppProofFrameView[] = [];

  try {
    if (child.stderr === null) throw new Error('Headless Chrome stderr pipe is unavailable');
    const port = await waitForDevToolsPort(child.stderr, timers, input.signal);
    const targets = await fetchDevToolsTargets(port, timers, input.signal);
    const pageTarget = targets.find((entry) => entry.type === 'page' && typeof entry.webSocketDebuggerUrl === 'string');
    if (pageTarget?.webSocketDebuggerUrl === undefined) {
      throw new Error('No CDP page target found in headless Chrome');
    }

    cdp = await connectCdp(pageTarget.webSocketDebuggerUrl, timers, input.signal);

    cdp.on('Fetch.requestPaused', (params) => {
      const requestId = typeof params['requestId'] === 'string' ? params['requestId'] : '';
      const req = params['request'] as { url?: string } | undefined;
      const reqUrl = typeof req?.url === 'string' ? req.url : '';
      if (requestId === '') return;
      if (reqUrl.startsWith('http://') || reqUrl.startsWith('https://')) {
        if (!isLoopbackHttpUrl(reqUrl)) {
          networkFailures.push(`Blocked external request: ${reqUrl}`);
          void cdp?.call('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch(() => undefined);
          return;
        }
      }
      void cdp?.call('Fetch.continueRequest', { requestId }).catch(() => undefined);
    });

    cdp.on('Runtime.exceptionThrown', (params) => {
      const details = params['exceptionDetails'] as { text?: string; exception?: { description?: string } } | undefined;
      const msg = details?.exception?.description ?? details?.text ?? 'Uncaught runtime exception';
      pageErrors.push(msg.split('\n')[0] ?? msg);
    });

    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params['type'] !== 'error') return;
      const args = Array.isArray(params['args']) ? (params['args'] as Array<Record<string, unknown>>) : [];
      const text = args.map(formatConsoleArg).join(' ').trim();
      if (text !== '') consoleErrors.push(text);
    });

    cdp.on('Log.entryAdded', (params) => {
      const entry = params['entry'] as { level?: string; text?: string; url?: string } | undefined;
      if (entry?.level !== 'error' || typeof entry.text !== 'string') return;
      const suffix = typeof entry.url === 'string' && entry.url !== '' ? ` (${entry.url})` : '';
      consoleErrors.push(`${entry.text}${suffix}`);
    });

    cdp.on('Network.responseReceived', (params) => {
      const response = params['response'] as { status?: number; statusText?: string; url?: string } | undefined;
      if (typeof response?.status === 'number' && response.status >= 400) {
        networkFailures.push(`HTTP ${response.status} ${response.statusText ?? ''} ${response.url ?? ''}`.trim());
      }
    });

    await cdp.call('Page.enable');
    await cdp.call('Runtime.enable');
    await cdp.call('Log.enable');
    await cdp.call('Network.enable');
    await cdp.call('Fetch.enable', {
      patterns: [{ urlPattern: 'http://*' }, { urlPattern: 'https://*' }],
    });
    await cdp.call('Emulation.setDeviceMetricsOverride', {
      width: input.viewport.width,
      height: input.viewport.height,
      deviceScaleFactor: 1,
      mobile: false,
    });

    await cdp.call('Page.navigate', { url: input.subjectUrl });
    await waitForDocumentReady(cdp, clock, timers, input.signal);
    frames.push(await captureScreenshotFrame(cdp, 0, 'Initial load', input.viewport));

    for (let i = 0; i < input.steps.length; i += 1) {
      const step = input.steps[i]!;
      if (step.action === 'goto') {
        const nextUrl = await resolveAllowedProofUrl({ cwd: input.cwd, url: step.url, files });
        await cdp.call('Page.navigate', { url: nextUrl });
        await waitForDocumentReady(cdp, clock, timers, input.signal);
        if (frames.length < APP_PROOF_MAX_FRAMES) {
          frames.push(await captureScreenshotFrame(cdp, frames.length, `Navigate: ${nextUrl}`, input.viewport));
        }
      } else if (step.action === 'click') {
        const target = await evalValue<{ found: boolean; label?: string; x?: number; y?: number }>(
          cdp,
          `(() => {
            const sel = ${JSON.stringify(step.selector ?? '')};
            const text = ${JSON.stringify((step.text ?? '').trim().toLowerCase())};
            let el = sel ? document.querySelector(sel) : null;
            if (!el && text) {
              const interactive = Array.from(document.querySelectorAll('button, a, [role="button"], input[type="submit"], input[type="button"]'));
              el = interactive.find((n) => ((n.innerText || n.value || n.getAttribute('aria-label') || '')).trim().toLowerCase().includes(text)) || null;
              if (!el) {
                el = Array.from(document.querySelectorAll('*')).find((n) => n.children.length === 0 && (n.textContent || '').trim().toLowerCase().includes(text)) || null;
              }
            }
            if (!el) return { found: false };
            el.scrollIntoView({ block: 'center', inline: 'center' });
            const r = el.getBoundingClientRect();
            const label = String((el.innerText || el.value || el.getAttribute('aria-label') || sel || text || 'element')).trim().slice(0, 48);
            el.click();
            return { found: true, label, x: r.left + r.width / 2, y: r.top + r.height / 2 };
          })()`,
        );
        if (!target.found) {
          assertions.push({
            text: `click ${step.selector ?? step.text ?? 'element'}`,
            ...(step.selector === undefined ? {} : { selector: step.selector }),
            passed: false,
            actualSample: 'Element not found on page',
          });
        } else {
          await delay(timers, APP_PROOF_STEP_SETTLE_MS, input.signal);
          if (frames.length < APP_PROOF_MAX_FRAMES) {
            frames.push(await captureScreenshotFrame(cdp, frames.length, `Click: ${target.label ?? 'element'}`, input.viewport));
          }
        }
      } else if (step.action === 'type') {
        const typed = await evalValue<{ found: boolean }>(
          cdp,
          `(() => {
            const el = document.querySelector(${JSON.stringify(step.selector)});
            if (!el) return { found: false };
            el.scrollIntoView({ block: 'center' });
            el.focus();
            el.value = ${JSON.stringify(step.text)};
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            if (${JSON.stringify(step.submit === true)} && el.form) {
              if (typeof el.form.requestSubmit === 'function') el.form.requestSubmit();
              else el.form.submit();
            }
            return { found: true };
          })()`,
        );
        if (!typed.found) {
          assertions.push({
            text: `type ${step.selector}`,
            selector: step.selector,
            passed: false,
            actualSample: 'Input element not found on page',
          });
        } else {
          await delay(timers, APP_PROOF_STEP_SETTLE_MS, input.signal);
          if (frames.length < APP_PROOF_MAX_FRAMES) {
            frames.push(await captureScreenshotFrame(cdp, frames.length, `Type: ${step.selector}`, input.viewport));
          }
        }
      } else if (step.action === 'waitFor') {
        const deadline = clock.now() + APP_PROOF_WAIT_TIMEOUT_MS;
        let matched = false;
        while (clock.now() < deadline) {
          matched = await evalValue<boolean>(
            cdp,
            `(() => {
              const sel = ${JSON.stringify(step.selector ?? '')};
              const text = ${JSON.stringify(step.text ?? '')};
              if (sel && !document.querySelector(sel)) return false;
              if (text && !((document.body && document.body.innerText) || '').includes(text)) return false;
              return Boolean(sel || text);
            })()`,
          ).catch(() => false);
          if (matched) break;
          await delay(timers, APP_PROOF_WAIT_POLL_MS, input.signal);
        }
        if (!matched) {
          assertions.push({
            text: `waitFor ${step.selector ?? step.text ?? ''}`.trim(),
            ...(step.selector === undefined ? {} : { selector: step.selector }),
            passed: false,
            actualSample: `Timed out after ${APP_PROOF_WAIT_TIMEOUT_MS}ms`,
          });
        }
      } else if (step.action === 'assertText') {
        const actual = await evalValue<string>(
          cdp,
          `(() => {
            const sel = ${JSON.stringify(step.selector ?? '')};
            const el = sel ? document.querySelector(sel) : document.body;
            return el ? String(el.innerText || el.textContent || '') : '';
          })()`,
        );
        const passed = actual.includes(step.text);
        assertions.push({
          text: step.text,
          ...(step.selector === undefined ? {} : { selector: step.selector }),
          passed,
          actualSample: sampleOf(actual),
        });
      }
    }

    return {
      frames,
      assertions,
      consoleErrors,
      pageErrors,
      networkFailures,
      durationMs: Math.max(0, clock.now() - startedAt),
    };
  } finally {
    cdp?.close();
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }
    await files.rm(profileDir, { recursive: true }).catch(() => undefined);
  }
};

export const buildProofRecord = (input: {
  readonly label: string;
  readonly subjectUrl: string;
  readonly createdAt: string;
  readonly result: AppProofRunnerResult;
}): AppProofRecordView => {
  const { result } = input;
  const assertionsFailed = result.assertions.filter((item) => !item.passed);
  const passed =
    result.pageErrors.length === 0 &&
    result.consoleErrors.length === 0 &&
    result.networkFailures.length === 0 &&
    assertionsFailed.length === 0;
  const id = `proof-${sha256Hex(`${input.createdAt}:${input.subjectUrl}:${input.label}`).slice(0, 10)}`;
  const summary = passed
    ? `AppProof passed: ${result.frames.length} frame(s), ${result.assertions.length} assertion(s), 0 console/page errors (${result.durationMs}ms).`
    : `AppProof failed: ${result.pageErrors.length} page error(s), ${result.consoleErrors.length} console error(s), ${result.networkFailures.length} network failure(s), ${assertionsFailed.length} failed assertion(s) (${result.durationMs}ms).`;

  const mdLines = [
    `### Visual & Runtime Proof: ${input.label}`,
    '',
    `- **Status**: ${passed ? 'PASSED' : 'FAILED'}`,
    `- **Subject**: \`${input.subjectUrl}\``,
    `- **Captured**: ${input.createdAt} (${result.durationMs}ms)`,
    `- **Frames**: ${result.frames.length} (${result.frames.map((f) => f.label).join(' -> ')})`,
    `- **Console / Page / Network Errors**: ${result.consoleErrors.length} / ${result.pageErrors.length} / ${result.networkFailures.length}`,
  ];
  for (const err of result.pageErrors) mdLines.push(`  - [page error] ${err}`);
  for (const err of result.consoleErrors) mdLines.push(`  - [console error] ${err}`);
  for (const err of result.networkFailures) mdLines.push(`  - [network] ${err}`);
  for (const a of result.assertions) {
    mdLines.push(`- [${a.passed ? 'x' : ' '}] Assert text: \`${a.text}\`${a.passed ? '' : ` (got: ${a.actualSample ?? ''})`}`);
  }

  return {
    id,
    createdAt: input.createdAt,
    label: input.label,
    subjectUrl: input.subjectUrl,
    passed,
    durationMs: result.durationMs,
    summary,
    consoleErrors: result.consoleErrors,
    pageErrors: result.pageErrors,
    networkFailures: result.networkFailures,
    assertions: result.assertions,
    frames: result.frames,
    markdownSummary: mdLines.join('\n'),
  };
};

const escapeHtmlText = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

export const renderStandaloneProofHtml = (input: {
  readonly proof: AppProofRecordView;
  readonly files: readonly {
    readonly path: string;
    readonly status: string;
    readonly addedLines: number;
    readonly removedLines: number;
    readonly diffText: string;
    readonly blastRadius?: {
      readonly mutatedSymbols: readonly string[];
      readonly referencingCallers: readonly string[];
      readonly violations: readonly string[];
    };
  }[];
  readonly autoSkills?: readonly {
    readonly name: string;
    readonly description: string;
    readonly path: string;
    readonly triggerSummary: string;
  }[];
}): string => {
  const { proof, files, autoSkills = [] } = input;
  const totalErrors = proof.pageErrors.length + proof.consoleErrors.length + proof.networkFailures.length;
  const serializedFrames = JSON.stringify(
    proof.frames.map((f) => ({
      index: f.index,
      label: f.label,
      imageDataUrl: f.imageDataUrl,
      width: f.width,
      height: f.height,
    })),
  ).replaceAll('<', '\\u003c');

  const frameButtons = proof.frames
    .map(
      (f, idx) =>
        `<button type="button" class="step-btn${idx === proof.frames.length - 1 ? ' active' : ''}" data-idx="${idx}">${idx + 1}. ${escapeHtmlText(f.label)}</button>`,
    )
    .join('');

  const lastFrame = proof.frames[proof.frames.length - 1];
  const errItems = [
    ...proof.pageErrors.map((e) => `<div class="err">[page] ${escapeHtmlText(e)}</div>`),
    ...proof.consoleErrors.map((e) => `<div class="err">[console] ${escapeHtmlText(e)}</div>`),
    ...proof.networkFailures.map((e) => `<div class="err">[network] ${escapeHtmlText(e)}</div>`),
  ].join('');
  const assertItems = proof.assertions
    .map(
      (a) =>
        `<div class="${a.passed ? 'ok' : 'err'}">${a.passed ? 'PASS' : 'FAIL'} ${escapeHtmlText(a.text)}${
          a.passed || !a.actualSample ? '' : ` (got: ${escapeHtmlText(a.actualSample.slice(0, 120))})`
        }</div>`,
    )
    .join('');

  const skillsHtml =
    autoSkills.length === 0
      ? ''
      : `<section class="card"><h2>Auto-Crystallized Skills (${autoSkills.length})</h2>${autoSkills
          .map(
            (s) =>
              `<div class="skill-row"><strong>${escapeHtmlText(s.name)}</strong> <span class="muted">${escapeHtmlText(s.path)}</span><div>${escapeHtmlText(s.triggerSummary)}</div></div>`,
          )
          .join('')}</section>`;

  const filesHtml =
    files.length === 0
      ? '<section class="card"><div class="muted">No uncommitted file changes.</div></section>'
      : files
          .map((f) => {
            const br = f.blastRadius;
            const chips = [
              ...(br?.mutatedSymbols.length ? [`<span class="chip">Exports: ${escapeHtmlText(br.mutatedSymbols.join(', '))}</span>`] : []),
              ...(br?.referencingCallers.length ? [`<span class="chip warn">Callers: ${escapeHtmlText(br.referencingCallers.join(', '))}</span>`] : []),
            ].join('');
            const diffLines = f.diffText
              .split('\n')
              .map((line) => {
                const cls = line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@') ? 'meta' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : '';
                return `<div class="dl ${cls}">${escapeHtmlText(line)}</div>`;
              })
              .join('');
            return `<section class="card">
              <div class="file-head"><strong>${escapeHtmlText(f.path)}</strong><span class="muted">${escapeHtmlText(f.status)} · +${f.addedLines} -${f.removedLines}</span></div>
              ${chips ? `<div class="chips">${chips}</div>` : ''}
              <pre class="diff">${diffLines}</pre>
            </section>`;
          })
          .join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>MomongaCode Proof Report: ${escapeHtmlText(proof.label)}</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #141821; color: #e6ebf2; line-height: 1.5; }
  main { max-width: 1120px; margin: 0 auto; padding: 28px 20px 56px; }
  h1 { margin: 0 0 6px; font-size: 24px; }
  h2 { margin: 0 0 12px; font-size: 16px; }
  .meta-line { color: #9aa6b8; font-size: 13px; margin-bottom: 18px; }
  .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 700; margin-right: 8px; }
  .badge.pass { background: #1e3b2d; color: #8ad3a7; border: 1px solid #356c4f; }
  .badge.fail { background: #3f2024; color: #f09aa3; border: 1px solid #74333b; }
  .card { background: #1c2230; border: 1px solid #2e374b; border-radius: 10px; padding: 16px; margin-bottom: 16px; }
  .frame-wrap { background: #0f131b; border: 1px solid #293142; border-radius: 8px; padding: 10px; text-align: center; }
  .frame-wrap img { max-width: 100%; border-radius: 6px; display: block; margin: 0 auto; }
  .steps { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
  .step-btn { background: #262e40; color: #d6deea; border: 1px solid #3b465e; border-radius: 6px; padding: 6px 10px; cursor: pointer; font-size: 12px; }
  .step-btn.active { background: #325484; border-color: #5b82ba; color: #ffffff; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; margin-top: 12px; }
  .sub { background: #151a24; border: 1px solid #2a3346; border-radius: 8px; padding: 12px; font-size: 13px; }
  .ok { color: #8ad3a7; }
  .err { color: #f09aa3; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .muted { color: #9aa6b8; font-size: 12px; }
  .file-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; gap: 12px; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
  .chip { background: #253047; color: #c7d5ec; border: 1px solid #384969; border-radius: 999px; padding: 2px 8px; font-size: 12px; }
  .chip.warn { background: #3d311e; color: #e9c98c; border-color: #6b5531; }
  .diff { margin: 0; padding: 10px; background: #11161f; border: 1px solid #273042; border-radius: 6px; overflow-x: auto; font-size: 12px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .dl.add { background: rgba(63, 145, 96, 0.16); color: #a7e0bc; }
  .dl.del { background: rgba(190, 78, 90, 0.16); color: #f2b1b8; }
  .dl.meta { color: #8aa7d6; }
  .skill-row { padding: 8px 0; border-top: 1px solid #2a3346; font-size: 13px; }
  .skill-row:first-of-type { border-top: 0; }
</style>
</head>
<body>
<main>
  <h1><span class="badge ${proof.passed ? 'pass' : 'fail'}">${proof.passed ? 'PASSED' : 'FAILED'}</span>${escapeHtmlText(proof.label)}</h1>
  <div class="meta-line">Subject: ${escapeHtmlText(proof.subjectUrl)} | Captured: ${escapeHtmlText(proof.createdAt)} | Duration: ${proof.durationMs}ms | Runtime errors: ${totalErrors}</div>
  <section class="card">
    <h2>Visual Proof (${proof.frames.length} frame(s))</h2>
    ${
      lastFrame === undefined
        ? '<div class="muted">No screenshots recorded.</div>'
        : `<div class="frame-wrap"><img id="frame-img" src="${escapeHtmlText(lastFrame.imageDataUrl)}" alt="${escapeHtmlText(lastFrame.label)}" /></div>
           <div class="muted" id="frame-label" style="margin-top:8px;">Step ${lastFrame.index + 1}/${proof.frames.length}: ${escapeHtmlText(lastFrame.label)}</div>
           <div class="steps">${frameButtons}</div>`
    }
    <div class="grid">
      <div class="sub"><strong>Runtime Errors (${totalErrors})</strong>${errItems || '<div class="ok">0 page exceptions, 0 console errors, 0 failed HTTP requests</div>'}</div>
      <div class="sub"><strong>Assertions (${proof.assertions.length})</strong>${assertItems || '<div class="muted">No text assertions recorded.</div>'}</div>
    </div>
  </section>
  ${skillsHtml}
  <h2>Workspace Changes &amp; Blast Radius (${files.length})</h2>
  ${filesHtml}
</main>
<script>
  const frames = ${serializedFrames};
  const img = document.getElementById('frame-img');
  const label = document.getElementById('frame-label');
  document.querySelectorAll('.step-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-idx'));
      const f = frames[idx];
      if (!f || !img || !label) return;
      img.src = f.imageDataUrl;
      img.alt = f.label;
      label.textContent = 'Step ' + (f.index + 1) + '/' + frames.length + ': ' + f.label;
      document.querySelectorAll('.step-btn').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });
</script>
</body>
</html>
`;
};
