import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export class SpyxotError extends Error {
  constructor(message: string, readonly code: string = "error") {
    super(message);
    this.name = "SpyxotError";
  }
}

export const sha256Hex = (data: Uint8Array | string): string => createHash("sha256").update(data).digest("hex");

export const toPosix = (p: string): string => p.split(path.sep).join("/");

export function mkdirp(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

/** Write via temp file + rename so readers never see a partial file. */
export function atomicWrite(file: string, data: string | Uint8Array): void {
  mkdirp(path.dirname(file));
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

export function writeJson(file: string, value: unknown): void {
  atomicWrite(file, JSON.stringify(value, null, 2) + "\n");
}

export function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export const nowIso = (): string => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

export function sortedRecord<T>(rec: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(rec).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
