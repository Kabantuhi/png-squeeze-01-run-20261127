// png-squeeze-01-run-20261127 — lossless PNG squeezer (v3).
//
// One program, Node 22, no installs, no network. For each screenshot in
// /input/<id>/image.png (1280x720 RGBA, stored PNG) it writes the same pixels
// back as a PNG in as few bytes as it can to /output/<id>/image.png.
//
// Method (v3): the same forms the contest's scale compressor screens — palette
// (count order and luminance order) when the image holds at most 256 colours,
// grey / grey+alpha / RGB / RGBA otherwise, with a tRNS key when a single fully
// transparent value can stand in for the alpha channel — each form tried with
// every filter choice (fixed 0-4, minimum-sum, fewest-pairs, per-row brute
// force scored by real deflate size), the smallest by zlib level 6 kept, the
// top 3 re-encoded at zlib level 9 with the best of the DEFAULT / FILTERED
// strategies (FILTERED wins on some rich images). On less-compressible images
// (zlib-9 stream > 2.5% of the raw data) a DP optimal-parsing deflate is also
// tried and kept only when it beats zlib-9. Deterministic: every decision is a function
// of the image bytes alone (fixed iteration counts, no clock, no randomness),
// so two runs write byte-identical outputs.
//
// Local test: MAKEFUN_INPUT_DIR=<kit>/practice/input
//             MAKEFUN_OUTPUT_DIR=/tmp/out node main.ts

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, inflateSync, constants } from 'node:zlib';

// ---------------------------------------------------------------- CRC-32 ---

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

// ------------------------------------------------------------ PNG decode ---

/** Decode any PNG the contest reads (bit depth 8, colour types 0/2/3/4/6). */
function decodePng(bytes: Uint8Array): { width: number; height: number; rgba: Uint8Array } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8; // skip signature
  let width = 0;
  let height = 0;
  let colourType = 6;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  while (at + 8 <= bytes.length) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const data = bytes.subarray(at + 8, at + 8 + len);
    at += 12 + len;
    if (type === 'IHDR') {
      const dv = new DataView(data.buffer, data.byteOffset, 13);
      width = dv.getUint32(0);
      height = dv.getUint32(4);
      colourType = data[9];
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
  }
  const bpp = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colourType] as number;
  const stride = width * bpp;
  const raw = inflateSync(idat.length === 1 ? idat[0] : Buffer.concat(idat));
  const samples = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const o = y * stride;
    const p = o - stride;
    if (ft === 0) samples.set(raw.subarray(src, src + stride), o);
    else if (ft === 1) {
      for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (i >= bpp ? samples[o + i - bpp] : 0);
    } else if (ft === 2) {
      for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (y > 0 ? samples[p + i] : 0);
    } else if (ft === 3) {
      for (let i = 0; i < stride; i++)
        samples[o + i] = raw[src + i] + (((i >= bpp ? samples[o + i - bpp] : 0) + (y > 0 ? samples[p + i] : 0)) >> 1);
    } else {
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? samples[o + i - bpp] : 0;
        const b = y > 0 ? samples[p + i] : 0;
        const c = y > 0 && i >= bpp ? samples[p + i - bpp] : 0;
        samples[o + i] = raw[src + i] + paeth(a, b, c);
      }
    }
  }
  const n = width * height;
  const rgba = new Uint8Array(n * 4);
  if (colourType === 6) rgba.set(samples);
  else if (colourType === 2) {
    const key = trns === null ? -1 : (trns[1] << 16) | (trns[3] << 8) | trns[5];
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 3, d += 4) {
      rgba[d] = samples[s];
      rgba[d + 1] = samples[s + 1];
      rgba[d + 2] = samples[s + 2];
      rgba[d + 3] = ((samples[s] << 16) | (samples[s + 1] << 8) | samples[s + 2]) === key ? 0 : 255;
    }
  } else if (colourType === 0) {
    const key = trns === null ? -1 : trns[1];
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const g = samples[i];
      rgba[d] = rgba[d + 1] = rgba[d + 2] = g;
      rgba[d + 3] = g === key ? 0 : 255;
    }
  } else if (colourType === 4) {
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 2, d += 4) {
      rgba[d] = rgba[d + 1] = rgba[d + 2] = samples[s];
      rgba[d + 3] = samples[s + 1];
    }
  } else {
    const entries = (palette as Uint8Array).length / 3;
    const lut = new Uint8Array(entries * 4);
    for (let e = 0; e < entries; e++) {
      lut[e * 4] = (palette as Uint8Array)[e * 3];
      lut[e * 4 + 1] = (palette as Uint8Array)[e * 3 + 1];
      lut[e * 4 + 2] = (palette as Uint8Array)[e * 3 + 2];
      lut[e * 4 + 3] = trns !== null && e < trns.length ? trns[e] : 255;
    }
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const e = samples[i];
      rgba[d] = lut[e * 4];
      rgba[d + 1] = lut[e * 4 + 1];
      rgba[d + 2] = lut[e * 4 + 2];
      rgba[d + 3] = lut[e * 4 + 3];
    }
  }
  return { width, height, rgba };
}

