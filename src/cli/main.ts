#!/usr/bin/env node
import path from "node:path";
import { parseArgs } from "node:util";
import {
  type Note, type NoteKind, type NoteStatus, type Region, type Workspace,
  SpyxotError, addNote, claimNote, commentNote, computeCoverage, computeQueue, deriveTags,
  enrichNote, expandHome, findRoot, fixNote, getNote, initWorkspace, latestRound, listNotes, noteKindSchema,
  noteStatusSchema, openWorkspace, scanSources, takeSnapshot, liveWorkspace, runCapture, type CaptureReport, latestCaptureReport,
  readRunning, captureSteps, shotInfo, checkCatalog, orderedTags,
} from "../core/index.js";
import { formatCapture, formatCaptureStatus, formatCatalog, formatCoverage, formatNote, formatQueue, formatSnapshot } from "./format.js";
import { setupAgent } from "./setup.js";

const USAGE = `spyxot - every screen of your app, in every state, on one board to review

Usage: spyxot [--root <dir>] [--json] <command>

  setup [--global]           install the Claude Code skill (+ MCP server for this project)
  init [--source <dir>]
  capture [--verbose]        run capture.command / capture.steps into a fresh folder
  snapshot [--label <text>] [--run] [--force]
                             --run: capture first, then make the round
  status [--strict]          review queue and the last capture
  open [--port <n>] [--browser]
                             start the review page in the background (or reuse it) and print its link
  stop                       stop the background review page
  serve [--port 4810] [--no-open]
  mcp
  notes list [--status <s>] [--shot <key>] [--screen <id>]
  notes show <id>
  notes claim <id> [--by <name>]
  notes fix <id> --summary <text> [--file <path>]... [--affects <key-or-glob>]... [--by <name>]
  notes comment <id> <text> [--by <name>]
  notes add --shot <key> --text <text> [--kind <kind>] [--box x,y,w,h | --pin x,y] [--by <name>]
  coverage
  tags
`;

const options = {
  root: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  source: { type: "string" },
  label: { type: "string" },
  run: { type: "boolean" },
  force: { type: "boolean" },
  strict: { type: "boolean" },
  status: { type: "string" },
  shot: { type: "string" },
  screen: { type: "string" },
  by: { type: "string" },
  summary: { type: "string" },
  file: { type: "string", multiple: true },
  affects: { type: "string", multiple: true },
  text: { type: "string" },
  kind: { type: "string" },
  box: { type: "string" },
  pin: { type: "string" },
  port: { type: "string" },
  "no-open": { type: "boolean" },
  verbose: { type: "boolean" },
  browser: { type: "boolean" },
  global: { type: "boolean" },
} as const;

class UsageError extends Error {}

function fatal(e: unknown): void {
  console.error(`spyxot: ${(e as Error).message ?? e}`);
  process.exitCode = 1;
  process.exit(1);
}

function nums(s: string, n: number, flag: string): number[] {
  const parts = s.split(",").map((x) => Number(x.trim()));
  if (parts.length !== n || parts.some((x) => !Number.isFinite(x) || x < 0 || x > 1))
    throw new UsageError(`${flag} expects ${n} comma-separated fractions between 0 and 1, got "${s}"`);
  return parts;
}

function wsFor(root: string | undefined): Workspace {
  const dir = root ? path.resolve(expandHome(root)) : findRoot(process.cwd());
  if (!dir) throw new SpyxotError(`no review.config.json found in ${process.cwd()} or any parent (run "spyxot init" or pass --root)`, "no_workspace");
  return openWorkspace(dir);
}

function out(json: boolean, value: unknown, text: () => string): void {
  console.log(json ? JSON.stringify(value, null, 2) : text());
}

const enrich = enrichNote;

/** Run an async command; main() returns at once and the exit code is set when it settles. */
function later(p: Promise<number>): number {
  p.then((code) => {
    process.exitCode = code;
  }).catch((e) => {
    if (e instanceof SpyxotError || e instanceof UsageError) {
      console.error(`spyxot: ${e.message}`);
      process.exitCode = e instanceof UsageError ? 2 : 1;
    } else fatal(e);
  });
  return 0;
}

