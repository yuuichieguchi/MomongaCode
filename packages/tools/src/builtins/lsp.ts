import type { ReadHandle } from '@momonga/foundation';
import { LSP_TOOL_NAME, READ_TOOL_NAME } from '@momonga/protocol';
import {
  formatLspQueryResult,
  formatPostWriteDiagnostics,
  LSP_OPERATIONS,
  POSITION_LSP_OPERATIONS,
} from '../lsp/index.ts';
import type { LspHost, LspOperation } from '../lsp/index.ts';
import { defineTool, ToolExecutionError, ToolInputError } from '../types.ts';
import {
  FILE_READ_PAGE_BYTES,
  handleLooksBinary,
  isLinkRefusal,
  isMissing,
  NotUtf8Error,
  openWithoutFollowing,
  regularFileProblem,
} from './files.ts';
import { accessedPathOf, resolvedPathOf, shownPath } from './paths.ts';

export const LSP_TOOL_TIMEOUT_MS = 30_000;

export type LspToolInput = {
  operation: LspOperation;
  filePath: string;
  line?: number;
  character?: number;
  query?: string;
};

const readHandleUtf8 = async (handle: ReadHandle, shown: string, signal: AbortSignal): Promise<string> => {
  const stat = await handle.stat();
  if (stat.isDirectory()) {
    throw new ToolExecutionError(`${shown} is a folder, not a file`);
  }
  const problem = regularFileProblem(stat, shown);
  if (problem !== undefined) throw new ToolExecutionError(problem);
  if (await handleLooksBinary(handle)) {
    throw new ToolExecutionError(`${shown} is a binary file (${stat.size} bytes) and cannot be inspected with LSP`);
  }
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const page = Buffer.alloc(FILE_READ_PAGE_BYTES);
  let position = 0;
  let text = '';
  for (;;) {
    if (signal.aborted) throw signal.reason;
    const bytesRead = await handle.readAt(page, position);
    if (bytesRead === 0) break;
    try {
      text += decoder.decode(page.subarray(0, bytesRead), { stream: true });
    } catch (error) {
      if (error instanceof TypeError) throw new NotUtf8Error();
      throw error;
    }
    position += bytesRead;
  }
  try {
    text += decoder.decode();
  } catch (error) {
    if (error instanceof TypeError) throw new NotUtf8Error();
    throw error;
  }
  return text;
};

const validateInput = (input: LspToolInput): void => {
  if (!LSP_OPERATIONS.includes(input.operation)) {
    throw new ToolInputError(`Invalid LSP operation ${JSON.stringify(input.operation)}; expected one of: ${LSP_OPERATIONS.join(', ')}`);
  }
  if (typeof input.filePath !== 'string' || input.filePath.trim() === '') {
    throw new ToolInputError('filePath must be a non-empty file path');
  }
  if (POSITION_LSP_OPERATIONS.has(input.operation)) {
    if (!Number.isInteger(input.line) || (input.line ?? 0) < 1) {
      throw new ToolInputError(`line must be a 1-based positive integer for ${input.operation}`);
    }
    if (!Number.isInteger(input.character) || (input.character ?? 0) < 1) {
      throw new ToolInputError(`character must be a 1-based positive integer for ${input.operation}`);
    }
  }
};

export const postWriteDiagnosticsSuffix = async (
  lsp: LspHost | undefined,
  filePath: string,
  content: string,
  cwd: string,
  signal: AbortSignal,
): Promise<string> => {
  if (lsp === undefined) return '';
  try {
    const diagnostics = await lsp.diagnosticsAfterWrite(filePath, content, signal);
    return formatPostWriteDiagnostics(diagnostics, cwd);
  } catch {
    return '';
  }
};

