import { isIP } from 'node:net';
import type { RequestInit as UndiciRequestInit } from 'undici';
import { createOutboundDispatcher, findOutboundError, isRecord, outboundFetch, parseOutsideJson, safeSlice } from '@momonga/foundation';
import { WEB_SEARCH_TOOL_NAME } from '@momonga/protocol';
import { defineTool, ToolExecutionError, ToolInputError } from '../types.ts';
import type { ApprovalContent, ToolContext, ToolResult } from '../types.ts';
import { decodeHtmlEntities } from './html-to-markdown.ts';
import { defaultResolver, findBlockedError, publicOnlyLookup } from './web-fetch.ts';
import type { WebFetchResolver } from './web-fetch.ts';

export const WEB_SEARCH_TIMEOUT_MS = 30_000;
export const WEB_SEARCH_MAX_RESPONSE_BYTES = 1_048_576;
export const WEB_SEARCH_MAX_OUTPUT_CHARS = 32_768;

const WEB_SEARCH_DEFAULT_MAX_RESULTS = 8;
const WEB_SEARCH_MIN_MAX_RESULTS = 1;
const WEB_SEARCH_MAX_MAX_RESULTS = 20;
const WEB_SEARCH_MAX_QUERY_CHARS = 500;

const DEFAULT_ENDPOINTS: WebSearchEndpoints = {
  braveUrl: 'https://api.search.brave.com/res/v1/web/search',
  tavilyUrl: 'https://api.tavily.com/search',
  duckduckgoUrl: 'https://html.duckduckgo.com/html/',
};

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

const CAPTCHA_PATTERN = /anomaly\.js|challenge-form|cf-chl-|captcha|g-recaptcha|h-captcha|turnstile|bot\s+check|verify\s+you\s+are\s+human|unusual\s+traffic|blocked\s+by\s+network/i;

const CONFIG_GUIDANCE =
  'Configure Brave Search (BRAVE_SEARCH_API_KEY), Tavily Search (TAVILY_API_KEY), or SearXNG (webSearch.searxngUrl or SEARXNG_URL) in user settings.';

export type WebSearchProviderName = 'auto' | 'brave' | 'tavily' | 'searxng' | 'duckduckgo';
export type ConcreteWebSearchProvider = Exclude<WebSearchProviderName, 'auto'>;

export type WebSearchInput = {
  query: string;
  max_results?: number;
  allowed_domains?: string[];
  blocked_domains?: string[];
};

export type WebSearchOfferConfig = {
  provider?: WebSearchProviderName;
  searxngUrl?: string;
  braveApiKey?: string;
  tavilyApiKey?: string;
  searxngUrlEnv?: string;
};

export type WebSearchEndpoints = {
  braveUrl: string;
  tavilyUrl: string;
  duckduckgoUrl: string;
};

export type WebSearchCreateOptions = WebSearchOfferConfig & {
  endpoints?: Partial<WebSearchEndpoints>;
  resolver?: WebFetchResolver;
};

export type WebSearchResultItem = {
  title: string;
  url: string;
  snippet: string;
};

type ParsedWebSearchInput = {
  query: string;
  maxResults: number;
  allowedDomains?: readonly string[];
  blockedDomains?: readonly string[];
};

const trimNonEmpty = (value: string | undefined): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
};

const unbracketed = (value: string): string =>
  value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value;

