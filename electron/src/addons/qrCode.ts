// Pure TypeScript offline QR Code encoder (ISO/IEC 18004, byte mode, ECC Level M,
// versions 1-40, automatic mask selection, sanitized SVG output).
// Zero external dependencies, zero Electron imports, English-only.

export interface QrSvgOptions {
  margin?: number;
  darkColor?: string;
  lightColor?: string;
}

// ISO/IEC 18004 Table 9 for ECC Level M (index 1..40): [ecCodewordsPerBlock, numBlocks]
const ECC_M_TABLE: ReadonlyArray<readonly [number, number]> = [
  [0, 0], // unused index 0
  [10, 1],
  [16, 1],
  [26, 1],
  [18, 2],
  [24, 2],
  [16, 4],
  [18, 4],
  [22, 4],
  [22, 5],
  [26, 5],
  [30, 5],
  [22, 8],
  [22, 9],
  [24, 9],
  [24, 10],
  [28, 10],
  [28, 11],
  [26, 13],
  [26, 14],
  [26, 16],
  [26, 17],
  [28, 17],
  [28, 18],
  [28, 20],
  [28, 21],
  [28, 23],
  [28, 25],
  [28, 26],
  [28, 28],
  [28, 29],
  [28, 31],
  [28, 33],
  [28, 35],
  [28, 37],
  [28, 38],
  [28, 40],
  [28, 43],
  [28, 45],
  [28, 47],
  [28, 49]
];

const PENALTY_N1 = 3;
const PENALTY_N2 = 3;
const PENALTY_N3 = 40;
const PENALTY_N4 = 10;

const SAFE_HEX_COLOR_RE = /^#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?$/;

function getRawDataModules(version: number): number {
  const size = version * 4 + 17;
  let result = size * size;
  // 3 finder patterns + separators (8x8 each)
  result -= 3 * 64;
  // Timing patterns
  result -= 2 * (size - 16);
  // Format information (30) + dark module (1)
  result -= 31;
  if (version >= 7) {
    // Two 6x3 version information blocks
    result -= 36;
  }
  if (version >= 2) {
    const numAlign = Math.floor(version / 7) + 2;
    result -= (numAlign * numAlign - 3) * 25;
    result += 2 * (numAlign - 2) * 5;
  }
  return result;
}

function getNumDataCodewordsM(version: number): number {
  const [ecPerBlock, numBlocks] = ECC_M_TABLE[version];
  return Math.floor(getRawDataModules(version) / 8) - ecPerBlock * numBlocks;
}

function getAlignmentPatternPositions(version: number): number[] {
  if (version === 1) {
    return [];
  }
  const numAlign = Math.floor(version / 7) + 2;
  const step =
    version === 32 ? 26 : Math.ceil((version * 4 + 4) / (numAlign * 2 - 2)) * 2;
  const result: number[] = [6];
  for (let pos = version * 4 + 10; result.length < numAlign; pos -= step) {
    result.splice(1, 0, pos);
  }
  return result;
}

function gfMul(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i -= 1) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

function reedSolomonGenerator(degree: number): Uint8Array {
  const result = new Uint8Array(degree);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i += 1) {
    for (let j = 0; j < degree; j += 1) {
      result[j] = gfMul(result[j], root);
      if (j + 1 < degree) {
        result[j] ^= result[j + 1];
      }
    }
    root = gfMul(root, 0x02);
  }
  return result;
}

function reedSolomonRemainder(data: Uint8Array, divisor: Uint8Array): Uint8Array {
  const result = new Uint8Array(divisor.length);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ result[0];
    result.copyWithin(0, 1);
    result[result.length - 1] = 0;
    for (let j = 0; j < divisor.length; j += 1) {
      result[j] ^= gfMul(divisor[j], factor);
    }
  }
  return result;
}

function buildDataCodewords(utf8Bytes: Uint8Array, version: number): Uint8Array {
  const capacity = getNumDataCodewordsM(version);
  const capacityBits = capacity * 8;
  const countBits = version <= 9 ? 8 : 16;

  const bits: number[] = [];
  const pushBits = (val: number, len: number): void => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1);
    }
  };

  // Byte mode indicator: 0100
  pushBits(0b0100, 4);
  pushBits(utf8Bytes.length, countBits);
  for (let i = 0; i < utf8Bytes.length; i += 1) {
    pushBits(utf8Bytes[i], 8);
  }

  // Terminator (up to 4 zero bits)
  const terminatorLen = Math.min(4, capacityBits - bits.length);
  for (let i = 0; i < terminatorLen; i += 1) {
    bits.push(0);
  }
  // Pad to byte boundary
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const out = new Uint8Array(capacity);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    out[byteIdx] =
      (bits[i] << 7) |
      (bits[i + 1] << 6) |
      (bits[i + 2] << 5) |
      (bits[i + 3] << 4) |
      (bits[i + 4] << 3) |
      (bits[i + 5] << 2) |
      (bits[i + 6] << 1) |
      bits[i + 7];
    byteIdx += 1;
  }

  // Alternating pad codewords 0xEC, 0x11
  let padByte = 0xec;
  while (byteIdx < capacity) {
    out[byteIdx] = padByte;
    byteIdx += 1;
    padByte = padByte === 0xec ? 0x11 : 0xec;
  }

  return out;
}

