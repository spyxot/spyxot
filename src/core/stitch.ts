// Joins the screenshots a test takes while scrolling one screen into a single tall image.
//
// A phone screenshot only shows what is on screen. To review a scrollable screen whole, the test scrolls and saves a
// frame each time (settings.scroll-1.png, settings.scroll-2.png, ...). Spyxot works out from the pixels what stays put
// (status bar, navigation bar, tab bar) and how far the content really moved between two frames, so the test does not
// need to scroll by exact amounts, and a fling or a short last scroll is fine.
import fs from "node:fs";
import path from "node:path";
import { type Raster, decodePng, encodePng } from "./png.js";
import { mkdirp } from "./util.js";

/** Frames of one screen: <name>.scroll-<n>.png, n from 1, top to bottom. */
export const SCROLL_FRAME = /^(.+)\.scroll-(\d+)\.png$/i;

export interface StitchResult {
  raster: Raster;
  /** Height of one frame: the screen the user sees at once. */
  viewportHeight: number;
  /** Rows left out of the matching at the top and bottom (bars, at least 15% / 18% of the frame). */
  header: number;
  footer: number;
  /** How far the content moved between consecutive frames, in pixels. */
  offsets: number[];
  /** Frames that added nothing (the end of the content was already reached), dropped. */
  dropped: number;
}

export class StitchError extends Error {}

const BLOCKS = 48;
/** The right edge holds the scroll indicator, which differs between frames: left out of every comparison. */
const MARGIN = 0.05;

/** One small vector per row: the average colour of BLOCKS column blocks, right margin excluded. */
function rowFeatures(r: Raster): Float32Array {
  const usable = Math.max(BLOCKS, Math.floor(r.width * (1 - MARGIN)));
  const bw = usable / BLOCKS;
  const f = new Float32Array(r.height * BLOCKS);
  for (let y = 0; y < r.height; y++) {
    const row = y * r.width * 4;
    for (let b = 0; b < BLOCKS; b++) {
      const x0 = Math.floor(b * bw);
      const x1 = Math.max(x0 + 1, Math.floor((b + 1) * bw));
      let sum = 0;
      let n = 0;
      for (let x = x0; x < x1; x += 2) {
        const i = row + x * 4;
        sum += r.data[i]! + r.data[i + 1]! + r.data[i + 2]!;
        n++;
      }
      f[y * BLOCKS + b] = sum / (3 * n);
    }
  }
  return f;
}

const rowDiff = (a: Float32Array, ya: number, b: Float32Array, yb: number): number => {
  let d = 0;
  for (let k = 0; k < BLOCKS; k++) d += Math.abs(a[ya * BLOCKS + k]! - b[yb * BLOCKS + k]!);
  return d / BLOCKS;
};

const SAME = 1.5;

/** Rows at the top (or bottom) that are the same in both frames. */
function fixedRows(a: Float32Array, b: Float32Array, h: number, fromBottom: boolean): number {
  let n = 0;
  while (n < h) {
    const y = fromBottom ? h - 1 - n : n;
    if (rowDiff(a, y, b, y) > SAME) break;
    n++;
  }
  return n;
}

/** Mean per-pixel difference of a row pair at full resolution (right margin excluded). */
function pixelRowDiff(a: Raster, ya: number, b: Raster, yb: number): number {
  const w = Math.floor(a.width * (1 - MARGIN));
  let d = 0;
  for (let x = 0; x < w; x++) {
    const i = (ya * a.width + x) * 4;
    const j = (yb * b.width + x) * 4;
    d += Math.abs(a.data[i]! - b.data[j]!) + Math.abs(a.data[i + 1]! - b.data[j + 1]!) + Math.abs(a.data[i + 2]! - b.data[j + 2]!);
  }
  return d / (3 * w);
}

/**
 * How far the content moved from frame a to frame b, within the rows [top, bottom) that scroll. Returns 0 when b shows
 * the same content as a (nothing moved).
 */
