import { parseOutsideJson } from '@momonga/foundation';

export type McpHelperRun =
  | { kind: 'exited'; code: number; stdout: string; network: readonly string[] }
  | { kind: 'signalled'; signal: string; stdout: string; network: readonly string[] }
  | { kind: 'not_started'; reason: string };

export type McpHelperRequest = { server: string; command: string; signal: AbortSignal };

export type McpHeadersHelper = { run(request: McpHelperRequest): Promise<McpHelperRun> };

export type McpHelperOutcome = { kind: 'headers'; headers: Record<string, string> } | { kind: 'failed'; message: string };

export type McpAuthorizationSource = 'headers_helper' | 'static_header' | 'oauth';

const AUTHORIZATION = 'authorization';

const headerNameKeyOf = (name: string): string => name.replace(/[A-Z]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) + 32));

const subjectOf = (server: string): string => `headersHelper of MCP server "${server}"`;

const withNetworkLines = (text: string, network: readonly string[]): string => [text, ...network].join('\n');

const HTTP_TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

const HTTP_FIELD_VALUE = /^[^\u0000\n\r\u0100-\uffff]*$/;

const isHttpHeader = ([name, value]: readonly [string, string]): boolean => HTTP_TOKEN.test(name) && HTTP_FIELD_VALUE.test(value);

const headerRecordOf = (stdout: string): Record<string, string> | undefined => {
  let parsed: unknown;
  try {
    parsed = parseOutsideJson(stdout);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const entries = Object.entries(parsed);
  const headers = entries.filter((entry): entry is [string, string] => typeof entry[1] === 'string');
  if (headers.length !== entries.length || !headers.every(isHttpHeader)) return undefined;
  return Object.fromEntries(headers);
};

export const headersHelperOutcome = (server: string, run: McpHelperRun): McpHelperOutcome => {
  switch (run.kind) {
    case 'not_started':
      return { kind: 'failed', message: `${subjectOf(server)} could not be started: ${run.reason}` };
    case 'signalled':
      return { kind: 'failed', message: withNetworkLines(`${subjectOf(server)} was stopped by signal ${run.signal}.`, run.network) };
    case 'exited': {
      if (run.code !== 0) return { kind: 'failed', message: withNetworkLines(`${subjectOf(server)} exited with code ${run.code}.`, run.network) };
      const headers = headerRecordOf(run.stdout);
      if (headers === undefined) return { kind: 'failed', message: withNetworkLines(`${subjectOf(server)} printed no JSON object of string values.`, run.network) };
      return { kind: 'headers', headers };
    }
  }
};

export const withHelperHeaders = (configured: Readonly<Record<string, string>>, helper: Readonly<Record<string, string>>): Record<string, string> => {
  const overridden = new Set(Object.keys(helper).map((name) => headerNameKeyOf(name)));
  return { ...Object.fromEntries(Object.entries(configured).filter(([name]) => !overridden.has(headerNameKeyOf(name)))), ...helper };
};

const carriesAuthorization = (headers: Readonly<Record<string, string>>): boolean => Object.keys(headers).some((name) => headerNameKeyOf(name) === AUTHORIZATION);

export const authorizationSourceOf = (configured: Readonly<Record<string, string>> | undefined, helper: Readonly<Record<string, string>> | undefined): McpAuthorizationSource => {
  if (helper !== undefined && carriesAuthorization(helper)) return 'headers_helper';
  return configured !== undefined && carriesAuthorization(configured) ? 'static_header' : 'oauth';
};

export const helperRejectionText = (server: string, status: number): string => `MCP server "${server}" rejected the headers from its headersHelper (HTTP ${status}).`;

export class McpHeadersHelperError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpHeadersHelperError';
  }
}