// ------------------------------------------------------------ PNG encode ---

function pngOf(chunks: [string, Uint8Array][]): Uint8Array {
  let size = 8;
  for (const [, data] of chunks) size += 12 + data.length;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  let at = 8;
  for (const [type, data] of chunks) {
    view.setUint32(at, data.length);
    for (let i = 0; i < 4; i++) out[at + 4 + i] = type.charCodeAt(i);
    out.set(data, at + 8);
    view.setUint32(at + 8 + data.length, crc32(out, at + 4, at + 8 + data.length));
    at += 12 + data.length;
  }
  return out;
}

function ihdrOf(width: number, height: number, colourType: number): Uint8Array {
  const d = new Uint8Array(13);
  const v = new DataView(d.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  d[8] = 8;
  d[9] = colourType;
  return d;
}

// ---------------------------------------------------------------- Filters ---

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = p > a ? p - a : a - p;
  const pb = p > b ? p - b : b - p;
  const pc = p > c ? p - c : c - p;
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function filterRow(type: number, cur: Uint8Array, prev: Uint8Array | null, bpp: number, out: Uint8Array): void {
  const n = cur.length;
  if (type === 0) out.set(cur);
  else if (type === 1) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (i >= bpp ? cur[i - bpp] : 0);
  } else if (type === 2) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (prev === null ? 0 : prev[i]);
  } else if (type === 3) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (((i >= bpp ? cur[i - bpp] : 0) + (prev === null ? 0 : prev[i])) >> 1);
  } else {
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev === null ? 0 : prev[i];
      const c = prev !== null && i >= bpp ? prev[i - bpp] : 0;
      out[i] = cur[i] - paeth(a, b, c);
    }
  }
}

function signedSum(row: Uint8Array): number {
  let s = 0;
  for (let i = 0; i < row.length; i++) {
    const v = row[i];
    s += v < 128 ? v : 256 - v;
  }
  return s;
}

function pairsOf(row: Uint8Array, seen: Uint32Array, stamp: number): number {
  let n = 0;
  for (let i = 1; i < row.length; i++) {
    const pair = (row[i - 1] << 8) | row[i];
    if (seen[pair] !== stamp) {
      seen[pair] = stamp;
      n++;
    }
  }
  return n;
}

// --------------------------------------------------------------- Analysis ---

type Colour = { rgba: [number, number, number, number]; word: number; count: number };

function analyse(rgba: Uint8Array): { opaque: boolean; grey: boolean; colours: Colour[] | null } {
  const n = rgba.length >>> 2;
  const u32 = new Uint32Array(rgba.buffer, rgba.byteOffset, n);
  let opaque = true;
  let grey = true;
  const counts = new Map<number, number>();
  let many = false;
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    if (rgba[d + 3] !== 255) opaque = false;
    if (rgba[d] !== rgba[d + 1] || rgba[d] !== rgba[d + 2]) grey = false;
    if (!many) {
      const c = u32[i];
      const k = counts.get(c);
      if (k === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(c, 1);
      } else counts.set(c, k + 1);
    }
  }
  let colours: Colour[] | null = null;
  if (!many) {
    colours = [...counts.keys()].map((c) => {
      const b = new Uint8Array(Uint32Array.of(c).buffer);
      return { rgba: [b[0], b[1], b[2], b[3]] as [number, number, number, number], word: c, count: counts.get(c) as number };
    });
  }
  return { opaque, grey, colours };
}

/** The one fully transparent value a tRNS key can stand in for, or null. */
function transparentKey(rgba: Uint8Array, grey: boolean): number | null {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return null;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return null;
  }
  if (key === -1) return null;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return null;
  }
  return key;
}

