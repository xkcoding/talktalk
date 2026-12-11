import { deflateSync, inflateSync } from "node:zlib";

export interface RawRgbaImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

export interface PngDiffResult {
  readonly widthA: number;
  readonly heightA: number;
  readonly widthB: number;
  readonly heightB: number;
  readonly diffPixels: number;
  readonly totalPixels: number;
  readonly diffRatio: number;
  readonly diffPng: Buffer;
}

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

function predictFilter4(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function decodePng(buf: Uint8Array): RawRgbaImage {
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== PNG_SIG[i]) throw new Error("invalid PNG signature");
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatParts: Uint8Array[] = [];

  while (offset + 8 <= buf.byteLength) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(
      buf[offset + 4] ?? 0,
      buf[offset + 5] ?? 0,
      buf[offset + 6] ?? 0,
      buf[offset + 7] ?? 0,
    );
    const chunkStart = offset + 8;
    const chunkEnd = chunkStart + length;
    if (type === "IHDR") {
      width = view.getUint32(chunkStart);
      height = view.getUint32(chunkStart + 4);
      bitDepth = buf[chunkStart + 8] ?? 0;
      colorType = buf[chunkStart + 9] ?? 0;
    } else if (type === "IDAT") {
      idatParts.push(buf.subarray(chunkStart, chunkEnd));
    } else if (type === "IEND") {
      break;
    }
    offset = chunkEnd + 4;
  }

  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`unsupported PNG format: bitDepth=${bitDepth} colorType=${colorType}`);
  }

  const totalLen = idatParts.reduce((sum, p) => sum + p.byteLength, 0);
  const compressed = new Uint8Array(totalLen);
  let pos = 0;
  for (const part of idatParts) {
    compressed.set(part, pos);
    pos += part.byteLength;
  }

  const raw = inflateSync(compressed);
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const recon = new Uint8Array(height * stride);

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)] ?? 0;
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x++) {
      const byte = raw[rowIn + x] ?? 0;
      const a = x >= bpp ? (recon[rowOut + x - bpp] ?? 0) : 0;
      const b = y > 0 ? (recon[rowOut - stride + x] ?? 0) : 0;
      const c = x >= bpp && y > 0 ? (recon[rowOut - stride + x - bpp] ?? 0) : 0;
      let val = byte;
      if (filter === 1) val = (byte + a) & 0xff;
      else if (filter === 2) val = (byte + b) & 0xff;
      else if (filter === 3) val = (byte + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (byte + predictFilter4(a, b, c)) & 0xff;
      recon[rowOut + x] = val;
    }
  }

  if (colorType === 6) {
    return { width, height, data: recon };
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
    rgba[j] = recon[i] ?? 0;
    rgba[j + 1] = recon[i + 1] ?? 0;
    rgba[j + 2] = recon[i + 2] ?? 0;
    rgba[j + 3] = 255;
  }
  return { width, height, data: rgba };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) === 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) {
    c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.byteLength);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.byteLength, crc32(out.subarray(4, 8 + data.byteLength)));
  return out;
}

export function encodePng(img: RawRgbaImage): Buffer {
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, img.width);
  ihdrView.setUint32(4, img.height);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = img.width * 4;
  const raw = new Uint8Array(img.height * (stride + 1));
  for (let y = 0; y < img.height; y++) {
    const outRow = y * (stride + 1);
    raw[outRow] = 0;
    raw.set(img.data.subarray(y * stride, (y + 1) * stride), outRow + 1);
  }
  const compressed = deflateSync(raw, { level: 6 });
  return Buffer.concat([
    PNG_SIG,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", compressed),
    makeChunk("IEND", new Uint8Array(0)),
  ]);
}

const CHANNEL_DELTA_THRESHOLD = 12;

export function diffPngBuffers(bufA: Uint8Array, bufB: Uint8Array): PngDiffResult {
  const a = decodePng(bufA);
  const b = decodePng(bufB);
  const maxW = Math.max(a.width, b.width);
  const maxH = Math.max(a.height, b.height);
  const out = new Uint8Array(maxW * maxH * 4);
  let diffPixels = 0;

  for (let y = 0; y < maxH; y++) {
    for (let x = 0; x < maxW; x++) {
      const dst = (y * maxW + x) * 4;
      const inA = x < a.width && y < a.height;
      const inB = x < b.width && y < b.height;
      if (!inA || !inB) {
        diffPixels++;
        out[dst] = 217;
        out[dst + 1] = 56;
        out[dst + 2] = 120;
        out[dst + 3] = 255;
        continue;
      }
      const idxA = (y * a.width + x) * 4;
      const idxB = (y * b.width + x) * 4;
      const dr = Math.abs((a.data[idxA] ?? 0) - (b.data[idxB] ?? 0));
      const dg = Math.abs((a.data[idxA + 1] ?? 0) - (b.data[idxB + 1] ?? 0));
      const db = Math.abs((a.data[idxA + 2] ?? 0) - (b.data[idxB + 2] ?? 0));
      const da = Math.abs((a.data[idxA + 3] ?? 0) - (b.data[idxB + 3] ?? 0));
      if (Math.max(dr, dg, db, da) > CHANNEL_DELTA_THRESHOLD) {
        diffPixels++;
        out[dst] = 217;
        out[dst + 1] = 56;
        out[dst + 2] = 120;
        out[dst + 3] = 255;
      } else {
        // Dimmed grayscale version of matching pixel for spatial context.
        const luma = Math.round(
          ((a.data[idxA] ?? 0) * 0.299 + (a.data[idxA + 1] ?? 0) * 0.587 + (a.data[idxA + 2] ?? 0) * 0.114) * 0.35 +
            165,
        );
        out[dst] = luma;
        out[dst + 1] = luma;
        out[dst + 2] = luma;
        out[dst + 3] = 255;
      }
    }
  }

  const totalPixels = maxW * maxH;
  return {
    widthA: a.width,
    heightA: a.height,
    widthB: b.width,
    heightB: b.height,
    diffPixels,
    totalPixels,
    diffRatio: totalPixels > 0 ? diffPixels / totalPixels : 0,
    diffPng: encodePng({ width: maxW, height: maxH, data: out }),
  };
}
