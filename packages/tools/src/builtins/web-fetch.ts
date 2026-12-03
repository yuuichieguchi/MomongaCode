import dns from 'node:dns';
import { isIP } from 'node:net';
import type { LookupFunction } from 'node:net';
import type { RequestInit as UndiciRequestInit } from 'undici';
import {
  claimsLoopback,
  createOutboundDispatcher,
  findOutboundError,
  isAcceptableAddress,
  outboundFetch,
  parseHostEntry,
  safeSlice,
} from '@momonga/foundation';
import { WEB_FETCH_TOOL_NAME } from '@momonga/protocol';
import { defineTool, ToolInputError } from '../types.ts';
import type { ToolContext, ToolResult } from '../types.ts';
import { htmlToMarkdown, htmlToText } from './html-to-markdown.ts';

export const WEB_FETCH_TIMEOUT_MS = 30_000;
export const WEB_FETCH_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
export const WEB_FETCH_MAX_OUTPUT_CHARS = 50_000;

const MAX_REDIRECTS = 5;
const BINARY_SNIFF_WINDOW = 8192;
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
const PUBLIC_ONLY = { loopback: false } as const;

const TEXT_EXACT_TYPES: ReadonlySet<string> = new Set([
  'application/json',
  'application/xml',
  'application/xhtml+xml',
  'application/javascript',
  'application/x-javascript',
  'application/ecmascript',
  'application/typescript',
  'application/yaml',
  'application/x-yaml',
  'application/toml',
  'application/x-www-form-urlencoded',
]);

const HTML_TYPES: ReadonlySet<string> = new Set(['text/html', 'application/xhtml+xml']);

export type WebFetchFormat = 'markdown' | 'text' | 'html';

export type WebFetchInput = {
  url: string;
  format?: WebFetchFormat;
};

export type WebFetchResolvedAddress = { address: string; family: number };

export type WebFetchResolver = (hostname: string) => Promise<readonly WebFetchResolvedAddress[]>;

export type ParsedWebFetchUrl = {
  url: URL;
  host: string;
  port: number;
};

export const defaultResolver: WebFetchResolver = (hostname) => dns.promises.lookup(hostname, { all: true, verbatim: true });

class WebFetchBlockedError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'WebFetchBlockedError';
  }
}

const unbracketed = (hostname: string): string =>
  hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;

const normalizeHost = (url: URL): string => unbracketed(url.hostname.replace(/\.$/, '').toLowerCase());

const effectivePortOf = (url: URL): number =>
  url.port !== '' ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;