const validateDomainEntry = (raw: unknown, fieldName: string, index: number): string => {
  if (typeof raw !== 'string') {
    throw new ToolInputError(`${fieldName}[${index}] must be a non-empty hostname string.`);
  }
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === '' || /\s/.test(trimmed)) {
    throw new ToolInputError(`${fieldName}[${index}] must be a valid hostname without whitespace.`);
  }
  if (trimmed.includes('://') || /[/?#@:*[\]]/.test(trimmed)) {
    throw new ToolInputError(`${fieldName}[${index}] must be a hostname only (no schemes, ports, paths, or wildcards): ${raw}`);
  }
  if (trimmed.startsWith('.') || trimmed.endsWith('.') || trimmed.includes('..')) {
    throw new ToolInputError(`${fieldName}[${index}] has invalid dot placement: ${raw}`);
  }
  if (isIP(unbracketed(trimmed)) !== 0 || /^\d+$/.test(trimmed)) {
    throw new ToolInputError(`${fieldName}[${index}] must be a hostname, not an IP address: ${raw}`);
  }
  let parsed: URL;
  try {
    parsed = new URL(`https://${trimmed}`);
  } catch {
    throw new ToolInputError(`${fieldName}[${index}] is not a valid hostname: ${raw}`);
  }
  const normalized = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (normalized === '' || isIP(normalized) !== 0) {
    throw new ToolInputError(`${fieldName}[${index}] is not a valid hostname: ${raw}`);
  }
  return normalized;
};

const validateDomainList = (value: readonly string[] | undefined, fieldName: string): readonly string[] | undefined => {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    throw new ToolInputError(`${fieldName} must be a non-empty array of hostnames.`);
  }
  return [...new Set(value.map((entry, index) => validateDomainEntry(entry, fieldName, index)))];
};

export const parseWebSearchInput = (input: WebSearchInput): ParsedWebSearchInput => {
  if (typeof input.query !== 'string') {
    throw new ToolInputError('WebSearch requires a non-empty query string.');
  }
  const query = input.query.trim();
  if (query.length === 0 || query.length > WEB_SEARCH_MAX_QUERY_CHARS) {
    throw new ToolInputError(`WebSearch query must be 1 to ${WEB_SEARCH_MAX_QUERY_CHARS} non-whitespace characters.`);
  }
  const maxResults = input.max_results ?? WEB_SEARCH_DEFAULT_MAX_RESULTS;
  if (!Number.isInteger(maxResults) || maxResults < WEB_SEARCH_MIN_MAX_RESULTS || maxResults > WEB_SEARCH_MAX_MAX_RESULTS) {
    throw new ToolInputError(`max_results must be an integer between ${WEB_SEARCH_MIN_MAX_RESULTS} and ${WEB_SEARCH_MAX_MAX_RESULTS}.`);
  }
  if (input.allowed_domains !== undefined && input.blocked_domains !== undefined) {
    throw new ToolInputError('allowed_domains and blocked_domains are mutually exclusive.');
  }
  const allowedDomains = validateDomainList(input.allowed_domains, 'allowed_domains');
  const blockedDomains = validateDomainList(input.blocked_domains, 'blocked_domains');
  return {
    query,
    maxResults,
    ...(allowedDomains === undefined ? {} : { allowedDomains }),
    ...(blockedDomains === undefined ? {} : { blockedDomains }),
  };
};

export const resolveWebSearchProvider = (config: WebSearchOfferConfig): ConcreteWebSearchProvider => {
  const configured = config.provider ?? 'auto';
  if (configured !== 'auto') return configured;
  if (trimNonEmpty(config.braveApiKey) !== undefined) return 'brave';
  if (trimNonEmpty(config.tavilyApiKey) !== undefined) return 'tavily';
  if ((trimNonEmpty(config.searxngUrl) ?? trimNonEmpty(config.searxngUrlEnv)) !== undefined) return 'searxng';
  return 'duckduckgo';
};

const domainMatches = (host: string, domain: string): boolean => host === domain || host.endsWith(`.${domain}`);

const urlHostnameOf = (rawUrl: string): string | undefined => {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return unbracketed(parsed.hostname.toLowerCase().replace(/\.+$/, ''));
  } catch {
    return undefined;
  }
};

const filterByDomains = (
  items: readonly WebSearchResultItem[],
  allowedDomains?: readonly string[],
  blockedDomains?: readonly string[],
): WebSearchResultItem[] =>
  items.filter((item) => {
    const host = urlHostnameOf(item.url);
    if (host === undefined) return false;
    if (allowedDomains !== undefined) return allowedDomains.some((domain) => domainMatches(host, domain));
    if (blockedDomains !== undefined) return !blockedDomains.some((domain) => domainMatches(host, domain));
    return true;
  });

