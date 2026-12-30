import { sha256Hex } from '@momonga/foundation';
import { EDIT_TOOL_NAME, READ_TOOL_NAME } from '@momonga/protocol';
import type { FileSystem } from '@momonga/foundation';
import { writerChildOf } from './file-writer.ts';
import { defineTool, ToolExecutionError } from '../types.ts';
import type { PreconditionContext } from '../types.ts';
import { NotUtf8Error, assertReadAndUnchanged, assertSameLocation, looksBinary, readUtf8File, regularFileProblem, updateLedgerAfterWrite, sha256OfFile, statIfExists, writeFileAtomically } from './files.ts';
import { diffOfReplacements } from './applied-diff.ts';
import { computeNormalizedReplacement, lineAtOffset } from './edit-match.ts';
import type { EditReplacement } from './edit-match.ts';
import { numberedLines, splitLines } from './format.ts';
import { accessedPathOf, canonicalPathOf, resolvedPathOf, shownPath } from './paths.ts';
import { approvalOfPreparedWrite, parsePreparedWrite, reconcileWrite } from './prepared.ts';
import { postWriteDiagnosticsSuffix } from './lsp.ts';
import type { PreparedWrite } from './prepared.ts';

type EditInput = { file_path: string; old_string: string; new_string: string; replace_all?: boolean };

const CONTEXT_LINES = 4;

const snippetOf = (replacement: EditReplacement): string => {
  const lines = splitLines(replacement.updated);
  const firstLine = lineAtOffset(replacement.updated, replacement.firstStart);
  const lastLine = lineAtOffset(replacement.updated, Math.max(replacement.firstStart, replacement.lastEnd - 1));
  const from = Math.max(1, firstLine - CONTEXT_LINES);
  const to = Math.min(lines.length, lastLine + CONTEXT_LINES);
  return numberedLines(lines.slice(from - 1, to), from);
};

const editableTextOf = (files: Pick<FileSystem, 'readFile'>, file: string, shown: string): Promise<string> =>
  readUtf8File(files, file).catch((error: unknown) => {
    if (error instanceof NotUtf8Error) throw new ToolExecutionError(`${shown} is not UTF-8 text and cannot be edited as text; its encoding is not guessed`);
    throw error;
  });

type PlannedEdit = { path: string; preHash: string; postHash: string; text: string; replacement: EditReplacement };

const planEdit = async (input: EditInput, ctx: PreconditionContext): Promise<PlannedEdit> => {
  if (input.old_string === '') throw new ToolExecutionError('old_string must not be empty; use Write to create or replace a file');
  if (input.old_string === input.new_string) throw new ToolExecutionError('old_string and new_string are identical; nothing to change');
  const target = await canonicalPathOf(ctx, 'file_path', input.file_path);
  const shown = await shownPath(ctx, resolvedPathOf(ctx, input.file_path));
  const stat = await statIfExists(ctx.files, target);
  if (stat === undefined) throw new ToolExecutionError(`File does not exist: ${shown}`);
  if (stat.isDirectory()) throw new ToolExecutionError(`${shown} is a directory, not a file`);
  const problem = regularFileProblem(stat, shown);
  if (problem !== undefined) throw new ToolExecutionError(problem);
  if (await looksBinary(ctx.files, target)) throw new ToolExecutionError(`${shown} is a binary file and cannot be edited as text`);
  const text = await editableTextOf(ctx.files, target, shown);
  const preHash = await assertReadAndUnchanged(ctx.files, ctx.session, target, shown);
  const replacement = computeNormalizedReplacement(text, input, shown);
  return { path: target, preHash, postHash: sha256Hex(replacement.updated), text, replacement };
};

const prepareEdit = async (input: EditInput, ctx: PreconditionContext): Promise<PreparedWrite> => {
  const { path, preHash, postHash, text, replacement } = await planEdit(input, ctx);
  return { path, preHash, postHash, diff: diffOfReplacements(text, replacement.replaced) };
};