function samplesOf(rgba: Uint8Array, ct: number): Uint8Array {
  const n = rgba.length >>> 2;
  if (ct === 6) return rgba;
  const ch = ct === 0 ? 1 : ct === 4 ? 2 : 3;
  const out = new Uint8Array(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    if (ct === 0) out[s] = rgba[d];
    else if (ct === 4) {
      out[s] = rgba[d];
      out[s + 1] = rgba[d + 3];
    } else {
      out[s] = rgba[d];
      out[s + 1] = rgba[d + 1];
      out[s + 2] = rgba[d + 2];
    }
  }
  return out;
}

function paletteForm(
  rgba: Uint8Array,
  colours: Colour[],
  order: 'count' | 'luminance',
): { plte: Uint8Array; trns: Uint8Array | null; indices: Uint8Array } {
  const lum = (c: Colour) => 299 * c.rgba[0] + 587 * c.rgba[1] + 114 * c.rgba[2];
  const entries = [...colours].sort((x, y) => {
    const ta = x.rgba[3] === 255 ? 1 : 0;
    const tb = y.rgba[3] === 255 ? 1 : 0;
    if (ta !== tb) return ta - tb;
    if (ta === 0 && x.rgba[3] !== y.rgba[3]) return x.rgba[3] - y.rgba[3];
    if (order === 'luminance') return lum(x) - lum(y) || x.word - y.word;
    return y.count - x.count || x.word - y.word;
  });
  const index = new Map(entries.map((c, i) => [c.word, i]));
  const plte = new Uint8Array(entries.length * 3);
  let transparent = 0;
  entries.forEach((c, i) => {
    plte[i * 3] = c.rgba[0];
    plte[i * 3 + 1] = c.rgba[1];
    plte[i * 3 + 2] = c.rgba[2];
    if (c.rgba[3] !== 255) transparent = i + 1;
  });
  const trns = transparent === 0 ? null : Uint8Array.from(entries.slice(0, transparent), (c) => c.rgba[3]);
  const n = rgba.length >>> 2;
  const u32 = new Uint32Array(rgba.buffer, rgba.byteOffset, n);
  const indices = new Uint8Array(n);
  for (let i = 0; i < n; i++) indices[i] = index.get(u32[i]) as number;
  return { plte, trns, indices };
}

// -------------------------------------------------------- Filtered image ---

const BRUTE_CONTEXT = 32768;
const BRUTE_LEVEL = 4;

type FilterChoice = number | 'minsum' | 'pairs' | 'brute';

/** Filtered rows of `samples`, each row behind its filter byte, by `choice`. */
function filtered(samples: Uint8Array, width: number, height: number, bpp: number, choice: FilterChoice): Uint8Array {
  const stride = width * bpp;
  const raw = new Uint8Array(height * (stride + 1));
  const trial = Array.from({ length: 5 }, () => new Uint8Array(stride + 1));
  const seen = new Uint32Array(65536);
  let stamp = 0;
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    if (typeof choice === 'number') {
      raw[at] = choice;
      filterRow(choice, cur, prev, bpp, raw.subarray(at + 1, at + 1 + stride));
      continue;
    }
    const before = raw.subarray(Math.max(0, at - BRUTE_CONTEXT), at);
    let type = 0;
    let best = Infinity;
    for (let t = 0; t < 5; t++) {
      trial[t][0] = t;
      filterRow(t, cur, prev, bpp, trial[t].subarray(1));
      let cost: number;
      if (choice === 'minsum') cost = signedSum(trial[t].subarray(1));
      else if (choice === 'pairs') cost = pairsOf(trial[t].subarray(1), seen, ++stamp);
      else {
        const sub = trial[t].subarray(0, stride + 1);
        cost = deflateSync(sub, before.length === 0 ? { level: BRUTE_LEVEL, memLevel: 9 } : { level: BRUTE_LEVEL, memLevel: 9, dictionary: before }).length;
      }
      if (cost < best) {
        best = cost;
        type = t;
      }
    }
    raw.set(trial[type], at);
  }
  return raw;
}

// ----------------------------------------------------------------- Forms ---

type Form = { colourType: number; bpp: number; samples: Uint8Array; plte: Uint8Array | null; trns: Uint8Array | null; filters: FilterChoice[] };