const readCappedBytes = async (response: Response): Promise<Buffer> => {
  const declared = response.headers.get('content-length');
  if (declared !== null) {
    const parsedLength = Number(declared);
    if (Number.isFinite(parsedLength) && parsedLength > WEB_SEARCH_MAX_RESPONSE_BYTES) {
      await response.body?.cancel();
      throw new ToolExecutionError(`Search response exceeds ${WEB_SEARCH_MAX_RESPONSE_BYTES} bytes (Content-Length: ${parsedLength}).`);
    }
  }
  if (response.body === null) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (let step = await reader.read(); !step.done; step = await reader.read()) {
      total += step.value.byteLength;
      if (total > WEB_SEARCH_MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new ToolExecutionError(`Search response exceeds ${WEB_SEARCH_MAX_RESPONSE_BYTES} bytes.`);
      }
      chunks.push(step.value);
    }
    return Buffer.concat(chunks, total);
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
};

const stripTagsAndDecode = (html: string): string =>
  decodeHtmlEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();

const unwrapDuckDuckGoUrl = (rawHref: string): string | undefined => {
  const decodedHref = decodeHtmlEntities(rawHref).trim();
  if (decodedHref === '') return undefined;
  const candidate = decodedHref.startsWith('//') ? `https:${decodedHref}` : decodedHref;
  let parsed: URL;
  try {
    parsed = new URL(candidate, 'https://html.duckduckgo.com');
  } catch {
    return undefined;
  }
  const host = parsed.hostname.toLowerCase();
  if ((host === 'duckduckgo.com' || host.endsWith('.duckduckgo.com')) && parsed.pathname.startsWith('/l/')) {
    const uddg = parsed.searchParams.get('uddg');
    if (uddg === null) return undefined;
    try {
      const inner = new URL(uddg);
      return inner.protocol === 'http:' || inner.protocol === 'https:' ? inner.href : undefined;
    } catch {
      return undefined;
    }
  }
  if ((host === 'duckduckgo.com' || host.endsWith('.duckduckgo.com')) && parsed.pathname === '/y.js') {
    return undefined;
  }
  return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : undefined;
};

const hrefFromAnchorTag = (attrs: string): string | undefined => {
  const match = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
  return match?.[1] ?? match?.[2] ?? match?.[3];
};

export const parseDuckDuckGoHtml = (html: string): WebSearchResultItem[] => {
  const anchorRegex = /<a\b([^>]*\bresult__a\b[^>]*)>([\s\S]*?)<\/a>/gi;
  const snippetRegex = /<(?:a|div|span)\b[^>]*\bresult__snippet\b[^>]*>([\s\S]*?)<\/(?:a|div|span)>/gi;
  const anchors: Array<{ index: number; end: number; attrs: string; titleHtml: string }> = [];
  for (let match = anchorRegex.exec(html); match !== null; match = anchorRegex.exec(html)) {
    anchors.push({ index: match.index, end: match.index + match[0].length, attrs: match[1] ?? '', titleHtml: match[2] ?? '' });
  }
  const snippets: Array<{ index: number; text: string }> = [];
  for (let match = snippetRegex.exec(html); match !== null; match = snippetRegex.exec(html)) {
    snippets.push({ index: match.index, text: stripTagsAndDecode(match[1] ?? '') });
  }

  const items: WebSearchResultItem[] = [];
  for (let i = 0; i < anchors.length; i += 1) {
    const anchor = anchors[i]!;
    const lastDivStart = html.lastIndexOf('<div', anchor.index);
    const enclosingDivTag = lastDivStart === -1 ? '' : html.slice(lastDivStart, html.indexOf('>', lastDivStart) + 1);
    if (/\bresult--ad\b/i.test(enclosingDivTag)) continue;
    const rawHref = hrefFromAnchorTag(anchor.attrs);
    if (rawHref === undefined) continue;
    const url = unwrapDuckDuckGoUrl(rawHref);
    if (url === undefined) continue;
    const title = stripTagsAndDecode(anchor.titleHtml);
    if (title === '') continue;
    const nextAnchorIndex = anchors[i + 1]?.index ?? html.length;
    const matchedSnippet = snippets.find((entry) => entry.index >= anchor.end && entry.index < nextAnchorIndex);
    items.push({ title, url, snippet: matchedSnippet?.text ?? '' });
  }
  return items;
};

