import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  type Workspace, SpyxotError, addNote, claimNote, commentNote, computeCoverage, computeQueue, cropRegion,
  decodePng, encodePng, pngOrientation, enrichNote, fixNote, getNote, latestRound, listNotes, listRoundNumbers, loadRound,
  noteKindSchema, noteStatusSchema, readBlob, regionSchema, screenOfFor, takeSnapshot, captureSteps, latestCaptureReport,
  readRunning,
} from "../core/index.js";
import fs from "node:fs";

const DEFAULT_BY = "agent:mcp";

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
interface ToolResult {
  [k: string]: unknown;
  content: Content[];
  isError?: boolean;
}

const json = (value: unknown, extra: Content[] = []): ToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value, null, 2) }, ...extra],
});

/** Run a tool body; domain errors become isError results the agent can read and act on. */
async function guard(fn: () => ToolResult | Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof SpyxotError || e instanceof z.ZodError)
      return { isError: true, content: [{ type: "text", text: e instanceof z.ZodError ? z.prettifyError(e) : e.message }] };
    if (e instanceof Error && /not on this machine/.test(e.message))
      return { isError: true, content: [{ type: "text", text: e.message }] };
    throw e;
  }
}

const PIN_PAD = 0.05;

export function createServer(ws: Workspace): McpServer {
  const server = new McpServer({ name: "spyxot", version: "0.1.0" });
  const by = (b?: string): string => b || DEFAULT_BY;

  server.registerTool(
    "get_status",
    { description: "Current round, the three review-queue counts (fixes to check, unexpected changes, missing states), notes by status, and whether the review is done." },
    () => guard(() => {
      const q = computeQueue(ws);
      return json({ round: q.round, label: q.label, counts: q.counts, notes: q.notes, done: q.done });
    }),
  );

  server.registerTool(
    "capture_status",
    {
      description:
        "How the last screen capture went: each step's result, screens not recaptured, and (when something failed) a brief with the failing step, key log lines and what to fix. Read this after every capture; an exit code alone is not proof.",
    },
    () => guard(() => {
      const last = latestCaptureReport(ws);
      let brief: string | null = null;
      if (last?.brief) brief = fs.existsSync(last.brief) ? fs.readFileSync(last.brief, "utf8") : null;
      return json({
        configured: captureSteps(ws.config).length > 0,
        running: readRunning(ws),
        last: last ? { ...last, briefText: undefined } : null,
        brief,
        next: !last ? 'run "spyxot snapshot --run" (from a shell: captures take minutes)' : last.ok ? "capture is healthy" : "fix the cause described in brief, then rerun spyxot snapshot --run",
      });
    }),
  );

  server.registerTool(
    "open_review",
    { description: "Return the link to the review board, starting the page in the background if it is not running. Give this link to the user." },
    () => guard(async () => {
      const { ensureServer } = await import("../server/lifecycle.js");
      const info = await ensureServer(ws);
      return json({ url: info.url, started: info.started });
    }),
  );

  server.registerTool(
    "list_notes",
    {
      description: "List review notes with id, text, kind, status, shot key, tags, source file, region and absolute paths of the baseline and latest images.",
      inputSchema: { status: noteStatusSchema.optional(), screen: z.string().optional(), shot: z.string().optional() },
    },
    ({ status, screen, shot }) => guard(() =>
      json(listNotes(ws, { status, screen, shot, screenOf: screenOfFor(ws) }).map((n) => enrichNote(ws, n))),
    ),
  );

  server.registerTool(
    "get_note",
    {
      description: "One note with its full event history and check state. image: 'region' returns the note's region cropped with padding, 'full' the whole latest screenshot, 'none' (default) no image.",
      inputSchema: { id: z.string(), image: z.enum(["none", "region", "full"]).optional() },
    },
    ({ id, image }) => guard(() => {
      const note = getNote(ws, id);
      const check = computeQueue(ws).fixes.find((f) => f.note.id === id);
      const enriched = enrichNote(ws, note);
      const body = { ...enriched, check: check ? { state: check.state, fixedRound: check.fixedRound, diff: check.diff ?? null } : null };
      const extra: Content[] = [];
      const rec = latestRound(ws)?.shots[enriched.shot];
      if (image && image !== "none") {
        if (!rec) throw new SpyxotError(`shot ${enriched.shot} is not in the latest round, so there is no image to show`, "shot_missing");
        let png = readBlob(ws, rec.blob);
        // Region crops are decoded (orientation applied); a full image with an EXIF rotation is re-encoded upright,
        // since image readers that ignore the tag would see it sideways and the note's region would not line up.
        if (image === "region" && note.region) png = encodePng(cropRegion(decodePng(png), note.region, PIN_PAD), 3);
        else if (pngOrientation(png) !== 1) png = encodePng(decodePng(png), 3);
        extra.push({ type: "image", data: png.toString("base64"), mimeType: "image/png" });
      }
      return json(body, extra);
    }),
  );

  server.registerTool(
    "claim_note",
    { description: "Mark an open note as in progress.", inputSchema: { id: z.string(), by: z.string().optional() } },
    ({ id, by: b }) => guard(() => json(claimNote(ws, id, by(b)))),
  );

  server.registerTool(
    "mark_fixed",
    {
      description: "Mark a note fixed with a summary. It stays pending until a new snapshot shows the change. `affects` lists other shot keys or globs the fix is expected to change.",
      inputSchema: {
        id: z.string(), summary: z.string(), files: z.array(z.string()).optional(),
        affects: z.array(z.string()).optional(), by: z.string().optional(),
      },
    },
    ({ id, summary, files, affects, by: b }) => guard(() =>
      json({
        note: fixNote(ws, id, { summary, files, affects, by: by(b) }),
        reminder: "The note stays pending until you recapture screenshots and call `snapshot`.",
      }),
    ),
  );

  server.registerTool(
    "add_comment",
    { description: "Add a comment to a note.", inputSchema: { id: z.string(), text: z.string(), by: z.string().optional() } },
    ({ id, text, by: b }) => guard(() => json(commentNote(ws, id, text, by(b)))),
  );

  server.registerTool(
    "create_note",
    {
      description: "Create a note on a shot. region is a box {type:'box',x,y,w,h} or pin {type:'pin',x,y} in fractions of the image, or omitted for the whole screen.",
      inputSchema: {
        shot: z.string(), text: z.string(), kind: noteKindSchema.optional(),
        region: regionSchema.nullable().optional(), by: z.string().optional(),
      },
    },
    ({ shot, text, kind, region, by: b }) => guard(() => json(addNote(ws, { shot, text, kind, region, by: by(b) }))),
  );

  server.registerTool(
    "snapshot",
    { description: "Create a new round from the latest capture run (or the configured source folders). This does not run capture: run `spyxot snapshot --run` from a shell for that (captures take minutes). Returns what changed and the queue counts.", inputSchema: { label: z.string().optional() } },
    ({ label }) => guard(() => {
      const r = takeSnapshot(ws, { label });
      const q = computeQueue(ws);
      return json({ ...r, queue: q.counts, done: q.done });
    }),
  );

  server.registerTool(
    "list_changes",
    {
      description: "Unexpected changes (not explained by a fixed note and not accepted) with diff stats for the latest round. With `round` set to an earlier round, returns that round's raw change set instead.",
      inputSchema: { round: z.number().int().positive().optional() },
    },
    ({ round }) => guard(() => {
      const q = computeQueue(ws);
      if (round === undefined || round === q.round) return json({ round: q.round, unexpected: q.unexpected });
      if (!listRoundNumbers(ws).includes(round)) throw new SpyxotError(`round ${round} does not exist`, "no_round");
      return json({ round, changes: loadRound(ws, round).changes, note: "raw changes of that round; explained/acked filtering applies only to the latest round" });
    }),
  );

  server.registerTool(
    "get_coverage",
    { description: "Required screen/state tuples that are missing or present, and extra shots not declared in the config." },
    () => guard(() => json(computeCoverage(ws))),
  );

  return server;
}

export async function runStdio(ws: Workspace): Promise<void> {
  await createServer(ws).connect(new StdioServerTransport());
}
