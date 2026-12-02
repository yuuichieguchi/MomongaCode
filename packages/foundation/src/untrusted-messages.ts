import { JsonDepthError, checkJsonDepth } from './json-depth.ts';

export const UNTRUSTED_MESSAGE_MAX_BYTES = 16 * 1024 * 1024;

const UNTRUSTED_STDERR_TAIL_BYTES = 64 * 1024;

const TOO_DEEP_CODE = -32603;

export const keptStderrTail = (tail: Buffer, chunk: Buffer): Buffer => {
  const combined = Buffer.concat([tail, chunk]);
  return combined.length > UNTRUSTED_STDERR_TAIL_BYTES ? Buffer.from(combined.subarray(combined.length - UNTRUSTED_STDERR_TAIL_BYTES)) : combined;
};

export const tooDeepReason = (message: unknown): string | undefined => {
  try {
    checkJsonDepth(message);
    return undefined;
  } catch (error) {
    if (!(error instanceof JsonDepthError)) throw error;
    return error.message;
  }
};

export const tooDeepRefusal = <Id>(id: Id, sender: string, reason: string): { readonly jsonrpc: '2.0'; readonly id: Id; readonly error: { readonly code: number; readonly message: string } } => ({
  jsonrpc: '2.0',
  id,
  error: { code: TOO_DEEP_CODE, message: `${sender} sent a message that is too deep: ${reason}` },
});