const parseBraveResults = (payload: unknown): WebSearchResultItem[] => {
  if (!isRecord(payload) || !isRecord(payload['web']) || !Array.isArray(payload['web']['results'])) return [];
  const items: WebSearchResultItem[] = [];
  for (const entry of payload['web']['results']) {
    if (!isRecord(entry)) continue;
    const url = typeof entry['url'] === 'string' ? entry['url'].trim() : '';
    const title = typeof entry['title'] === 'string' ? decodeHtmlEntities(entry['title']).trim() : '';
    if (url === '' || title === '') continue;
    const extra = Array.isArray(entry['extra_snippets']) && typeof entry['extra_snippets'][0] === 'string' ? entry['extra_snippets'][0] : '';
    const rawSnippet = typeof entry['description'] === 'string' ? entry['description'] : extra;
    items.push({ title, url, snippet: decodeHtmlEntities(rawSnippet).trim() });
  }
  return items;
};

const parseJsonSearchResults = (payload: unknown): WebSearchResultItem[] => {
  if (!isRecord(payload) || !Array.isArray(payload['results'])) return [];
  const items: WebSearchResultItem[] = [];
  for (const entry of payload['results']) {
    if (!isRecord(entry)) continue;
    const url = typeof entry['url'] === 'string' ? entry['url'].trim() : '';
    const title = typeof entry['title'] === 'string' ? decodeHtmlEntities(entry['title']).trim() : '';
    if (url === '' || title === '') continue;
    const rawSnippet = typeof entry['content'] === 'string' ? entry['content'] : typeof entry['snippet'] === 'string' ? entry['snippet'] : '';
    items.push({ title, url, snippet: decodeHtmlEntities(rawSnippet).trim() });
  }
  return items;
};

const truncateOutput = (text: string): string => {
  if (text.length <= WEB_SEARCH_MAX_OUTPUT_CHARS) return text;
  const kept = safeSlice(text, 0, WEB_SEARCH_MAX_OUTPUT_CHARS);
  const omitted = text.length - kept.length;
  const percent = Math.max(1, Math.floor((kept.length / text.length) * 100));
  return `${kept}\n\n[Truncated: showed ${kept.length} of ${text.length} characters (${omitted} characters omitted, ${percent}% shown).]`;
};

const redactSecrets = (text: string, secrets: readonly (string | undefined)[]): string => {
  let out = text;
  for (const secret of secrets) {
    const clean = trimNonEmpty(secret);
    if (clean !== undefined) out = out.split(clean).join('[REDACTED]');
  }
  return out;
};

const failureFromStatus = (provider: ConcreteWebSearchProvider, status: number, bodyText: string): ToolResult | undefined => {
  if (status === 429) {
    return { status: 'failed', output: `WebSearch (${provider}) was throttled (HTTP 429). ${CONFIG_GUIDANCE}` };
  }
  if (status === 401 || status === 403) {
    return {
      status: 'failed',
      output: `WebSearch (${provider}) was refused with HTTP ${status}. Check your API key or provider access. ${CONFIG_GUIDANCE}`,
    };
  }
  if (provider === 'duckduckgo' && (status === 202 || status === 503 || CAPTCHA_PATTERN.test(bodyText))) {
    return {
      status: 'failed',
      output: `WebSearch (duckduckgo) encountered a CAPTCHA or anti-bot challenge (HTTP ${status}) and stopped without bypassing it. ${CONFIG_GUIDANCE}`,
    };
  }
  if (status < 200 || status >= 300) {
    return { status: 'failed', output: `WebSearch (${provider}) failed with HTTP ${status}.` };
  }
  return undefined;
};