function formsOf(rgba: Uint8Array): Form[] {
  const { opaque, grey, colours } = analyse(rgba);
  const forms: Form[] = [];
  if (colours !== null) {
    for (const order of ['count', 'luminance'] as const) {
      const p = paletteForm(rgba, colours, order);
      forms.push({
        colourType: 3,
        bpp: 1,
        samples: p.indices,
        plte: p.plte,
        trns: p.trns,
        filters: [0, 'minsum', 'brute'],
      });
    }
    if (!grey) return forms;
  }
  const key = opaque ? null : transparentKey(rgba, grey);
  let ct: number;
  let trns: Uint8Array | null = null;
  if (grey) {
    ct = opaque || key !== null ? 0 : 4;
    if (key !== null) trns = Uint8Array.of(0, key);
  } else {
    ct = opaque || key !== null ? 2 : 6;
    if (key !== null) trns = Uint8Array.of(0, key >>> 16, 0, (key >>> 8) & 0xff, 0, key & 0xff);
  }
  const bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[ct] as number;
  forms.push({
    colourType: ct,
    bpp,
    samples: samplesOf(rgba, ct),
    plte: null,
    trns,
    filters: [0, 1, 2, 3, 4, 'minsum', 'pairs', 'brute'],
  });
  return forms;
}

function chunkBytes(form: Form): number {
  return (form.plte === null ? 0 : 12 + form.plte.length) + (form.trns === null ? 0 : 12 + form.trns.length);
}

function pngOfForm(width: number, height: number, form: Form, idat: Uint8Array): Uint8Array {
  const chunks: [string, Uint8Array][] = [['IHDR', ihdrOf(width, height, form.colourType)]];
  if (form.plte !== null) chunks.push(['PLTE', form.plte]);
  if (form.trns !== null) chunks.push(['tRNS', form.trns]);
  chunks.push(['IDAT', idat]);
  chunks.push(['IEND', new Uint8Array(0)]);
  return pngOf(chunks);
}

// ------------------------------------------- Optimal-parsing DEFLATE ---
// A DP (shortest-path) optimal-parsing deflate, written from scratch:
// hash-chain match finder, shortest-path parse costed by Huffman code
// lengths (two iterations: fixed costs, then dynamic codes), dynamic Huffman
// codes (heap + length limit 15), dynamic-block writer, zlib wrap.
// Applied only to images whose zlib-9 stream is a large fraction of the raw
// data (ratio > 0.025) — on highly compressible images zlib-9 already wins,
// and the DP only helps where the data is less compressible. The DP output is
// kept only when it is smaller than zlib-9, so it can never make an image worse.
// Deterministic: fixed chain limit, fixed candidate lengths, no clock.

const DP_LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const DP_LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DP_DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DP_DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const DP_CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function dpLenCode(len: number): number {
  for (let i = 28; i >= 0; i--) if (len >= DP_LEN_BASE[i]) return i;
  return 0;
}
function dpDistCode(d: number): number {
  for (let i = 29; i >= 0; i--) if (d >= DP_DIST_BASE[i]) return i;
  return 0;
}

const DP_FIXED_LIT_LEN = new Uint8Array(288);
const DP_FIXED_DIST_LEN = new Uint8Array(30);
for (let i = 0; i < 288; i++) DP_FIXED_LIT_LEN[i] = i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8;
for (let i = 0; i < 30; i++) DP_FIXED_DIST_LEN[i] = 5;

/** Length-limited Huffman code lengths from frequencies (max length `maxLen`).
 *  Heap tree, then clamp + exact-change Kraft repair so the code is valid. */