export const parseWebFetchUrl = (raw: string): ParsedWebFetchUrl => {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new ToolInputError('WebFetch requires a non-empty http:// or https:// URL.');
  }
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new ToolInputError(`Invalid URL: ${JSON.stringify(raw)}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ToolInputError(`Unsupported URL scheme ${JSON.stringify(url.protocol)}; only http: and https: are allowed.`);
  }
  if (url.username !== '' || url.password !== '') {
    throw new ToolInputError('URLs containing embedded username or password credentials are not allowed.');
  }
  const host = normalizeHost(url);
  if (host === '' || parseHostEntry(host) === undefined) {
    throw new ToolInputError(`Invalid host in URL: ${JSON.stringify(url.hostname)}`);
  }
  if (claimsLoopback(host)) {
    throw new ToolInputError(`Refusing loopback host ${host}; only public addresses are allowed.`);
  }
  if (isIP(host) !== 0 && !isAcceptableAddress(host, PUBLIC_ONLY)) {
    throw new ToolInputError(`Refusing non-public IP address ${host}; only public addresses are allowed.`);
  }
  const port = effectivePortOf(url);
  url.hash = '';
  return { url, host, port };
};

const errorDetailOf = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error);
  return 'code' in error && typeof error.code === 'string' ? error.code : error.message;
};

export const findBlockedError = (error: unknown, depth = 0): WebFetchBlockedError | undefined => {
  if (error instanceof WebFetchBlockedError) return error;
  if (depth >= 8 || typeof error !== 'object' || error === null || !('cause' in error)) return undefined;
  return findBlockedError(error.cause, depth + 1);
};

export const publicOnlyLookup = (resolver: WebFetchResolver): LookupFunction => {
  const lookup = (hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void): void => {
    const host = unbracketed(hostname.replace(/\.$/, '').toLowerCase());
    if (claimsLoopback(host)) {
      callback(new WebFetchBlockedError(`Refusing loopback host ${host}; only public addresses are allowed.`));
      return;
    }
    if (isIP(host) !== 0) {
      if (!isAcceptableAddress(host, PUBLIC_ONLY)) {
        callback(new WebFetchBlockedError(`Refusing non-public IP address ${host}; only public addresses are allowed.`));
        return;
      }
      const family = isIP(host);
      if (options.all === true) callback(null, [{ address: host, family }]);
      else callback(null, host, family);
      return;
    }
    resolver(host).then(
      (addresses) => {
        if (addresses.length === 0) {
          callback(new WebFetchBlockedError(`Could not resolve host ${host} to any address.`));
          return;
        }
        const refused = addresses.find((entry) => !isAcceptableAddress(entry.address, PUBLIC_ONLY));
        if (refused !== undefined) {
          callback(new WebFetchBlockedError(`Refusing host ${host}: resolved to non-public address ${refused.address}.`));
          return;
        }
        if (options.all === true) callback(null, [...addresses]);
        else callback(null, addresses[0]!.address, addresses[0]!.family);
      },
      (error: unknown) =>
        callback(new WebFetchBlockedError(`Could not resolve host ${host} (${errorDetailOf(error)}).`, { cause: error })),
    );
  };
  return lookup as unknown as LookupFunction;
};

const parseContentType = (headerValue: string | null): { mediaType: string; charset: string } => {
  if (headerValue === null || headerValue.trim() === '') return { mediaType: '', charset: 'utf-8' };
  const parts = headerValue.split(';').map((part) => part.trim());
  const mediaType = (parts[0] ?? '').toLowerCase();
  let charset = 'utf-8';
  for (let i = 1; i < parts.length; i += 1) {
    const match = /^charset\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s;]+))$/i.exec(parts[i]!);
    if (match !== null) {
      const value = (match[1] ?? match[2] ?? match[3] ?? '').trim();
      if (value !== '') charset = value;
    }
  }
  return { mediaType, charset };
};

const isSupportedTextMediaType = (mediaType: string): boolean => {
  if (mediaType === '' || mediaType.startsWith('text/')) return true;
  if (mediaType.endsWith('+json') || mediaType.endsWith('+xml')) return true;
  return TEXT_EXACT_TYPES.has(mediaType);
};

const decodeBytes = (bytes: Buffer, charset: string): string => {
  try {
    return new TextDecoder(charset, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
};

const readCappedBytes = async (response: Response): Promise<Buffer> => {
  const declared = response.headers.get('content-length');
  if (declared !== null) {
    const parsedLength = Number(declared);
    if (Number.isFinite(parsedLength) && parsedLength > WEB_FETCH_MAX_RESPONSE_BYTES) {
      await response.body?.cancel();
      throw new WebFetchBlockedError(`Response exceeds ${WEB_FETCH_MAX_RESPONSE_BYTES} bytes (Content-Length: ${parsedLength}).`);
    }
  }
  if (response.body === null) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (let step = await reader.read(); !step.done; step = await reader.read()) {
      total += step.value.byteLength;
      if (total > WEB_FETCH_MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new WebFetchBlockedError(`Response exceeds ${WEB_FETCH_MAX_RESPONSE_BYTES} bytes.`);
      }
      chunks.push(step.value);
    }
    return Buffer.concat(chunks, total);
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
};

const truncateOutput = (text: string): string => {
  if (text.length <= WEB_FETCH_MAX_OUTPUT_CHARS) return text;
  const kept = safeSlice(text, 0, WEB_FETCH_MAX_OUTPUT_CHARS);
  const omitted = text.length - kept.length;
  const percent = Math.max(1, Math.floor((kept.length / text.length) * 100));
  return `${kept}\n\n[Truncated: showed ${kept.length} of ${text.length} characters (${omitted} characters omitted, ${percent}% shown).]`;
};

const formatBody = (raw: string, mediaType: string, format: WebFetchFormat, url: string): string => {
  if (!HTML_TYPES.has(mediaType)) return truncateOutput(raw);
  if (format === 'html') return truncateOutput(raw);
  if (format === 'text') return truncateOutput(htmlToText(raw));
  return truncateOutput(htmlToMarkdown(raw, url));
};

const sameOriginAndPort = (left: ParsedWebFetchUrl, right: ParsedWebFetchUrl): boolean =>
  left.url.protocol === right.url.protocol && left.host === right.host && left.port === right.port;

const cancelBodySafely = async (response: Response): Promise<void> => {
  await response.body?.cancel().catch(() => undefined);
};

const fetchErrorOutput = (url: URL, error: unknown, ctx: ToolContext): string => {
  if (ctx.expired.aborted) {
    return `WebFetch timed out after ${WEB_FETCH_TIMEOUT_MS / 1000} seconds while fetching ${url.href}.`;
  }
  if (ctx.signal.aborted) {
    return `WebFetch was cancelled while fetching ${url.href}.`;
  }
  const blocked = findBlockedError(error);
  if (blocked !== undefined) return blocked.message;
  const outbound = findOutboundError(error);
  if (outbound !== undefined) return outbound.message;
  return `WebFetch failed for ${url.href}: ${error instanceof Error ? error.message : String(error)}`;
};

export const createWebFetchTool = (options: { resolver?: WebFetchResolver } = {}) => {
  const resolver = options.resolver ?? defaultResolver;

  return defineTool<WebFetchInput>({
    name: WEB_FETCH_TOOL_NAME,
    description:
      'Fetches a public HTTP or HTTPS URL and returns its content without running scripts. Supports format="markdown" (default, converts HTML to Markdown), format="text", or format="html". Refuses private or loopback IP addresses, credentials in URLs, and binary responses. Follows same-host redirects (up to 5 hops); if a URL redirects to a different host or scheme, returns the redirect URL so you can decide whether to call WebFetch on it.',
    conciseDescription:
      'Fetches a public http/https URL as markdown (default), text, or html. Blocks non-public IPs and binaries; reports cross-host redirects.',
    conciseParameterDescriptions: {
      url: 'Public http/https URL to fetch.',
      format: 'Output format: markdown (default), text, or html.',
    },
    kind: 'fetch',
    output: 'external',
    sideEffect: 'read_only',
    subjectKind: 'web',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', minLength: 1, description: 'The public HTTP or HTTPS URL to fetch.' },
        format: {
          type: 'string',
          enum: ['markdown', 'text', 'html'],
          description: 'How HTML responses are formatted: "markdown" (default), "text", or "html".',
        },
      },
      required: ['url'],
      additionalProperties: false,
    },
    timeoutMs: WEB_FETCH_TIMEOUT_MS,
    title: (input) => (typeof input.url === 'string' && input.url.trim() !== '' ? `Fetch ${input.url.trim()}` : 'WebFetch'),
    subject: (input) => {
      const parsed = parseWebFetchUrl(input.url);
      return { kind: 'web', tool: WEB_FETCH_TOOL_NAME, url: parsed.url.href, host: parsed.host, port: parsed.port };
    },
    execute: async (input, ctx): Promise<ToolResult> => {
      let current: ParsedWebFetchUrl;
      try {
        current = parseWebFetchUrl(input.url);
      } catch (error) {
        return { status: 'failed', output: error instanceof Error ? error.message : String(error) };
      }

      const format: WebFetchFormat = input.format ?? 'markdown';
      const dispatcher = createOutboundDispatcher(ctx.outboundNetwork, {
        connectReplyTimeoutMs: WEB_FETCH_TIMEOUT_MS,
        headersTimeout: WEB_FETCH_TIMEOUT_MS,
        bodyTimeout: WEB_FETCH_TIMEOUT_MS,
        lookup: publicOnlyLookup(resolver),
      });
      const sendRequest = outboundFetch(dispatcher);
      const signal = AbortSignal.any([ctx.signal, ctx.expired]);

      try {
        for (let redirects = 0; ; ) {
          const response = await sendRequest(current.url, {
            method: 'GET',
            redirect: 'manual',
            credentials: 'omit',
            headers: {
              accept: 'text/markdown, text/html;q=0.9, application/xhtml+xml;q=0.9, text/plain;q=0.8, application/json;q=0.8, */*;q=0.1',
              'user-agent': 'MomongaCode-WebFetch/1.0',
            },
            signal,
          } as UndiciRequestInit);

          if (REDIRECT_STATUSES.has(response.status)) {
            const location = response.headers.get('location');
            await cancelBodySafely(response);
            if (location === null || location.trim() === '') {
              return { status: 'failed', output: `HTTP ${response.status} redirect from ${current.url.href} did not include a Location header.` };
            }
            let next: ParsedWebFetchUrl;
            try {
              const resolvedNext = new URL(location, current.url);
              next = parseWebFetchUrl(resolvedNext.href);
            } catch (error) {
              return {
                status: 'failed',
                output: `Redirect destination from ${current.url.href} was refused: ${error instanceof Error ? error.message : String(error)}`,
              };
            }
            if (!sameOriginAndPort(current, next)) {
              return {
                status: 'completed',
                output: `Redirected (${response.status}) to a different host or scheme: ${next.url.href}\nCall WebFetch with "${next.url.href}" if you want to fetch the destination.`,
              };
            }
            if (redirects >= MAX_REDIRECTS) {
              return { status: 'failed', output: `Too many redirects (more than ${MAX_REDIRECTS} same-host redirects) for ${current.url.href}.` };
            }
            redirects += 1;
            current = next;
            continue;
          }

          const contentTypeHeader = response.headers.get('content-type');
          const { mediaType, charset } = parseContentType(contentTypeHeader);
          if (!isSupportedTextMediaType(mediaType)) {
            await cancelBodySafely(response);
            return {
              status: 'failed',
              output: `Refused binary or unsupported Content-Type "${mediaType}" from ${current.url.href}.`,
            };
          }

          const bytes = await readCappedBytes(response);
          if (bytes.subarray(0, BINARY_SNIFF_WINDOW).includes(0)) {
            return {
              status: 'failed',
              output: `Refused binary response payload from ${current.url.href}.`,
            };
          }

          const rawText = decodeBytes(bytes, charset);
          const rendered = formatBody(rawText, mediaType, format, current.url.href);
          const header = [
            `URL: ${current.url.href}`,
            `Status: ${response.status}${response.statusText === '' ? '' : ` ${response.statusText}`}`,
            ...(contentTypeHeader === null ? [] : [`Content-Type: ${contentTypeHeader}`]),
          ].join('\n');

          if (response.status >= 400) {
            return {
              status: 'failed',
              output: rendered === '' ? header : `${header}\n\n${rendered}`,
            };
          }

          return {
            status: 'completed',
            output: rendered === '' ? header : `${header}\n\n${rendered}`,
          };
        }
      } catch (error) {
        return { status: 'failed', output: fetchErrorOutput(current.url, error, ctx) };
      } finally {
        await dispatcher.destroy().catch(() => undefined);
      }
    },
  });
};

export const webFetchTool = createWebFetchTool();
