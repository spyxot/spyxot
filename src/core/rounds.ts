import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { storeBlob } from "./blobs.js";
import { compareShots } from "./diff.js";
import { deriveTags } from "./derive.js";
import { type ChangeStat, type Round, type ShotRecord, type Tags, formatZodError, roundSchema } from "./schema.js";
import { type CaptureReport, latestCaptureReport } from "./capture.js";
import { resolveSourceDir, scanSources, type ScanResult } from "./scan.js";
import { CAPTURE_SOURCE } from "./schema.js";
import { SpyxotError, nowIso, sortedRecord, writeJson } from "./util.js";
import { type Workspace, resolveAlias } from "./workspace.js";

export const roundFile = (ws: Workspace, n: number): string =>
  path.join(ws.dir, "rounds", `${String(n).padStart(4, "0")}.json`);

export function listRoundNumbers(ws: Workspace): number[] {
  const dir = path.join(ws.dir, "rounds");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .map((f) => /^(\d{4,})\.json$/.exec(f)?.[1])
    .filter((s): s is string => s !== undefined)
    .map(Number)
    .sort((a, b) => a - b);
}

export function loadRound(ws: Workspace, n: number): Round {
  const file = roundFile(ws, n);
  if (!fs.existsSync(file)) throw new SpyxotError(`round ${n} does not exist`, "no_round");
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    throw new SpyxotError(`${file} is not valid JSON: ${(e as Error).message}`, "round_invalid");
  }
  const r = roundSchema.safeParse(raw);
  if (!r.success) throw new SpyxotError(`${file} is invalid: ${formatZodError(r.error)}`, "round_invalid");
  return r.data;
}

export function latestRound(ws: Workspace): Round | null {
  const nums = listRoundNumbers(ws);
  const last = nums[nums.length - 1];
  return last === undefined ? null : loadRound(ws, last);
}

export const latestRoundNumber = (ws: Workspace): number => listRoundNumbers(ws).at(-1) ?? 0;

/** Effective tags for every shot of a round, from the *current* config. */
export function effectiveTags(ws: Workspace, round: Round): Map<string, Tags> {
  const out = new Map<string, Tags>();
  for (const [key, rec] of Object.entries(round.shots))
    out.set(key, deriveTags(ws.config, { key, manifestTags: rec.manifestTags, step: rec.step }));
  return out;
}