function addEccAndInterleave(data: Uint8Array, version: number): Uint8Array {
  const [ecPerBlock, numBlocks] = ECC_M_TABLE[version];
  const rawTotalCw = Math.floor(getRawDataModules(version) / 8);
  const numShortBlocks = numBlocks - (rawTotalCw % numBlocks);
  const shortBlockLen = Math.floor(rawTotalCw / numBlocks);
  const shortDataLen = shortBlockLen - ecPerBlock;
  const divisor = reedSolomonGenerator(ecPerBlock);

  const dataBlocks: Uint8Array[] = [];
  const eccBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let i = 0; i < numBlocks; i += 1) {
    const blockDataLen = shortDataLen + (i < numShortBlocks ? 0 : 1);
    const block = data.subarray(offset, offset + blockDataLen);
    offset += blockDataLen;
    dataBlocks.push(block);
    eccBlocks.push(reedSolomonRemainder(block, divisor));
  }

  const out = new Uint8Array(rawTotalCw);
  let outIdx = 0;
  const maxDataLen = shortDataLen + (numShortBlocks < numBlocks ? 1 : 0);
  for (let col = 0; col < maxDataLen; col += 1) {
    for (let b = 0; b < numBlocks; b += 1) {
      if (col < dataBlocks[b].length) {
        out[outIdx] = dataBlocks[b][col];
        outIdx += 1;
      }
    }
  }
  for (let col = 0; col < ecPerBlock; col += 1) {
    for (let b = 0; b < numBlocks; b += 1) {
      out[outIdx] = eccBlocks[b][col];
      outIdx += 1;
    }
  }

  return out;
}

function drawFunctionPatterns(
  version: number,
  size: number,
  modules: boolean[][],
  isFunction: boolean[][]
): void {
  const setFn = (r: number, c: number, dark: boolean): void => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      modules[r][c] = dark;
      isFunction[r][c] = true;
    }
  };

  // Timing patterns
  for (let i = 0; i < size; i += 1) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Three 7x7 finder patterns + 1-module white separator
  const drawFinder = (centerR: number, centerC: number): void => {
    for (let dr = -4; dr <= 4; dr += 1) {
      for (let dc = -4; dc <= 4; dc += 1) {
        const dist = Math.max(Math.abs(dr), Math.abs(dc));
        setFn(centerR + dr, centerC + dc, dist !== 2 && dist !== 4);
      }
    }
  };
  drawFinder(3, 3);
  drawFinder(3, size - 4);
  drawFinder(size - 4, 3);

  // Alignment patterns
  const alignPos = getAlignmentPatternPositions(version);
  for (let i = 0; i < alignPos.length; i += 1) {
    for (let j = 0; j < alignPos.length; j += 1) {
      if (
        (i === 0 && j === 0) ||
        (i === 0 && j === alignPos.length - 1) ||
        (i === alignPos.length - 1 && j === 0)
      ) {
        continue;
      }
      const cr = alignPos[i];
      const cc = alignPos[j];
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          setFn(cr + dr, cc + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  // Reserve format info & dark module (filled per mask later)
  drawFormatBits(size, 0, modules, isFunction);

  // Version info for versions 7..40
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i += 1) {
      rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    }
    const bits = (version << 12) | rem;
    for (let i = 0; i < 18; i += 1) {
      const dark = ((bits >>> i) & 1) !== 0;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFn(b, a, dark);
      setFn(a, b, dark);
    }
  }
}

