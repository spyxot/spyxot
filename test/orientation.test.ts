// iOS writes landscape screenshots as portrait pixels plus an EXIF orientation in an eXIf chunk; browsers rotate
// them for display. Spyxot must see the same picture (size, pixel hash, thumbnail, crops) as the board shows.
import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { decodePng, encodePng, openWorkspace, pngOrientation, storeBlob, thumbPath, viewPath } from "../src/core/index.js";
import { cleanupTmp, tmpDir } from "./support/helpers.js";

afterAll(cleanupTmp);

/** 3 wide, 2 high; each pixel's red channel is its index, so any transform is easy to read back. */
const W = 3, H = 2;
const raster = { width: W, height: H, data: new Uint8Array(W * H * 4).map((_, i) => (i % 4 === 0 ? (i / 4) * 40 + 1 : i % 4 === 3 ? 255 : 0)) };
const reds = (r: { width: number; height: number; data: Uint8Array }) =>
  Array.from({ length: r.height }, (_, y) => Array.from({ length: r.width }, (_, x) => (r.data[(y * r.width + x) * 4]! - 1) / 40));

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** A TIFF block with one IFD entry: Orientation (0x0112, SHORT) = o. */
function exif(o: number, le: boolean): Buffer {
  const t = Buffer.alloc(26);
  t.write(le ? "II" : "MM", 0, "latin1");
  const u16 = (v: number, at: number) => (le ? t.writeUInt16LE(v, at) : t.writeUInt16BE(v, at));
  const u32 = (v: number, at: number) => (le ? t.writeUInt32LE(v, at) : t.writeUInt32BE(v, at));
  u16(42, 2); u32(8, 4); u16(1, 8);
  u16(0x0112, 10); u16(3, 12); u32(1, 14); u16(o, 18);
  return t;
}
/** The plain PNG with an eXIf chunk right after IHDR (where iOS puts it). */
export function withOrientation(o: number, le = false): Buffer {
  const png = encodePng(raster);
  const ihdrEnd = 8 + 25;
  return Buffer.concat([png.subarray(0, ihdrEnd), chunk("eXIf", exif(o, le)), png.subarray(ihdrEnd)]);
}

// What each orientation means on screen, for the 3x2 grid [[0,1,2],[3,4,5]].
const EXPECTED: Record<number, number[][]> = {
  1: [[0, 1, 2], [3, 4, 5]],
  2: [[2, 1, 0], [5, 4, 3]],
  3: [[5, 4, 3], [2, 1, 0]],
  4: [[3, 4, 5], [0, 1, 2]],
  5: [[0, 3], [1, 4], [2, 5]],
  6: [[3, 0], [4, 1], [5, 2]],
  7: [[5, 2], [4, 1], [3, 0]],
  8: [[2, 5], [1, 4], [0, 3]],
};

describe("EXIF orientation in PNGs", () => {
  it.each(Object.keys(EXPECTED).map(Number))("orientation %i decodes the way it is displayed (both byte orders)", (o) => {
    for (const le of [false, true]) {
      const buf = withOrientation(o, le);
      expect(pngOrientation(buf)).toBe(o);
      expect(reds(decodePng(buf))).toEqual(EXPECTED[o]);
    }
  });

  it("a PNG without eXIf is untouched", () => {
    const plain = encodePng(raster);
    expect(pngOrientation(plain)).toBe(1);
    expect(reds(decodePng(plain))).toEqual(EXPECTED[1]);
    // A truncated or garbage eXIf is ignored, never a crash.
    const bad = Buffer.concat([plain.subarray(0, 33), chunk("eXIf", Buffer.from("XXnot tiff")), plain.subarray(33)]);
    expect(pngOrientation(bad)).toBe(1);
  });

  it("stored blobs record the upright size and thumbnail; old caches are rebuilt; agents get an upright copy", () => {
    const root = tmpDir("spyxot-orient-");
    fs.writeFileSync(path.join(root, "review.config.json"), JSON.stringify({ version: 1, sources: [{ dir: "." }] }));
    const ws = openWorkspace(root);
    const buf = withOrientation(8);
    const s = storeBlob(ws, buf);
    expect([s.width, s.height]).toEqual([2, 3]);
    expect(s.pixels).toBe(storeBlob(ws, encodePng(decodePng(buf))).pixels); // same picture, same pixel hash
    const thumb = fs.readFileSync(thumbPath(ws, s.blob));
    expect([thumb.readUInt32BE(16), thumb.readUInt32BE(20)]).toEqual([2, 3]);

    // A cache written before orientation was understood (no version) is rebuilt on the next store.
    const meta = path.join(root, ".review/cache/meta", `${s.blob.slice(7)}.json`);
    fs.writeFileSync(meta, JSON.stringify({ width: 3, height: 2, pixels: "sha256:old" }));
    fs.writeFileSync(thumbPath(ws, s.blob), encodePng(raster));
    expect(storeBlob(ws, buf)).toMatchObject({ width: 2, height: 3 });
    expect(fs.readFileSync(thumbPath(ws, s.blob)).readUInt32BE(16)).toBe(2);

    const view = viewPath(ws, s.blob);
    expect(view).toContain(path.join("cache", "upright"));
    expect(pngOrientation(fs.readFileSync(view))).toBe(1);
    expect(reds(decodePng(fs.readFileSync(view)))).toEqual(EXPECTED[8]);
    const plain = storeBlob(ws, encodePng(raster));
    expect(viewPath(ws, plain.blob)).not.toContain("upright");
  });
});
