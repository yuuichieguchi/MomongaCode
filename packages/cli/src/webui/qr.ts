// Pure TypeScript QR Code encoder (Byte mode, Versions 1..10, Error Correction L).

type VersionSpec = {
  readonly version: number;
  readonly size: number;
  readonly totalCodewords: number;
  readonly ecCodewordsPerBlock: number;
  readonly group1Blocks: number;
  readonly group1Data: number;
  readonly group2Blocks: number;
  readonly group2Data: number;
  readonly alignmentCenters: readonly number[];
};

const VERSIONS: readonly VersionSpec[] = [
  { version: 1, size: 21, totalCodewords: 26, ecCodewordsPerBlock: 7, group1Blocks: 1, group1Data: 19, group2Blocks: 0, group2Data: 0, alignmentCenters: [] },
  { version: 2, size: 25, totalCodewords: 44, ecCodewordsPerBlock: 10, group1Blocks: 1, group1Data: 34, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 18] },
  { version: 3, size: 29, totalCodewords: 70, ecCodewordsPerBlock: 15, group1Blocks: 1, group1Data: 55, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 22] },
  { version: 4, size: 33, totalCodewords: 100, ecCodewordsPerBlock: 20, group1Blocks: 1, group1Data: 80, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 26] },
  { version: 5, size: 37, totalCodewords: 134, ecCodewordsPerBlock: 26, group1Blocks: 1, group1Data: 108, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 30] },
  { version: 6, size: 41, totalCodewords: 172, ecCodewordsPerBlock: 18, group1Blocks: 2, group1Data: 68, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 34] },
  { version: 7, size: 45, totalCodewords: 196, ecCodewordsPerBlock: 20, group1Blocks: 2, group1Data: 78, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 22, 38] },
  { version: 8, size: 49, totalCodewords: 242, ecCodewordsPerBlock: 24, group1Blocks: 2, group1Data: 97, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 24, 42] },
  { version: 9, size: 53, totalCodewords: 292, ecCodewordsPerBlock: 30, group1Blocks: 2, group1Data: 116, group2Blocks: 0, group2Data: 0, alignmentCenters: [6, 26, 46] },
  { version: 10, size: 57, totalCodewords: 346, ecCodewordsPerBlock: 18, group1Blocks: 2, group1Data: 68, group2Blocks: 2, group2Data: 69, alignmentCenters: [6, 28, 50] },
];

const totalDataCodewords = (spec: VersionSpec): number => spec.group1Blocks * spec.group1Data + spec.group2Blocks * spec.group2Data;

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if ((x & 0x100) !== 0) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255]!;
})();

const gfMul = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!);

const rsGenerator = (degree: number): Uint8Array => {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j += 1) {
      next[j] = (next[j]! ^ poly[j]!) & 0xff;
      next[j + 1] = (next[j + 1]! ^ gfMul(poly[j]!, root)) & 0xff;
    }
    poly = next;
  }
  return poly;
};

const rsRemainder = (data: readonly number[], ecCount: number): number[] => {
  const gen = rsGenerator(ecCount);
  const work = new Uint8Array(data.length + ecCount);
  work.set(data);
  for (let i = 0; i < data.length; i += 1) {
    const factor = work[i]!;
    if (factor === 0) continue;
    for (let j = 0; j < gen.length; j += 1) {
      work[i + j] = (work[i + j]! ^ gfMul(gen[j]!, factor)) & 0xff;
    }
  }
  return Array.from(work.subarray(data.length));
};

const chooseVersion = (byteLength: number): VersionSpec => {
  for (const spec of VERSIONS) {
    const countBits = spec.version <= 9 ? 8 : 16;
    const capacityBits = totalDataCodewords(spec) * 8;
    const neededBits = 4 + countBits + byteLength * 8;
    if (neededBits <= capacityBits) return spec;
  }
  throw new Error(`QR payload is too long (${byteLength} bytes; maximum supported is 271 bytes)`);
};