export const lspTool = defineTool<LspToolInput>({
  name: LSP_TOOL_NAME,
  tier: 'common',
  kind: 'read',
  sideEffect: 'read_only',
  description:
    'Queries a configured or auto-detected Language Server Protocol (LSP) server for semantic code intelligence: goToDefinition, findReferences, hover, documentSymbol, workspaceSymbol, goToImplementation, prepareCallHierarchy, incomingCalls, outgoingCalls, and diagnostics. filePath may be absolute or relative; a relative path is resolved against the working folder. line and character are 1-based UTF-16 coordinates and are required for position-based operations.',
  conciseDescription:
    'Queries a language server (LSP) for definition, references, hover, symbols, implementation, call hierarchy, or diagnostics. A relative filePath is resolved against the working folder; line and character are 1-based.',
  conciseParameterDescriptions: {
    operation: 'LSP operation to execute',
    filePath: 'Source file; a relative path is resolved against the working folder',
    line: '1-based line number',
    character: '1-based character offset',
    query: 'Optional filter for workspaceSymbol',
  },
  inputSchema: {
    type: 'object',
    properties: {
      operation: {
        type: 'string',
        enum: [...LSP_OPERATIONS],
        description: `LSP operation to execute (${LSP_OPERATIONS.join(', ')})`,
      },
      filePath: {
        type: 'string',
        description: 'Path of the source file to inspect; a relative path is resolved against the working folder',
      },
      line: {
        type: 'integer',
        minimum: 1,
        description: '1-based line number in the file (required for position-based operations)',
      },
      character: {
        type: 'integer',
        minimum: 1,
        description: '1-based UTF-16 character offset on the line (required for position-based operations)',
      },
      query: {
        type: 'string',
        description: 'Optional symbol query filter used by workspaceSymbol',
      },
    },
    required: ['operation', 'filePath'],
    additionalProperties: false,
  },
  timeoutMs: LSP_TOOL_TIMEOUT_MS,
  title: async (input, ctx) => `LSP ${input.operation} ${await shownPath(ctx, await accessedPathOf(ctx, input.filePath))}`,
  locations: (input, ctx) => [
    { path: resolvedPathOf(ctx, input.filePath), ...(input.line === undefined ? {} : { line: input.line }) },
  ],
  subject: (input, ctx) => ({
    kind: 'path',
    tool: READ_TOOL_NAME,
    paths: [resolvedPathOf(ctx, input.filePath)],
    access: 'read',
  }),
  execute: async (input, ctx) => {
    validateInput(input);
    const shown = await shownPath(ctx, resolvedPathOf(ctx, input.filePath));
    const canonical = ctx.decidedPaths?.[0];
    if (canonical === undefined) {
      throw new ToolInputError(`filePath cannot be resolved to a real location: ${shown}`);
    }
    if (ctx.lsp === undefined) {
      throw new ToolExecutionError('LSP host is not configured in this session');
    }
    let handle: ReadHandle;
    try {
      handle = await openWithoutFollowing(ctx.files, canonical);
    } catch (error) {
      if (isMissing(error)) throw new ToolExecutionError(`File does not exist: ${shown}`);
      if (isLinkRefusal(error)) throw new ToolExecutionError(`${shown} became a link after its read was decided, so it is not read; retry the call`);
      throw error;
    }
    let text: string;
    try {
      text = await readHandleUtf8(handle, shown, ctx.signal);
    } catch (error) {
      if (error instanceof NotUtf8Error) {
        throw new ToolExecutionError(`${shown} is not UTF-8 text and cannot be inspected with LSP`);
      }
      throw error;
    } finally {
      await handle.close();
    }
    const result = await ctx.lsp.query(
      {
        operation: input.operation,
        filePath: canonical,
        text,
        ...(input.line === undefined ? {} : { line: input.line }),
        ...(input.character === undefined ? {} : { character: input.character }),
        ...(input.query === undefined ? {} : { query: input.query }),
      },
      ctx.signal,
    );
    return {
      status: 'completed',
      output: formatLspQueryResult(result, shown, ctx.session.cwd, input.line, input.character),
    };
  },
});
