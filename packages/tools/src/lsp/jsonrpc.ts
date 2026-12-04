import type { Readable, Writable } from 'node:stream';
import { parseOutsideJson, systemTiming } from '@momonga/foundation';
import type { Timing } from '@momonga/foundation';

export const LSP_MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
export const LSP_MAX_HEADER_BYTES = 16 * 1024;

const HEADER_DELIMITER = Buffer.from('\r\n\r\n');
const LF_HEADER_DELIMITER = Buffer.from('\n\n');

type JsonRpcId = number | string;

type JsonRpcMessage = {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
};

type PendingRequest = {
  resolve(value: unknown): void;
  reject(error: Error): void;
  cleanup(): void;
};

export class JsonRpcResponseError extends Error {
  readonly code: number;
  readonly data: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = 'JsonRpcResponseError';
    this.code = code;
    this.data = data;
  }
}

export type JsonRpcHandlers = {
  onNotification?(method: string, params: unknown): void;
  onRequest?(method: string, params: unknown): Promise<unknown> | unknown;
  onError?(error: Error): void;
  onClose?(): void;
  timing?: Timing;
};

/** Content-Length framed JSON-RPC 2.0 connection over stdio streams. */
export class JsonRpcConnection {
  private readonly stdin: Writable;
  private readonly stdout: Readable;
  private readonly handlers: JsonRpcHandlers;
  private readonly timing: Timing;
  private readonly pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private expectedLength: number | undefined;
  private closed = false;

  constructor(stdin: Writable, stdout: Readable, handlers: JsonRpcHandlers = {}) {
    this.stdin = stdin;
    this.stdout = stdout;
    this.handlers = handlers;
    this.timing = handlers.timing ?? systemTiming;
    this.stdout.on('data', this.onData);
    this.stdout.on('end', this.onStreamEnd);
    this.stdout.on('close', this.onStreamEnd);
    this.stdout.on('error', this.onStreamError);
  }