function drawFormatBits(
  size: number,
  mask: number,
  modules: boolean[][],
  isFunction: boolean[][]
): void {
  // ECC Level M format indicator is 0b00
  const data = (0b00 << 3) | (mask & 0x07);
  let rem = data;
  for (let i = 0; i < 10; i += 1) {
    rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  }
  const bits = ((data << 10) | rem) ^ 0x5412;

  const setFmt = (r: number, c: number, dark: boolean): void => {
    modules[r][c] = dark;
    isFunction[r][c] = true;
  };

  // Copy 1 (around top-left finder)
  for (let i = 0; i <= 5; i += 1) {
    setFmt(i, 8, ((bits >>> i) & 1) !== 0);
  }
  setFmt(7, 8, ((bits >>> 6) & 1) !== 0);
  setFmt(8, 8, ((bits >>> 7) & 1) !== 0);
  setFmt(8, 7, ((bits >>> 8) & 1) !== 0);
  for (let i = 9; i < 15; i += 1) {
    setFmt(8, 14 - i, ((bits >>> i) & 1) !== 0);
  }

  // Copy 2 (top-right and bottom-left)
  for (let i = 0; i < 8; i += 1) {
    setFmt(8, size - 1 - i, ((bits >>> i) & 1) !== 0);
  }
  for (let i = 8; i < 15; i += 1) {
    setFmt(size - 15 + i, 8, ((bits >>> i) & 1) !== 0);
  }

  // Always-dark module
  setFmt(size - 8, 8, true);
}

function placeCodewords(
  codewords: Uint8Array,
  size: number,
  modules: boolean[][],
  isFunction: boolean[][]
): void {
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) {
      right = 5;
    }
    for (let vert = 0; vert < size; vert += 1) {
      for (let j = 0; j < 2; j += 1) {
        const col = right - j;
        const upward = ((right + 1) & 2) === 0;
        const row = upward ? size - 1 - vert : vert;
        if (!isFunction[row][col]) {
          let dark = false;
          if (bitIdx < totalBits) {
            dark = ((codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) !== 0;
            bitIdx += 1;
          }
          modules[row][col] = dark;
        }
      }
    }
  }
}

function maskCondition(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return false;
  }
}

function applyMask(
  mask: number,
  size: number,
  modules: boolean[][],
  isFunction: boolean[][]
): void {
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (!isFunction[r][c] && maskCondition(mask, r, c)) {
        modules[r][c] = !modules[r][c];
      }
    }
  }
}

function countFinderPatternPenalty(runHistory: number[]): number {
  const n = runHistory[1];
  const core =
    n > 0 &&
    runHistory[2] === n &&
    runHistory[3] === n * 3 &&
    runHistory[4] === n &&
    runHistory[5] === n;
  if (!core) {
    return 0;
  }
  return (runHistory[0] >= n * 4 && runHistory[6] >= n ? 1 : 0) +
    (runHistory[6] >= n * 4 && runHistory[0] >= n ? 1 : 0);
}

function pushRunHistory(len: number, runHistory: number[]): void {
  runHistory.pop();
  runHistory.unshift(len);
}

function evaluatePenalty(modules: boolean[][]): number {
  const size = modules.length;
  let penalty = 0;

  // Rule 1 & Rule 3: horizontal runs and finder-like patterns
  for (let r = 0; r < size; r += 1) {
    let runColor = false;
    let runLen = 0;
    const history = [0, 0, 0, 0, 0, 0, 0];
    for (let c = 0; c < size; c += 1) {
      if (modules[r][c] === runColor) {
        runLen += 1;
        if (runLen === 5) {
          penalty += PENALTY_N1;
        } else if (runLen > 5) {
          penalty += 1;
        }
      } else {
        pushRunHistory(runLen, history);
        if (!runColor) {
          penalty += countFinderPatternPenalty(history) * PENALTY_N3;
        }
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    pushRunHistory(runLen, history);
    if (!runColor) {
      penalty += countFinderPatternPenalty(history) * PENALTY_N3;
    }
    if (runColor) {
      pushRunHistory(0, history);
    }
    history[0] += size;
    penalty += countFinderPatternPenalty(history) * PENALTY_N3;
  }

  // Rule 1 & Rule 3: vertical runs and finder-like patterns
  for (let c = 0; c < size; c += 1) {
    let runColor = false;
    let runLen = 0;
    const history = [0, 0, 0, 0, 0, 0, 0];
    for (let r = 0; r < size; r += 1) {
      if (modules[r][c] === runColor) {
        runLen += 1;
        if (runLen === 5) {
          penalty += PENALTY_N1;
        } else if (runLen > 5) {
          penalty += 1;
        }
      } else {
        pushRunHistory(runLen, history);
        if (!runColor) {
          penalty += countFinderPatternPenalty(history) * PENALTY_N3;
        }
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    pushRunHistory(runLen, history);
    if (!runColor) {
      penalty += countFinderPatternPenalty(history) * PENALTY_N3;
    }
    if (runColor) {
      pushRunHistory(0, history);
    }
    history[0] += size;
    penalty += countFinderPatternPenalty(history) * PENALTY_N3;
  }

  // Rule 2: 2x2 blocks of identical color
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const color = modules[r][c];
      if (
        color === modules[r][c + 1] &&
        color === modules[r + 1][c] &&
        color === modules[r + 1][c + 1]
      ) {
        penalty += PENALTY_N2;
      }
    }
  }

  // Rule 4: dark module balance
  let darkCount = 0;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (modules[r][c]) {
        darkCount += 1;
      }
    }
  }
  const total = size * size;
  const k = Math.ceil(Math.abs(darkCount * 20 - total * 10) / total) - 1;
  penalty += Math.max(0, k) * PENALTY_N4;

  return penalty;
}