function dpHuffmanLengths(freq: Uint32Array, maxLen: number): Uint8Array {
  const n = freq.length;
  const len = new Uint8Array(n);
  const syms: number[] = [];
  for (let i = 0; i < n; i++) if (freq[i] > 0) syms.push(i);
  if (syms.length === 0) return len;
  if (syms.length === 1) {
    len[syms[0]] = 1;
    return len;
  }
  type Node = { f: number; s: number; l: number; r: number };
  const heap: Node[] = syms.map((s) => ({ f: freq[s], s, l: -1, r: -1 }));
  const nodes: Node[] = [...heap];
  const cmp = (a: Node, b: Node) => (a.f - b.f) || (a.s - b.s);
  const siftDown = (j: number) => {
    for (;;) {
      const l = j * 2 + 1;
      const r = l + 1;
      let m = j;
      if (l < heap.length && cmp(heap[l], heap[m]) < 0) m = l;
      if (r < heap.length && cmp(heap[r], heap[m]) < 0) m = r;
      if (m === j) break;
      [heap[j], heap[m]] = [heap[m], heap[j]];
      j = m;
    }
  };
  const heapify = () => {
    for (let i = (heap.length >> 1) - 1; i >= 0; i--) siftDown(i);
  };
  const pop = (): Node => {
    const top = heap[0];
    const last = heap.pop() as Node;
    if (heap.length > 0) {
      heap[0] = last;
      siftDown(0);
    }
    return top;
  };
  const push = (nd: Node) => {
    heap.push(nd);
    let j = heap.length - 1;
    while (j > 0) {
      const p = (j - 1) >> 1;
      if (cmp(heap[j], heap[p]) >= 0) break;
      [heap[j], heap[p]] = [heap[p], heap[j]];
      j = p;
    }
  };
  heapify();
  while (heap.length > 1) {
    const a = pop();
    const b = pop();
    const parent: Node = { f: a.f + b.f, s: -1, l: nodes.indexOf(a), r: nodes.indexOf(b) };
    nodes.push(parent);
    push(parent);
  }
  const root = nodes.length - 1;
  const depths = new Uint8Array(n);
  const stack: [number, number][] = [[root, 0]];
  while (stack.length > 0) {
    const [idx, d] = stack.pop() as [number, number];
    const nd = nodes[idx];
    if (nd.s >= 0) depths[nd.s] = d;
    else {
      stack.push([nd.l, d + 1]);
      stack.push([nd.r, d + 1]);
    }
  }
  let maxDepth = 0;
  for (let i = 0; i < n; i++) {
    if (depths[i] > 0) {
      len[i] = Math.min(depths[i], maxLen);
      if (depths[i] > maxDepth) maxDepth = depths[i];
    }
  }
  if (maxDepth <= maxLen) return len;
  let S = 0;
  for (let i = 0; i < n; i++) if (len[i] > 0) S += 1 << (maxLen - len[i]);
  const target = 1 << maxLen;
  let excess = S - target;
  while (excess > 0) {
    let best = -1;
    let bestChunk = 0;
    for (let i = 0; i < n; i++) {
      if (len[i] === 0 || len[i] >= maxLen) continue;
      const chunk = 1 << (maxLen - len[i] - 1);
      if (chunk <= excess && (chunk > bestChunk || (chunk === bestChunk && freq[i] < freq[best]))) {
        bestChunk = chunk;
        best = i;
      }
    }
    if (best === -1) break;
    len[best]++;
    excess -= bestChunk;
  }
  if (excess > 0) {
    let inc = -1;
    for (let i = 0; i < n; i++) {
      if (len[i] > 0 && len[i] < maxLen && (inc === -1 || len[i] > len[inc] || (len[i] === len[inc] && freq[i] < freq[inc]))) inc = i;
    }
    if (inc !== -1) {
      const C = 1 << (maxLen - len[inc] - 1);
      len[inc]++;
      let need = C - excess;
      while (need > 0) {
        let dec = -1;
        let decAdd = 0;
        for (let i = 0; i < n; i++) {
          if (len[i] <= 0) continue;
          const add = 1 << (maxLen - len[i]);
          if (add <= need && (add > decAdd || (add === decAdd && freq[i] > freq[dec]))) {
            decAdd = add;
            dec = i;
          }
        }
        if (dec === -1) break;
        len[dec]--;
        need -= decAdd;
      }
    }
  }
  return len;
}

/** Canonical Huffman codes from lengths. */
function dpHuffmanCodes(lengths: Uint8Array): Uint32Array {
  const n = lengths.length;
  const maxLen = Math.max(0, ...lengths);
  const blCount = new Uint32Array(maxLen + 1);
  for (let i = 0; i < n; i++) blCount[lengths[i]]++;
  blCount[0] = 0;
  const nextCode = new Uint32Array(maxLen + 1);
  let code = 0;
  for (let bits = 1; bits <= maxLen; bits++) {
    code = (code + blCount[bits - 1]) << 1;
    nextCode[bits] = code;
  }
  const codes = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const l = lengths[i];
    if (l > 0) codes[i] = nextCode[l]++;
  }
  return codes;
}

class DPBitWriter {
  bytes: number[] = [];
  bitBuf = 0;
  bitCnt = 0;
  write(code: number, len: number): void {
    this.bitBuf |= code << this.bitCnt;
    this.bitCnt += len;
    while (this.bitCnt >= 8) {
      this.bytes.push(this.bitBuf & 0xff);
      this.bitBuf >>>= 8;
      this.bitCnt -= 8;
    }
  }
  writeCode(code: number, len: number): void {
    let rev = 0;
    for (let i = 0; i < len; i++) rev = (rev << 1) | ((code >>> i) & 1);
    this.write(rev, len);
  }
  flush(): Uint8Array {
    if (this.bitCnt > 0) this.bytes.push(this.bitBuf & 0xff);
    this.bitBuf = 0;
    this.bitCnt = 0;
    return Uint8Array.from(this.bytes);
  }
}