export const editTool = defineTool<EditInput>({
  name: EDIT_TOOL_NAME,
  companionOf: READ_TOOL_NAME,
  description:
    'Replaces text in an existing file. file_path may be absolute or relative; a relative path is resolved against the working directory. The file must have been read with Read first and must be unchanged since. old_string must match exactly once (include surrounding context to make it unique) unless replace_all is true.',
  conciseDescription:
    'Replaces text in a file you have Read and that is unchanged since. A relative file_path is resolved against the working directory. old_string must match exactly once unless replace_all is true.',
  conciseParameterDescriptions: {
    file_path: 'File to modify; a relative path is resolved against the working directory',
    old_string: 'Exact text to replace',
    new_string: 'Replacement text',
    replace_all: 'Replace every occurrence',
  },
  kind: 'edit',
  sideEffect: 'write',
  subjectKind: 'path',
  inputSchema: {
    type: 'object',
    properties: {
      file_path: { type: 'string', description: 'Path of the file to modify; a relative path is resolved against the working directory' },
      old_string: { type: 'string', description: 'Exact text to replace' },
      new_string: { type: 'string', description: 'Replacement text' },
      replace_all: { type: 'boolean', description: 'Replace every occurrence of old_string' },
    },
    required: ['file_path', 'old_string', 'new_string'],
    additionalProperties: false,
  },
  timeoutMs: 30_000,
  title: async (input, ctx) => `Edit ${await shownPath(ctx, await accessedPathOf(ctx, input.file_path))}`,
  locations: (input, ctx) => [{ path: resolvedPathOf(ctx, input.file_path) }],
  subject: (input, ctx) => ({ kind: 'path', tool: EDIT_TOOL_NAME, paths: [resolvedPathOf(ctx, input.file_path)], access: 'write' }),
  approval: async (input, ctx) => approvalOfPreparedWrite(await prepareEdit(input, ctx)),
  prepare: prepareEdit,
  execute: async (input, ctx, prepared) => {
    const plan = parsePreparedWrite(prepared);
    const requested = resolvedPathOf(ctx, input.file_path);
    const shown = await shownPath(ctx, requested);
    await assertSameLocation(ctx, requested, plan.path, await canonicalPathOf(ctx, 'file_path', input.file_path));
    const stat = await statIfExists(ctx.files, plan.path);
    const problem = stat === undefined ? undefined : regularFileProblem(stat, shown);
    if (problem !== undefined) throw new ToolExecutionError(problem);
    if (stat === undefined || (await sha256OfFile(ctx.files, plan.path)) !== plan.preHash) {
      throw new ToolExecutionError(`${shown} has changed since it was last read; Read it again before modifying it`);
    }
    const original = await editableTextOf(ctx.files, plan.path, shown);
    const replacement = computeNormalizedReplacement(original, input, shown);
    if (sha256Hex(replacement.updated) !== plan.postHash) throw new ToolExecutionError('Edit result does not match the prepared state');
    const warning = await writeFileAtomically({
      writer: writerChildOf(ctx),
      scope: ctx,
      target: plan.path,
      requestedPath: requested,
      content: replacement.updated,
      mode: stat.mode & 0o777,
      lock: ctx.kernelLock,
      onRenamed: () => updateLedgerAfterWrite(ctx.files, ctx.session, plan.path, plan.postHash),
    });
    const diagSuffix = await postWriteDiagnosticsSuffix(ctx.lsp, plan.path, replacement.updated, ctx.session.cwd, ctx.signal);
    const blastSuffix =
      ctx.postWriteBlastRadius === undefined
        ? ''
        : await ctx
            .postWriteBlastRadius({
              filePath: plan.path,
              preContent: original,
              postContent: replacement.updated,
              cwd: ctx.session.cwd,
              ...(ctx.lsp === undefined ? {} : { lsp: ctx.lsp }),
              signal: ctx.signal,
            })
            .catch(() => '');
    const strategyNote =
      replacement.strategy === 'trailing_whitespace' || replacement.strategy === 'indent_shifted'
        ? `\nMatched with normalized whitespace (${replacement.strategy}).`
        : '';
    return {
      status: 'completed',
      output: `The file ${shown} has been updated. Here is the result of running cat -n on a snippet of the edited file:\n${snippetOf(replacement)}${strategyNote}${warning === undefined ? '' : `\n${warning}`}${diagSuffix}${blastSuffix}`,
      files: [{ path: plan.path, sha256: plan.postHash, access: 'write' }],
      ...plan.diff,
    };
  },
  reconcile: async (input, record, ctx) => reconcileWrite(record, EDIT_TOOL_NAME, ctx, resolvedPathOf(ctx, input.file_path)),
});
