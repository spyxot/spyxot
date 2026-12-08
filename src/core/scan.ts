import fs from "node:fs";
import path from "node:path";
import picomatch from "picomatch";
import { isPng } from "./png.js";
import { latestCaptureOut } from "./capture.js";
import { SCROLL_FRAME } from "./stitch.js";
import { CAPTURE_SOURCE, type Manifest, type Tags, formatZodError, manifestSchema } from "./schema.js";
import { SpyxotError, toPosix } from "./util.js";
import { type Workspace, resolveAlias, sourceDir } from "./workspace.js";

export const MANIFEST_FILE = "screens.manifest.json";
const NON_PNG_IMAGE = /\.(jpe?g|webp|gif|heic|heif|bmp|tiff?|avif)$/i;
const IGNORED_DIRS = new Set([".review", ".git", "node_modules"]);

export interface ScannedShot {
  key: string;
  abs: string;
  /** source dir the file came from (absolute) */
  sourceDir: string;
  /** path relative to the source dir, POSIX */
  rel: string;
  title?: string | undefined;
  source?: string | undefined;
  manifestTags?: Tags | undefined;
}

export interface ScanResult {
  shots: Map<string, ScannedShot>;
  skipped: { file: string; reason: string }[];
  edges: { from: string; to: string; label?: string | undefined }[];
}

function walk(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const r = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walk(dir, r));
    else if (entry.isFile()) out.push(r);
  }
  return out.sort();
}

function readManifest(dir: string): Manifest | null {
  const file = path.join(dir, MANIFEST_FILE);
  if (!fs.existsSync(file)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    throw new SpyxotError(`${file} is not valid JSON: ${(e as Error).message}`, "manifest_invalid");
  }
  const r = manifestSchema.safeParse(raw);
  if (!r.success) throw new SpyxotError(`${file} is invalid: ${formatZodError(r.error)}`, "manifest_invalid");
  return r.data;
}

/** Folder a source reads from; the "@capture" source is the given capture output or the latest capture run. */
export function resolveSourceDir(ws: Workspace, dir: string, captureOut?: string): string {
  if (dir !== CAPTURE_SOURCE) return sourceDir(ws, dir);
  const out = captureOut ?? latestCaptureOut(ws);
  if (!out) throw new SpyxotError('no capture has run yet: run "spyxot capture" or "spyxot snapshot --run"', "no_capture_run");
  return out;
}

export function scanSources(ws: Workspace, opts: { captureOut?: string | undefined } = {}): ScanResult {
  const shots = new Map<string, ScannedShot>();
  const skipped: ScanResult["skipped"] = [];
  const edges: ScanResult["edges"] = [];

  for (const src of ws.config.sources) {
    const dir = resolveSourceDir(ws, src.dir, opts.captureOut);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory())
      throw new SpyxotError(`source directory does not exist: ${dir}`, "source_missing");
    const isIncluded = picomatch(src.include, { dot: false });
    const manifest = readManifest(dir);
    const byFile = new Map((manifest?.shots ?? []).map((s) => [toPosix(path.normalize(s.file)), s]));
    for (const e of manifest?.edges ?? []) edges.push(e);

    for (const rel of walk(dir)) {
      if (rel === MANIFEST_FILE) continue;
      const abs = path.join(dir, rel);
      const ext = path.extname(rel);
      if (NON_PNG_IMAGE.test(rel)) {
        skipped.push({ file: abs, reason: `unsupported image type ${ext} (only PNG is accepted)` });
        continue;
      }
      if (ext.toLowerCase() !== ".png" || !isIncluded(rel)) continue;
      // Scroll frames left in a capture folder could not be joined (the capture reports why): not screenshots of their own.
      if (src.dir === CAPTURE_SOURCE && SCROLL_FRAME.test(path.basename(rel))) continue;
      const head = Buffer.alloc(8);
      const fd = fs.openSync(abs, "r");
      try {
        fs.readSync(fd, head, 0, 8, 0);
      } finally {
        fs.closeSync(fd);
      }
      if (!isPng(head)) {
        skipped.push({ file: abs, reason: "file has a .png extension but is not a PNG" });
        continue;
      }
      const entry = byFile.get(rel);
      let key = entry?.id ?? rel.slice(0, -ext.length);
      if (src.prefix) key = `${src.prefix.replace(/\/+$/, "")}/${key}`;
      key = resolveAlias(ws.config, key);
      const prior = shots.get(key);
      if (prior) {
        throw new SpyxotError(
          `key collision: "${key}" is produced by both ${prior.abs} and ${abs} (use a source "prefix" or a manifest "id")`,
          "key_collision",
        );
      }
      shots.set(key, {
        key,
        abs,
        sourceDir: dir,
        rel,
        title: entry?.title,
        source: entry?.source,
        manifestTags: entry?.tags,
      });
    }
  }
  return { shots, skipped, edges };
}