const DP_HASH_BITS = 15;
const DP_HASH_SIZE = 1 << DP_HASH_BITS;
const DP_CHAIN = 32;
const DP_MAX_DIST = 32768;
const DP_MIN_MATCH = 3;
const DP_MAX_MATCH = 258;

function dpHash3(d: Uint8Array, p: number): number {
  return ((((d[p] << 5) ^ d[p + 1]) << 5) ^ d[p + 2]) & (DP_HASH_SIZE - 1);
}

function dpMatchLen(d: Uint8Array, u32: Uint32Array, pos: number, cand: number, maxL: number): number {
  const pEnd = pos + maxL;
  if ((pos & 3) === (cand & 3)) {
    let p = pos;
    let c = cand;
    while (p < pEnd && (p & 3) !== 0) {
      if (d[c] !== d[p]) return p - pos;
      p++;
      c++;
    }
    while (p + 4 <= pEnd && u32[p >>> 2] === u32[c >>> 2]) {
      p += 4;
      c += 4;
    }
    while (p < pEnd && d[c] === d[p]) {
      p++;
      c++;
    }
    return p - pos;
  }
  let p = pos;
  let c = cand;
  while (p < pEnd && d[c] === d[p]) {
    p++;
    c++;
  }
  return p - pos;
}

function dpLongestMatch(
  d: Uint8Array,
  u32: Uint32Array,
  head: Int32Array,
  prev: Int32Array,
  start: number,
  pos: number,
  end: number,
): [number, number] {
  if (pos + DP_MIN_MATCH > end) return [0, 0];
  const maxL = Math.min(DP_MAX_MATCH, end - pos);
  let bestLen = 2;
  let bestDist = 0;
  let candRel = head[dpHash3(d, pos)];
  let tried = 0;
  while (candRel >= 0 && tried < DP_CHAIN) {
    const cand = start + candRel;
    const dist = pos - cand;
    if (dist > DP_MAX_DIST || dist <= 0) break;
    if (d[cand] === d[pos] && (bestLen < DP_MIN_MATCH || d[cand + bestLen] === d[pos + bestLen])) {
      const l = dpMatchLen(d, u32, pos, cand, maxL);
      if (l > bestLen) {
        bestLen = l;
        bestDist = dist;
        if (l >= DP_MAX_MATCH) break;
      }
    }
    candRel = prev[candRel];
    tried++;
  }
  if (bestLen < DP_MIN_MATCH) return [0, 0];
  return [bestLen, bestDist];
}

type DPToken = { lit: number } | { len: number; dist: number };

/** DP optimal parse of one block, costed by (litLen, distLen). */
function dpParseBlock(
  d: Uint8Array,
  u32: Uint32Array,
  start: number,
  end: number,
  litLen: Uint8Array,
  distLen: Uint8Array,
): DPToken[] {
  const n = end - start;
  const head = new Int32Array(DP_HASH_SIZE).fill(-1);
  const prev = new Int32Array(n).fill(-1);
  const lenCost = new Float64Array(259);
  for (let L = 3; L <= 258; L++) {
    const lc = dpLenCode(L);
    lenCost[L] = litLen[257 + lc] + DP_LEN_EXTRA[lc];
  }
  const distCost = new Float64Array(DP_MAX_DIST + 1);
  for (let dd = 1; dd <= DP_MAX_DIST; dd++) {
    const dc = dpDistCode(dd);
    distCost[dd] = distLen[dc] + DP_DIST_EXTRA[dc];
  }
  const INF = 1e18;
  const cost = new Float64Array(n + 1).fill(INF);
  const back = new Int32Array(n + 1).fill(-1);
  const backLen = new Int32Array(n + 1).fill(0);
  const backDist = new Int32Array(n + 1).fill(0);
  cost[0] = 0;
  const insert = (p: number) => {
    if (p + DP_MIN_MATCH > end) return;
    const h = dpHash3(d, p);
    prev[p - start] = head[h];
    head[h] = p - start;
  };
  for (let i = 0; i < n; i++) {
    if (cost[i] === INF) continue;
    const pos = start + i;
    const lc = cost[i] + litLen[d[pos]];
    if (lc < cost[i + 1]) {
      cost[i + 1] = lc;
      back[i + 1] = i;
      backLen[i + 1] = 0;
    }
    const [M, D] = dpLongestMatch(d, u32, head, prev, start, pos, end);
    if (M >= DP_MIN_MATCH) {
      const cands: number[] = [M];
      for (let c = 28; c >= 0; c--) {
        const base = DP_LEN_BASE[c];
        if (base > M) continue;
        const top = c === 28 ? 258 : DP_LEN_BASE[c + 1] - 1;
        const L = Math.min(M, top);
        if (L >= 3 && L !== M) cands.push(L);
        if (cands.length >= 10) break;
      }
      const dc = distCost[D];
      for (const L of cands) {
        const nc = cost[i] + lenCost[L] + dc;
        if (nc < cost[i + L]) {
          cost[i + L] = nc;
          back[i + L] = i;
          backLen[i + L] = L;
          backDist[i + L] = D;
        }
      }
    }
    insert(pos);
  }
  const tokens: DPToken[] = [];
  let i = n;
  while (i > 0) {
    const p = back[i];
    if (backLen[i] === 0) tokens.push({ lit: d[start + p] });
    else tokens.push({ len: backLen[i], dist: backDist[i] });
    i = p;
  }
  tokens.reverse();
  tokens.push({ lit: 256 });
  return tokens;
}

