// Runs the project's own capture command(s) into a fresh folder and reports what came out.
//
// Spyxot does not drive simulators or browsers itself here: each step is a shell command the project already has
// (xcodebuild screenshot tests, a Gradle task, a Playwright script...). What Spyxot owns is the bookkeeping that keeps
// a broken capture from turning into wrong data:
//   - every run writes into a new, empty folder, so nothing stale from an earlier run is mistaken for new;
//   - a step is judged by the screenshots it produced, not only its exit code (exit 0 with no images is a failure);
//   - screens a failed step was responsible for are reported as "not recaptured" (stale), never as "removed";
//   - every failure comes with a brief a coding agent can act on without asking the user anything.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import picomatch from "picomatch";
import { isPng } from "./png.js";
import { SCROLL_FRAME, stitchOutput } from "./stitch.js";
import { latestRound } from "./rounds.js";
import { resolveSourceDir, scanSources } from "./scan.js";
import { CAPTURE_SOURCE, type CaptureStep, type Config } from "./schema.js";
import { SpyxotError, mkdirp, nowIso, writeJson } from "./util.js";
import { type Workspace, expandHome, resolveAlias } from "./workspace.js";

export const captureDir = (ws: Workspace): string => path.join(ws.dir, "capture");
const runningFile = (ws: Workspace): string => path.join(captureDir(ws), "running.json");
const latestFile = (ws: Workspace): string => path.join(captureDir(ws), "latest.json");
const KEEP_RUNS = 5;
const LOG_TAIL = 30;
const EXCERPT_MAX = 25;

export type StepStatus = "ok" | "flaky" | "failed";
export type FailureKind = "environment" | "code";

export interface StepResult {
  name: string;
  /** The command as run, with {out} filled in. */
  command: string;
  status: StepStatus;
  /** Why the last attempt failed. */
  reason: "exit" | "timeout" | "no_files" | "spawn" | "stitch" | null;
  /** Where the fix belongs: the machine (simulator, tools) or the project's capture code. */
  kind: FailureKind | null;
  exitCode: number | null;
  attempts: number;
  /** PNGs this step wrote or rewrote in the run's folder. */
  files: number;
  durationMs: number;
  log: string;
  /** The lines of the log that explain the failure (or its tail when nothing stands out). */
  excerpt: string[];
}

export interface CaptureReport {
  version: 1;
  run: string;
  startedAt: string;
  finishedAt: string;
  outDir: string;
  /** Every step succeeded (possibly after a retry). */
  ok: boolean;
  steps: StepResult[];
  /** Shot keys found in the run's folder. */
  produced: string[];
  /** Which step wrote each file, by path inside the run's folder (the last step to write it wins). */
  files?: Record<string, string>;
  /** Screens joined from scroll frames: how many frames, and the height of one screen (where the board folds). */
  stitched?: Record<string, { frames: number; viewportHeight: number }>;
  /** Keys of the latest round that this run did not produce because a step failed: kept as stale. */
  stale: { key: string; step: string }[];
  /** Keys of the latest round that are gone although every step responsible for them succeeded. */
  removed: string[];
  /** Markdown brief for a coding agent, when something failed. */
  brief: string | null;
}

export interface RunningCapture {
  run: string;
  pid: number;
  startedAt: string;
  step: string;
  index: number;
  total: number;
  /** "capturing" while steps run; "saving" while the caller turns the finished run into a round. */
  phase: "capturing" | "saving";
  /** The run's output folder: screenshots appear here one by one while the steps run. */
  out: string;
}

export interface CaptureProgress {
  step: string;
  index: number;
  total: number;
  attempt: number;
}

/** The capture section of the config as a list of steps (the one-command form is a single step). */
export function captureSteps(config: Config): CaptureStep[] {
  const c = config.capture;
  if (!c) return [];
  return c.steps ?? [{ name: "capture", command: c.command! }];
}

export function readRunning(ws: Workspace): RunningCapture | null {
  try {
    const r = JSON.parse(fs.readFileSync(runningFile(ws), "utf8")) as RunningCapture;
    if (!pidAlive(r.pid)) {
      fs.rmSync(runningFile(ws), { force: true });
      return null;
    }
    return r;
  } catch {
    return null;
  }
}