function scrollOffset(a: Float32Array, b: Float32Array, top: number, bottom: number): { d: number; cost: number; runnerUp: number; overlap: number } {
  const m = bottom - top;
  const minOverlap = Math.max(16, Math.floor(m * 0.08));
  let best = { d: -1, cost: Infinity };
  const scores: { d: number; cost: number }[] = [];
  for (let d = 0; d <= m - minOverlap; d++) {
    const n = m - d;
    const step = Math.max(1, Math.floor(n / 320));
    let cost = 0;
    let k = 0;
    // Every candidate is scored in full: the rows just under a glass bar differ a little, so a partial score can
    // throw away the right offset.
    for (let i = 0; i < n; i += step, k++) cost += rowDiff(a, top + d + i, b, top + i);
    cost /= Math.max(1, k);
    scores.push({ d, cost });
    if (cost < best.cost - 0.001) best = { d, cost };
  }
  // Rivals: other positions that overlap about as much (a few rows of plain background match anywhere and prove
  // nothing). Judge them by how many rows actually differ, since a shift of a few rows only shows at edges.
  const overlap = m - best.d;
  const mismatched = (d: number): number => {
    let bad = 0;
    for (let i = 0; i < m - d; i++) if (rowDiff(a, top + d + i, b, top + i) > SAME) bad++;
    return bad / Math.max(1, m - d);
  };
  const rivals = scores
    .filter((x) => Math.abs(x.d - best.d) > 3 && m - x.d >= overlap * 0.5)
    .sort((p, q) => p.cost - q.cost)
    .slice(0, 6);
  const runnerUp = Math.min(Infinity, ...rivals.map((x) => mismatched(x.d)));
  // runnerUp: the share of rows that differ at the closest rival position (0: the overlap lines up there too).
  return { ...best, runnerUp, overlap: overlap / m };
}

export function stitchFrames(frames: Raster[]): StitchResult {
  if (!frames.length) throw new StitchError("no frames");
  const { width: W, height: H } = frames[0]!;
  for (const [i, f] of frames.entries())
    if (f.width !== W || f.height !== H) throw new StitchError(`frame ${i + 1} is ${f.width}x${f.height}, frame 1 is ${W}x${H}: every frame must be the same size`);
  if (frames.length === 1) return { raster: frames[0]!, viewportHeight: H, header: 0, footer: 0, offsets: [], dropped: 0 };

  const feats = frames.map(rowFeatures);
  // What stays put across the whole sequence: the smallest fixed band over all consecutive pairs.
  let header = H;
  let footer = H;
  for (let i = 0; i + 1 < frames.length; i++) {
    const same = fixedRows(feats[i]!, feats[i + 1]!, H, false);
    if (same === H) continue; // identical frames: the end was reached, says nothing about fixed bars
    header = Math.min(header, same);
    footer = Math.min(footer, fixedRows(feats[i]!, feats[i + 1]!, H, true));
  }
  if (header === H) return { raster: frames[0]!, viewportHeight: H, header: 0, footer: 0, offsets: [], dropped: frames.length - 1 };
  // Line frames up on the middle of the screen only. Bars are often see-through (content shows through a glass tab bar
  // or navigation bar) and a large title collapses after the first scroll, so the edges are never trusted, even when
  // they look fixed.
  const top = Math.max(header, Math.round(H * 0.15));
  const bottom = Math.min(H - footer, Math.round(H * 0.82));
  if (bottom - top < H * 0.3) throw new StitchError(`only ${Math.max(0, bottom - top)} of ${H} rows scroll between frames: nothing seems to scroll`);
  const offsets: number[] = [];
  const kept: number[] = [0];
  for (let i = 1; i < frames.length; i++) {
    const prev = kept[kept.length - 1]!;
    const { d, cost, runnerUp, overlap } = scrollOffset(feats[prev]!, feats[i]!, top, bottom);
    if (d < 0 || cost > 6) throw new StitchError(`frame ${i + 1} does not continue frame ${prev + 1} (no overlapping content found; scroll less than a full screen between frames)`);
    if (d > 0 && (runnerUp < 0.02 || overlap < 0.2))
      throw new StitchError(`frames ${prev + 1} and ${i + 1} overlap too little to line up for certain (the shared part looks the same at several positions); scroll at most about 70% of the screen between frames`);
    if (d === 0) continue; // nothing moved: the end of the content was already reached
    // Confirm at full resolution on a sample of the overlapping rows.
    const n = bottom - top - d;
    let worst = 0;
    for (let s = 0; s < 24; s++) {
      const y = top + Math.floor((s * n) / 24);
      worst = Math.max(worst, pixelRowDiff(frames[prev]!, y + d, frames[i]!, y));
    }
    if (worst > 12) throw new StitchError(`frame ${i + 1} only roughly matches frame ${prev + 1} (content changed while scrolling?)`);
    offsets.push(d);
    kept.push(i);
  }

  const total = H + offsets.reduce((a, b) => a + b, 0);
  const out = new Uint8Array(W * total * 4);
  const rowBytes = W * 4;
  const copy = (f: Raster, from: number, to: number, at: number): number => {
    out.set(f.data.subarray(from * rowBytes, to * rowBytes), at * rowBytes);
    return at + (to - from);
  };
  // The first frame down to the middle band's end, then the rows each later frame scrolled into that band, then the
  // rest of the last frame (the end of the content and the bottom bar over it).
  let y = copy(frames[0]!, 0, bottom, 0);
  for (const [k, d] of offsets.entries()) y = copy(frames[kept[k + 1]!]!, bottom - d, bottom, y);
  copy(frames[kept[kept.length - 1]!]!, bottom, H, y);
  return { raster: { width: W, height: total, data: out }, viewportHeight: H, header: top, footer: H - bottom, offsets, dropped: frames.length - kept.length };
}