function dpEncodeBlock(bw: DPBitWriter, tokens: DPToken[], isLast: boolean): void {
  const litFreq = new Uint32Array(288);
  const distFreq = new Uint32Array(30);
  for (const t of tokens) {
    if ('lit' in t) litFreq[t.lit]++;
    else {
      litFreq[257 + dpLenCode(t.len)]++;
      distFreq[dpDistCode(t.dist)]++;
    }
  }
  const litLen = dpHuffmanLengths(litFreq, 15);
  const distLen = dpHuffmanLengths(distFreq, 15);
  const litCode = dpHuffmanCodes(litLen);
  const distCodeArr = dpHuffmanCodes(distLen);
  let hlit = 286;
  while (hlit > 257 && litLen[hlit - 1] === 0) hlit--;
  let hdist = 30;
  while (hdist > 1 && distLen[hdist - 1] === 0) hdist--;
  const seq: number[] = [];
  for (let i = 0; i < hlit; i++) seq.push(litLen[i]);
  for (let i = 0; i < hdist; i++) seq.push(distLen[i]);
  const clItems: [number, number][] = [];
  {
    let i = 0;
    while (i < seq.length) {
      const v = seq[i];
      if (v === 0) {
        let run = 0;
        while (i + run < seq.length && seq[i + run] === 0) run++;
        let left = run;
        while (left >= 11) {
          const take = Math.min(left, 138);
          clItems.push([18, take - 11]);
          left -= take;
        }
        if (left >= 3) {
          clItems.push([17, left - 3]);
          left = 0;
        }
        while (left > 0) {
          clItems.push([0, 0]);
          left--;
        }
        i += run;
      } else {
        let run = 0;
        while (i + run < seq.length && seq[i + run] === v) run++;
        clItems.push([v, 0]);
        let left = run - 1;
        while (left >= 3) {
          const take = Math.min(left, 6);
          clItems.push([16, take - 3]);
          left -= take;
        }
        while (left > 0) {
          clItems.push([v, 0]);
          left--;
        }
        i += run;
      }
    }
  }
  const clFreq = new Uint32Array(19);
  for (const [s] of clItems) clFreq[s]++;
  const clLen = dpHuffmanLengths(clFreq, 7);
  const clCode = dpHuffmanCodes(clLen);
  let hclen = 19;
  while (hclen > 4 && clLen[DP_CL_ORDER[hclen - 1]] === 0) hclen--;
  bw.write(isLast ? 1 : 0, 1);
  bw.write(2, 2);
  bw.write(hlit - 257, 5);
  bw.write(hdist - 1, 5);
  bw.write(hclen - 4, 4);
  for (let i = 0; i < hclen; i++) bw.write(clLen[DP_CL_ORDER[i]], 3);
  for (const [s, extra] of clItems) {
    bw.writeCode(clCode[s], clLen[s]);
    if (s === 16) bw.write(extra, 2);
    else if (s === 17) bw.write(extra, 3);
    else if (s === 18) bw.write(extra, 7);
  }
  for (const t of tokens) {
    if ('lit' in t) {
      bw.writeCode(litCode[t.lit], litLen[t.lit]);
    } else {
      const lc = dpLenCode(t.len);
      const sym = 257 + lc;
      bw.writeCode(litCode[sym], litLen[sym]);
      const le = DP_LEN_EXTRA[lc];
      if (le > 0) bw.write(t.len - DP_LEN_BASE[lc], le);
      const dc = dpDistCode(t.dist);
      bw.writeCode(distCodeArr[dc], distLen[dc]);
      const de = DP_DIST_EXTRA[dc];
      if (de > 0) bw.write(t.dist - DP_DIST_BASE[dc], de);
    }
  }
}

