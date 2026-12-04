export const FRAME_HEADER_BYTES = 5;

export type Frame = { readonly type: number; readonly payload: Uint8Array };

export type FrameReader = { push(chunk: Uint8Array): Frame[] };

export class FrameTooLargeError extends Error {
  readonly length: number;
  readonly maxBytes: number;

  constructor(length: number, maxBytes: number) {
    super(`a frame announces ${length} bytes, more than the maximum of ${maxBytes}`);
    this.name = 'FrameTooLargeError';
    this.length = length;
    this.maxBytes = maxBytes;
  }
}

export const encodeFrame = (type: number, payload: Uint8Array): Uint8Array => {
  const frame = new Uint8Array(FRAME_HEADER_BYTES + payload.length);
  frame[0] = type;
  new DataView(frame.buffer).setUint32(1, payload.length, false);
  frame.set(payload, FRAME_HEADER_BYTES);
  return frame;
};

const joined = (left: Uint8Array, right: Uint8Array): Uint8Array => {
  if (left.length === 0) return right;
  const out = new Uint8Array(left.length + right.length);
  out.set(left, 0);
  out.set(right, left.length);
  return out;
};

export const createFrameReader = (maxPayloadBytes: number): FrameReader => {
  let pending: Uint8Array = new Uint8Array(0);
  return {
    push: (chunk) => {
      pending = joined(pending, chunk);
      const frames: Frame[] = [];
      let offset = 0;
      while (pending.length - offset >= FRAME_HEADER_BYTES) {
        const header = new DataView(pending.buffer, pending.byteOffset + offset, FRAME_HEADER_BYTES);
        const length = header.getUint32(1, false);
        if (length > maxPayloadBytes) throw new FrameTooLargeError(length, maxPayloadBytes);
        const end = offset + FRAME_HEADER_BYTES + length;
        if (pending.length < end) break;
        frames.push({ type: header.getUint8(0), payload: pending.slice(offset + FRAME_HEADER_BYTES, end) });
        offset = end;
      }
      pending = pending.slice(offset);
      return frames;
    },
  };
};