export interface StitchedShot {
  /** Path of the joined image inside the output folder. */
  rel: string;
  frames: number;
  viewportHeight: number;
  height: number;
}

/**
 * Join every <name>.scroll-<n>.png group in a capture output folder into <name>.png. The frames move to `framesDir`
 * (kept for checking, never scanned). A group that cannot be joined stays as frames and is reported.
 */
export function stitchOutput(
  outDir: string,
  framesDir: string,
  /** Only groups with a frame this predicate accepts (path inside outDir), e.g. the frames one step wrote. */
  only: (frameRel: string) => boolean = () => true,
): { stitched: StitchedShot[]; errors: { rel: string; message: string }[] } {
  const groups = new Map<string, { frames: { n: number; abs: string }[]; picked: boolean }>();
  const walk = (dir: string): void => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else {
        const m = SCROLL_FRAME.exec(e.name);
        if (!m) continue;
        const rel = path.relative(outDir, path.join(dir, `${m[1]}.png`)).split(path.sep).join("/");
        const g = groups.get(rel) ?? { frames: [], picked: false };
        g.picked ||= only(path.relative(outDir, abs).split(path.sep).join("/"));
        g.frames.push({ n: Number(m[2]), abs });
        groups.set(rel, g);
      }
    }
  };
  walk(outDir);
  const stitched: StitchedShot[] = [];
  const errors: { rel: string; message: string }[] = [];
  for (const [rel, g] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    if (!g.picked) continue;
    const list = g.frames;
    list.sort((a, b) => a.n - b.n);
    const target = path.join(outDir, rel);
    try {
      if (fs.existsSync(target)) throw new StitchError(`${rel} exists as well as its scroll frames: save one or the other`);
      const r = stitchFrames(list.map((f) => decodePng(fs.readFileSync(f.abs))));
      fs.writeFileSync(target, encodePng(r.raster, 6));
      const dest = path.join(framesDir, path.dirname(rel));
      mkdirp(dest);
      for (const f of list) fs.renameSync(f.abs, path.join(dest, path.basename(f.abs)));
      stitched.push({ rel, frames: list.length, viewportHeight: r.viewportHeight, height: r.raster.height });
    } catch (e) {
      errors.push({ rel, message: (e as Error).message });
    }
  }
  return { stitched, errors };
}
