// One review server per workspace, started on demand and found again later.
// `spyxot serve` records itself in .review/server.json; `spyxot open` (and the MCP `open_review` tool) reuse that
// server when it answers, or start one in the background, and hand back its link.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { SpyxotError, type Workspace, mkdirp, writeJson } from "../core/index.js";

export interface ServerInfo {
  pid: number;
  port: number;
  url: string;
  root: string;
  startedAt: string;
}

export const serverFile = (ws: Workspace): string => path.join(ws.dir, "server.json");
const logFile = (ws: Workspace): string => path.join(ws.dir, "server.log");
const CLI = path.resolve(import.meta.dirname, "../cli/main.js");
const FIRST_PORT = 4810;
const PORT_RANGE = 40;

export function recordServer(ws: Workspace, port: number): ServerInfo {
  const info: ServerInfo = { pid: process.pid, port, url: `http://127.0.0.1:${port}/`, root: ws.root, startedAt: new Date().toISOString() };
  mkdirp(ws.dir);
  writeJson(serverFile(ws), info);
  const clear = (): void => {
    try {
      const cur = JSON.parse(fs.readFileSync(serverFile(ws), "utf8")) as ServerInfo;
      if (cur.pid === process.pid) fs.rmSync(serverFile(ws), { force: true });
    } catch {
      /* already gone */
    }
  };
  process.once("exit", clear);
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.once(sig, () => {
      clear();
      process.exit(0);
    });
  return info;
}

async function answers(info: ServerInfo): Promise<boolean> {
  try {
    const r = await fetch(`${info.url}api/state`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return false;
    const s = (await r.json()) as { root?: string };
    return s.root === info.root;
  } catch {
    return false;
  }
}

/** The server recorded for this workspace, if it is alive and serving this workspace. */
export async function runningServer(ws: Workspace): Promise<ServerInfo | null> {
  let info: ServerInfo;
  try {
    info = JSON.parse(fs.readFileSync(serverFile(ws), "utf8")) as ServerInfo;
  } catch {
    return null;
  }
  if (await answers(info)) return info;
  fs.rmSync(serverFile(ws), { force: true });
  return null;
}

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
  });
}

/** Reuse this workspace's server, or start one in the background (it outlives the caller) and wait for it. */
export async function ensureServer(ws: Workspace, opts: { port?: number } = {}): Promise<ServerInfo & { started: boolean }> {
  const cur = await runningServer(ws);
  if (cur) return { ...cur, started: false };
  let port = opts.port;
  if (port === undefined) {
    for (let p = FIRST_PORT; p < FIRST_PORT + PORT_RANGE && port === undefined; p++) if (await portFree(p)) port = p;
    if (port === undefined) throw new SpyxotError(`no free port between ${FIRST_PORT} and ${FIRST_PORT + PORT_RANGE - 1}`, "port_in_use");
  }
  mkdirp(ws.dir);
  const log = fs.openSync(logFile(ws), "a");
  const child = spawn(process.execPath, [CLI, "--root", ws.root, "serve", "--port", String(port), "--no-open"], {
    detached: true,
    stdio: ["ignore", log, log],
    cwd: ws.root,
  });
  child.unref();
  fs.closeSync(log);
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 150));
    const info = await runningServer(ws);
    if (info) return { ...info, started: true };
    if (child.exitCode !== null) break;
  }
  const tail = fs.existsSync(logFile(ws)) ? fs.readFileSync(logFile(ws), "utf8").split("\n").slice(-12).join("\n") : "";
  throw new SpyxotError(`the review server did not start. Last lines of ${logFile(ws)}:\n${tail}`, "server_failed");
}

/** Stop this workspace's background server. Returns whether one was running. */
export async function stopServer(ws: Workspace): Promise<boolean> {
  const info = await runningServer(ws);
  if (!info) return false;
  try {
    process.kill(info.pid, "SIGTERM");
  } catch {
    /* already gone */
  }
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 100));
    if (!(await answers(info))) break;
  }
  fs.rmSync(serverFile(ws), { force: true });
  return true;
}