export function latestCaptureReport(ws: Workspace): CaptureReport | null {
  try {
    const pointer = JSON.parse(fs.readFileSync(latestFile(ws), "utf8")) as { run: string };
    return JSON.parse(fs.readFileSync(path.join(captureDir(ws), pointer.run, "report.json"), "utf8")) as CaptureReport;
  } catch {
    return null;
  }
}

/** The folder the latest capture run wrote its screenshots to, if there was one. */
export function latestCaptureOut(ws: Workspace): string | null {
  const r = latestCaptureReport(ws);
  return r && fs.existsSync(r.outDir) ? r.outDir : null;
}

export interface LiveShot {
  key: string;
  /** Path inside the run's output folder, POSIX. */
  rel: string;
  width: number;
  height: number;
  bytes: number;
  mtimeMs: number;
}

/** A PNG is complete once its IEND chunk is on disk; until then the tool is still writing it. */
function completePng(file: string): { width: number; height: number; bytes: number } | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size;
    if (size < 45) return null;
    const head = Buffer.alloc(24);
    const tail = Buffer.alloc(12);
    fs.readSync(fd, head, 0, 24, 0);
    fs.readSync(fd, tail, 0, 12, size - 12);
    if (!isPng(head) || head.toString("latin1", 12, 16) !== "IHDR" || tail.toString("latin1", 4, 8) !== "IEND") return null;
    return { width: head.readUInt32BE(16), height: head.readUInt32BE(20), bytes: size };
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

/**
 * The screenshots a capture has written so far, keyed the way the round will key them: shown on the board while
 * the run is still going. Only the run's own folder counts (the "@capture" sources).
 */
export function liveCaptureShots(ws: Workspace, out: string): LiveShot[] {
  const shots = new Map<string, LiveShot>();
  for (const src of ws.config.sources) {
    if (src.dir !== CAPTURE_SOURCE) continue;
    const included = picomatch(src.include, { dot: false });
    for (const [abs, mtimeMs] of pngFiles(out)) {
      const rel = path.relative(out, abs).split(path.sep).join("/");
      if (!included(rel) || SCROLL_FRAME.test(path.basename(rel))) continue;
      const png = completePng(abs);
      if (!png) continue;
      let key = rel.slice(0, -4);
      if (src.prefix) key = `${src.prefix.replace(/\/+$/, "")}/${key}`;
      key = resolveAlias(ws.config, key);
      if (!shots.has(key)) shots.set(key, { key, rel, mtimeMs, ...png });
    }
  }
  return [...shots.values()].sort((a, b) => a.key.localeCompare(b.key));
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function pngFiles(dir: string): Map<string, number> {
  const out = new Map<string, number>();
  const walk = (d: string): void => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && e.name.toLowerCase().endsWith(".png")) out.set(p, fs.statSync(p).mtimeMs);
    }
  };
  walk(dir);
  return out;
}

const ENVIRONMENT = [
  /unable to find a destination/i, /unable to boot/i, /failed to boot/i, /no (such )?simulator/i, /xcrun: error/i,
  /command not found/i, /not recognized as an internal or external command/i, /ENOENT/, /EACCES/,
  /is not installed/i, /could not find (an? )?(installed|available)/i, /license agreement/i, /no connected devices/i,
  /emulator.*(not found|offline)/i, /adb: (no devices|device offline)/i, /executable doesn't exist/i, /browserType\.launch/i,
];
const ERROR_LINE = /(\berror\b|\bfailed\b|\bfailure\b|exception|\bfatal\b|✗|✘)/i;

function classify(text: string): FailureKind {
  return ENVIRONMENT.some((r) => r.test(text)) ? "environment" : "code";
}

function excerptOf(text: string): string[] {
  const lines = text.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim());
  const seen = new Set<string>();
  const hits: string[] = [];
  for (const l of lines) {
    if (!ERROR_LINE.test(l)) continue;
    const short = l.length > 400 ? `${l.slice(0, 400)}…` : l;
    if (seen.has(short)) continue;
    seen.add(short);
    hits.push(short);
    if (hits.length >= EXCERPT_MAX) break;
  }
  return hits.length ? hits : lines.slice(-LOG_TAIL).map((l) => (l.length > 400 ? `${l.slice(0, 400)}…` : l));
}

const fill = (s: string, out: string): string => s.replaceAll("{out}", out);