function liveFor(root: string | undefined): Workspace {
  const dir = root ? path.resolve(expandHome(root)) : findRoot(process.cwd());
  if (!dir) throw new SpyxotError(`no review.config.json found in ${process.cwd()} or any parent (run "spyxot init" or pass --root)`, "no_workspace");
  const ws = liveWorkspace(dir);
  void ws.config; // fail early on a missing or broken config
  return ws;
}

const portOf = (p: string | undefined): number | undefined => {
  if (p === undefined) return undefined;
  const n = Number(p);
  if (!Number.isInteger(n) || n < 0 || n > 65535) throw new UsageError(`--port expects 0-65535, got "${p}"`);
  return n;
};

/** Capture with a one-line progress report per step on stderr. */
async function captureWithProgress(ws: Workspace, verbose: boolean, finish?: (r: CaptureReport) => void) {
  const t0 = Date.now();
  const link = await reviewLink(ws).catch(() => null);
  console.error(link ? `Screens appear on the board as they are captured: ${link}` : 'Tip: run "spyxot open" first to watch screens appear on the board as they are captured');
  return runCapture(ws, {
    echo: verbose,
    finish,
    onProgress: (p) => console.error(`[${p.index}/${p.total}] ${p.step}${p.attempt > 1 ? ` (retry ${p.attempt - 1})` : ""}  ${Math.round((Date.now() - t0) / 1000)}s`),
  });
}

async function reviewLink(ws: Workspace): Promise<string | null> {
  const { runningServer } = await import("../server/lifecycle.js");
  return (await runningServer(ws))?.url ?? null;
}

