import { createHash } from 'node:crypto';
import { defineTool, ToolExecutionError, ToolInputError } from '../types.ts';
import { PROMPT_IMAGE_MAX_BYTES, READ_TOOL_NAME, imageMediaTypeOf } from '@momonga/protocol';
import type { ImageMediaType } from '@momonga/protocol';
import type { ToolContext, ToolResult } from '../types.ts';
import type { ReadHandle } from '@momonga/foundation';
import { BINARY_SNIFF_BYTES, FILE_READ_PAGE_BYTES, NotUtf8Error, filesOfHandle, isLinkRefusal, isMissing, openWithoutFollowing, recordInLedger, regularFileProblem, scanLines } from './files.ts';
import { pageToFit } from '../paging.ts';
import { DEFAULT_LINE_LIMIT, MAX_LINE_CHARS, pageNumberedLines, pastEndMessage } from './format.ts';
import { accessedPathOf, resolvedPathOf, shownPath } from './paths.ts';

type ReadInput = { file_path: string; offset?: number; limit?: number };

export const readTool = defineTool<ReadInput>({
  name: READ_TOOL_NAME,
  tier: 'essential',
  description: `Reads a text file or local image (PNG, JPEG, GIF, WebP) from the filesystem. file_path may be absolute or relative; a relative path is resolved against the working directory. For UTF-8 text files, returns at most ${DEFAULT_LINE_LIMIT} lines by default in cat -n format; use offset (1-based line) and limit to page through large files, cutting lines longer than ${MAX_LINE_CHARS} characters. Local images up to 8 MiB are returned directly when the current model supports image input (text paging parameters are ignored for images). Non-image binary files and files that are not UTF-8 text are refused.`,
  conciseDescription: `Reads a text file or local image (PNG, JPEG, GIF, WebP up to 8 MiB when image input is supported). A relative file_path is resolved against the working directory; pages text with offset and limit. Non-image binaries are refused.`,
  conciseParameterDescriptions: {
    file_path: 'File to read; a relative path is resolved against the working directory',
    offset: 'First line, 1-based',
    limit: 'Number of lines',
  },
  kind: 'read',
  sideEffect: 'read_only',
  inputSchema: {
    type: 'object',
    properties: {
      file_path: { type: 'string', description: 'Path of the file to read; a relative path is resolved against the working directory' },
      offset: { type: 'integer', minimum: 1, description: 'Line number to start reading from (1-based)' },
      limit: { type: 'integer', minimum: 1, description: 'Number of lines to read' },
    },
    required: ['file_path'],
    additionalProperties: false,
  },
  pagesOutput: true,
  timeoutMs: 30_000,
  title: async (input, ctx) => `Read ${await shownPath(ctx, await accessedPathOf(ctx, input.file_path))}`,
  locations: (input, ctx) => [{ path: resolvedPathOf(ctx, input.file_path), ...(input.offset === undefined ? {} : { line: input.offset }) }],
  subject: (input, ctx) => ({ kind: 'path', tool: READ_TOOL_NAME, paths: [resolvedPathOf(ctx, input.file_path)], access: 'read' }),
  execute: async (input, ctx) => {
    const shown = await shownPath(ctx, resolvedPathOf(ctx, input.file_path));
    const canonical = ctx.decidedPaths?.[0];
    if (canonical === undefined) throw new ToolInputError(`file_path cannot be resolved to a real location: ${shown}`);
    let handle: ReadHandle;
    try {
      handle = await openWithoutFollowing(ctx.files, canonical);
    } catch (error) {
      if (isMissing(error)) throw new ToolExecutionError(`File does not exist: ${shown}`);
      if (isLinkRefusal(error)) throw new ToolExecutionError(`${shown} became a link after its read was decided, so it is not read; retry the call`);
      throw error;
    }
    try {
      return await readThrough(handle, canonical, shown, input, ctx);
    } finally {
      await handle.close();
    }
  },
});

