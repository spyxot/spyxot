import fs from "node:fs";
import path from "node:path";
import picomatch from "picomatch";
import pixelmatch from "pixelmatch";
import { readBlob } from "./blobs.js";
import { type Raster, decodePng, encodePng } from "./png.js";
import type { Config, DiffClass, Rect, ShotRecord } from "./schema.js";
import { atomicWrite } from "./util.js";
import type { Workspace } from "./workspace.js";

/** guards fraction*size products like 0.51*100 = 51.00000000000001 */
const EPS = 1e-6;

export interface DiffOptions {
  pixelTolerance: number;
  minorRatio: number;
  ignore: Rect[];
}

export interface DiffResult {
  class: DiffClass;
  diffPixels: number;
  /** over unmasked pixels */
  ratio: number;
  bbox: Rect | null;
  sizeChanged: boolean;
  /** One byte per pixel (1 = differs) at the new image's size; null when sizes differ. */
  mask: Uint8Array | null;
  width: number;
  height: number;
}

export function diffOptionsFor(config: Config, key: string): DiffOptions {
  const ignore: Rect[] = [];
  for (const rule of config.ignore) if (picomatch.isMatch(key, rule.match)) ignore.push(...rule.rects);
  return { pixelTolerance: config.diff.pixelTolerance, minorRatio: config.diff.minorRatio, ignore };
}

function ignoreMask(width: number, height: number, rects: Rect[]): { mask: Uint8Array; count: number } {
  const mask = new Uint8Array(width * height);
  let count = 0;
  for (const r of rects) {
    const x0 = Math.max(0, Math.floor(r.x * width + EPS));
    const x1 = Math.min(width, Math.ceil((r.x + r.w) * width - EPS));
    const y0 = Math.max(0, Math.floor(r.y * height + EPS));
    const y1 = Math.min(height, Math.ceil((r.y + r.h) * height - EPS));
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const i = y * width + x;
        if (!mask[i]) {
          mask[i] = 1;
          count++;
        }
      }
  }
  return { mask, count };
}

export function diffRasters(a: Raster, b: Raster, opts: DiffOptions): DiffResult {
  if (a.width !== b.width || a.height !== b.height) {
    return {
      class: "changed",
      diffPixels: Math.max(a.width * a.height, b.width * b.height),
      ratio: 1,
      bbox: { x: 0, y: 0, w: 1, h: 1 },
      sizeChanged: true,
      mask: null,
      width: b.width,
      height: b.height,
    };
  }
  const { width, height } = b;
  const ign = ignoreMask(width, height, opts.ignore);
  const out = new Uint8Array(width * height * 4);
  pixelmatch(a.data, b.data, out, width, height, {
    threshold: opts.pixelTolerance,
    diffMask: true,
    diffColor: [255, 0, 0],
    aaColor: [0, 0, 255],
    ...(ign.count > 0 ? { ignoreMask: ign.mask } : {}),
  });
  const mask = new Uint8Array(width * height);
  let diffPixels = 0;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const o = i * 4;
      if (out[o] === 255 && out[o + 1] === 0 && out[o + 2] === 0 && out[o + 3] === 255) {
        mask[i] = 1;
        diffPixels++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  const unmasked = width * height - ign.count;
  const ratio = unmasked > 0 ? diffPixels / unmasked : 0;
  const bbox: Rect | null =
    diffPixels === 0
      ? null
      : { x: minX / width, y: minY / height, w: (maxX - minX + 1) / width, h: (maxY - minY + 1) / height };
  const cls: DiffClass = diffPixels === 0 ? "identical" : ratio < opts.minorRatio ? "minor" : "changed";
  return { class: cls, diffPixels, ratio, bbox, sizeChanged: false, mask, width, height };
}

/** Number of differing pixels of `mask` inside the box (fractions), padded by `pad` of the image size on each side. */
export function maskPixelsInBox(mask: Uint8Array, width: number, height: number, box: Rect, pad = 0): number {
  const x0 = Math.max(0, Math.floor((box.x - pad) * width + EPS));
  const x1 = Math.min(width, Math.ceil((box.x + box.w + pad) * width - EPS));
  const y0 = Math.max(0, Math.floor((box.y - pad) * height + EPS));
  const y1 = Math.min(height, Math.ceil((box.y + box.h + pad) * height - EPS));
  let n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (mask[y * width + x]) n++;
  return n;
}

export interface ShotCompare extends DiffResult {
  /** false when an image blob was needed but is not on this machine */
  compared: boolean;
}

/**
 * Compare two stored shots (design 6.2): same blob or same pixels is identical without decoding;
 * otherwise decode both and run pixelmatch with the key's ignore rects.
 */
export function compareShots(ws: Workspace, key: string, a: ShotRecord, b: ShotRecord): ShotCompare {
  const identical: ShotCompare = {
    class: "identical", diffPixels: 0, ratio: 0, bbox: null, sizeChanged: false, mask: null,
    width: b.width, height: b.height, compared: true,
  };
  if (a.blob === b.blob || a.pixels === b.pixels) return identical;
  if (a.width !== b.width || a.height !== b.height) {
    const r = diffRasters({ width: a.width, height: a.height, data: new Uint8Array(0) }, { width: b.width, height: b.height, data: new Uint8Array(0) }, diffOptionsFor(ws.config, key));
    return { ...r, compared: true };
  }
  let ra: Raster, rb: Raster;
  try {
    ra = decodePng(readBlob(ws, a.blob));
    rb = decodePng(readBlob(ws, b.blob));
  } catch {
    return { ...identical, class: "changed", ratio: 1, diffPixels: 0, compared: false };
  }
  return { ...diffRasters(ra, rb, diffOptionsFor(ws.config, key)), compared: true };
}

/**
 * A viewable overlay of `after` with the differing pixels painted red over a dimmed copy.
 * Differently sized images produce `after` with a red frame. Cached by blob pair under cache/diff/.
 */
export function diffOverlayPng(ws: Workspace, key: string, aRef: string, bRef: string): Buffer {
  const hex = (r: string): string => r.replace(/^sha256:/, "");
  const file = path.join(ws.dir, "cache", "diff", `${hex(aRef)}-${hex(bRef)}.png`);
  if (fs.existsSync(file)) return fs.readFileSync(file);
  const a = decodePng(readBlob(ws, aRef));
  const b = decodePng(readBlob(ws, bRef));
  const out = new Uint8Array(b.data.length);
  if (a.width !== b.width || a.height !== b.height) {
    out.set(b.data);
    const t = Math.max(2, Math.round(Math.min(b.width, b.height) / 100));
    for (let y = 0; y < b.height; y++)
      for (let x = 0; x < b.width; x++)
        if (x < t || y < t || x >= b.width - t || y >= b.height - t) out.set([255, 0, 0, 255], (y * b.width + x) * 4);
  } else {
    const d = diffRasters(a, b, diffOptionsFor(ws.config, key));
    for (let i = 0; i < b.width * b.height; i++) {
      const o = i * 4;
      if (d.mask?.[i]) out.set([255, 0, 0, 255], o);
      else {
        out[o] = Math.round(b.data[o]! * 0.35 + 255 * 0.65 * 0.35);
        out[o + 1] = Math.round(b.data[o + 1]! * 0.35 + 255 * 0.65 * 0.35);
        out[o + 2] = Math.round(b.data[o + 2]! * 0.35 + 255 * 0.65 * 0.35);
        out[o + 3] = 255;
      }
    }
  }
  const png = encodePng({ width: b.width, height: b.height, data: out }, 3);
  atomicWrite(file, png);
  return png;
}
