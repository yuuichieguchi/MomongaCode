import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { OutboundNetwork } from '@momonga/foundation';
import { parseRule } from '@momonga/policy';
import { WEB_FETCH_TOOL_NAME } from '@momonga/protocol';
import {
  WEB_FETCH_MAX_OUTPUT_CHARS,
  WEB_FETCH_MAX_RESPONSE_BYTES,
  createToolExecutor,
  createWebFetchTool,
} from '@momonga/tools';
import type { HarnessCall } from '../harness.ts';
import { call, makeHarness, toolSetOf } from '../harness.ts';
import { BASE_ENV, approvalOf, makeBuiltins, resultOf } from './fixtures.ts';
import { policyFor, sessionTmpDirOf } from '../helpers.ts';

type ProxyHandler = (url: URL, res: http.ServerResponse) => void;

const servers: http.Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

const startProxyServer = async (handler: ProxyHandler): Promise<{ outbound: OutboundNetwork; port: number }> => {
  const server = http.createServer((req, res) => {
    const target = req.url ?? '/';
    const parsed = target.startsWith('http://') || target.startsWith('https://')
      ? new URL(target)
      : new URL(target, `http://${req.headers.host ?? '93.184.216.34'}`);
    handler(parsed, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  servers.push(server);
  const { port } = server.address() as AddressInfo;
  return {
    port,
    outbound: {
      config: { caFiles: [], httpProxy: { value: `http://127.0.0.1:${port}`, source: 'HTTP_PROXY' } },
      trust: { sources: [], failures: [] },
    },
  };
};

const setupWithProxy = async (handler: ProxyHandler, resolver = async () => [{ address: '93.184.216.34', family: 4 }]) => {
  const { outbound } = await startProxyServer(handler);
  const tool = createWebFetchTool({ resolver });
  const harness = makeHarness({ executor: { outboundNetwork: async () => outbound } });
  const toolSet = await toolSetOf(tool);
  const tmpDir = sessionTmpDirOf(harness.layout);
  let seq = 0;
  const run = async (
    args: unknown,
    options: { mode?: 'manual' | 'plan' | 'bypassPermissions'; ruleTexts?: Array<['allow' | 'ask' | 'deny', string]>; approve?: boolean; signal?: AbortSignal } = {},
  ) => {
    seq += 1;
    const callId = `wf-${seq}`;
    const rules = (options.ruleTexts ?? []).map(([effect, text]) =>
      parseRule(text, { effect, origin: 'user', source: 'user-settings', settingsRoot: harness.layout.project, home: harness.layout.home, cwd: harness.layout.project }),
    );
    const sandboxPolicy = await policyFor({ layout: harness.layout, tmpDir, rules });
    const makeBatch = (calls: HarnessCall[]) =>
      harness.input(toolSet, calls, {
        env: BASE_ENV,
        tmpDir,
        sandboxPolicy,
        mode: options.mode ?? 'manual',
        rules,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
    const [first] = await harness.executor.runBatch(await makeBatch([call(callId, WEB_FETCH_TOOL_NAME, args)]));
    if (options.approve && first?.kind === 'needs_approval') {
      const [second] = await harness.executor.runBatch(
        await makeBatch([call(callId, WEB_FETCH_TOOL_NAME, args, { kind: 'allow_once', subjectDigest: first.subjectDigest })]),
      );
      return { first, second };
    }
    return { first };
  };
  return { harness, run };
};

describe('WebFetch tool', () => {
  it('enforces permissions via Network(<host>) rules, prompts with suggested Network rule, and works in plan mode', async () => {
    const { run } = await setupWithProxy((_url, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<h1>Docs</h1><p>Hello world</p>');
    });

    const pending = await run({ url: 'http://docs.example.com/guide' }, { mode: 'manual', approve: true });
    const ask = approvalOf(pending.first);
    expect(ask.suggestedRule).toBe('Network(docs.example.com)');
    const approvedResult = resultOf(pending.second);
    expect(approvedResult.status).toBe('completed');
    expect(approvedResult.output).toContain('# Docs');
    expect(approvedResult.output).toContain('Hello world');

    const planAsk = await run({ url: 'http://docs.example.com/guide' }, { mode: 'plan' });
    expect(approvalOf(planAsk.first).suggestedRule).toBe('Network(docs.example.com)');

    const allowed = await run(
      { url: 'http://docs.example.com/guide' },
      { mode: 'manual', ruleTexts: [['allow', 'Network(*.example.com)']] },
    );
    expect(resultOf(allowed.first).status).toBe('completed');

    const denied = await run(
      { url: 'http://docs.example.com/guide' },
      { mode: 'bypassPermissions', ruleTexts: [['deny', 'Network(docs.example.com)']] },
    );
    expect(denied.first).toMatchObject({ kind: 'result', result: { status: 'failed', denial: { source: 'rule' } } });
  });

  it('supports format="markdown" (default), "text", "html", and plain text / JSON responses', async () => {
    const { run } = await setupWithProxy((url, res) => {
      if (url.pathname === '/page') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<h1>Heading</h1><p>Body <a href="/next">Link</a></p>');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });

    const md = resultOf((await run({ url: 'http://93.184.216.34/page' }, { mode: 'bypassPermissions' })).first);
    expect(md.output).toContain('# Heading');
    expect(md.output).toContain('[Link](http://93.184.216.34/next)');

    const txt = resultOf((await run({ url: 'http://93.184.216.34/page', format: 'text' }, { mode: 'bypassPermissions' })).first);
    expect(txt.output).toContain('Heading\n\nBody Link');

    const html = resultOf((await run({ url: 'http://93.184.216.34/page', format: 'html' }, { mode: 'bypassPermissions' })).first);
    expect(html.output).toContain('<h1>Heading</h1>');

    const json = resultOf((await run({ url: 'http://93.184.216.34/data.json' }, { mode: 'bypassPermissions' })).first);
    expect(json.output).toContain('{"ok":true}');
  });

  it('follows up to 5 same-host redirects, fails past 5 hops, and returns notice on cross-host/scheme redirect', async () => {
    const { run } = await setupWithProxy((url, res) => {
      if (url.pathname.startsWith('/hop/')) {
        const n = Number(url.pathname.split('/')[2]);
        if (n > 0) {
          res.writeHead(302, { location: `/hop/${n - 1}` });
          res.end();
          return;
        }
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('arrived');
        return;
      }
      if (url.pathname === '/cross') {
        res.writeHead(301, { location: 'https://other.example.org/final' });
        res.end();
        return;
      }
      if (url.pathname === '/scheme') {
        res.writeHead(302, { location: 'https://93.184.216.34/tls' });
        res.end();
        return;
      }
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('missing');
    });

    const fiveHops = resultOf((await run({ url: 'http://93.184.216.34/hop/5' }, { mode: 'bypassPermissions' })).first);
    expect(fiveHops.status).toBe('completed');
    expect(fiveHops.output).toContain('arrived');

    const sixHops = resultOf((await run({ url: 'http://93.184.216.34/hop/6' }, { mode: 'bypassPermissions' })).first);
    expect(sixHops.status).toBe('failed');
    expect(sixHops.output).toContain('Too many redirects');

    const crossHost = resultOf((await run({ url: 'http://93.184.216.34/cross' }, { mode: 'bypassPermissions' })).first);
    expect(crossHost.status).toBe('completed');
    expect(crossHost.output).toContain('https://other.example.org/final');
    expect(crossHost.output).toContain('Call WebFetch with "https://other.example.org/final"');

    const schemeChange = resultOf((await run({ url: 'http://93.184.216.34/scheme' }, { mode: 'bypassPermissions' })).first);
    expect(schemeChange.status).toBe('completed');
    expect(schemeChange.output).toContain('https://93.184.216.34/tls');

    const notFound = resultOf((await run({ url: 'http://93.184.216.34/missing' }, { mode: 'bypassPermissions' })).first);
    expect(notFound.status).toBe('failed');
    expect(notFound.output).toContain('Status: 404');
    expect(notFound.output).toContain('missing');
  });

  it('rejects binary responses, >5MB responses, and truncates outputs over 50,000 chars', async () => {
    const { run } = await setupWithProxy((url, res) => {
      if (url.pathname === '/img') {
        res.writeHead(200, { 'content-type': 'image/png' });
        res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]));
        return;
      }
      if (url.pathname === '/nul') {
        res.writeHead(200);
        res.end(Buffer.from([0x41, 0x00, 0x42]));
        return;
      }
      if (url.pathname === '/too-big-header') {
        res.writeHead(200, { 'content-type': 'text/plain', 'content-length': String(WEB_FETCH_MAX_RESPONSE_BYTES + 1) });
        res.end('x');
        return;
      }
      if (url.pathname === '/too-big-stream') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        const chunk = Buffer.alloc(1024 * 1024, 0x61);
        for (let i = 0; i < 6; i += 1) res.write(chunk);
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('a'.repeat(WEB_FETCH_MAX_OUTPUT_CHARS + 500));
    });

    const img = resultOf((await run({ url: 'http://93.184.216.34/img' }, { mode: 'bypassPermissions' })).first);
    expect(img.status).toBe('failed');
    expect(img.output).toContain('image/png');

    const nul = resultOf((await run({ url: 'http://93.184.216.34/nul' }, { mode: 'bypassPermissions' })).first);
    expect(nul.status).toBe('failed');
    expect(nul.output).toContain('binary');

    const bigHeader = resultOf((await run({ url: 'http://93.184.216.34/too-big-header' }, { mode: 'bypassPermissions' })).first);
    expect(bigHeader.status).toBe('failed');
    expect(bigHeader.output).toContain('exceeds');

    const bigStream = resultOf((await run({ url: 'http://93.184.216.34/too-big-stream' }, { mode: 'bypassPermissions' })).first);
    expect(bigStream.status).toBe('failed');
    expect(bigStream.output).toContain('exceeds');

    const longText = resultOf((await run({ url: 'http://93.184.216.34/long' }, { mode: 'bypassPermissions' })).first);
    expect(longText.status).toBe('completed');
    expect(longText.output).toContain('500 characters omitted');
  });

  it('refuses SSRF literals, non-http schemes, embedded credentials BEFORE permission approval, and non-public DNS resolutions', async () => {
    const builtins = await makeBuiltins();
    const blockedUrls = [
      'http://127.0.0.1:8080/secret',
      'http://localhost/admin',
      'http://[::1]/',
      'http://169.254.169.254/latest/meta-data',
      'http://10.0.0.1/',
      'http://192.168.1.1/',
      'http://[::ffff:127.0.0.1]/',
      'file:///etc/passwd',
      'ftp://example.com/file',
      'https://user:pass@example.com/',
    ];

    for (const url of blockedUrls) {
      const outcome = await builtins.run(WEB_FETCH_TOOL_NAME, { url }, { mode: 'manual' });
      expect(outcome?.kind, url).toBe('result');
      expect(resultOf(outcome).status, url).toBe('failed');
    }

    const privateDns = await setupWithProxy(
      (_url, res) => {
        res.writeHead(200);
        res.end('should never run');
      },
      async () => [{ address: '169.254.169.254', family: 4 }],
    );
    const dnsBlocked = resultOf((await privateDns.run({ url: 'http://rebind.example.com/' }, { mode: 'bypassPermissions' })).first);
    expect(dnsBlocked.status).toBe('failed');
    expect(dnsBlocked.output).toContain('non-public address');

    const emptyDns = await setupWithProxy(
      (_url, res) => {
        res.writeHead(200);
        res.end('should never run');
      },
      async () => [],
    );
    const dnsEmpty = resultOf((await emptyDns.run({ url: 'http://missing.example.com/' }, { mode: 'bypassPermissions' })).first);
    expect(dnsEmpty.status).toBe('failed');
    expect(dnsEmpty.output).toContain('Could not resolve');
  });

  it('aborts cleanly when signal is aborted during fetch', async () => {
    const controller = new AbortController();
    const { run } = await setupWithProxy((_url, _res) => {
      controller.abort();
    });
    const aborted = resultOf((await run({ url: 'http://93.184.216.34/slow' }, { mode: 'bypassPermissions', signal: controller.signal })).first);
    expect(aborted.status).toBe('failed');
    expect(aborted.output).toContain('cancelled');
  });

  it('works through built-in tool registry', async () => {
    const builtins = await makeBuiltins();
    expect(builtins.toolSet.get(WEB_FETCH_TOOL_NAME)).toBeDefined();
    expect(typeof createToolExecutor).toBe('function');
  });
});