const readImageBytes = async (handle: ReadHandle, head: Buffer, shown: string, signal: AbortSignal): Promise<Buffer> => {
  const chunks: Buffer[] = [head];
  let total = head.length;
  let position = head.length;
  const page = Buffer.alloc(FILE_READ_PAGE_BYTES);
  for (;;) {
    if (signal.aborted) throw signal.reason;
    const bytesRead = await handle.readAt(page, position);
    if (bytesRead === 0) break;
    total += bytesRead;
    if (total > PROMPT_IMAGE_MAX_BYTES) {
      throw new ToolExecutionError(`${shown} exceeds the ${PROMPT_IMAGE_MAX_BYTES}-byte maximum for images`);
    }
    chunks.push(Buffer.from(page.subarray(0, bytesRead)));
    position += bytesRead;
  }
  return Buffer.concat(chunks, total);
};

const readImageThrough = async (
  handle: ReadHandle,
  head: Buffer,
  mediaType: ImageMediaType,
  size: number,
  canonical: string,
  shown: string,
  input: ReadInput,
  ctx: ToolContext,
): Promise<ToolResult> => {
  if (ctx.imageInput !== true) {
    throw new ToolExecutionError(`Cannot read image ${shown}: the current model does not support image input (capabilities.imageInput is false)`);
  }
  if (size > PROMPT_IMAGE_MAX_BYTES) {
    throw new ToolExecutionError(`${shown} is ${size} bytes, which exceeds the ${PROMPT_IMAGE_MAX_BYTES}-byte maximum for images`);
  }
  const bytes = await readImageBytes(handle, head, shown, ctx.signal);
  const confirmed = imageMediaTypeOf(bytes);
  if (confirmed === undefined) {
    throw new ToolExecutionError(`${shown} changed while reading and is no longer a supported PNG, JPEG, GIF, or WebP image`);
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  await recordInLedger(ctx.files, ctx.session, canonical, sha256);
  const pagingNote =
    input.offset !== undefined || input.limit !== undefined
      ? '\nNote: text paging parameters are ignored for images.'
      : '';
  return {
    status: 'completed',
    output: `Image read: ${shown} (${confirmed}, ${bytes.length} bytes, sha256:${sha256.slice(0, 12)})${pagingNote}`,
    images: [{ mediaType: confirmed, data: bytes.toString('base64') }],
    files: [{ path: canonical, sha256, access: 'read' as const }],
  };
};

const readThrough = async (handle: ReadHandle, canonical: string, shown: string, input: ReadInput, ctx: ToolContext): Promise<ToolResult> => {
  const stat = await handle.stat();
  if (stat.isDirectory()) {
    throw new ToolExecutionError(`${shown} is a directory, not a file; use Glob to find files or Bash with ls to list it`);
  }
  const problem = regularFileProblem(stat, shown);
  if (problem !== undefined) throw new ToolExecutionError(problem);
  const headBuf = Buffer.alloc(BINARY_SNIFF_BYTES);
  const headRead = await handle.readAt(headBuf, 0);
  const head = headBuf.subarray(0, headRead);
  const mediaType = imageMediaTypeOf(head);
  if (mediaType !== undefined) {
    return readImageThrough(handle, Buffer.from(head), mediaType, stat.size, canonical, shown, input, ctx);
  }
  if (head.includes(0)) {
    throw new ToolExecutionError(`${shown} is a binary file (${stat.size} bytes) and cannot be read as text`);
  }
  const offset = input.offset ?? 1;
  const lastLine = offset + (input.limit ?? DEFAULT_LINE_LIMIT) - 1;
  const selected: string[] = [];
  const scan = await scanLines(
    filesOfHandle(handle),
    canonical,
    (line, lineNumber) => {
      if (lineNumber >= offset && lineNumber <= lastLine) selected.push(line);
    },
    ctx.signal,
  ).catch((error: unknown) => {
    if (error instanceof NotUtf8Error) throw new ToolExecutionError(`${shown} is not UTF-8 text (${stat.size} bytes) and cannot be read as text; its encoding is not guessed`);
    throw error;
  });
  await recordInLedger(ctx.files, ctx.session, canonical, scan.sha256);
  const files = [{ path: canonical, sha256: scan.sha256, access: 'read' as const }];
  if (scan.totalLines === 0) return { status: 'completed', output: '(file is empty)', files };
  if (offset > scan.totalLines) return { status: 'completed', output: pastEndMessage(offset, 'file', scan.totalLines), files };
  return { status: 'completed', output: await pageToFit(ctx.outputFit, (budget) => pageNumberedLines(selected, offset, scan.totalLines, budget)), files };
};