function main(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options, allowPositionals: true, strict: true });
  } catch (e) {
    console.error(`spyxot: ${(e as Error).message}\n\n${USAGE}`);
    return 2;
  }
  const { values: v, positionals: pos } = parsed;
  const [cmd, sub, ...rest] = pos;
  if (v.help || !cmd) {
    console.log(USAGE);
    return v.help ? 0 : 2;
  }
  const json = !!v.json;

  switch (cmd) {
    case "mcp": {
      // Starts even before the project is set up: tools report "no workspace" until review.config.json exists.
      const dir = v.root ? path.resolve(expandHome(v.root)) : (findRoot(process.cwd()) ?? process.cwd());
      const ws = liveWorkspace(dir);
      void import("../mcp/index.js").then((m) => m.runStdio(ws)).catch(fatal);
      return 0;
    }

    case "setup": {
      const r = setupAgent({ global: !!v.global, cwd: v.root ? path.resolve(expandHome(v.root)) : process.cwd() });
      out(json, r, () => r.lines.join("\n"));
      return 0;
    }

    case "capture": {
      const ws = liveFor(v.root);
      return later(
        (async () => {
          const report = await captureWithProgress(ws, !!v.verbose);
          const catalog = checkCatalog(ws.config, [...report.produced, ...report.stale.map((x) => x.key)]);
          out(json, { ...report, catalog }, () => formatCapture(report, catalog));
          return report.ok ? 0 : 3;
        })(),
      );
    }

    case "open": {
      const ws = liveFor(v.root);
      const port = portOf(v.port);
      return later(
        (async () => {
          const { ensureServer } = await import("../server/lifecycle.js");
          const info = await ensureServer(ws, { port });
          if (v.browser) (await import("../server/index.js")).openBrowser(info.url);
          out(json, info, () => `${info.started ? "Review page started" : "Review page already running"}: ${info.url}`);
          return 0;
        })(),
      );
    }

    case "stop": {
      const ws = liveFor(v.root);
      return later(
        (async () => {
          const { stopServer } = await import("../server/lifecycle.js");
          const stopped = await stopServer(ws);
          out(json, { stopped }, () => (stopped ? "Review page stopped" : "No review page was running"));
          return 0;
        })(),
      );
    }

    case "serve": {
      const ws = liveFor(v.root);
      const port = portOf(v.port) ?? 4810;
      void Promise.all([import("../server/index.js"), import("../server/lifecycle.js")])
        .then(async ([m, life]) => {
          const srv = await m.startServer(ws, { port });
          const info = life.recordServer(ws, srv.port);
          console.log(`spyxot serving ${ws.root} at ${info.url}`);
          if (!v["no-open"]) m.openBrowser(info.url);
        })
        .catch(fatal);
      return 0;
    }

    case "init": {
      const root = v.root ? path.resolve(expandHome(v.root)) : process.cwd();
      const r = initWorkspace(root, { source: v.source ? expandHome(v.source) : undefined });
      out(json, r, () => {
        const lines = [`Created ${r.configPath} (source: ${r.source}) and .review/`, `Found ${r.keys.length} shots:`];
        for (const k of r.keys) lines.push(`  ${k.key}  ${Object.entries(k.tags).map(([a, b]) => `${a}=${b}`).join(" ")}`);
        lines.push("", "Adjust derive.rules / screens in review.config.json, check with `spyxot tags`, then run `spyxot snapshot`.");
        return lines.join("\n");
      });
      return 0;
    }

    case "snapshot": {
      const ws = wsFor(v.root);
      if (!v.run) {
        const r = takeSnapshot(ws, { label: v.label, force: v.force });
        const q = computeQueue(ws);
        out(json, { ...r, queue: q.counts, done: q.done }, () => formatSnapshot(r, q));
        return 0;
      }
      if (!captureSteps(ws.config).length) throw new SpyxotError('--run needs "capture" (a command or steps) in review.config.json', "no_capture");
      // Exit codes: 0 everything captured; 3 a round was made but some screens were not recaptured; 1 no round.
      return later(
        (async () => {
          // The round is made inside the run, so an open review page goes straight from live screenshots to the round.
          const made: { r?: ReturnType<typeof takeSnapshot> } = {};
          const report = await captureWithProgress(ws, !!v.verbose, (rep) => {
            made.r = takeSnapshot(ws, { label: v.label, force: v.force, capture: rep });
          });
          const r = made.r;
          if (!r) throw new SpyxotError("capture finished without making a round", "internal");
          const q = computeQueue(ws);
          const link = await reviewLink(ws);
          out(json, { capture: report, ...r, queue: q.counts, done: q.done, review: link }, () =>
            [formatCapture(report, checkCatalog(ws.config, [...report.produced, ...report.stale.map((x) => x.key)])), "", formatSnapshot(r, q), link ? `Review: ${link}` : 'Review: run "spyxot open" for the link'].join("\n"),
          );
          return report.ok ? 0 : 3;
        })(),
      );
    }

    case "status": {
      const ws = wsFor(v.root);
      const q = computeQueue(ws);
      const capture = { configured: captureSteps(ws.config).length > 0, running: readRunning(ws), last: latestCaptureReport(ws) };
      out(json, { ...q, capture }, () => [formatCaptureStatus(capture), "", formatQueue(q)].join("\n"));
      return v.strict && (!q.done || (capture.last !== null && !capture.last.ok)) ? 1 : 0;
    }

    case "coverage": {
      const ws = wsFor(v.root);
      const c = computeCoverage(ws);
      out(json, c, () => formatCoverage(c));
      return 0;
    }

    case "tags": {
      const ws = wsFor(v.root);
      const round = latestRound(ws);
      const entries = (
        round
          ? Object.entries(round.shots).map(([key, rec]) => ({ key, step: rec.step ?? null, ...shotInfo(ws.config, { key, manifestTags: rec.manifestTags, step: rec.step }) }))
          : [...scanSources(ws).shots.values()].map((s) => ({ key: s.key, step: null, ...shotInfo(ws.config, { key: s.key, manifestTags: s.manifestTags }) }))
      ).sort((a, b) => a.key.localeCompare(b.key));
      const catalog = checkCatalog(ws.config, entries.map((e) => e.key));
      out(json, { shots: entries, catalog }, () =>
        [
          ...entries.map(
            (e) =>
              `${e.key}  ${orderedTags(e.tags).map(([a, b]) => `${a}=${b}`).join(" ")}` +
              (e.about ? `\n    ${e.about}` : catalog.used ? "\n    (not in the catalog: tags guessed from the file name)" : ""),
          ),
          "",
          ...formatCatalog(catalog, catalog.missing),
        ].join("\n"),
      );
      return 0;
    }

    case "notes":
      return notes(sub, rest, v, json);

    default:
      console.error(`spyxot: unknown command "${cmd}"\n\n${USAGE}`);
      return 2;
  }
}