const errorDetail = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error);
  if (error.message === 'fetch failed' && error.cause !== undefined) {
    return `${error.message}: ${error.cause instanceof Error ? error.cause.message : String(error.cause)}`;
  }
  return error.message;
};

const searchErrorOutput = (provider: ConcreteWebSearchProvider, error: unknown, ctx: ToolContext): string => {
  if (ctx.expired.aborted) return `WebSearch (${provider}) timed out after ${WEB_SEARCH_TIMEOUT_MS / 1000} seconds.`;
  if (ctx.signal.aborted) return `WebSearch (${provider}) was cancelled.`;
  const blocked = findBlockedError(error);
  if (blocked !== undefined) return blocked.message;
  const outbound = findOutboundError(error);
  if (outbound !== undefined) return outbound.message;
  return `WebSearch (${provider}) failed: ${errorDetail(error)}`;
};

const formatResults = (provider: ConcreteWebSearchProvider, query: string, results: readonly WebSearchResultItem[]): string => {
  if (results.length === 0) {
    return `Provider: ${provider}\nQuery: ${query}\n\nNo results found.`;
  }
  const lines: string[] = [`Provider: ${provider}`, `Query: ${query}`, `Results: ${results.length}`, ''];
  results.forEach((item, index) => {
    lines.push(`${index + 1}. ${item.title}`);
    lines.push(`   URL: ${item.url}`);
    if (item.snippet !== '') lines.push(`   ${item.snippet}`);
  });
  return truncateOutput(lines.join('\n'));
};