function dpAdler32(d: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < d.length; i++) {
    a = (a + d[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/** DP optimal-parsing deflate, zlib-wrapped. Two iterations: fixed costs, then dynamic codes. */
function deflateDP(data: Uint8Array): Uint8Array {
  const paddedLen = (data.length + 3) & ~3;
  const buf = new Uint8Array(paddedLen);
  buf.set(data);
  const u32 = new Uint32Array(buf.buffer);
  const bw = new DPBitWriter();
  const BLOCK = 262144;
  for (let start = 0; start < data.length; start += BLOCK) {
    const end = Math.min(start + BLOCK, data.length);
    let tokens = dpParseBlock(buf, u32, start, end, DP_FIXED_LIT_LEN, DP_FIXED_DIST_LEN);
    const litFreq = new Uint32Array(288);
    const distFreq = new Uint32Array(30);
    for (const t of tokens) {
      if ('lit' in t) litFreq[t.lit]++;
      else {
        litFreq[257 + dpLenCode(t.len)]++;
        distFreq[dpDistCode(t.dist)]++;
      }
    }
    const litLen2 = dpHuffmanLengths(litFreq, 15);
    const distLen2 = dpHuffmanLengths(distFreq, 15);
    tokens = dpParseBlock(buf, u32, start, end, litLen2, distLen2);
    dpEncodeBlock(bw, tokens, end === data.length);
  }
  const body = bw.flush();
  const out = new Uint8Array(2 + body.length + 4);
  out[0] = 0x78;
  out[1] = 0xda;
  out.set(body, 2);
  const ad = dpAdler32(data);
  out[2 + body.length] = (ad >>> 24) & 0xff;
  out[3 + body.length] = (ad >>> 16) & 0xff;
  out[4 + body.length] = (ad >>> 8) & 0xff;
  out[5 + body.length] = ad & 0xff;
  return out;
}

// ------------------------------------------------------------------ Main ---

const SCREEN = { level: 6, memLevel: 8, strategy: constants.Z_DEFAULT_STRATEGY };
const FINAL_STRATEGIES = [constants.Z_DEFAULT_STRATEGY, constants.Z_FILTERED];

/** The smallest PNG of one RGBA image: screen every form/filter at level 6,
 *  re-encode the top 3 at level 9 with the best zlib strategy, then try the
 *  DP optimal-parsing deflate on less-compressible images (ratio > 0.025)
 *  and keep it only when it beats zlib-9. */
function encodeImage(rgba: Uint8Array, width: number, height: number): Uint8Array {
  type Cand = { form: Form; raw: Uint8Array; bytes: number };
  const cands: Cand[] = [];
  for (const form of formsOf(rgba)) {
    for (const choice of form.filters) {
      const raw = filtered(form.samples, width, height, form.bpp, choice);
      const z = deflateSync(raw, SCREEN);
      cands.push({ form, raw, bytes: z.length + chunkBytes(form) });
    }
  }
  cands.sort((a, b) => a.bytes - b.bytes);
  let best: { form: Form; raw: Uint8Array; z9: Uint8Array; bytes: number } | null = null;
  for (const cand of cands.slice(0, 3)) {
    for (const strategy of FINAL_STRATEGIES) {
      const z9 = deflateSync(cand.raw, { level: 9, memLevel: 9, strategy });
      const bytes = z9.length + chunkBytes(cand.form);
      if (best === null || bytes < best.bytes) {
        best = { form: cand.form, raw: cand.raw, z9: new Uint8Array(z9), bytes };
      }
    }
  }
  const b = best as { form: Form; raw: Uint8Array; z9: Uint8Array; bytes: number };
  let idat: Uint8Array = b.z9;
  if (b.z9.length / b.raw.length > 0.025) {
    const dp = deflateDP(b.raw);
    if (dp.length < idat.length) idat = dp;
  }
  return pngOfForm(width, height, b.form, idat);
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const image = decodePng(new Uint8Array(readFileSync(join(I, id, 'image.png'))));
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), encodeImage(image.rgba, image.width, image.height));
}
