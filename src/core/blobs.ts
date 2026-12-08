import fs from "node:fs";
import path from "node:path";
import { decodePng, encodePng, pixelHash, pngOrientation, thumbnail } from "./png.js";
import { atomicWrite, mkdirp, sha256Hex, writeJson } from "./util.js";
import type { Workspace } from "./workspace.js";

export interface BlobMeta {
  width: number;
  height: number;
  pixels: string;
  /** Cache version; 2 applies EXIF orientation. Older meta and thumbnails are rebuilt. */
  v?: number;
}
const META_VERSION = 2;

const hexOf = (ref: string): string => ref.replace(/^sha256:/, "");

export const blobPath = (ws: Workspace, ref: string): string => {
  const hex = hexOf(ref);
  return path.join(ws.dir, "blobs", hex.slice(0, 2), `${hex}.png`);
};
export const thumbPath = (ws: Workspace, ref: string): string =>
  path.join(ws.dir, "cache", "thumbs", `${hexOf(ref)}.png`);
const metaPath = (ws: Workspace, ref: string): string => path.join(ws.dir, "cache", "meta", `${hexOf(ref)}.json`);

/**
 * A path to the image the way it is meant to be seen. Almost always the blob itself; a PNG that carries an EXIF
 * rotation (iOS landscape screenshots) gets an upright copy in the cache, for readers that ignore the tag.
 */
export function viewPath(ws: Workspace, ref: string): string {
  const p = blobPath(ws, ref);
  const upright = path.join(ws.dir, "cache", "upright", `${hexOf(ref)}.png`);
  if (fs.existsSync(upright)) return upright;
  let head: Buffer;
  try {
    const fd = fs.openSync(p, "r");
    try {
      head = Buffer.alloc(65536);
      head = head.subarray(0, fs.readSync(fd, head, 0, head.length, 0));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return p;
  }
  if (pngOrientation(head) === 1) return p;
  atomicWrite(upright, encodePng(decodePng(fs.readFileSync(p)), 3));
  return upright;
}

export const hasBlob = (ws: Workspace, ref: string): boolean => fs.existsSync(blobPath(ws, ref));

export function readBlob(ws: Workspace, ref: string): Buffer {
  const p = blobPath(ws, ref);
  if (!fs.existsSync(p)) throw new Error(`image ${ref} is not on this machine (blob missing: ${p})`);
  return fs.readFileSync(p);
}

export interface StoredBlob extends BlobMeta {
  blob: string;
  bytes: number;
  /** true when this call wrote the blob for the first time */
  isNew: boolean;
}

/**
 * Store file bytes content-addressed. Decoding, the pixel hash and the thumbnail are
 * computed once per blob and cached by blob hash.
 */
export function storeBlob(ws: Workspace, bytes: Buffer): StoredBlob {
  const blob = `sha256:${sha256Hex(bytes)}`;
  const target = blobPath(ws, blob);
  const isNew = !fs.existsSync(target);
  if (isNew) atomicWrite(target, bytes);

  const mp = metaPath(ws, blob);
  let meta: BlobMeta | undefined;
  if (fs.existsSync(mp)) {
    try {
      meta = JSON.parse(fs.readFileSync(mp, "utf8")) as BlobMeta;
    } catch {
      meta = undefined;
    }
  }
  const tp = thumbPath(ws, blob);
  if (!meta || meta.v !== META_VERSION || !fs.existsSync(tp)) {
    const stale = !!meta && meta.v !== META_VERSION;
    const raster = decodePng(bytes);
    meta = { width: raster.width, height: raster.height, pixels: pixelHash(raster), v: META_VERSION };
    mkdirp(path.dirname(mp));
    writeJson(mp, meta);
    if (stale || !fs.existsSync(tp)) atomicWrite(tp, encodePng(thumbnail(raster, 480), 3));
  }
  const { v: _v, ...out } = meta;
  return { blob, bytes: bytes.length, isNew, ...out };
}