  request(method: string, params: unknown, options: { timeoutMs: number; signal?: AbortSignal }): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new Error(`LSP connection closed before sending "${method}"`));
    }
    if (options.signal?.aborted) {
      return Promise.reject(asError(options.signal.reason, `LSP request "${method}" aborted`));
    }
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      let settled = false;
      let timer: unknown;
      const onAbort = (): void => {
        finishReject(asError(options.signal?.reason, `LSP request "${method}" aborted`));
      };
      const cleanup = (): void => {
        if (timer !== undefined) {
          this.timing.clearTimeout(timer);
          timer = undefined;
        }
        options.signal?.removeEventListener('abort', onAbort);
        this.pending.delete(id);
      };
      const finishResolve = (value: unknown): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      };
      const finishReject = (error: Error): void => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };
      timer = this.timing.setTimeout(() => {
        this.notify('$/cancelRequest', { id }).catch(() => undefined);
        finishReject(new Error(`LSP request "${method}" timed out after ${options.timeoutMs}ms`));
      }, options.timeoutMs);
      options.signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, { resolve: finishResolve, reject: finishReject, cleanup });
      this.writeMessage({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }).catch((error) => {
        finishReject(asError(error, `failed to send LSP request "${method}"`));
      });
    });
  }

  async notify(method: string, params?: unknown): Promise<void> {
    if (this.closed) return;
    await this.writeMessage({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) });
  }

  dispose(reason = 'LSP connection closed'): void {
    if (this.closed) return;
    this.closed = true;
    this.stdout.off('data', this.onData);
    this.stdout.off('end', this.onStreamEnd);
    this.stdout.off('close', this.onStreamEnd);
    this.stdout.off('error', this.onStreamError);
    const error = new Error(reason);
    for (const entry of [...this.pending.values()]) entry.reject(error);
    this.pending.clear();
    this.buffer = Buffer.alloc(0);
    this.handlers.onClose?.();
  }

  private writeMessage(payload: Record<string, unknown>): Promise<void> {
    if (this.closed || this.stdin.destroyed || !this.stdin.writable) {
      return Promise.reject(new Error('LSP stdin is not writable'));
    }
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    if (body.length > LSP_MAX_MESSAGE_BYTES) {
      return Promise.reject(new Error(`LSP outgoing message exceeds ${LSP_MAX_MESSAGE_BYTES} bytes`));
    }
    const frame = Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body]);
    return new Promise<void>((resolve, reject) => {
      this.stdin.write(frame, (error) => (error === null || error === undefined ? resolve() : reject(error)));
    });
  }

  private readonly onData = (chunk: Buffer): void => {
    if (this.closed) return;
    this.buffer = Buffer.concat([this.buffer, chunk]);
    this.drainBuffer();
  };

  private readonly onStreamEnd = (): void => {
    this.dispose('LSP server closed stdout');
  };

  private readonly onStreamError = (error: Error): void => {
    this.handlers.onError?.(error);
    this.dispose(`LSP stdout error: ${error.message}`);
  };

  private drainBuffer(): void {
    for (;;) {
      if (this.expectedLength === undefined) {
        const crlfAt = this.buffer.indexOf(HEADER_DELIMITER);
        const lfAt = crlfAt === -1 ? this.buffer.indexOf(LF_HEADER_DELIMITER) : -1;
        const delimiterAt = crlfAt !== -1 ? crlfAt : lfAt;
        const delimiterLength = crlfAt !== -1 ? HEADER_DELIMITER.length : LF_HEADER_DELIMITER.length;
        if (delimiterAt === -1) {
          if (this.buffer.length > LSP_MAX_HEADER_BYTES) {
            this.failProtocol(new Error(`LSP header exceeded ${LSP_MAX_HEADER_BYTES} bytes`));
          }
          return;
        }
        const headerText = this.buffer.subarray(0, delimiterAt).toString('ascii');
        const contentLength = parseContentLength(headerText);
        if (contentLength === undefined || contentLength < 0 || contentLength > LSP_MAX_MESSAGE_BYTES) {
          this.failProtocol(new Error(`invalid LSP Content-Length header: ${JSON.stringify(headerText)}`));
          return;
        }
        this.buffer = this.buffer.subarray(delimiterAt + delimiterLength);
        this.expectedLength = contentLength;
      }

      if (this.buffer.length < this.expectedLength) return;
      const body = this.buffer.subarray(0, this.expectedLength);
      this.buffer = this.buffer.subarray(this.expectedLength);
      this.expectedLength = undefined;
      this.handlePayload(body.toString('utf8'));
    }
  }

  private handlePayload(raw: string): void {
    let message: JsonRpcMessage;
    try {
      message = parseOutsideJson(raw) as JsonRpcMessage;
    } catch (error) {
      this.handlers.onError?.(asError(error, 'invalid JSON from LSP server'));
      return;
    }
    if (typeof message !== 'object' || message === null) return;

    if (message.method !== undefined && message.id !== undefined) {
      void this.replyToServerRequest(message.id, message.method, message.params);
      return;
    }
    if (message.method !== undefined) {
      this.handlers.onNotification?.(message.method, message.params);
      return;
    }
    if (typeof message.id === 'number') {
      const pending = this.pending.get(message.id);
      if (pending === undefined) return;
      if (message.error !== undefined) {
        pending.reject(new JsonRpcResponseError(message.error.code ?? -32603, message.error.message ?? 'LSP request failed', message.error.data));
      } else {
        pending.resolve(message.result);
      }
    }
  }

  private async replyToServerRequest(id: JsonRpcId, method: string, params: unknown): Promise<void> {
    if (this.handlers.onRequest !== undefined) {
      try {
        const result = await this.handlers.onRequest(method, params);
        await this.writeMessage({ jsonrpc: '2.0', id, result: result ?? null });
      } catch (error) {
        await this.writeMessage({
          jsonrpc: '2.0',
          id,
          error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
        }).catch(() => undefined);
      }
      return;
    }
    if (method === 'workspace/configuration') {
      const items = typeof params === 'object' && params !== null && Array.isArray((params as { items?: unknown[] }).items) ? (params as { items: unknown[] }).items : [];
      await this.writeMessage({ jsonrpc: '2.0', id, result: items.map(() => ({})) }).catch(() => undefined);
      return;
    }
    if (method === 'client/registerCapability' || method === 'window/workDoneProgress/create' || method === 'workspace/workDoneProgress/refresh') {
      await this.writeMessage({ jsonrpc: '2.0', id, result: null }).catch(() => undefined);
      return;
    }
    await this.writeMessage({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not implemented by client: ${method}` },
    }).catch(() => undefined);
  }

  private failProtocol(error: Error): void {
    this.handlers.onError?.(error);
    this.dispose(error.message);
  }
}

const parseContentLength = (headerText: string): number | undefined => {
  for (const line of headerText.split(/\r?\n/)) {
    const match = /^Content-Length:\s*(\d+)\s*$/i.exec(line);
    if (match?.[1] !== undefined) return Number(match[1]);
  }
  return undefined;
};

const asError = (error: unknown, fallback: string): Error => (error instanceof Error ? error : new Error(typeof error === 'string' && error !== '' ? error : fallback));
