import { spawn } from "node:child_process";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import {
  type Workspace, SpyxotError, ackShot, addAttachment, addNote, approveNote, blobPath, claimNote, commentNote,
  computeQueue, diffOverlayPng, dismissNote, enrichNote, fixNote, isPng, listNotes, listRoundNumbers, loadRound,
  noteKindSchema, noteStatusSchema, readFeedback, regionSchema, reopenNote, screenOfFor, takeSnapshot, thumbPath,
  updateNote, captureDir, captureSteps, readRunning, runCapture,
} from "../core/index.js";
import { buildState, roundView } from "./state.js";

const SHA = /^[0-9a-f]{64}$/;
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".map": "application/json", ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

const PLACEHOLDER = `<!doctype html><meta charset="utf-8"><title>spyxot</title>
<body style="font:16px system-ui;max-width:40rem;margin:4rem auto;padding:0 1rem">
<h1>spyxot</h1><p>The UI is not built yet (no <code>dist/ui</code>). The API is running: try <a href="/api/state">/api/state</a>.</p>`;

const EVENT_BODY = z.discriminatedUnion("type", [
  z.object({ type: z.literal("claim"), by: z.string().optional() }),
  z.object({ type: z.literal("fix"), summary: z.string(), files: z.array(z.string()).optional(), affects: z.array(z.string()).optional(), by: z.string().optional() }),
  z.object({ type: z.literal("comment"), text: z.string(), by: z.string().optional() }),
  z.object({ type: z.literal("approve"), by: z.string().optional() }),
  z.object({ type: z.literal("reopen"), reason: z.string().min(1, "reopening needs a reason"), by: z.string().optional() }),
  z.object({ type: z.literal("dismiss"), reason: z.string().optional(), by: z.string().optional() }),
]);

const CREATE_BODY = z.object({
  shot: z.string(), text: z.string(), kind: noteKindSchema.optional(),
  region: regionSchema.nullable().optional(), affects: z.array(z.string()).optional(), by: z.string().optional(),
  /** URL references (Figma frames, tickets). Image references go through POST notes/:id/attachments. */
  refs: z.array(z.object({ type: z.literal("url"), url: z.url({ protocol: /^https?$/ }) }).strict()).optional(),
});
const PATCH_BODY = z.object({ text: z.string().optional(), kind: noteKindSchema.optional(), region: regionSchema.nullable().optional() }).strict();
const ACK_BODY = z.object({ shot: z.string(), round: z.number().int().positive().optional(), by: z.string().optional() });
const SNAP_BODY = z.object({ label: z.string().optional(), force: z.boolean().optional() });

const STATUS: Record<string, number> = {
  no_note: 404, no_round: 404, unknown_shot: 400, illegal_transition: 409, invalid_input: 400,
  lock_timeout: 503, feedback_invalid: 422, round_invalid: 422, capture_running: 409, no_capture: 400,
};