const buildSearxngRequestUrl = (baseUrl: string, query: string): URL => {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new ToolExecutionError(`Invalid SearXNG URL: ${baseUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ToolExecutionError(`SearXNG URL must use http or https: ${baseUrl}`);
  }
  parsed.pathname = `${parsed.pathname.replace(/\/+$/, '')}/search`;
  parsed.searchParams.set('q', query);
  parsed.searchParams.set('format', 'json');
  return parsed;
};

export const createWebSearchTool = (options: WebSearchCreateOptions = {}) => {
  const resolver = options.resolver ?? defaultResolver;
  const endpoints: WebSearchEndpoints = {
    braveUrl: options.endpoints?.braveUrl ?? DEFAULT_ENDPOINTS.braveUrl,
    tavilyUrl: options.endpoints?.tavilyUrl ?? DEFAULT_ENDPOINTS.tavilyUrl,
    duckduckgoUrl: options.endpoints?.duckduckgoUrl ?? DEFAULT_ENDPOINTS.duckduckgoUrl,
  };
  const resolvedProvider = resolveWebSearchProvider(options);
  const braveApiKey = trimNonEmpty(options.braveApiKey);
  const tavilyApiKey = trimNonEmpty(options.tavilyApiKey);
  const effectiveSearxngUrl = trimNonEmpty(options.searxngUrl) ?? trimNonEmpty(options.searxngUrlEnv);
  const secrets = [braveApiKey, tavilyApiKey];

  return defineTool<WebSearchInput>({
    name: WEB_SEARCH_TOOL_NAME,
    description:
      'Searches the web using the configured search provider (Brave Search, Tavily, SearXNG, or DuckDuckGo fallback under auto) and returns ranked titles, URLs, and snippets. Supports domain allow/block host filters (including subdomains) and an optional result count up to 20.',
    conciseDescription:
      'Searches the web via the configured provider (or DuckDuckGo fallback) and returns ranked titles, URLs, and snippets.',
    conciseParameterDescriptions: {
      query: 'Search query string (1-500 chars).',
      max_results: 'Max results to return (1-20, default 8).',
      allowed_domains: 'Allowed hostnames and subdomains.',
      blocked_domains: 'Excluded hostnames and subdomains.',
    },
    kind: 'search',
    output: 'external',
    sideEffect: 'read_only',
    subjectKind: 'web_search',
    tier: 'common',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          minLength: 1,
          maxLength: WEB_SEARCH_MAX_QUERY_CHARS,
          description: 'The search query string to submit (1 to 500 characters).',
        },
        max_results: {
          type: 'integer',
          minimum: WEB_SEARCH_MIN_MAX_RESULTS,
          maximum: WEB_SEARCH_MAX_MAX_RESULTS,
          description: 'Maximum search results to return (1 to 20, default 8).',
        },
        allowed_domains: {
          type: 'array',
          minItems: 1,
          items: { type: 'string', minLength: 1 },
          description: 'Only include results from these hostnames or their subdomains. Mutually exclusive with blocked_domains.',
        },
        blocked_domains: {
          type: 'array',
          minItems: 1,
          items: { type: 'string', minLength: 1 },
          description: 'Exclude results from these hostnames and their subdomains. Mutually exclusive with allowed_domains.',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
    timeoutMs: WEB_SEARCH_TIMEOUT_MS,
    title: (input) => (typeof input.query === 'string' && input.query.trim() !== '' ? `Search "${input.query.trim()}"` : 'WebSearch'),
    subject: (input) => {
      const parsed = parseWebSearchInput(input);
      return { kind: 'web_search', tool: WEB_SEARCH_TOOL_NAME, query: parsed.query, provider: resolvedProvider };
    },
    approval: async (input): Promise<ApprovalContent> => {
      const parsed = parseWebSearchInput(input);
      const filters: string[] = [];
      if (parsed.allowedDomains !== undefined) filters.push(`allowed_domains: ${parsed.allowedDomains.join(', ')}`);
      if (parsed.blockedDomains !== undefined) filters.push(`blocked_domains: ${parsed.blockedDomains.join(', ')}`);
      const filterSuffix = filters.length === 0 ? '' : `, ${filters.join('; ')}`;
      return {
        claim: `Search the web via ${resolvedProvider}`,
        effect: `${parsed.query} (provider: ${resolvedProvider}, max_results: ${parsed.maxResults}${filterSuffix})`,
      };
    },
    execute: async (input, ctx): Promise<ToolResult> => {
      let parsed: ParsedWebSearchInput;
      try {
        parsed = parseWebSearchInput(input);
      } catch (error) {
        return { status: 'failed', output: error instanceof Error ? error.message : String(error) };
      }

      const fetchCount =
        parsed.allowedDomains !== undefined || parsed.blockedDomains !== undefined
          ? Math.min(WEB_SEARCH_MAX_MAX_RESULTS, Math.max(parsed.maxResults * 2, parsed.maxResults + 5))
          : parsed.maxResults;

      let requestUrl: URL;
      const init: Omit<UndiciRequestInit, 'dispatcher'> = {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.any([ctx.signal, ctx.expired]),
      };

      try {
        switch (resolvedProvider) {
          case 'brave': {
            if (braveApiKey === undefined) {
              return { status: 'failed', output: `BRAVE_SEARCH_API_KEY is not set for WebSearch provider "brave". ${CONFIG_GUIDANCE}` };
            }
            requestUrl = new URL(endpoints.braveUrl);
            requestUrl.searchParams.set('q', parsed.query);
            requestUrl.searchParams.set('count', String(fetchCount));
            init.headers = {
              Accept: 'application/json',
              'X-Subscription-Token': braveApiKey,
              'User-Agent': 'MomongaCode/1.0',
            };
            break;
          }
          case 'tavily': {
            if (tavilyApiKey === undefined) {
              return { status: 'failed', output: `TAVILY_API_KEY is not set for WebSearch provider "tavily". ${CONFIG_GUIDANCE}` };
            }
            requestUrl = new URL(endpoints.tavilyUrl);
            init.method = 'POST';
            init.headers = {
              Accept: 'application/json',
              'Content-Type': 'application/json',
              Authorization: `Bearer ${tavilyApiKey}`,
              'User-Agent': 'MomongaCode/1.0',
            };
            init.body = JSON.stringify({
              query: parsed.query,
              max_results: fetchCount,
              search_depth: 'basic',
              ...(parsed.allowedDomains === undefined ? {} : { include_domains: parsed.allowedDomains }),
              ...(parsed.blockedDomains === undefined ? {} : { exclude_domains: parsed.blockedDomains }),
            });
            break;
          }
          case 'searxng': {
            if (effectiveSearxngUrl === undefined) {
              return { status: 'failed', output: `webSearch.searxngUrl or SEARXNG_URL is not set for WebSearch provider "searxng". ${CONFIG_GUIDANCE}` };
            }
            requestUrl = buildSearxngRequestUrl(effectiveSearxngUrl, parsed.query);
            init.headers = {
              Accept: 'application/json',
              'User-Agent': 'MomongaCode/1.0',
            };
            break;
          }
          case 'duckduckgo': {
            requestUrl = new URL(endpoints.duckduckgoUrl);
            requestUrl.searchParams.set('q', parsed.query);
            init.headers = {
              Accept: 'text/html,application/xhtml+xml',
              'User-Agent': 'Mozilla/5.0 (compatible; MomongaCode/1.0)',
            };
            break;
          }
        }
      } catch (error) {
        return { status: 'failed', output: redactSecrets(error instanceof Error ? error.message : String(error), secrets) };
      }

      const dispatcher = createOutboundDispatcher(ctx.outboundNetwork, {
        connectReplyTimeoutMs: WEB_SEARCH_TIMEOUT_MS,
        headersTimeout: WEB_SEARCH_TIMEOUT_MS,
        bodyTimeout: WEB_SEARCH_TIMEOUT_MS,
        ...(resolvedProvider === 'searxng' ? {} : { lookup: publicOnlyLookup(resolver) }),
      });
      const sendRequest = outboundFetch(dispatcher);

      try {
        const response = await sendRequest(requestUrl, init);
        if (REDIRECT_STATUSES.has(response.status)) {
          const location = response.headers.get('location') ?? '(missing Location)';
          await response.body?.cancel().catch(() => undefined);
          return { status: 'failed', output: `WebSearch (${resolvedProvider}) received an unexpected HTTP ${response.status} redirect to ${location}.` };
        }

        const rawBytes = await readCappedBytes(response as unknown as Response);
        const bodyText = new TextDecoder('utf-8', { fatal: false }).decode(rawBytes);

        const failed = failureFromStatus(resolvedProvider, response.status, bodyText);
        if (failed !== undefined) return failed;

        let parsedItems: WebSearchResultItem[];
        if (resolvedProvider === 'duckduckgo') {
          if (CAPTCHA_PATTERN.test(bodyText)) {
            return {
              status: 'failed',
              output: `WebSearch (duckduckgo) encountered a CAPTCHA or anti-bot challenge and stopped without bypassing it. ${CONFIG_GUIDANCE}`,
            };
          }
          parsedItems = parseDuckDuckGoHtml(bodyText);
        } else {
          let payload: unknown;
          try {
            payload = parseOutsideJson(bodyText);
          } catch {
            return { status: 'failed', output: `WebSearch (${resolvedProvider}) returned invalid JSON.` };
          }
          parsedItems = resolvedProvider === 'brave' ? parseBraveResults(payload) : parseJsonSearchResults(payload);
        }

        const filtered = filterByDomains(parsedItems, parsed.allowedDomains, parsed.blockedDomains).slice(0, parsed.maxResults);
        return {
          status: 'completed',
          output: formatResults(resolvedProvider, parsed.query, filtered),
        };
      } catch (error) {
        const message = redactSecrets(searchErrorOutput(resolvedProvider, error, ctx), secrets);
        return { status: 'failed', output: message };
      } finally {
        await dispatcher.close().catch(() => undefined);
      }
    },
  });
};

export const webSearchToolFor = (offer: { readonly webSearch?: WebSearchOfferConfig }) =>
  createWebSearchTool(offer.webSearch);