type Values = ReturnType<typeof parseArgs<{ options: typeof options; allowPositionals: true }>>["values"];

function notes(sub: string | undefined, rest: string[], v: Values, json: boolean): number {
  const ws = wsFor(v.root);
  const id = rest[0];
  const need = (what: string, x: string | undefined): string => {
    if (!x) throw new UsageError(`notes ${sub}: missing ${what}`);
    return x;
  };
  switch (sub) {
    case "list": {
      if (v.status && !noteStatusSchema.safeParse(v.status).success) throw new UsageError(`unknown status "${v.status}"`);
      const round = latestRound(ws);
      const list = listNotes(ws, {
        status: v.status as NoteStatus | undefined,
        shot: v.shot,
        screen: v.screen,
        screenOf: (shot) => {
          const t = deriveTags(ws.config, { key: shot, manifestTags: round?.shots[shot]?.manifestTags, step: round?.shots[shot]?.step });
          return String(t.screen);
        },
      }).map((n) => enrich(ws, n));
      out(json, list, () =>
        list.length === 0
          ? "no notes"
          : list.map((n) => `${n.id.padEnd(4)} ${n.status.padEnd(11)} ${n.kind.padEnd(8)} ${n.shot} [${n.tags.screen} / ${n.tags.state}]  ${n.text}`).join("\n"),
      );
      return 0;
    }
    case "show": {
      const n = enrich(ws, getNote(ws, need("note id", id)));
      out(json, n, () => formatNote(n));
      return 0;
    }
    case "claim": {
      const n = claimNote(ws, need("note id", id), v.by);
      out(json, n, () => `${n.id} is now ${n.status}`);
      return 0;
    }
    case "fix": {
      const n = fixNote(ws, need("note id", id), { summary: need("--summary", v.summary), files: v.file, affects: v.affects, by: v.by });
      out(json, n, () => `${n.id} is now ${n.status}; it stays pending until the next snapshot shows it`);
      return 0;
    }
    case "comment": {
      const n = commentNote(ws, need("note id", id), need("comment text", rest.slice(1).join(" ") || v.text), v.by);
      out(json, n, () => `commented on ${n.id}`);
      return 0;
    }
    case "add": {
      if (v.box && v.pin) throw new UsageError("use either --box or --pin, not both");
      if (v.kind && !noteKindSchema.safeParse(v.kind).success) throw new UsageError(`unknown kind "${v.kind}"`);
      let region: Region | null = null;
      if (v.box) {
        const [x, y, w, h] = nums(v.box, 4, "--box") as [number, number, number, number];
        region = { type: "box", x, y, w, h };
      } else if (v.pin) {
        const [x, y] = nums(v.pin, 2, "--pin") as [number, number];
        region = { type: "pin", x, y };
      }
      const n = addNote(ws, { shot: need("--shot", v.shot), text: need("--text", v.text), kind: v.kind as NoteKind | undefined, region, by: v.by });
      out(json, n, () => `created ${n.id} on ${n.shot}`);
      return 0;
    }
    default:
      throw new UsageError(`unknown notes subcommand "${sub ?? ""}" (list, show, claim, fix, comment, add)`);
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  if (e instanceof UsageError) {
    console.error(`spyxot: ${e.message}`);
    process.exitCode = 2;
  } else if (e instanceof SpyxotError) {
    console.error(`spyxot: ${e.message}`);
    process.exitCode = 1;
  } else {
    throw e;
  }
}