export function createApp(ws: Workspace, getPort: () => number, uiDir = path.resolve(import.meta.dirname, "../ui")): { app: Hono; close: () => void } {
  const app = new Hono();

  // Local safety: only our own address may drive the API (blocks DNS rebinding and cross-site requests).
  app.use("*", async (c, next) => {
    const port = getPort();
    const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
    const host = c.req.header("host");
    const origin = c.req.header("origin");
    if (!host || !hosts.has(host.toLowerCase())) return c.json({ error: "forbidden host" }, 403);
    if (origin !== undefined) {
      let ok = false;
      try {
        const u = new URL(origin);
        ok = u.protocol === "http:" && hosts.has(u.host.toLowerCase());
      } catch { /* invalid origin */ }
      if (!ok) return c.json({ error: "forbidden origin" }, 403);
    }
    await next();
  });

  app.onError((e, c) => {
    if (e instanceof SpyxotError) return c.json({ error: e.message, code: e.code }, (STATUS[e.code] ?? 400) as 400);
    if (e instanceof z.ZodError) return c.json({ error: z.prettifyError(e), code: "invalid_input" }, 400);
    console.error(e);
    return c.json({ error: "internal error" }, 500);
  });

  const body = async <T>(c: { req: { json: () => Promise<unknown> } }, schema: z.ZodType<T>): Promise<T> => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new SpyxotError("request body is not valid JSON", "invalid_input");
    }
    return schema.parse(raw);
  };
  const image = (file: string) => {
    if (!fs.existsSync(file)) return new Response(JSON.stringify({ error: "image not on this machine" }), { status: 404, headers: { "content-type": "application/json" } });
    return new Response(fs.readFileSync(file), { headers: { "content-type": "image/png", "cache-control": "public, max-age=31536000, immutable" } });
  };
  const sha = (s: string): string => {
    const h = s.replace(/^sha256:/, "");
    if (!SHA.test(h)) throw new SpyxotError("invalid blob hash", "invalid_input");
    return `sha256:${h}`;
  };

  app.get("/api/state", (c) => c.json(buildState(ws)));

  app.get("/api/rounds/:n", (c) => {
    const n = Number(c.req.param("n"));
    if (!Number.isInteger(n) || !listRoundNumbers(ws).includes(n)) throw new SpyxotError(`round ${c.req.param("n")} does not exist`, "no_round");
    return c.json(roundView(ws, loadRound(ws, n)));
  });

  app.get("/api/blob/:sha", (c) => image(blobPath(ws, sha(c.req.param("sha")))));
  app.get("/api/thumb/:sha", (c) => image(thumbPath(ws, sha(c.req.param("sha")))));
  app.get("/api/attachments/:name", (c) => {
    const name = c.req.param("name");
    if (!/^N\d+-\d+\.png$/.test(name)) throw new SpyxotError("invalid attachment name", "invalid_input");
    return image(path.join(ws.dir, "attachments", name));
  });

  app.get("/api/diff", (c) => {
    const a = c.req.query("a"), b = c.req.query("b");
    if (!a || !b) throw new SpyxotError("diff needs ?a=<sha>&b=<sha>", "invalid_input");
    const key = c.req.query("key") ?? "";
    let png: Buffer;
    try {
      png = diffOverlayPng(ws, key, sha(a), sha(b));
    } catch (e) {
      if (e instanceof SpyxotError) throw e;
      if (/not on this machine/.test((e as Error).message)) return c.json({ error: (e as Error).message }, 404);
      throw e;
    }
    return new Response(new Uint8Array(png), { headers: { "content-type": "image/png", "cache-control": "public, max-age=31536000, immutable" } });
  });

  app.get("/api/notes", (c) => {
    const status = c.req.query("status");
    if (status && !noteStatusSchema.safeParse(status).success) throw new SpyxotError(`unknown status "${status}"`, "invalid_input");
    const list = listNotes(ws, {
      status: status as z.infer<typeof noteStatusSchema> | undefined,
      shot: c.req.query("shot"), screen: c.req.query("screen"), screenOf: screenOfFor(ws),
    });
    return c.json(list.map((n) => enrichNote(ws, n)));
  });

  app.post("/api/notes", async (c) => {
    const b = await body(c, CREATE_BODY);
    return c.json(enrichNote(ws, addNote(ws, { ...b, by: b.by ?? "human" })), 201);
  });

  app.patch("/api/notes/:id", async (c) => c.json(enrichNote(ws, updateNote(ws, c.req.param("id"), await body(c, PATCH_BODY)))));

  app.post("/api/notes/:id/events", async (c) => {
    const id = c.req.param("id");
    const e = await body(c, EVENT_BODY);
    const by = e.by ?? "human";
    const note =
      e.type === "claim" ? claimNote(ws, id, by)
      : e.type === "fix" ? fixNote(ws, id, { summary: e.summary, files: e.files, affects: e.affects, by })
      : e.type === "comment" ? commentNote(ws, id, e.text, by)
      : e.type === "approve" ? approveNote(ws, id, by)
      : e.type === "reopen" ? reopenNote(ws, id, e.reason, by)
      : dismissNote(ws, id, e.reason, by);
    return c.json(enrichNote(ws, note));
  });

  app.post("/api/notes/:id/attachments", async (c) => {
    const id = c.req.param("id");
    const type = c.req.header("content-type") ?? "";
    let bytes: Buffer;
    if (type.startsWith("multipart/form-data")) {
      const f = (await c.req.formData()).get("file");
      if (!(f instanceof File)) throw new SpyxotError('multipart upload needs a "file" field', "invalid_input");
      bytes = Buffer.from(await f.arrayBuffer());
    } else bytes = Buffer.from(await c.req.arrayBuffer());
    if (!isPng(bytes)) throw new SpyxotError("attachments must be PNG images", "invalid_input");
    const r = addAttachment(ws, id, bytes);
    return c.json({ path: r.path, url: `/api/attachments/${path.basename(r.path)}`, note: enrichNote(ws, r.note) }, 201);
  });

  app.post("/api/acks", async (c) => {
    const b = await body(c, ACK_BODY);
    return c.json(ackShot(ws, b.shot, b.by ?? "human", b.round), 201);
  });

  app.post("/api/snapshot", async (c) => {
    const raw = await c.req.text();
    const b = raw.trim() ? SNAP_BODY.parse(JSON.parse(raw)) : {};
    const r = takeSnapshot(ws, b);
    const q = computeQueue(ws);
    return c.json({ ...r, queue: q.counts, done: q.done });
  });

  // Capture runs in the background: the request returns at once, progress arrives as "capture" change events
  // (the UI reads .review/capture/running.json through /api/state), and the run ends with a snapshot.
  let job: Promise<void> | null = null;
  let lastJob: { run: string; round: number | null; written: boolean; error: string | null } | null = null;
  app.post("/api/capture", async (c) => {
    if (!captureSteps(ws.config).length) throw new SpyxotError('no "capture" in review.config.json', "no_capture");
    const running = readRunning(ws);
    if (job || running) throw new SpyxotError(`a capture is already running${running ? ` (run ${running.run})` : ""}`, "capture_running");
    const raw = await c.req.text();
    const b = raw.trim() ? SNAP_BODY.parse(JSON.parse(raw)) : {};
    job = (async () => {
      let run = "";
      try {
        await runCapture(ws, {
          onProgress: () => emit("capture"),
          finish: (report) => {
            run = report.run;
            const r = takeSnapshot(ws, { label: b.label, capture: report });
            lastJob = { run, round: r.round, written: r.written, error: null };
          },
        });
      } catch (e) {
        lastJob = { run, round: null, written: false, error: (e as Error).message };
      } finally {
        job = null;
        emit("capture");
      }
    })();
    // Let the run record itself before answering, so the next /api/state already shows it running.
    for (let i = 0; i < 20 && !readRunning(ws) && job; i++) await new Promise((r) => setTimeout(r, 25));
    return c.json({ started: true }, 202);
  });
  app.get("/api/capture/last", (c) => c.json(lastJob));

  // Screenshots of a capture run, served from its output folder while the run is going (before they become blobs).
  app.get("/api/live/:run/*", (c) => {
    const run = c.req.param("run");
    if (!/^[\w.-]+$/.test(run)) throw new SpyxotError("invalid run", "invalid_input");
    const out = path.join(captureDir(ws), run, "out");
    const rel = decodeURIComponent(new URL(c.req.url).pathname.slice(`/api/live/${run}/`.length));
    const file = path.resolve(out, rel);
    if (!file.startsWith(out + path.sep) || !file.toLowerCase().endsWith(".png") || !fs.existsSync(file))
      return c.json({ error: "no such screenshot in this run" }, 404);
    return new Response(fs.readFileSync(file), { headers: { "content-type": "image/png", "cache-control": "private, max-age=3600" } });
  });

  // Live updates: fs.watch on feedback.json and rounds/ -> SSE.
  const listeners = new Set<(kind: string) => void>();
  const watchers: fs.FSWatcher[] = [];
  const timers = new Map<string, NodeJS.Timeout>();
  // Bursts collapse into one event; "live" is throttled instead, so a steady stream of screenshots still shows up.
  const emit = (kind: string, throttleMs = 0): void => {
    if (throttleMs && timers.has(kind)) return;
    clearTimeout(timers.get(kind));
    timers.set(kind, setTimeout(() => { timers.delete(kind); listeners.forEach((l) => l(kind)); }, throttleMs || 40));
  };
  fs.mkdirSync(path.join(ws.dir, "rounds"), { recursive: true });
  watchers.push(fs.watch(ws.dir, (_e, name) => name === "feedback.json" && emit("feedback")));
  watchers.push(fs.watch(path.join(ws.dir, "rounds"), () => emit("rounds")));
  fs.mkdirSync(captureDir(ws), { recursive: true });
  // Capture state, and each screenshot as a run writes it (run/out/**.png), so the board fills in one by one.
  watchers.push(
    fs.watch(captureDir(ws), { recursive: true }, (_e, name) => {
      if (!name) return;
      const n = String(name).split(path.sep).join("/");
      if (n === "running.json" || n === "latest.json") emit("capture");
      else if (/^[^/]+\/out\/.+\.png$/i.test(n)) emit("live", 150);
    }),
  );

  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      let wake: (() => void) | null = null;
      const queue: string[] = [];
      const l = (kind: string): void => { queue.push(kind); wake?.(); };
      listeners.add(l);
      stream.onAbort(() => { listeners.delete(l); wake?.(); });
      await stream.writeSSE({ event: "hello", data: JSON.stringify({ type: "hello" }) });
      while (!stream.aborted && !stream.closed) {
        const kind = queue.shift();
        if (kind) await stream.writeSSE({ event: "change", data: JSON.stringify({ type: kind }) });
        else {
          let t: NodeJS.Timeout | undefined;
          await new Promise<void>((r) => { wake = r; t = setTimeout(r, 15000); });
          clearTimeout(t);
          wake = null;
          if (queue.length === 0 && !stream.aborted) await stream.writeSSE({ event: "ping", data: "{}" }).catch(() => {});
        }
      }
      listeners.delete(l);
    }),
  );

  app.all("/api/*", (c) => c.json({ error: "not found" }, 404));

  // Static UI (dist/ui) or a placeholder.
  app.get("*", (c) => {
    const index = path.join(uiDir, "index.html");
    if (!fs.existsSync(index)) return c.html(PLACEHOLDER);
    const rel = decodeURIComponent(new URL(c.req.url).pathname).replace(/^\/+/, "");
    const file = path.resolve(uiDir, rel || "index.html");
    const inside = file === uiDir || file.startsWith(uiDir + path.sep);
    const target = inside && fs.existsSync(file) && fs.statSync(file).isFile() ? file : index;
    return new Response(fs.readFileSync(target), { headers: { "content-type": MIME[path.extname(target)] ?? "application/octet-stream" } });
  });

  return {
    app,
    close: () => {
      watchers.forEach((w) => w.close());
      timers.forEach((t) => clearTimeout(t));
    },
  };
}

export interface RunningServer {
  port: number;
  close: () => Promise<void>;
}

export async function startServer(ws: Workspace, opts: { port?: number; uiDir?: string } = {}): Promise<RunningServer> {
  let port = opts.port ?? 4810;
  const { app, close } = createApp(ws, () => port, opts.uiDir);
  const server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
    const s = serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, () => resolve(s));
    s.once("error", (e: NodeJS.ErrnoException) =>
      reject(e.code === "EADDRINUSE" ? new SpyxotError(`port ${port} is in use (try --port)`, "port_in_use") : e),
    );
  });
  port = (server.address() as AddressInfo).port;
  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        close();
        (server as unknown as import("node:http").Server).closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

export function openBrowser(url: string): void {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const p = spawn(cmd, args, { stdio: "ignore", detached: true });
    p.on("error", () => console.error(`could not open a browser; visit ${url}`));
    p.unref();
  } catch {
    console.error(`could not open a browser; visit ${url}`);
  }
}
