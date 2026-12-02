import { describe, expect, it } from 'vitest';
import { FRAME_HEADER_BYTES, FrameTooLargeError, createFrameReader, encodeFrame } from '@momonga/terminal';

const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values);

const asPlain = (frames: ReadonlyArray<{ type: number; payload: Uint8Array }>): Array<{ type: number; payload: number[] }> => frames.map((frame) => ({ type: frame.type, payload: [...frame.payload] }));

describe('relay frames: type u8, length u32 big-endian, payload', () => {
  it('has a five-byte header', () => {
    expect(FRAME_HEADER_BYTES).toBe(5);
  });

  it('encodes the type, the big-endian length and the payload', () => {
    expect([...encodeFrame(7, bytes(1, 2, 3))]).toEqual([7, 0, 0, 0, 3, 1, 2, 3]);
  });

  it('encodes a zero-length payload as a bare header', () => {
    expect([...encodeFrame(3, new Uint8Array(0))]).toEqual([3, 0, 0, 0, 0]);
  });

  it('writes every byte of the length in big-endian order', () => {
    const frame = encodeFrame(1, new Uint8Array(0x010203));
    expect([...frame.subarray(0, 5)]).toEqual([1, 0, 1, 2, 3]);
    expect(frame.length).toBe(5 + 0x010203);
  });

  it('reads one whole frame from one chunk', () => {
    expect(asPlain(createFrameReader(1024).push(bytes(2, 0, 0, 0, 2, 9, 8)))).toEqual([{ type: 2, payload: [9, 8] }]);
  });

  it('reads many frames from one chunk, in order, zero-length ones included', () => {
    const chunk = bytes(1, 0, 0, 0, 1, 65, 3, 0, 0, 0, 0, 2, 0, 0, 0, 2, 66, 67);
    expect(asPlain(createFrameReader(1024).push(chunk))).toEqual([
      { type: 1, payload: [65] },
      { type: 3, payload: [] },
      { type: 2, payload: [66, 67] },
    ]);
  });

  it('reads the same frames when the stream is split at every byte boundary', () => {
    const stream = bytes(1, 0, 0, 0, 3, 10, 11, 12, 4, 0, 0, 0, 0, 2, 0, 0, 0, 1, 99);
    const expected = [
      { type: 1, payload: [10, 11, 12] },
      { type: 4, payload: [] },
      { type: 2, payload: [99] },
    ];
    for (let cut = 0; cut <= stream.length; cut += 1) {
      const reader = createFrameReader(1024);
      const frames = [...reader.push(stream.slice(0, cut)), ...reader.push(stream.slice(cut))];
      expect(asPlain(frames), `cut at ${cut}`).toEqual(expected);
    }
    const reader = createFrameReader(1024);
    const oneByOne = [...stream].flatMap((value) => reader.push(bytes(value)));
    expect(asPlain(oneByOne)).toEqual(expected);
  });

  it('returns nothing until a frame is complete', () => {
    const reader = createFrameReader(1024);
    expect(reader.push(bytes(1, 0, 0))).toEqual([]);
    expect(reader.push(bytes(0, 2, 5))).toEqual([]);
    expect(asPlain(reader.push(bytes(6)))).toEqual([{ type: 1, payload: [5, 6] }]);
  });

  it('gives payloads that stay intact after later chunks are pushed', () => {
    const reader = createFrameReader(1024);
    const [first] = reader.push(bytes(1, 0, 0, 0, 2, 1, 2, 1, 0));
    reader.push(bytes(0, 0, 2, 7, 7));
    expect([...(first?.payload ?? [])]).toEqual([1, 2]);
  });

  it('accepts a payload of exactly the maximum', () => {
    const reader = createFrameReader(4);
    expect(asPlain(reader.push(bytes(1, 0, 0, 0, 4, 1, 2, 3, 4)))).toEqual([{ type: 1, payload: [1, 2, 3, 4] }]);
  });

  it('throws FrameTooLargeError on a header announcing more than the maximum, before the payload arrives', () => {
    const reader = createFrameReader(4);
    expect(() => reader.push(bytes(1, 0, 0, 0, 5))).toThrow(FrameTooLargeError);
  });

  it('throws FrameTooLargeError when the length has its high byte set', () => {
    expect(() => createFrameReader(1_048_576).push(bytes(1, 0x80, 0, 0, 0))).toThrow(FrameTooLargeError);
  });
});