interface Attempt {
  exitCode: number | null;
  reason: StepResult["reason"];
}

function runOnce(command: string, cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number, log: fs.WriteStream, echo: boolean): Promise<Attempt> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, { shell: true, cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      log.write(`spyxot: could not start the command: ${(e as Error).message}\n`);
      resolve({ exitCode: null, reason: "spawn" });
      return;
    }
    let timedOut = false;
    const killTree = (sig: NodeJS.Signals): void => {
      try {
        process.kill(-child.pid!, sig);
      } catch {
        /* already gone */
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      log.write(`\nspyxot: timed out after ${Math.round(timeoutMs / 1000)}s, stopping the command\n`);
      killTree("SIGTERM");
      setTimeout(() => killTree("SIGKILL"), 5000).unref();
    }, timeoutMs);
    const pipe = (s: NodeJS.ReadableStream, to: NodeJS.WriteStream): void => {
      s.on("data", (d: Buffer) => {
        log.write(d);
        if (echo) to.write(d);
      });
    };
    pipe(child.stdout!, process.stderr);
    pipe(child.stderr!, process.stderr);
    child.on("error", (e) => {
      log.write(`spyxot: could not start the command: ${e.message}\n`);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code, reason: timedOut ? "timeout" : code === 0 ? null : "exit" });
    });
  });
}

/**
 * Run every capture step into a fresh folder, then compare what came out with the latest round.
 * Throws only when capture cannot start (not configured, already running); step failures are in the report.
 */