/**
 * Encodes UTF-8 text into a QR code boolean matrix (true = dark module)
 * using ISO/IEC 18004 byte mode, ECC Level M, auto version 1-40, and best mask.
 */
export function encodeQr(text: string): boolean[][] {
  if (typeof text !== 'string') {
    throw new Error('QR input must be a string.');
  }
  const utf8Bytes = new TextEncoder().encode(text);

  let version = 0;
  for (let v = 1; v <= 40; v += 1) {
    const countBits = v <= 9 ? 8 : 16;
    const requiredBits = 4 + countBits + utf8Bytes.length * 8;
    if (requiredBits <= getNumDataCodewordsM(v) * 8) {
      version = v;
      break;
    }
  }
  if (version === 0) {
    throw new Error('QR payload exceeds maximum version 40 ECC-M byte capacity.');
  }

  const dataCodewords = buildDataCodewords(utf8Bytes, version);
  const finalCodewords = addEccAndInterleave(dataCodewords, version);

  const size = version * 4 + 17;
  const modules: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const isFunction: boolean[][] = Array.from({ length: size }, () =>
    Array<boolean>(size).fill(false)
  );

  drawFunctionPatterns(version, size, modules, isFunction);
  placeCodewords(finalCodewords, size, modules, isFunction);

  let bestMask = 0;
  let minPenalty = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask += 1) {
    applyMask(mask, size, modules, isFunction);
    drawFormatBits(size, mask, modules, isFunction);
    const score = evaluatePenalty(modules);
    if (score < minPenalty) {
      minPenalty = score;
      bestMask = mask;
    }
    applyMask(mask, size, modules, isFunction);
  }

  applyMask(bestMask, size, modules, isFunction);
  drawFormatBits(size, bestMask, modules, isFunction);

  return modules;
}

/**
 * Converts a QR boolean matrix into a minimal, sanitized standalone SVG string
 * containing only `<svg>`, `<rect>`, and `<path>` elements.
 */
export function qrToSvg(matrix: boolean[][], opts: QrSvgOptions = {}): string {
  if (!Array.isArray(matrix) || matrix.length === 0) {
    throw new Error('QR matrix must be a non-empty square 2D array.');
  }
  const size = matrix.length;
  for (let r = 0; r < size; r += 1) {
    if (!Array.isArray(matrix[r]) || matrix[r].length !== size) {
      throw new Error('QR matrix must be square.');
    }
  }

  const rawMargin = opts.margin ?? 4;
  if (!Number.isInteger(rawMargin) || rawMargin < 0 || rawMargin > 32) {
    throw new Error('QR SVG margin must be an integer between 0 and 32.');
  }
  const margin = rawMargin;

  const darkColor =
    typeof opts.darkColor === 'string' && SAFE_HEX_COLOR_RE.test(opts.darkColor)
      ? opts.darkColor
      : '#000000';
  const lightColor =
    typeof opts.lightColor === 'string' && SAFE_HEX_COLOR_RE.test(opts.lightColor)
      ? opts.lightColor
      : '#ffffff';

  const viewSize = size + margin * 2;
  const parts: string[] = [];
  for (let r = 0; r < size; r += 1) {
    let c = 0;
    while (c < size) {
      if (!matrix[r][c]) {
        c += 1;
        continue;
      }
      const start = c;
      while (c < size && matrix[r][c]) {
        c += 1;
      }
      const runLen = c - start;
      parts.push(`M${start + margin},${r + margin}h${runLen}v1h-${runLen}z`);
    }
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewSize} ${viewSize}" shape-rendering="crispEdges">` +
    `<rect width="100%" height="100%" fill="${lightColor}"/>` +
    `<path d="${parts.join('')}" fill="${darkColor}"/>` +
    `</svg>`
  );
}