const pushBits = (bits: number[], value: number, count: number): void => {
  for (let shift = count - 1; shift >= 0; shift -= 1) bits.push((value >>> shift) & 1);
};

const buildCodewords = (bytes: Uint8Array, spec: VersionSpec): number[] => {
  const dataCapacity = totalDataCodewords(spec);
  const bits: number[] = [];
  pushBits(bits, 0b0100, 4); // Byte mode
  pushBits(bits, bytes.length, spec.version <= 9 ? 8 : 16);
  for (const byte of bytes) pushBits(bits, byte, 8);
  const maxBits = dataCapacity * 8;
  const terminator = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < terminator; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let b = 0; b < 8; b += 1) byte = (byte << 1) | (bits[i + b] ?? 0);
    data.push(byte);
  }
  const pads = [0xec, 0x11];
  let padIndex = 0;
  while (data.length < dataCapacity) {
    data.push(pads[padIndex]!);
    padIndex ^= 1;
  }

  const dataBlocks: number[][] = [];
  const ecBlocks: number[][] = [];
  let offset = 0;
  for (let i = 0; i < spec.group1Blocks; i += 1) {
    const block = data.slice(offset, offset + spec.group1Data);
    offset += spec.group1Data;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, spec.ecCodewordsPerBlock));
  }
  for (let i = 0; i < spec.group2Blocks; i += 1) {
    const block = data.slice(offset, offset + spec.group2Data);
    offset += spec.group2Data;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, spec.ecCodewordsPerBlock));
  }

  const interleaved: number[] = [];
  const maxDataLen = Math.max(spec.group1Data, spec.group2Data);
  for (let col = 0; col < maxDataLen; col += 1) {
    for (const block of dataBlocks) if (col < block.length) interleaved.push(block[col]!);
  }
  for (let col = 0; col < spec.ecCodewordsPerBlock; col += 1) {
    for (const block of ecBlocks) if (col < block.length) interleaved.push(block[col]!);
  }
  return interleaved;
};

type MatrixBuilder = {
  readonly size: number;
  readonly modules: boolean[][];
  readonly reserved: boolean[][];
};

const createMatrix = (size: number): MatrixBuilder => ({
  size,
  modules: Array.from({ length: size }, () => Array.from({ length: size }, () => false)),
  reserved: Array.from({ length: size }, () => Array.from({ length: size }, () => false)),
});

const setFunctionModule = (m: MatrixBuilder, row: number, col: number, dark: boolean): void => {
  if (row < 0 || col < 0 || row >= m.size || col >= m.size) return;
  m.modules[row]![col] = dark;
  m.reserved[row]![col] = true;
};

const drawFinder = (m: MatrixBuilder, top: number, left: number): void => {
  for (let dr = -1; dr <= 7; dr += 1) {
    for (let dc = -1; dc <= 7; dc += 1) {
      const r = top + dr;
      const c = left + dc;
      if (r < 0 || c < 0 || r >= m.size || c >= m.size) continue;
      const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const dark =
        inOuter &&
        (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
      setFunctionModule(m, r, c, dark);
    }
  }
};

const drawAlignment = (m: MatrixBuilder, centerRow: number, centerCol: number): void => {
  for (let dr = -2; dr <= 2; dr += 1) {
    for (let dc = -2; dc <= 2; dc += 1) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      setFunctionModule(m, centerRow + dr, centerCol + dc, dist !== 1);
    }
  }
};

const bchBits = (data: number, poly: number, dataBits: number, totalBits: number): number => {
  const shift = totalBits - dataBits;
  let rem = data << shift;
  for (let bit = totalBits - 1; bit >= shift; bit -= 1) {
    if (((rem >>> bit) & 1) !== 0) rem ^= poly << (bit - shift);
  }
  return (data << shift) | rem;
};

