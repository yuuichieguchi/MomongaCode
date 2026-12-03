import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { OutboundNetwork } from '@momonga/foundation';
import { WEB_SEARCH_TOOL_NAME } from '@momonga/protocol';
import { createWebSearchTool, resolveWebSearchProvider, WEB_SEARCH_MAX_OUTPUT_CHARS } from '@momonga/tools';
import type { HarnessCall } from '../harness.ts';
import { call, makeHarness, toolSetOf } from '../harness.ts';
import { BASE_ENV, approvalOf, makeBuiltins, resultOf } from './fixtures.ts';
import { policyFor, sessionTmpDirOf } from '../helpers.ts';

type RequestLog = {
  method: string;
  url: URL;
  headers: http.IncomingHttpHeaders;
  body: string;
};

type ProxyHandler = (req: RequestLog, res: http.ServerResponse) => void;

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

const readBody = (req: http.IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });

const startServer = async (handler: ProxyHandler): Promise<{ url: string; outbound: OutboundNetwork; requests: RequestLog[] }> => {
  const requests: RequestLog[] = [];
  const server = http.createServer(async (req, res) => {
    const body = await readBody(req);
    const target = req.url ?? '/';
    const parsed = target.startsWith('http://') || target.startsWith('https://')
      ? new URL(target)
      : new URL(target, `http://${req.headers.host ?? '127.0.0.1'}`);
    const log: RequestLog = { method: req.method ?? 'GET', url: parsed, headers: req.headers, body };
    requests.push(log);
    handler(log, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  servers.push(server);
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    outbound: {
      config: { caFiles: [], httpProxy: { value: `http://127.0.0.1:${port}`, source: 'HTTP_PROXY' } },
      trust: { sources: [], failures: [] },
    },
  };
};

const setupSearch = async (
  tool: ReturnType<typeof createWebSearchTool>,
  outbound: OutboundNetwork = { config: { caFiles: [] }, trust: { sources: [], failures: [] } },
) => {
  const harness = makeHarness({ executor: { outboundNetwork: async () => outbound } });
  const toolSet = await toolSetOf(tool);
  const tmpDir = sessionTmpDirOf(harness.layout);
  let seq = 0;
  const run = async (args: unknown, options: { mode?: 'manual' | 'plan' | 'bypassPermissions'; approve?: boolean } = {}) => {
    seq += 1;
    const callId = `ws-${seq}`;
    const sandboxPolicy = await policyFor({ layout: harness.layout, tmpDir, rules: [] });
    const makeBatch = (calls: HarnessCall[]) =>
      harness.input(toolSet, calls, {
        env: BASE_ENV,
        tmpDir,
        sandboxPolicy,
        mode: options.mode ?? 'manual',
        rules: [],
      });
    const [first] = await harness.executor.runBatch(await makeBatch([call(callId, WEB_SEARCH_TOOL_NAME, args)]));
    if (first?.kind === 'needs_approval' && options.approve === true) {
      const [after] = await harness.executor.runBatch(
        await makeBatch([call(callId, WEB_SEARCH_TOOL_NAME, args, { kind: 'allow_once', subjectDigest: first.subjectDigest })]),
      );
      return { first, after };
    }
    return { first, after: first };
  };
  return { run, toolSet };
};

describe('resolveWebSearchProvider', () => {
  it('resolves auto order: brave -> tavily -> searxng -> duckduckgo', () => {
    expect(resolveWebSearchProvider({ provider: 'auto', braveApiKey: 'b', tavilyApiKey: 't', searxngUrl: 'http://127.0.0.1:8888' })).toBe('brave');
    expect(resolveWebSearchProvider({ provider: 'auto', tavilyApiKey: 't', searxngUrl: 'http://127.0.0.1:8888' })).toBe('tavily');
    expect(resolveWebSearchProvider({ provider: 'auto', searxngUrl: 'http://127.0.0.1:8888' })).toBe('searxng');
    expect(resolveWebSearchProvider({ provider: 'auto', searxngUrlEnv: 'http://127.0.0.1:8889' })).toBe('searxng');
    expect(resolveWebSearchProvider({ provider: 'auto' })).toBe('duckduckgo');
    expect(resolveWebSearchProvider({ provider: 'duckduckgo', braveApiKey: 'b' })).toBe('duckduckgo');
  });
});

describe('WebSearch tool', () => {
  it('queries Brave Search with X-Subscription-Token header and filters subdomains', async () => {
    const srv = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          web: {
            results: [
              { title: 'Docs Root', url: 'https://example.com/root', description: 'Root snippet &amp; more' },
              { title: 'API Subdomain', url: 'https://api.example.com/v1', description: 'Subdomain snippet' },
              { title: 'Other Site', url: 'https://other.org/page', description: 'Should be filtered' },
            ],
          },
        }),
      );
    });
    const tool = createWebSearchTool({
      provider: 'auto',
      braveApiKey: 'brave-secret-123',
      endpoints: { braveUrl: 'http://search.example.test/res/v1/web/search' },
      resolver: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    const { run } = await setupSearch(tool, srv.outbound);
    const { first, after } = await run({ query: 'momonga search', allowed_domains: ['Example.COM'], max_results: 5 }, { approve: true });

    const approval = approvalOf(first);
    expect(approval.suggestedRule).toBe('WebSearch');
    expect(approval.shown.claim).toContain('brave');
    expect(approval.shown.effect).toContain('momonga search');
    expect(approval.shown.effect).toContain('allowed_domains: example.com');

    expect(srv.requests).toHaveLength(1);
    expect(srv.requests[0]!.headers['x-subscription-token']).toBe('brave-secret-123');
    expect(srv.requests[0]!.url.searchParams.get('q')).toBe('momonga search');

    const res = resultOf(after);
    expect(res.status).toBe('completed');
    expect(res.output).toContain('Provider: brave');
    expect(res.output).toContain('Results: 2');
    expect(res.output).toContain('Docs Root');
    expect(res.output).toContain('API Subdomain');
    expect(res.output).toContain('Root snippet & more');
    expect(res.output).not.toContain('Other Site');
  });

  it('queries Tavily POST JSON and applies blocked_domains', async () => {
    const srv = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          results: [
            { title: 'Blocked Blog', url: 'https://blog.blocked.org/post', content: 'Spam' },
            { title: 'Good Reference', url: 'https://vitest.dev/guide/', content: 'Testing guide' },
          ],
        }),
      );
    });
    const tool = createWebSearchTool({
      provider: 'tavily',
      tavilyApiKey: 'tvly-secret-456',
      endpoints: { tavilyUrl: 'http://tavily.example.test/search' },
      resolver: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    const { run } = await setupSearch(tool, srv.outbound);
    const { after } = await run({ query: 'vitest guide', blocked_domains: ['blocked.org'] }, { mode: 'bypassPermissions' });

    expect(srv.requests[0]!.method).toBe('POST');
    expect(srv.requests[0]!.headers['authorization']).toBe('Bearer tvly-secret-456');
    expect(JSON.parse(srv.requests[0]!.body)).toMatchObject({ query: 'vitest guide', exclude_domains: ['blocked.org'] });

    const res = resultOf(after);
    expect(res.status).toBe('completed');
    expect(res.output).toContain('Provider: tavily');
    expect(res.output).toContain('Good Reference');
    expect(res.output).not.toContain('Blocked Blog');
  });

  it('allows local loopback SearXNG URLs directly without publicOnlyLookup', async () => {
    const srv = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ results: [{ title: 'Local Result', url: 'https://docs.python.org/3/', content: 'Python docs' }] }));
    });
    const tool = createWebSearchTool({
      provider: 'searxng',
      searxngUrl: `${srv.url}/subpath`,
    });
    const { run } = await setupSearch(tool);
    const { after } = await run({ query: 'python docs' }, { mode: 'bypassPermissions' });

    expect(srv.requests[0]!.url.pathname).toBe('/subpath/search');
    expect(srv.requests[0]!.url.searchParams.get('format')).toBe('json');
    const res = resultOf(after);
    expect(res.status).toBe('completed');
    expect(res.output).toContain('Provider: searxng');
    expect(res.output).toContain('Local Result');
  });

  it('parses DuckDuckGo HTML, unwraps /l/?uddg= redirects, and skips ads', async () => {
    const srv = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`
        <html><body>
          <div class="result result--ad">
            <a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Sponsored Ad</a>
            <a class="result__snippet">Buy stuff</a>
          </div>
          <div class="result">
            <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fnodejs.org%2Fapi%2Fnet.html&amp;rut=abc">Node.js &amp; <b>Net</b></a>
            <a class="result__snippet" href="#">Core <b>networking</b> module.</a>
          </div>
        </body></html>
      `);
    });
    const tool = createWebSearchTool({
      provider: 'duckduckgo',
      endpoints: { duckduckgoUrl: 'http://html.duckduckgo.test/html/' },
      resolver: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    const { run } = await setupSearch(tool, srv.outbound);
    const { after } = await run({ query: 'nodejs net' }, { mode: 'bypassPermissions' });
    const res = resultOf(after);
    expect(res.status).toBe('completed');
    expect(res.output).toContain('Provider: duckduckgo');
    expect(res.output).toContain('Node.js & Net');
    expect(res.output).toContain('https://nodejs.org/api/net.html');
    expect(res.output).toContain('Core networking module.');
    expect(res.output).not.toContain('Sponsored Ad');
  });

  it('returns clean completed output when zero results match', async () => {
    const srv = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ results: [] }));
    });
    const tool = createWebSearchTool({ provider: 'searxng', searxngUrl: srv.url });
    const { run } = await setupSearch(tool);
    const { after } = await run({ query: 'nonexistent xyzzy' }, { mode: 'bypassPermissions' });
    const res = resultOf(after);
    expect(res.status).toBe('completed');
    expect(res.output).toContain('No results found.');
  });

  it('refuses CAPTCHA / HTTP 403 / HTTP 429 cleanly with configuration guidance and redacts API keys', async () => {
    const captchaSrv = await startServer((_req, res) => {
      res.writeHead(202, { 'Content-Type': 'text/html' });
      res.end('<html><body>Please verify you are human (anomaly.js challenge-form)</body></html>');
    });
    const ddg = createWebSearchTool({
      provider: 'duckduckgo',
      endpoints: { duckduckgoUrl: 'http://html.duckduckgo.test/html/' },
      resolver: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    const { after: ddgRes } = await (await setupSearch(ddg, captchaSrv.outbound)).run({ query: 'test' }, { mode: 'bypassPermissions' });
    expect(resultOf(ddgRes)).toMatchObject({
      status: 'failed',
      output: expect.stringMatching(/CAPTCHA.*BRAVE_SEARCH_API_KEY.*TAVILY_API_KEY.*SEARXNG_URL/s),
    });

    const rateSrv = await startServer((_req, res) => {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end('{"error":"too many requests"}');
    });
    const brave = createWebSearchTool({
      provider: 'brave',
      braveApiKey: 'secret-key-xyz',
      endpoints: { braveUrl: 'http://brave.test/search' },
      resolver: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    const { after: braveRes } = await (await setupSearch(brave, rateSrv.outbound)).run({ query: 'test' }, { mode: 'bypassPermissions' });
    expect(resultOf(braveRes)).toMatchObject({ status: 'failed' });
    expect(resultOf(braveRes).output).toContain('429');
    expect(resultOf(braveRes).output).not.toContain('secret-key-xyz');

    const failingResolver = createWebSearchTool({
      provider: 'brave',
      braveApiKey: 'brave-key-secret-value',
      endpoints: { braveUrl: 'http://brave.example.test/search' },
      resolver: async () => {
        throw new Error('upstream auth failed with brave-key-secret-value');
      },
    });
    const { after: redacted } = await (await setupSearch(failingResolver)).run({ query: 'test' }, { mode: 'bypassPermissions' });
    expect(resultOf(redacted).status).toBe('failed');
    expect(resultOf(redacted).output).toContain('[REDACTED]');
    expect(resultOf(redacted).output).not.toContain('brave-key-secret-value');
  });

  it('rejects invalid domain filters and mutually exclusive allowed/blocked_domains before approval', async () => {
    const tool = createWebSearchTool({ provider: 'duckduckgo' });
    const { run } = await setupSearch(tool);

    const mutual = await run({ query: 'x', allowed_domains: ['a.com'], blocked_domains: ['b.com'] });
    expect(resultOf(mutual.first)).toMatchObject({ status: 'failed' });

    for (const bad of ['127.0.0.1', 'example.com:8080', 'https://example.com', '*.example.com', 'example.com/path']) {
      const res = await run({ query: 'x', allowed_domains: [bad] });
      expect(resultOf(res.first).status).toBe('failed');
    }
  });

  it('truncates oversized formatted output at WEB_SEARCH_MAX_OUTPUT_CHARS', async () => {
    const longSnippet = 'word '.repeat(8_000);
    const srv = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          results: Array.from({ length: 5 }, (_, i) => ({
            title: `Entry ${i}`,
            url: `https://example.com/${i}`,
            content: longSnippet,
          })),
        }),
      );
    });
    const tool = createWebSearchTool({ provider: 'searxng', searxngUrl: srv.url });
    const { run } = await setupSearch(tool);
    const { after } = await run({ query: 'long' }, { mode: 'bypassPermissions' });
    const res = resultOf(after);
    expect(res.status).toBe('completed');
    expect(res.output).toContain('[Truncated:');
    expect(res.output.length).toBeLessThan(WEB_SEARCH_MAX_OUTPUT_CHARS + 200);
  });

  it('is registered in createBuiltinTools', async () => {
    const builtins = await makeBuiltins();
    expect(builtins.toolSet.get(WEB_SEARCH_TOOL_NAME)).toBeDefined();
  });
});