export async function runCapture(
  ws: Workspace,
  opts: {
    echo?: boolean;
    onProgress?: (p: CaptureProgress) => void;
    /** Runs before the run stops counting as running (e.g. making the round), so viewers never see a gap. */
    finish?: (report: CaptureReport) => void | Promise<void>;
  } = {},
): Promise<CaptureReport> {
  const steps = captureSteps(ws.config);
  if (!steps.length) throw new SpyxotError('no "capture" in review.config.json: add a capture command or steps first', "no_capture");
  const running = readRunning(ws);
  if (running) throw new SpyxotError(`a capture is already running (run ${running.run}, pid ${running.pid})`, "capture_running");

  const cap = ws.config.capture!;
  const startedAt = nowIso();
  // A new, empty folder every run: two runs in the same second must never share one.
  const stamp = startedAt.replace(/[-:]/g, "").replace("T", "-").replace("Z", "");
  mkdirp(captureDir(ws));
  let run = stamp;
  for (let n = 2; ; n++) {
    try {
      fs.mkdirSync(path.join(captureDir(ws), run));
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      run = `${stamp}-${n}`;
    }
  }
  const runDir = path.join(captureDir(ws), run);
  const outDir = path.join(runDir, "out");
  mkdirp(outDir);
  mkdirp(path.join(runDir, "logs"));
  ensureIgnored(ws);

  const writeRunning = (step: string, index: number, phase: RunningCapture["phase"] = "capturing"): void =>
    writeJson(runningFile(ws), { run, pid: process.pid, startedAt, step, index, total: steps.length, phase, out: outDir } satisfies RunningCapture);
  // Where screenshots land: the run folder, plus any plain source folders a command may write into.
  const watched = [outDir, ...ws.config.sources.filter((s) => s.dir !== CAPTURE_SOURCE).map((s) => resolveSourceDir(ws, s.dir))];
  const pngsNow = (): Map<string, number> => new Map(watched.flatMap((d) => [...pngFiles(d)]));
  const results: StepResult[] = [];
  const writtenBy: Record<string, string> = {};
  const stitched: Record<string, { frames: number; viewportHeight: number }> = {};
  try {
    for (const [i, step] of steps.entries()) {
      writeRunning(step.name, i + 1);
      const command = fill(step.command, outDir);
      const cwdRaw = step.cwd ?? cap.cwd;
      const cwd = cwdRaw ? path.resolve(ws.root, expandHome(cwdRaw)) : ws.root;
      const env: NodeJS.ProcessEnv = { ...process.env, SPYXOT_OUT: outDir, SPYXOT_STEP: step.name };
      for (const [k, v] of Object.entries({ ...cap.env, ...step.env })) env[k] = fill(v, outDir);
      const logFile = path.join(runDir, "logs", `${step.name}.log`);
      const log = fs.createWriteStream(logFile);
      const retries = step.retries ?? cap.retries;
      const timeoutMs = (step.timeoutSec ?? cap.timeoutSec) * 1000;
      const t0 = Date.now();
      const before = pngsNow();
      let attempt: Attempt = { exitCode: null, reason: "spawn" };
      let attempts = 0;
      let files = 0;
      for (;;) {
        attempts++;
        opts.onProgress?.({ step: step.name, index: i + 1, total: steps.length, attempt: attempts });
        log.write(`$ ${command}\n# step ${step.name}, attempt ${attempts}, cwd ${cwd}\n\n`);
        attempt = await runOnce(command, cwd, env, timeoutMs, log, !!opts.echo);
        const after = pngsNow();
        const changed = [...after].filter(([f, m]) => before.get(f) !== m).map(([f]) => f);
        files = changed.length;
        for (const f of changed) if (f.startsWith(outDir + path.sep)) writtenBy[path.relative(outDir, f).split(path.sep).join("/")] = step.name;
        if (attempt.reason === null && files === 0 && step.images !== false) {
          attempt = { exitCode: attempt.exitCode, reason: "no_files" };
          log.write(`\nspyxot: the command exited 0 but wrote no PNG into ${outDir}\n`);
        }
        if (attempt.reason === null || attempts > retries) break;
        log.write(`\nspyxot: attempt ${attempts} failed (${attempt.reason}); retrying\n\n`);
      }
      // Join the scroll frames this step wrote (<name>.scroll-<n>.png) into one tall screenshot each.
      const joined = stitchOutput(outDir, path.join(runDir, "frames"), (rel) => writtenBy[rel] === step.name);
      for (const j of joined.stitched) {
        stitched[j.rel] = { frames: j.frames, viewportHeight: j.viewportHeight };
        writtenBy[j.rel] = step.name;
        log.write(`\nspyxot: joined ${j.frames} scroll frames into ${j.rel} (${j.height} px tall, ${(j.height / j.viewportHeight).toFixed(1)} screens)\n`);
      }
      const stitchErrors = joined.errors.map((e) => `spyxot: could not join the scroll frames of ${e.rel}: ${e.message}`);
      for (const line of stitchErrors) log.write(`\n${line}\n`);
      if (stitchErrors.length && attempt.reason === null) attempt = { exitCode: attempt.exitCode, reason: "stitch" };
      await new Promise<void>((r) => log.end(r));
      const text = fs.readFileSync(logFile, "utf8");
      const failed = attempt.reason !== null;
      results.push({
        name: step.name,
        command,
        status: failed ? "failed" : attempts > 1 ? "flaky" : "ok",
        reason: attempt.reason,
        kind: failed ? (attempt.reason === "stitch" || (attempt.reason === "no_files" && !ENVIRONMENT.some((r) => r.test(text))) ? "code" : classify(text)) : null,
        exitCode: attempt.exitCode,
        attempts,
        files,
        durationMs: Date.now() - t0,
        log: logFile,
        excerpt: !failed ? [] : attempt.reason === "stitch" ? stitchErrors : excerptOf(text),
      });
      // A failed preparation step (a build) leaves nothing for later steps to run: stop here.
      if (failed && step.images === false) break;
    }

    // What came out, and what the latest round expected.
    let produced: string[] = [];
    let scanError: string | null = null;
    try {
      produced = [...scanSources(ws, { captureOut: outDir }).shots.keys()].sort();
    } catch (e) {
      scanError = (e as Error).message;
    }
    const prev = latestRound(ws);
    const failedSteps = results.filter((r) => r.status === "failed").map((r) => steps.find((s) => s.name === r.name)!);
    const owner = (key: string): CaptureStep | undefined =>
      failedSteps.find((s) => s.produces && picomatch(s.produces)(key)) ?? failedSteps.find((s) => !s.produces);
    const have = new Set(produced);
    const stale: CaptureReport["stale"] = [];
    const removed: string[] = [];
    for (const key of Object.keys(prev?.shots ?? {}).sort()) {
      if (have.has(key)) continue;
      const s = owner(key);
      if (s) stale.push({ key, step: s.name });
      else removed.push(key);
    }

    const report: CaptureReport = {
      version: 1,
      run,
      startedAt,
      finishedAt: nowIso(),
      outDir,
      ok: failedSteps.length === 0 && scanError === null,
      steps: results,
      produced,
      files: writtenBy,
      stitched,
      stale,
      removed,
      brief: null,
    };
    if (!report.ok || stale.length) {
      const briefFile = path.join(runDir, "brief.md");
      fs.writeFileSync(briefFile, captureBrief(ws, report, scanError));
      report.brief = briefFile;
    }
    writeJson(path.join(runDir, "report.json"), report);
    writeJson(latestFile(ws), { run });
    if (opts.finish) {
      writeRunning("saving", steps.length, "saving");
      await opts.finish(report);
    }
    pruneRuns(ws);
    return report;
  } finally {
    fs.rmSync(runningFile(ws), { force: true });
  }
}