const drawFormatInfo = (m: MatrixBuilder, mask: number): void => {
  // EC level L = 01; bit 14 is MSB, bit 0 is LSB per ISO/IEC 18004
  const data = (0b01 << 3) | mask;
  const bits = bchBits(data, 0x537, 5, 15) ^ 0x5412;
  const bitAt = (index: number): boolean => ((bits >>> index) & 1) !== 0;

  for (let i = 0; i <= 5; i += 1) setFunctionModule(m, 8, i, bitAt(14 - i));
  setFunctionModule(m, 8, 7, bitAt(8));
  setFunctionModule(m, 8, 8, bitAt(7));
  setFunctionModule(m, 7, 8, bitAt(6));
  for (let i = 0; i <= 5; i += 1) setFunctionModule(m, 5 - i, 8, bitAt(i));

  for (let i = 0; i < 7; i += 1) setFunctionModule(m, m.size - 1 - i, 8, bitAt(14 - i));
  setFunctionModule(m, m.size - 8, 8, true);
  for (let i = 0; i < 8; i += 1) setFunctionModule(m, 8, m.size - 8 + i, bitAt(7 - i));
};

const drawVersionInfo = (m: MatrixBuilder, version: number): void => {
  if (version < 7) return;
  const bits = bchBits(version, 0x1f25, 6, 18);
  for (let i = 0; i < 18; i += 1) {
    const dark = ((bits >>> i) & 1) !== 0;
    const row = Math.floor(i / 3);
    const col = m.size - 11 + (i % 3);
    setFunctionModule(m, row, col, dark);
    setFunctionModule(m, col, row, dark);
  }
};

const placeFunctionPatterns = (m: MatrixBuilder, spec: VersionSpec): void => {
  drawFinder(m, 0, 0);
  drawFinder(m, 0, m.size - 7);
  drawFinder(m, m.size - 7, 0);

  for (let i = 8; i < m.size - 8; i += 1) {
    setFunctionModule(m, 6, i, i % 2 === 0);
    setFunctionModule(m, i, 6, i % 2 === 0);
  }

  for (const r of spec.alignmentCenters) {
    for (const c of spec.alignmentCenters) {
      if ((r === 6 && c === 6) || (r === 6 && c === m.size - 7) || (r === m.size - 7 && c === 6)) continue;
      drawAlignment(m, r, c);
    }
  }

  // Reserve format/version slots before placing data bits
  drawFormatInfo(m, 0);
  drawVersionInfo(m, spec.version);
};

const placeCodewords = (m: MatrixBuilder, codewords: readonly number[]): void => {
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let rightCol = m.size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol = 5;
    for (let step = 0; step < m.size; step += 1) {
      const row = upward ? m.size - 1 - step : step;
      for (let offset = 0; offset < 2; offset += 1) {
        const col = rightCol - offset;
        if (m.reserved[row]![col]) continue;
        const bit = bitIndex < totalBits ? ((codewords[bitIndex >>> 3]! >>> (7 - (bitIndex & 7))) & 1) !== 0 : false;
        m.modules[row]![col] = bit;
        bitIndex += 1;
      }
    }
    upward = !upward;
  }
};

const maskBit = (mask: number, r: number, c: number): boolean => {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
};

const cloneWithMask = (base: MatrixBuilder, mask: number): boolean[][] => {
  const grid = base.modules.map((row, r) =>
    row.map((val, c) => (base.reserved[r]![c] ? val : maskBit(mask, r, c) ? !val : val)),
  );
  // Apply format info for this mask on a scratch view
  const scratch: MatrixBuilder = { size: base.size, modules: grid, reserved: base.reserved.map((row) => [...row]) };
  drawFormatInfo(scratch, mask);
  return scratch.modules;
};

