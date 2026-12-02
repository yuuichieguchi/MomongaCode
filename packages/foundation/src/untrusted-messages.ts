export const UNTRUSTED_MESSAGE_MAX_BYTES = 16 * 1024 * 1024;

const UNTRUSTED_STDERR_TAIL_BYTES = 64 * 1024;

const TOO_DEEP_CODE = -32603;

export const keptStderrTail = (tail: Buffer, chunk: Buffer): Buffer => {
  const combined = Buffer.concat([tail, chunk]);
  return combined.length > UNTRUSTED_STDERR_TAIL_BYTES ? Buffer.from(combined.subarray(combined.length - UNTRUSTED_STDERR_TAIL_BYTES)) : combined;
};

export const tooDeepRefusal = <Id>(id: Id, sender: string, reason: string): { readonly jsonrpc: '2.0'; readonly id: Id; readonly error: { readonly code: number; readonly message: string } } => ({
  jsonrpc: '2.0',
  id,
  error: { code: TOO_DEEP_CODE, message: `${sender} sent a message that is too deep: ${reason}` },
});

const NEWLINE = 0x0a;

export type UntrustedLines = { readonly lines: readonly string[]; readonly overLimit: boolean };

export type UntrustedLineSplitter = { push(chunk: Uint8Array): UntrustedLines; clear(): void };

export const untrustedLineSplitter = (): UntrustedLineSplitter => {
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  const clear = (): void => {
    pending = [];
    pendingBytes = 0;
  };
  const push = (chunk: Uint8Array): UntrustedLines => {
    const lines: string[] = [];
    let rest = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    for (;;) {
      const index = rest.indexOf(NEWLINE);
      const lineBytes = pendingBytes + (index === -1 ? rest.length : index);
      if (lineBytes > UNTRUSTED_MESSAGE_MAX_BYTES) {
        clear();
        return { lines, overLimit: true };
      }
      if (index === -1) {
        pending.push(rest);
        pendingBytes += rest.length;
        return { lines, overLimit: false };
      }
      lines.push(Buffer.concat([...pending, rest.subarray(0, index)]).toString('utf8').replace(/\r$/, ''));
      clear();
      rest = rest.subarray(index + 1);
    }
  };
  return { push, clear };
};
