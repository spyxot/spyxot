import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PNG } from "pngjs";
import { type Workspace, openWorkspace } from "../../src/core/index.js";

export const REPO = path.resolve(import.meta.dirname, "../..");
export const BIN = path.join(REPO, "dist/cli/main.js");
export const FIXTURES = path.join(REPO, "test/fixtures/revpulse");

const made: string[] = [];
export function tmpDir(prefix = "spyxot-"): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  made.push(d);
  return d;
}
export function cleanupTmp(): void {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
}

export type RGBA = [number, number, number, number];

export interface Img {
  width: number;
  height: number;
  data: Buffer;
}

export function solid(width: number, height: number, c: RGBA = [30, 60, 90, 255]): Img {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set(c, i * 4);
  return { width, height, data };
}

export function paint(img: Img, x: number, y: number, w: number, h: number, c: RGBA): Img {
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) img.data.set(c, (yy * img.width + xx) * 4);
  return img;
}

export function writePng(file: string, img: Img, level = 6): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const png = new PNG({ width: img.width, height: img.height });
  img.data.copy(png.data);
  fs.writeFileSync(file, PNG.sync.write(png, { deflateLevel: level }));
}

/** A real workspace on disk: <root>/review.config.json, <root>/shots as the source, .review/ */
export function makeWorkspace(extra: Record<string, unknown> = {}): { root: string; shots: string; ws: Workspace } {
  const root = tmpDir();
  const shots = path.join(root, "shots");
  fs.mkdirSync(shots, { recursive: true });
  fs.writeFileSync(
    path.join(root, "review.config.json"),
    JSON.stringify({ version: 1, sources: [{ dir: "shots" }], ...extra }, null, 2),
  );
  return { root, shots, ws: openWorkspace(root) };
}

export function reopen(root: string): Workspace {
  return openWorkspace(root);
}

export interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export function cli(args: string[], cwd: string): CliResult {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

export function cliAsync(args: string[], cwd: string): Promise<CliResult> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [BIN, ...args], { cwd });
    let stdout = "", stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

export const readJson = (file: string): any => JSON.parse(fs.readFileSync(file, "utf8"));