/** The note a coding agent gets when capture fails: what broke, where to look, what "fixed" means. */
export function captureBrief(ws: Workspace, r: CaptureReport, scanError: string | null = null): string {
  const lines: string[] = [];
  const failed = r.steps.filter((s) => s.status === "failed");
  lines.push(`# Spyxot capture problem (run ${r.run})`, "");
  lines.push(
    failed.length
      ? `Spyxot ran the project's capture ${r.steps.length === 1 ? "command" : `steps (${r.steps.length})`} and ${failed.length} failed. ` +
          `Screens those steps make kept their previous image and are marked "not recaptured" in the review. Nothing was recorded as removed.`
      : `Every capture step ran, but Spyxot could not read the output.`,
    "",
  );
  if (scanError) lines.push(`Reading the output failed: ${scanError}`, "");
  for (const s of failed) {
    const why =
      s.reason === "no_files" ? `exited ${s.exitCode ?? "?"} but wrote no PNG`
      : s.reason === "stitch" ? "ran, but some scroll frames could not be joined into one screen"
      : s.reason === "timeout" ? "timed out"
      : s.reason === "spawn" ? "could not start"
      : `exited with ${s.exitCode ?? "a signal"}`;
    lines.push(`## Step "${s.name}": ${why} (${s.attempts} attempt${s.attempts === 1 ? "" : "s"})`, "");
    lines.push(
      s.kind === "environment"
        ? "Looks like a machine or tooling problem (simulator, SDK, missing tool), not the app's code."
        : "Looks like a problem in the project's own capture code (UI tests, scripts), not in Spyxot.",
      "",
    );
    lines.push("Command:", "```sh", s.command, "```", `Full log: ${s.log}`, "", "Key lines from the log:", "```", ...s.excerpt, "```", "");
  }
  if (r.stale.length) {
    lines.push(`## Screens not recaptured (${r.stale.length})`, "");
    for (const s of r.stale.slice(0, 60)) lines.push(`- ${s.key} (step ${s.step})`);
    if (r.stale.length > 60) lines.push(`- …and ${r.stale.length - 60} more`);
    lines.push("");
  }
  lines.push(
    "## What to do",
    "",
    "1. Fix the cause in the project (or the machine). Do not change Spyxot or its config to hide the failure.",
    "2. Rerun the capture: `spyxot snapshot --run` (or `spyxot capture` to test capture alone).",
    `3. Done means: \`spyxot status\` shows the last capture as ok and no screen is "not recaptured". ` +
      "An exit code of 0 is not proof: Spyxot counts the PNGs each step writes.",
    "",
    `Output folder of this run: ${r.outDir}`,
    `Workspace: ${ws.root}`,
    "",
  );
  return lines.join("\n");
}

function ensureIgnored(ws: Workspace): void {
  const gi = path.join(ws.dir, ".gitignore");
  const cur = fs.existsSync(gi) ? fs.readFileSync(gi, "utf8") : "";
  const want = ["blobs/", "cache/", ".lock", "capture/", "server.json", "server.log"];
  const missing = want.filter((w) => !cur.split(/\r?\n/).includes(w));
  if (missing.length) fs.writeFileSync(gi, cur + (cur && !cur.endsWith("\n") ? "\n" : "") + missing.join("\n") + "\n");
}

function pruneRuns(ws: Workspace): void {
  const dir = captureDir(ws);
  const runs = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  for (const old of runs.slice(0, Math.max(0, runs.length - KEEP_RUNS))) fs.rmSync(path.join(dir, old), { recursive: true, force: true });
}
