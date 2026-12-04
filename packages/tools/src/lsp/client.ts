import { pathToFileURL } from 'node:url';
import type { ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import {
  Deadline,
  groupTerminationBoundMs,
  hostProcessGroupPort,
  launchGroupLeader,
  systemTiming,
  terminateGroup,
} from '@momonga/foundation';
import type { ChildProtection, ProcessGroupPort, Timing } from '@momonga/foundation';
import { ToolExecutionError } from '../types.ts';
import { languageIdOf } from './catalog.ts';
import { JsonRpcConnection, JsonRpcResponseError } from './jsonrpc.ts';
import type {
  LspCallHierarchyItem,
  LspDiagnostic,
  LspDiagnosticSeverity,
  LspIncomingCall,
  LspLocation,
  LspOperation,
  LspOutgoingCall,
  LspQueryRequest,
  LspQueryResult,
  LspRange,
  LspServerSpec,
  LspSymbolInfo,
} from './types.ts';

export const LSP_INIT_TIMEOUT_MS = 15_000;
export const LSP_REQUEST_TIMEOUT_MS = 15_000;
export const LSP_DIAGNOSTICS_WAIT_MS = 2_000;
export const LSP_SHUTDOWN_GRACE_MS = 1_500;
export const LSP_STDERR_TAIL_BYTES = 16 * 1024;

export type LspLaunch = {
  protection: ChildProtection;
  commandOf(argv: readonly string[]): { file: string; args: string[] };
};

type ServerProcess = ChildProcessByStdio<Writable, Readable, Readable>;

type ServerCapabilities = {
  definitionProvider?: boolean | Record<string, unknown>;
  referencesProvider?: boolean | Record<string, unknown>;
  hoverProvider?: boolean | Record<string, unknown>;
  documentSymbolProvider?: boolean | Record<string, unknown>;
  workspaceSymbolProvider?: boolean | Record<string, unknown>;
  implementationProvider?: boolean | Record<string, unknown>;
  callHierarchyProvider?: boolean | Record<string, unknown>;
  diagnosticProvider?: boolean | Record<string, unknown>;
};

type DiagnosticsBucket = {
  seq: number;
  items: LspDiagnostic[];
  waiters: Set<() => void>;
};

export type LspClientOptions = {
  spec: LspServerSpec;
  resolvedCommand: string;
  workspaceRoot: string;
  env: Readonly<Record<string, string>>;
  launch?: LspLaunch;
  port?: ProcessGroupPort;
  timing?: Timing;
  onExit?: (error?: Error) => void;
};

const DEFAULT_UNPROTECTED: ChildProtection = { kind: 'unprotected', reason: 'LSP server launched without an explicit ChildProtection wrapper' };

const ZERO_RANGE: LspRange = { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };

const normalizeUri = (rawUri: string): string => {
  try {
    return new URL(rawUri).href;
  } catch {
    return rawUri;
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const parseRange = (value: unknown): LspRange => {
  if (!isRecord(value) || !isRecord(value['start']) || !isRecord(value['end'])) return ZERO_RANGE;
  const startLine = typeof value['start']['line'] === 'number' ? value['start']['line'] : 0;
  const startChar = typeof value['start']['character'] === 'number' ? value['start']['character'] : 0;
  const endLine = typeof value['end']['line'] === 'number' ? value['end']['line'] : startLine;
  const endChar = typeof value['end']['character'] === 'number' ? value['end']['character'] : startChar;
  return { start: { line: startLine, character: startChar }, end: { line: endLine, character: endChar } };
};

const parseLocations = (raw: unknown): LspLocation[] => {
  if (raw === null || raw === undefined) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const out: LspLocation[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    if (typeof item['uri'] === 'string') {
      out.push({ uri: item['uri'], range: parseRange(item['range']) });
    } else if (typeof item['targetUri'] === 'string') {
      out.push({ uri: item['targetUri'], range: parseRange(item['targetSelectionRange'] ?? item['targetRange']) });
    }
  }
  return out;
};

const renderMarkedContent = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(renderMarkedContent).filter((s) => s !== '').join('\n\n');
  if (isRecord(value) && typeof value['value'] === 'string') {
    const language = typeof value['language'] === 'string' && value['language'] !== '' ? value['language'] : '';
    return language === '' ? value['value'] : `\`\`\`${language}\n${value['value']}\n\`\`\``;
  }
  return '';
};

const parseSymbols = (raw: unknown, defaultUri: string, depth = 0): LspSymbolInfo[] => {
  if (!Array.isArray(raw)) return [];
  const out: LspSymbolInfo[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item['name'] !== 'string') continue;
    const kind = typeof item['kind'] === 'number' ? item['kind'] : 0;
    const detail = typeof item['detail'] === 'string' ? item['detail'] : undefined;
    if (isRecord(item['location']) && typeof item['location']['uri'] === 'string') {
      out.push({
        name: item['name'],
        ...(detail === undefined ? {} : { detail }),
        kind,
        uri: item['location']['uri'],
        range: parseRange(item['location']['range']),
        depth,
      });
    } else {
      out.push({
        name: item['name'],
        ...(detail === undefined ? {} : { detail }),
        kind,
        uri: defaultUri,
        range: parseRange(item['range']),
        selectionRange: parseRange(item['selectionRange'] ?? item['range']),
        depth,
      });
      if (Array.isArray(item['children'])) {
        out.push(...parseSymbols(item['children'], defaultUri, depth + 1));
      }
    }
  }
  return out;
};

const parseCallItem = (item: unknown): LspCallHierarchyItem | undefined => {
  if (!isRecord(item) || typeof item['name'] !== 'string' || typeof item['uri'] !== 'string') return undefined;
  return {
    name: item['name'],
    ...(typeof item['detail'] === 'string' ? { detail: item['detail'] } : {}),
    kind: typeof item['kind'] === 'number' ? item['kind'] : 0,
    uri: item['uri'],
    range: parseRange(item['range']),
    selectionRange: parseRange(item['selectionRange'] ?? item['range']),
    ...(item['data'] === undefined ? {} : { data: item['data'] }),
  };
};

const severityOf = (raw: unknown): LspDiagnosticSeverity => {
  switch (raw) {
    case 1:
      return 'error';
    case 2:
      return 'warning';
    case 3:
      return 'information';
    default:
      return 'hint';
  }
};

const parseDiagnostics = (uri: string, rawItems: unknown): LspDiagnostic[] => {
  if (!Array.isArray(rawItems)) return [];
  const out: LspDiagnostic[] = [];
  for (const item of rawItems) {
    if (!isRecord(item) || typeof item['message'] !== 'string') continue;
    out.push({
      uri,
      range: parseRange(item['range']),
      severity: severityOf(item['severity']),
      ...(typeof item['code'] === 'string' || typeof item['code'] === 'number' ? { code: item['code'] } : {}),
      ...(typeof item['source'] === 'string' ? { source: item['source'] } : {}),
      message: item['message'],
    });
  }
  return out;
};

const capabilitySupported = (value: boolean | Record<string, unknown> | undefined): boolean =>
  value === true || isRecord(value);

/** Live stdio connection to a single language server instance for one workspace root. */
export class LspClient {
  readonly spec: LspServerSpec;
  readonly workspaceRoot: string;

  private readonly port: ProcessGroupPort;
  private readonly timing: Timing;
  private readonly launch: LspLaunch | undefined;
  private readonly resolvedCommand: string;
  private readonly env: Readonly<Record<string, string>>;
  private readonly onExitCallback: ((error?: Error) => void) | undefined;

  private child: ServerProcess | undefined;
  private pgid: number | undefined;
  private exited: Promise<void> = Promise.resolve();
  private hasExited = false;
  private rpc: JsonRpcConnection | undefined;
  private capabilities: ServerCapabilities = {};
  private stderrTail: Buffer = Buffer.alloc(0);
  private readonly openDocuments = new Map<string, { version: number; text: string }>();
  private readonly diagnostics = new Map<string, DiagnosticsBucket>();
  private closing: Promise<void> | undefined;

  constructor(options: LspClientOptions) {
    this.spec = options.spec;
    this.resolvedCommand = options.resolvedCommand;
    this.workspaceRoot = options.workspaceRoot;
    this.env = options.env;
    this.launch = options.launch;
    this.port = options.port ?? hostProcessGroupPort();
    this.timing = options.timing ?? systemTiming;
    this.onExitCallback = options.onExit;
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  get isAlive(): boolean {
    return this.child !== undefined && !this.hasExited && this.closing === undefined;
  }

  async start(signal?: AbortSignal): Promise<void> {
    if (this.child !== undefined) return;
    const argv = [this.resolvedCommand, ...this.spec.args];
    const command = this.launch?.commandOf(argv) ?? { file: argv[0]!, args: argv.slice(1) };
    const launched = await launchGroupLeader({
      file: command.file,
      args: command.args,
      cwd: this.workspaceRoot,
      env: { ...this.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      protection: this.launch?.protection ?? DEFAULT_UNPROTECTED,
      port: this.port,
    });
    const child = launched.child as ServerProcess;
    this.child = child;
    this.pgid = launched.pgid;

    try {
      await new Promise<void>((resolve, reject) => {
        child.once('error', reject);
        child.once('spawn', () => {
          child.off('error', reject);
          resolve();
        });
      });
    } catch (error) {
      this.hasExited = true;
      throw error;
    }

    child.stderr.on('data', (chunk: Buffer) => {
      const combined = Buffer.concat([this.stderrTail, chunk]);
      this.stderrTail =
        combined.length > LSP_STDERR_TAIL_BYTES ? Buffer.from(combined.subarray(combined.length - LSP_STDERR_TAIL_BYTES)) : combined;
    });

    this.rpc = new JsonRpcConnection(child.stdin, child.stdout, {
      timing: this.timing,
      onNotification: (method, params) => {
        if (method === 'textDocument/publishDiagnostics' && isRecord(params) && typeof params['uri'] === 'string') {
          const uri = normalizeUri(params['uri']);
          const bucket = this.bucketFor(uri);
          bucket.seq += 1;
          bucket.items = parseDiagnostics(uri, params['diagnostics']);
          for (const wake of [...bucket.waiters]) wake();
        }
      },
      onClose: () => {
        this.wakeAllDiagnostics();
      },
    });

    this.exited = new Promise<void>((resolve) => {
      const finish = (error?: Error): void => {
        if (!this.hasExited) {
          this.hasExited = true;
          this.rpc?.dispose('LSP server process exited');
          this.wakeAllDiagnostics();
          if (this.closing === undefined) this.onExitCallback?.(error);
        }
        resolve();
      };
      launched.onExit(
        () => finish(),
        (error) => finish(error instanceof Error ? error : new Error(String(error))),
      );
    });

    try {
      const rootUri = pathToFileURL(this.workspaceRoot).href;
      const initResult = await this.rpc.request(
        'initialize',
        {
          processId: process.pid,
          clientInfo: { name: 'MomongaCode' },
          rootUri,
          workspaceFolders: [{ uri: rootUri, name: 'workspace' }],
          ...(this.spec.initializationOptions === undefined ? {} : { initializationOptions: this.spec.initializationOptions }),
          capabilities: {
            textDocument: {
              synchronization: { dynamicRegistration: false, didSave: true },
              hover: { contentFormat: ['markdown', 'plaintext'] },
              definition: { linkSupport: true },
              references: {},
              implementation: { linkSupport: true },
              documentSymbol: { hierarchicalDocumentSymbolSupport: true },
              callHierarchy: {},
              publishDiagnostics: {},
            },
            workspace: {
              workspaceFolders: true,
              symbol: {},
            },
          },
        },
        { timeoutMs: LSP_INIT_TIMEOUT_MS, ...(signal === undefined ? {} : { signal }) },
      );
      if (isRecord(initResult) && isRecord(initResult['capabilities'])) {
        this.capabilities = initResult['capabilities'] as ServerCapabilities;
      }
      await this.rpc.notify('initialized', {});
    } catch (error) {
      await this.close().catch(() => undefined);
      const detail = this.stderrText();
      throw new ToolExecutionError(
        `Failed to initialize language server "${this.spec.id}": ${error instanceof Error ? error.message : String(error)}${detail === '' ? '' : `\n${detail}`}`,
      );
    }
  }

  async query(request: LspQueryRequest, signal?: AbortSignal): Promise<LspQueryResult> {
    if (!this.isAlive || this.rpc === undefined) {
      throw new ToolExecutionError(`Language server "${this.spec.id}" is not running`);
    }
    this.assertCapability(request.operation);

    const uri = normalizeUri(pathToFileURL(request.filePath).href);
    const minSeq = this.bucketFor(uri).seq;
    const synced = await this.syncDocument(uri, request.filePath, request.text);
    const textDocument = { uri };

    try {
      if (request.operation === 'diagnostics') {
        if (capabilitySupported(this.capabilities.diagnosticProvider) && synced) {
          const pulled = await this.pullDiagnostics(uri, signal);
          if (pulled !== undefined) return { operation: 'diagnostics', diagnostics: pulled };
        }
        const items = synced
          ? await this.waitForDiagnostics(uri, minSeq, LSP_DIAGNOSTICS_WAIT_MS, signal)
          : capabilitySupported(this.capabilities.diagnosticProvider)
            ? ((await this.pullDiagnostics(uri, signal)) ?? this.bucketFor(uri).items)
            : this.bucketFor(uri).items;
        return { operation: 'diagnostics', diagnostics: items };
      }

      if (request.operation === 'documentSymbol') {
        const raw = await this.rpc.request('textDocument/documentSymbol', { textDocument }, this.requestOptions(signal));
        return { operation: 'documentSymbol', symbols: parseSymbols(raw, uri) };
      }

      if (request.operation === 'workspaceSymbol') {
        const raw = await this.rpc.request('workspace/symbol', { query: request.query ?? '' }, this.requestOptions(signal));
        return { operation: 'workspaceSymbol', symbols: parseSymbols(raw, uri) };
      }

      const line = (request.line ?? 1) - 1;
      const character = (request.character ?? 1) - 1;
      const position = { line, character };
      const posParams = { textDocument, position };

      switch (request.operation) {
        case 'goToDefinition': {
          const raw = await this.rpc.request('textDocument/definition', posParams, this.requestOptions(signal));
          return { operation: 'goToDefinition', locations: parseLocations(raw) };
        }
        case 'findReferences': {
          const raw = await this.rpc.request(
            'textDocument/references',
            { ...posParams, context: { includeDeclaration: true } },
            this.requestOptions(signal),
          );
          return { operation: 'findReferences', locations: parseLocations(raw) };
        }
        case 'goToImplementation': {
          const raw = await this.rpc.request('textDocument/implementation', posParams, this.requestOptions(signal));
          return { operation: 'goToImplementation', locations: parseLocations(raw) };
        }
        case 'hover': {
          const raw = await this.rpc.request('textDocument/hover', posParams, this.requestOptions(signal));
          if (!isRecord(raw) || raw['contents'] === undefined) return { operation: 'hover', hover: null };
          const contents = renderMarkedContent(raw['contents']);
          if (contents.trim() === '') return { operation: 'hover', hover: null };
          return {
            operation: 'hover',
            hover: { contents, ...(raw['range'] === undefined ? {} : { range: parseRange(raw['range']) }) },
          };
        }
        case 'prepareCallHierarchy': {
          const items = await this.prepareCallHierarchy(posParams, signal);
          return { operation: 'prepareCallHierarchy', items };
        }
        case 'incomingCalls': {
          const items = await this.prepareCallHierarchy(posParams, signal);
          if (items.length === 0) return { operation: 'incomingCalls', calls: [] };
          const raw = await this.rpc.request('callHierarchy/incomingCalls', { item: items[0] }, this.requestOptions(signal));
          const calls: LspIncomingCall[] = [];
          if (Array.isArray(raw)) {
            for (const entry of raw) {
              if (!isRecord(entry)) continue;
              const from = parseCallItem(entry['from']);
              if (from === undefined) continue;
              const fromRanges = Array.isArray(entry['fromRanges']) ? entry['fromRanges'].map(parseRange) : [];
              calls.push({ from, fromRanges });
            }
          }
          return { operation: 'incomingCalls', calls };
        }
        case 'outgoingCalls': {
          const items = await this.prepareCallHierarchy(posParams, signal);
          if (items.length === 0) return { operation: 'outgoingCalls', calls: [] };
          const raw = await this.rpc.request('callHierarchy/outgoingCalls', { item: items[0] }, this.requestOptions(signal));
          const calls: LspOutgoingCall[] = [];
          if (Array.isArray(raw)) {
            for (const entry of raw) {
              if (!isRecord(entry)) continue;
              const to = parseCallItem(entry['to']);
              if (to === undefined) continue;
              const fromRanges = Array.isArray(entry['fromRanges']) ? entry['fromRanges'].map(parseRange) : [];
              calls.push({ to, fromRanges });
            }
          }
          return { operation: 'outgoingCalls', calls };
        }
      }
    } catch (error) {
      if (error instanceof JsonRpcResponseError && error.code === -32601) {
        throw new ToolExecutionError(`Language server "${this.spec.id}" does not support ${request.operation}`);
      }
      if (error instanceof ToolExecutionError) throw error;
      throw new ToolExecutionError(`LSP ${request.operation} failed (${this.spec.id}): ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async diagnosticsForWrite(filePath: string, text: string, signal?: AbortSignal): Promise<readonly LspDiagnostic[]> {
    if (!this.isAlive || this.rpc === undefined) return [];
    const uri = normalizeUri(pathToFileURL(filePath).href);
    const minSeq = this.bucketFor(uri).seq;
    const synced = await this.syncDocument(uri, filePath, text);
    if (!synced) return this.bucketFor(uri).items;
    if (capabilitySupported(this.capabilities.diagnosticProvider)) {
      const pulled = await this.pullDiagnostics(uri, signal);
      if (pulled !== undefined) return pulled;
    }
    return this.waitForDiagnostics(uri, minSeq, LSP_DIAGNOSTICS_WAIT_MS, signal);
  }

  close(): Promise<void> {
    if (this.closing === undefined) {
      this.closing = this.shutdown();
    }
    return this.closing;
  }

  private async shutdown(): Promise<void> {
    const child = this.child;
    const group = this.pgid;
    try {
      if (this.rpc !== undefined && !this.hasExited) {
        await this.rpc.request('shutdown', null, { timeoutMs: LSP_SHUTDOWN_GRACE_MS }).catch(() => undefined);
        await this.rpc.notify('exit').catch(() => undefined);
      }
      if (child !== undefined && !this.hasExited) {
        child.stdin.end();
        const stopBound = Deadline.after(groupTerminationBoundMs(LSP_SHUTDOWN_GRACE_MS), this.timing);
        try {
          if (group !== undefined) {
            await terminateGroup(group, { graceMs: LSP_SHUTDOWN_GRACE_MS, signal: stopBound.signal, timing: this.timing, port: this.port }).catch(() => undefined);
          }
        } finally {
          stopBound.dispose();
        }
        await this.raceExited(LSP_SHUTDOWN_GRACE_MS);
      }
    } finally {
      this.rpc?.dispose('LSP client shut down');
      this.wakeAllDiagnostics();
      if (child !== undefined) {
        child.stdout.destroy();
        child.stderr.destroy();
        child.stdin.destroy();
      }
    }
  }

  private async raceExited(graceMs: number): Promise<void> {
    if (this.hasExited) return;
    let timer: unknown;
    const timeout = new Promise<void>((resolve) => {
      timer = this.timing.setTimeout(resolve, graceMs);
    });
    try {
      await Promise.race([this.exited, timeout]);
    } finally {
      this.timing.clearTimeout(timer);
    }
  }

  private requestOptions(signal?: AbortSignal): { timeoutMs: number; signal?: AbortSignal } {
    return { timeoutMs: LSP_REQUEST_TIMEOUT_MS, ...(signal === undefined ? {} : { signal }) };
  }

  private async prepareCallHierarchy(posParams: unknown, signal?: AbortSignal): Promise<LspCallHierarchyItem[]> {
    const raw = await this.rpc!.request('textDocument/prepareCallHierarchy', posParams, this.requestOptions(signal));
    if (!Array.isArray(raw)) return [];
    return raw.map(parseCallItem).filter((item): item is LspCallHierarchyItem => item !== undefined);
  }

  private async pullDiagnostics(uri: string, signal?: AbortSignal): Promise<LspDiagnostic[] | undefined> {
    try {
      const raw = await this.rpc!.request('textDocument/diagnostic', { textDocument: { uri } }, { timeoutMs: LSP_DIAGNOSTICS_WAIT_MS, ...(signal === undefined ? {} : { signal }) });
      if (!isRecord(raw) || !Array.isArray(raw['items'])) return undefined;
      const items = parseDiagnostics(uri, raw['items']);
      const bucket = this.bucketFor(uri);
      bucket.seq += 1;
      bucket.items = items;
      return items;
    } catch {
      return undefined;
    }
  }

  private assertCapability(operation: LspOperation): void {
    const map: Partial<Record<LspOperation, keyof ServerCapabilities>> = {
      goToDefinition: 'definitionProvider',
      findReferences: 'referencesProvider',
      hover: 'hoverProvider',
      documentSymbol: 'documentSymbolProvider',
      workspaceSymbol: 'workspaceSymbolProvider',
      goToImplementation: 'implementationProvider',
      prepareCallHierarchy: 'callHierarchyProvider',
      incomingCalls: 'callHierarchyProvider',
      outgoingCalls: 'callHierarchyProvider',
    };
    const key = map[operation];
    if (key === undefined) return;
    if (Object.keys(this.capabilities).length === 0) return;
    if (!capabilitySupported(this.capabilities[key])) {
      throw new ToolExecutionError(`Language server "${this.spec.id}" does not support ${operation}`);
    }
  }

  private async syncDocument(uri: string, filePath: string, text: string): Promise<boolean> {
    if (this.rpc === undefined) return false;
    const existing = this.openDocuments.get(uri);
    if (existing === undefined) {
      this.openDocuments.set(uri, { version: 1, text });
      await this.rpc.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: languageIdOf(filePath), version: 1, text },
      });
      return true;
    }
    if (existing.text === text) return false;
    const version = existing.version + 1;
    this.openDocuments.set(uri, { version, text });
    await this.rpc.notify('textDocument/didChange', {
      textDocument: { uri, version },
      contentChanges: [{ text }],
    });
    return true;
  }

  private bucketFor(uri: string): DiagnosticsBucket {
    const key = normalizeUri(uri);
    let bucket = this.diagnostics.get(key);
    if (bucket === undefined) {
      bucket = { seq: 0, items: [], waiters: new Set() };
      this.diagnostics.set(key, bucket);
    }
    return bucket;
  }

  private async waitForDiagnostics(uri: string, minSeq: number, waitMs: number, signal?: AbortSignal): Promise<LspDiagnostic[]> {
    const bucket = this.bucketFor(uri);
    if (bucket.seq > minSeq) return bucket.items;
    if (signal?.aborted) return bucket.items;
    await new Promise<void>((resolve) => {
      let settled = false;
      let timer: unknown;
      const done = (): void => {
        if (settled) return;
        settled = true;
        bucket.waiters.delete(onPublish);
        if (timer !== undefined) this.timing.clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const onPublish = (): void => {
        if (bucket.seq > minSeq || !this.isAlive) done();
      };
      bucket.waiters.add(onPublish);
      timer = this.timing.setTimeout(done, waitMs);
      signal?.addEventListener('abort', done, { once: true });
    });
    return bucket.items;
  }

  private wakeAllDiagnostics(): void {
    for (const bucket of this.diagnostics.values()) {
      for (const wake of [...bucket.waiters]) wake();
    }
  }

  private stderrText(): string {
    return this.stderrTail.toString('utf8').trim();
  }
}