function git(dir: string, ...args: string[]): string | null {
  try {
    return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

interface GitInfo {
  top: string;
  commit: string;
  dirty: boolean;
}

function gitInfo(dir: string): GitInfo | null {
  const top = git(dir, "rev-parse", "--show-toplevel");
  if (!top) return null;
  const commit = git(dir, "rev-parse", "--short=7", "HEAD");
  if (!commit) return null;
  const status = git(dir, "status", "--porcelain");
  return { top: fs.realpathSync(top), commit, dirty: !!status };
}

export interface SnapshotOptions {
  label?: string | undefined;
  force?: boolean | undefined;
  /** Snapshot this capture run. Default: the latest run, when a source reads "@capture". */
  capture?: CaptureReport | undefined;
}

export interface ChangeSummary {
  base: number | null;
  added: string[];
  removed: string[];
  /** Carried over unchanged because the capture step that makes them failed. */
  stale: string[];
  changed: string[];
  minor: string[];
  unchanged: number;
  renameHints: { from: string; to: string }[];
}

export interface SnapshotResult {
  written: boolean;
  /** the new round when written, otherwise the latest existing round (0 if none) */
  round: number;
  shotCount: number;
  newBlobs: number;
  summary: ChangeSummary;
  skipped: ScanResult["skipped"];
  reason?: string;
}

export function takeSnapshot(ws: Workspace, opts: SnapshotOptions = {}): SnapshotResult {
  const fromCapture = ws.config.sources.some((s) => s.dir === CAPTURE_SOURCE);
  const capture = opts.capture ?? (fromCapture ? latestCaptureReport(ws) : null) ?? undefined;
  // A plain source folder keeps old files around, so after a failed capture there is no telling fresh from old.
  if (capture && !capture.ok && !fromCapture) {
    const failed = capture.steps.filter((s) => s.status === "failed").map((s) => `${s.name}: ${s.reason === "exit" ? `exit ${s.exitCode}` : s.reason}`);
    throw new SpyxotError(
      `capture command failed (${failed.join(", ")}); no round was made. ${capture.brief ? `What went wrong: ${capture.brief}` : ""}`.trim(),
      "capture_failed",
    );
  }
  if (capture && capture.produced.length === 0 && !capture.ok)
    throw new SpyxotError(
      `capture produced no screenshots, so no round was made. ${capture.brief ? `What went wrong: ${capture.brief}` : ""}`.trim(),
      "capture_failed",
    );
  const scan = scanSources(ws, { captureOut: capture?.outDir });
  const prev = latestRound(ws);

  const gits = ws.config.sources.map((s) => (s.dir === CAPTURE_SOURCE ? gitInfo(ws.root) : gitInfo(resolveSourceDir(ws, s.dir, capture?.outDir))));
  const git0 = gits.find((g) => g !== null) ?? null;

  const shots: Record<string, ShotRecord> = {};
  let newBlobs = 0;
  for (const s of scan.shots.values()) {
    let stored;
    try {
      stored = storeBlob(ws, fs.readFileSync(s.abs));
    } catch (e) {
      throw new SpyxotError(`cannot read ${s.abs} as a PNG: ${(e as Error).message}`, "decode_failed");
    }
    if (stored.isNew) newBlobs++;
    let file = s.abs;
    if (git0) {
      const real = fs.realpathSync(s.abs);
      if (real.startsWith(git0.top + path.sep)) file = path.relative(git0.top, real).split(path.sep).join("/");
    }
    shots[s.key] = {
      blob: stored.blob,
      pixels: stored.pixels,
      width: stored.width,
      height: stored.height,
      bytes: stored.bytes,
      file,
      ...(s.source ? { source: s.source } : {}),
      ...(s.manifestTags ? { manifestTags: s.manifestTags } : {}),
      ...(capture?.files && s.sourceDir === capture.outDir && capture.files[s.rel] ? { step: capture.files[s.rel] } : {}),
      ...(capture?.stitched && s.sourceDir === capture.outDir && capture.stitched[s.rel]
        ? { viewport: { height: capture.stitched[s.rel]!.viewportHeight, frames: capture.stitched[s.rel]!.frames } }
        : {}),
    };
  }

  // Shots the failed capture steps should have made: keep the previous image, marked as not recaptured.
  const staleOf = new Map((capture?.stale ?? []).map((s) => [s.key, s.step]));
  if (prev && capture)
    for (const [key, step] of staleOf) {
      const before = prev.shots[key];
      if (!before || shots[key]) continue;
      shots[key] = { ...before, stale: { since: before.stale?.since ?? prev.round, run: capture.run, step } };
    }

  const summary: ChangeSummary = { base: null, added: [], removed: [], stale: [], changed: [], minor: [], unchanged: 0, renameHints: [] };
  const changedStats: Record<string, ChangeStat> = {};
  if (prev) {
    summary.base = prev.round;
    const prevShots = new Map<string, ShotRecord>();
    for (const [k, v] of Object.entries(prev.shots)) prevShots.set(resolveAlias(ws.config, k), v);
    for (const key of Object.keys(shots).sort()) {
      if (shots[key]!.stale) {
        summary.stale.push(key);
        continue;
      }
      const before = prevShots.get(key);
      if (!before) {
        summary.added.push(key);
        continue;
      }
      const cmp = compareShots(ws, key, before, shots[key]!);
      if (cmp.class === "identical") summary.unchanged++;
      else {
        changedStats[key] = { class: cmp.class, diffPixels: cmp.diffPixels, ratio: cmp.ratio, bbox: cmp.bbox };
        (cmp.class === "minor" ? summary.minor : summary.changed).push(key);
      }
    }
    for (const key of [...prevShots.keys()].sort()) if (!shots[key]) summary.removed.push(key);

    const free = new Set(summary.added);
    for (const from of summary.removed) {
      const a = prevShots.get(from)!;
      const to = [...free].find((k) => shots[k]!.blob === a.blob || shots[k]!.pixels === a.pixels);
      if (to) {
        summary.renameHints.push({ from, to });
        free.delete(to);
      }
    }
  }

  const base = {
    shotCount: Object.keys(shots).length,
    newBlobs,
    summary,
    skipped: scan.skipped,
  };
  const staleChanged =
    summary.stale.length !== Object.values(prev?.shots ?? {}).filter((r) => r.stale).length ||
    summary.stale.some((k) => !prev?.shots[k]?.stale);
  if (prev && !opts.force && !staleChanged && !summary.added.length && !summary.removed.length && !summary.changed.length && !summary.minor.length) {
    return { ...base, written: false, round: prev.round, reason: `no changes since round ${prev.round}` };
  }

  const n = (listRoundNumbers(ws).at(-1) ?? 0) + 1;
  const round: Round = {
    version: 1,
    round: n,
    createdAt: nowIso(),
    ...(opts.label ? { label: opts.label } : {}),
    ...(git0 ? { git: { commit: git0.commit, dirty: git0.dirty } } : {}),
    shots: sortedRecord(shots),
    edges: scan.edges.map((e) => ({ from: e.from, to: e.to, ...(e.label ? { label: e.label } : {}) })),
    changes: prev
      ? {
          base: prev.round,
          added: summary.added,
          removed: summary.removed,
          stale: summary.stale,
          changed: sortedRecord(changedStats),
          unchanged: summary.unchanged,
          renameHints: summary.renameHints,
        }
      : null,
  };
  writeJson(roundFile(ws, n), roundSchema.parse(round));
  return { ...base, written: true, round: n };
}
