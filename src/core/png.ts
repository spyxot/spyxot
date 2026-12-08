import { PNG } from "pngjs";
import { sha256Hex } from "./util.js";

export interface Raster {
  width: number;
  height: number;
  /** RGBA, 8 bits per channel */
  data: Uint8Array;
}

export const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function isPng(buf: Uint8Array): boolean {
  return buf.length >= 8 && PNG_MAGIC.every((b, i) => buf[i] === b);
}

/**
 * The EXIF orientation (1-8) a PNG carries in an eXIf chunk, or 1. iOS writes landscape screenshots as portrait
 * pixels plus orientation 6 or 8; browsers rotate them for display, so everything else must too.
 */
export function pngOrientation(buf: Uint8Array): number {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (!isPng(b)) return 1;
  for (let o = 8; o + 8 <= b.length; ) {
    const len = b.readUInt32BE(o);
    const type = b.toString("latin1", o + 4, o + 8);
    if (type === "IDAT" || type === "IEND") return 1; // eXIf must come before the image data
    if (type === "eXIf" && o + 8 + len <= b.length) return exifOrientation(b.subarray(o + 8, o + 8 + len));
    o += 12 + len;
  }
  return 1;
}

function exifOrientation(t: Buffer): number {
  if (t.length < 8) return 1;
  const le = t.toString("latin1", 0, 2) === "II";
  if (!le && t.toString("latin1", 0, 2) !== "MM") return 1;
  const u16 = (o: number) => (le ? t.readUInt16LE(o) : t.readUInt16BE(o));
  const u32 = (o: number) => (le ? t.readUInt32LE(o) : t.readUInt32BE(o));
  const ifd = u32(4);
  if (ifd + 2 > t.length) return 1;
  const n = u16(ifd);
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12;
    if (e + 12 > t.length) break;
    if (u16(e) === 0x0112) {
      const v = u16(e + 8);
      return v >= 1 && v <= 8 ? v : 1;
    }
  }
  return 1;
}

/** The raster as it is meant to be seen: EXIF orientation applied (2-8 mirror and/or rotate). */
export function orient(r: Raster, orientation: number): Raster {
  if (orientation <= 1 || orientation > 8) return r;
  const { width: w, height: h, data } = r;
  const swap = orientation >= 5;
  const W = swap ? h : w;
  const H = swap ? w : h;
  const out = new Uint8Array(W * H * 4);
  const src = data.byteOffset % 4 === 0 ? new Uint32Array(data.buffer, data.byteOffset, w * h) : new Uint32Array(Uint8Array.from(data).buffer);
  const dst = new Uint32Array(out.buffer);
  for (let Y = 0; Y < H; Y++)
    for (let X = 0; X < W; X++) {
      let x: number, y: number;
      switch (orientation) {
        case 2: x = w - 1 - X; y = Y; break;
        case 3: x = w - 1 - X; y = h - 1 - Y; break;
        case 4: x = X; y = h - 1 - Y; break;
        case 5: x = Y; y = X; break;
        case 6: x = Y; y = h - 1 - X; break;
        case 7: x = w - 1 - Y; y = h - 1 - X; break;
        default: x = w - 1 - Y; y = X; break; // 8
      }
      dst[Y * W + X] = src[y * w + x]!;
    }
  return { width: W, height: H, data: out };
}

/** Decode a PNG as it is displayed (orientation applied), so sizes, hashes, thumbnails and crops match the browser. */
export function decodePng(buf: Uint8Array): Raster {
  const png = PNG.sync.read(Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength));
  const r: Raster = { width: png.width, height: png.height, data: new Uint8Array(png.data.buffer, png.data.byteOffset, png.data.byteLength) };
  return orient(r, pngOrientation(buf));
}

export function encodePng(r: Raster, compressionLevel = 6): Buffer {
  const png = new PNG({ width: r.width, height: r.height });
  Buffer.from(r.data.buffer, r.data.byteOffset, r.data.byteLength).copy(png.data);
  return PNG.sync.write(png, { deflateLevel: compressionLevel });
}

/** SHA-256 over width, height (uint32 BE) and the RGBA bytes. */
export function pixelHash(r: Raster): string {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(r.width, 0);
  head.writeUInt32BE(r.height, 4);
  const h = sha256Hex(Buffer.concat([head, Buffer.from(r.data.buffer, r.data.byteOffset, r.data.byteLength)]));
  return `sha256:${h}`;
}

/** Area-average downscale to the given width (never upscales). */
export function thumbnail(r: Raster, targetWidth = 480): Raster {
  if (r.width <= targetWidth) return r;
  const scale = r.width / targetWidth;
  const w = targetWidth;
  const h = Math.max(1, Math.round(r.height / scale));
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const y0 = Math.min(r.height - 1, Math.floor(y * scale));
    const y1 = Math.min(r.height, Math.max(y0 + 1, Math.floor((y + 1) * scale)));
    for (let x = 0; x < w; x++) {
      const x0 = Math.min(r.width - 1, Math.floor(x * scale));
      const x1 = Math.min(r.width, Math.max(x0 + 1, Math.floor((x + 1) * scale)));
      let sr = 0, sg = 0, sb = 0, sa = 0;
      const n = (x1 - x0) * (y1 - y0);
      for (let yy = y0; yy < y1; yy++) {
        let i = (yy * r.width + x0) * 4;
        for (let xx = x0; xx < x1; xx++, i += 4) {
          sr += r.data[i]!; sg += r.data[i + 1]!; sb += r.data[i + 2]!; sa += r.data[i + 3]!;
        }
      }
      const o = (y * w + x) * 4;
      out[o] = Math.round(sr / n); out[o + 1] = Math.round(sg / n);
      out[o + 2] = Math.round(sb / n); out[o + 3] = Math.round(sa / n);
    }
  }
  return { width: w, height: h, data: out };
}

/**
 * Crop a fractional box out of a raster, padded by `pad` (fraction of the image size) on each side.
 * A pin is cropped as a square-ish window of `pinSize` (fraction of the width) around the point.
 */
export function cropRegion(
  r: Raster,
  region: { type: "box"; x: number; y: number; w: number; h: number } | { type: "pin"; x: number; y: number },
  pad = 0.05,
  pinSize = 0.4,
): Raster {
  const box =
    region.type === "box"
      ? region
      : { x: region.x - pinSize / 2, y: region.y - (pinSize * r.width) / r.height / 2, w: pinSize, h: (pinSize * r.width) / r.height };
  const x0 = Math.max(0, Math.floor((box.x - pad) * r.width));
  const x1 = Math.min(r.width, Math.ceil((box.x + box.w + pad) * r.width));
  const y0 = Math.max(0, Math.floor((box.y - pad) * r.height));
  const y1 = Math.min(r.height, Math.ceil((box.y + box.h + pad) * r.height));
  const w = Math.max(1, x1 - x0);
  const h = Math.max(1, y1 - y0);
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const srcY = Math.min(r.height - 1, y0 + y);
    const start = (srcY * r.width + Math.min(r.width - 1, x0)) * 4;
    data.set(r.data.subarray(start, start + w * 4), y * w * 4);
  }
  return { width: w, height: h, data };
}
