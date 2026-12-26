/**
 * Self-contained ISO/IEC 18004 QR Code Generator (Byte mode, EC Level M, Versions 1-10).
 * Zero external dependencies — guarantees instant offline/online QR rendering for room sharing.
 */
(function (global) {
  'use strict';

  // GF(256) with primitive polynomial 0x11d (x^8 + x^4 + x^3 + x^2 + 1)
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  (function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) {
      EXP[i] = EXP[i - 255];
    }
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsComputeEC(data, ecCount) {
    const gen = rsGeneratorPoly(ecCount);
    const res = new Uint8Array(ecCount);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ res[0];
      res.copyWithin(0, 1);
      res[ecCount - 1] = 0;
      if (factor !== 0) {
        for (let j = 0; j < ecCount; j++) {
          res[j] ^= gfMul(gen[j + 1], factor);
        }
      }
    }
    return res;
  }

  // EC Level M specifications for Versions 1..10
  // Each entry: { totalData, ecPerBlock, blocks: [[count, dataCodewords], ...], align: [...] }
  const VERSION_SPECS = [
    null,
    { totalData: 16,  ecPerBlock: 10, blocks: [[1, 16]], align: [] },
    { totalData: 28,  ecPerBlock: 16, blocks: [[1, 28]], align: [6, 18] },
    { totalData: 44,  ecPerBlock: 26, blocks: [[1, 44]], align: [6, 22] },
    { totalData: 64,  ecPerBlock: 18, blocks: [[2, 32]], align: [6, 26] },
    { totalData: 86,  ecPerBlock: 24, blocks: [[2, 43]], align: [6, 30] },
    { totalData: 108, ecPerBlock: 16, blocks: [[4, 27]], align: [6, 34] },
    { totalData: 124, ecPerBlock: 18, blocks: [[4, 31]], align: [6, 22, 38] },
    { totalData: 154, ecPerBlock: 22, blocks: [[2, 38], [2, 39]], align: [6, 24, 42] },
    { totalData: 182, ecPerBlock: 22, blocks: [[3, 36], [2, 37]], align: [6, 26, 46] },
    { totalData: 216, ecPerBlock: 26, blocks: [[4, 43], [1, 44]], align: [6, 28, 50] }
  ];

  function toUtf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') {
      return Array.from(new TextEncoder().encode(str));
    }
    const bytes = [];
    for (let i = 0; i < str.length; i++) {
      let c = str.charCodeAt(i);
      if (c < 0x80) bytes.push(c);
      else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
    return bytes;
  }

  function pickVersion(byteLen) {
    for (let v = 1; v < VERSION_SPECS.length; v++) {
      const countBits = v <= 9 ? 8 : 16;
      const overheadBits = 4 + countBits; // 4-bit mode + count indicator
      const capacityBytes = Math.floor((VERSION_SPECS[v].totalData * 8 - overheadBits) / 8);
      if (byteLen <= capacityBytes) return v;
    }
    throw new Error('QR payload too long for versions 1-10');
  }

  function buildCodewords(bytes, version) {
    const spec = VERSION_SPECS[version];
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };

    // Byte mode indicator (0100)
    pushBits(0b0100, 4);
    pushBits(bytes.length, version <= 9 ? 8 : 16);
    for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

    const totalBits = spec.totalData * 8;
    const termLen = Math.min(4, totalBits - bits.length);
    for (let i = 0; i < termLen; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    const data = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      data.push(b);
    }

    const pads = [0xec, 0x11];
    let padIdx = 0;
    while (data.length < spec.totalData) {
      data.push(pads[padIdx & 1]);
      padIdx++;
    }

    // Split into RS blocks
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (const [count, dc] of spec.blocks) {
      for (let k = 0; k < count; k++) {
        const block = data.slice(offset, offset + dc);
        offset += dc;
        dataBlocks.push(block);
        ecBlocks.push(rsComputeEC(block, spec.ecPerBlock));
      }
    }

    // Interleave data codewords, then EC codewords
    const out = [];
    const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
    for (let i = 0; i < maxDataLen; i++) {
      for (const b of dataBlocks) {
        if (i < b.length) out.push(b[i]);
      }
    }
    for (let i = 0; i < spec.ecPerBlock; i++) {
      for (const e of ecBlocks) out.push(e[i]);
    }
    return out;
  }

  function bitLength(n) {
    let len = 0;
    while (n > 0) {
      len++;
      n >>= 1;
    }
    return len;
  }

  function computeFormatBits(mask) {
    // EC level M = 0b00
    const data = (0b00 << 3) | mask;
    let rem = data << 10;
    while (bitLength(rem) >= 11) {
      rem ^= 0x537 << (bitLength(rem) - 11);
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function computeVersionBits(version) {
    let rem = version << 12;
    while (bitLength(rem) >= 13) {
      rem ^= 0x1f25 << (bitLength(rem) - 13);
    }
    return (version << 12) | rem;
  }

  function maskBit(mask, r, c) {
    switch (mask) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
      default: return false;
    }
  }

  function buildBaseMatrix(version) {
    const size = version * 4 + 17;
    const mat = Array.from({ length: size }, () => new Uint8Array(size));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

    const setFunc = (r, c, dark) => {
      if (r < 0 || r >= size || c < 0 || c >= size) return;
      mat[r][c] = dark ? 1 : 0;
      isFunc[r][c] = 1;
    };

    // Finder patterns + 1px white separator
    const drawFinder = (top, left) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = top + dr;
          const c = left + dc;
          if (r < 0 || r >= size || c < 0 || c >= size) continue;
          const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          const dark =
            inBox &&
            (dr === 0 || dr === 6 || dc === 0 || dc === 6 ||
              (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
          setFunc(r, c, dark);
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Alignment patterns
    const align = VERSION_SPECS[version].align;
    for (let i = 0; i < align.length; i++) {
      for (let j = 0; j < align.length; j++) {
        const cr = align[i];
        const cc = align[j];
        if (isFunc[cr][cc]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dist = Math.max(Math.abs(dr), Math.abs(dc));
            setFunc(cr + dr, cc + dc, dist !== 1);
          }
        }
      }
    }

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      if (!isFunc[6][i]) setFunc(6, i, i % 2 === 0);
      if (!isFunc[i][6]) setFunc(i, 6, i % 2 === 0);
    }

    // Dark module & reserve format info strips
    setFunc(size - 8, 8, true);
    for (let i = 0; i < 9; i++) {
      if (i !== 6) {
        isFunc[8][i] = 1;
        isFunc[i][8] = 1;
      }
    }
    for (let i = size - 8; i < size; i++) {
      isFunc[8][i] = 1;
      isFunc[i][8] = 1;
    }

    // Version info areas (versions >= 7)
    if (version >= 7) {
      const vbits = computeVersionBits(version);
      for (let i = 0; i < 18; i++) {
        const bit = (vbits >> i) & 1;
        const r = Math.floor(i / 3);
        const c = size - 11 + (i % 3);
        setFunc(r, c, bit === 1);
        setFunc(c, r, bit === 1);
      }
    }

    return { size, mat, isFunc };
  }

  function applyFormat(mat, size, mask) {
    const bits = computeFormatBits(mask);
    // Bit 14 (MSB) -> index 0 around top-left finder
    for (let i = 0; i <= 5; i++) mat[8][i] = (bits >> (14 - i)) & 1;
    mat[8][7] = (bits >> 8) & 1;
    mat[8][8] = (bits >> 7) & 1;
    mat[7][8] = (bits >> 6) & 1;
    for (let i = 9; i < 15; i++) mat[14 - i][8] = (bits >> (14 - i)) & 1;

    // Second copy: bottom-left vertical & top-right horizontal
    for (let i = 0; i < 7; i++) mat[size - 1 - i][8] = (bits >> (14 - i)) & 1;
    for (let i = 7; i < 15; i++) mat[8][size - 15 + i] = (bits >> (14 - i)) & 1;
  }

  function placeDataAndMask(base, codewords, mask) {
    const { size, isFunc } = base;
    const mat = base.mat.map((row) => new Uint8Array(row));
    let byteIdx = 0;
    let bitIdx = 7;
    let upward = true;

    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5; // skip vertical timing column
      for (let step = 0; step < size; step++) {
        const r = upward ? size - 1 - step : step;
        for (let offset = 0; offset < 2; offset++) {
          const c = right - offset;
          if (isFunc[r][c]) continue;
          let bit = 0;
          if (byteIdx < codewords.length) {
            bit = (codewords[byteIdx] >> bitIdx) & 1;
            bitIdx--;
            if (bitIdx < 0) {
              bitIdx = 7;
              byteIdx++;
            }
          }
          if (maskBit(mask, r, c)) bit ^= 1;
          mat[r][c] = bit;
        }
      }
      upward = !upward;
    }
    applyFormat(mat, size, mask);
    return mat;
  }

  function computePenalty(mat, size) {
    let penalty = 0;

    // Rule 1: 5+ consecutive same-color modules in row/col
    for (let r = 0; r < size; r++) {
      let run = 1;
      for (let c = 1; c < size; c++) {
        if (mat[r][c] === mat[r][c - 1]) {
          run++;
          if (run === 5) penalty += 3;
          else if (run > 5) penalty += 1;
        } else {
          run = 1;
        }
      }
    }
    for (let c = 0; c < size; c++) {
      let run = 1;
      for (let r = 1; r < size; r++) {
        if (mat[r][c] === mat[r - 1][c]) {
          run++;
          if (run === 5) penalty += 3;
          else if (run > 5) penalty += 1;
        } else {
          run = 1;
        }
      }
    }

    // Rule 2: 2x2 blocks of same color
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const v = mat[r][c];
        if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) {
          penalty += 3;
        }
      }
    }

    // Rule 3: Finder-like 1:1:3:1:1 patterns with 4 light modules on either side
    const p1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
    const p2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c <= size - 11; c++) {
        let m1 = true, m2 = true;
        for (let k = 0; k < 11; k++) {
          if (mat[r][c + k] !== p1[k]) m1 = false;
          if (mat[r][c + k] !== p2[k]) m2 = false;
        }
        if (m1 || m2) penalty += 40;
      }
    }
    for (let c = 0; c < size; c++) {
      for (let r = 0; r <= size - 11; r++) {
        let m1 = true, m2 = true;
        for (let k = 0; k < 11; k++) {
          if (mat[r + k][c] !== p1[k]) m1 = false;
          if (mat[r + k][c] !== p2[k]) m2 = false;
        }
        if (m1 || m2) penalty += 40;
      }
    }

    // Rule 4: Dark/light ratio balance
    let dark = 0;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) dark += mat[r][c];
    }
    const pct = (dark * 100) / (size * size);
    const k = Math.floor(Math.abs(pct - 50) / 5);
    penalty += k * 10;

    return penalty;
  }

  function generateMatrix(text) {
    const bytes = toUtf8Bytes(text);
    const version = pickVersion(bytes.length);
    const codewords = buildCodewords(bytes, version);
    const base = buildBaseMatrix(version);

    let bestMat = null;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      const candidate = placeDataAndMask(base, codewords, mask);
      const score = computePenalty(candidate, base.size);
      if (score < bestScore) {
        bestScore = score;
        bestMat = candidate;
      }
    }
    return { size: base.size, modules: bestMat, version };
  }

  function renderToCanvas(canvas, text, options = {}) {
    const qr = generateMatrix(text);
    const quiet = options.quietZone ?? 4;
    const pixelSize = options.size ?? 220;
    const darkColor = options.darkColor ?? '#1F1B16';
    const lightColor = options.lightColor ?? '#FFFFFF';

    const totalModules = qr.size + quiet * 2;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const scale = Math.max(2, Math.floor((pixelSize * dpr) / totalModules));
    const exactDim = totalModules * scale;

    canvas.width = exactDim;
    canvas.height = exactDim;
    canvas.style.width = `${pixelSize}px`;
    canvas.style.height = `${pixelSize}px`;

    const ctx = canvas.getContext('2d');
    ctx.fillStyle = lightColor;
    ctx.fillRect(0, 0, exactDim, exactDim);

    ctx.fillStyle = darkColor;
    for (let r = 0; r < qr.size; r++) {
      for (let c = 0; c < qr.size; c++) {
        if (qr.modules[r][c]) {
          ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
        }
      }
    }
    return qr;
  }

  global.GomokuQR = { generateMatrix, renderToCanvas };
})(window);