const penaltyOf = (grid: readonly (readonly boolean[])[]): number => {
  const n = grid.length;
  let score = 0;

  // Rule 1: adjacent same-color modules in row/col
  for (let r = 0; r < n; r += 1) {
    let runColor = grid[r]![0]!;
    let runLen = 1;
    for (let c = 1; c < n; c += 1) {
      if (grid[r]![c] === runColor) {
        runLen += 1;
        if (runLen === 5) score += 3;
        else if (runLen > 5) score += 1;
      } else {
        runColor = grid[r]![c]!;
        runLen = 1;
      }
    }
  }
  for (let c = 0; c < n; c += 1) {
    let runColor = grid[0]![c]!;
    let runLen = 1;
    for (let r = 1; r < n; r += 1) {
      if (grid[r]![c] === runColor) {
        runLen += 1;
        if (runLen === 5) score += 3;
        else if (runLen > 5) score += 1;
      } else {
        runColor = grid[r]![c]!;
        runLen = 1;
      }
    }
  }

  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r += 1) {
    for (let c = 0; c < n - 1; c += 1) {
      const color = grid[r]![c]!;
      if (grid[r]![c + 1] === color && grid[r + 1]![c] === color && grid[r + 1]![c + 1] === color) score += 3;
    }
  }

  // Rule 3: finder-like 1:1:3:1:1 patterns
  const matchFinderPattern = (line: readonly boolean[], start: number): boolean => {
    const p1 = [true, false, true, true, true, false, true, false, false, false, false];
    const p2 = [false, false, false, false, true, false, true, true, true, false, true];
    let ok1 = true;
    let ok2 = true;
    for (let k = 0; k < 11; k += 1) {
      const bit = line[start + k]!;
      if (bit !== p1[k]) ok1 = false;
      if (bit !== p2[k]) ok2 = false;
    }
    return ok1 || ok2;
  };
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c <= n - 11; c += 1) if (matchFinderPattern(grid[r]!, c)) score += 40;
  }
  for (let c = 0; c < n; c += 1) {
    const col = Array.from({ length: n }, (_, r) => grid[r]![c]!);
    for (let r = 0; r <= n - 11; r += 1) if (matchFinderPattern(col, r)) score += 40;
  }

  // Rule 4: dark ratio
  let dark = 0;
  for (const row of grid) for (const cell of row) if (cell) dark += 1;
  const pct = (dark * 100) / (n * n);
  const k = Math.floor(Math.abs(pct - 50) / 5);
  score += k * 10;
  return score;
};

export const encodeQrMatrix = (text: string): readonly (readonly boolean[])[] => {
  const bytes = new TextEncoder().encode(text);
  const spec = chooseVersion(bytes.length);
  const codewords = buildCodewords(bytes, spec);
  const builder = createMatrix(spec.size);
  placeFunctionPatterns(builder, spec);
  placeCodewords(builder, codewords);

  let bestGrid = cloneWithMask(builder, 0);
  let bestScore = penaltyOf(bestGrid);
  for (let mask = 1; mask < 8; mask += 1) {
    const candidate = cloneWithMask(builder, mask);
    const score = penaltyOf(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestGrid = candidate;
    }
  }
  return bestGrid;
};

export const renderQrTerminal = (text: string, quiet = 2): string => {
  const matrix = encodeQrMatrix(text);
  const size = matrix.length;
  const total = size + quiet * 2;
  const at = (r: number, c: number): boolean => {
    const mr = r - quiet;
    const mc = c - quiet;
    return mr >= 0 && mc >= 0 && mr < size && mc < size ? matrix[mr]![mc]! : false;
  };
  const lines: string[] = [];
  for (let r = 0; r < total; r += 2) {
    let line = '';
    for (let c = 0; c < total; c += 1) {
      const top = at(r, c);
      const bottom = r + 1 < total ? at(r + 1, c) : false;
      // Dark modules rendered with terminal foreground; light quiet zone uses space/inverse
      if (top && bottom) line += '█';
      else if (top && !bottom) line += '▀';
      else if (!top && bottom) line += '▄';
      else line += ' ';
    }
    lines.push(line);
  }
  return lines.join('\n');
};

export const renderQrSvg = (text: string, quiet = 4): string => {
  const matrix = encodeQrMatrix(text);
  const size = matrix.length;
  const viewBox = size + quiet * 2;
  const paths: string[] = [];
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (matrix[r]![c]) paths.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewBox} ${viewBox}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="${viewBox}" height="${viewBox}" fill="#ffffff"/><path d="${paths.join('')}" fill="#000000"/></svg>`;
};
