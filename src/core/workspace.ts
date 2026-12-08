import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type Config, configSchema, formatZodError } from "./schema.js";
import { SpyxotError } from "./util.js";

export const CONFIG_FILE = "review.config.json";

export interface Workspace {
  root: string;
  config: Config;
  /** <root>/.review */
  dir: string;
}

export const reviewDir = (root: string): string => path.join(root, ".review");

/** Nearest ancestor of `start` (inclusive) that contains review.config.json. */
export function findRoot(start: string): string | null {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, CONFIG_FILE))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function parseConfig(text: string, where = CONFIG_FILE): Config {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new SpyxotError(`${where} is not valid JSON: ${(e as Error).message}`, "config_invalid");
  }
  const r = configSchema.safeParse(raw);
  if (!r.success) throw new SpyxotError(`${where} is invalid: ${formatZodError(r.error)}`, "config_invalid");
  return r.data;
}

export function openWorkspace(root: string): Workspace {
  const abs = path.resolve(root);
  const file = path.join(abs, CONFIG_FILE);
  if (!fs.existsSync(file)) throw new SpyxotError(`no ${CONFIG_FILE} in ${abs} (run "spyxot init")`, "no_workspace");
  return { root: abs, config: parseConfig(fs.readFileSync(file, "utf8"), file), dir: reviewDir(abs) };
}

export function expandHome(p: string): string {
  return p === "~" ? os.homedir() : p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p;
}

export function sourceDir(ws: Workspace, dir: string): string {
  return path.resolve(ws.root, expandHome(dir));
}

/** Follow `aliases` (old key -> new key), guarding against cycles. */
export function resolveAlias(config: Config, key: string): string {
  const seen = new Set<string>();
  let k = key;
  while (config.aliases[k] !== undefined && !seen.has(k)) {
    seen.add(k);
    k = config.aliases[k]!;
  }
  return k;
}

/**
 * A workspace whose config is re-read whenever review.config.json changes on disk, for long-running processes
 * (the review server, the MCP server) while an agent edits the config. Until the file exists, reading `config`
 * throws the same "no_workspace" error as openWorkspace.
 */
export function liveWorkspace(root: string): Workspace {
  const abs = path.resolve(root);
  const file = path.join(abs, CONFIG_FILE);
  let cached: { mtimeMs: number; size: number; config: Config } | null = null;
  return {
    root: abs,
    dir: reviewDir(abs),
    get config(): Config {
      let st: fs.Stats;
      try {
        st = fs.statSync(file);
      } catch {
        throw new SpyxotError(`no ${CONFIG_FILE} in ${abs} (run "spyxot init", or ask your agent to set up spyxot)`, "no_workspace");
      }
      if (!cached || cached.mtimeMs !== st.mtimeMs || cached.size !== st.size)
        cached = { mtimeMs: st.mtimeMs, size: st.size, config: parseConfig(fs.readFileSync(file, "utf8"), file) };
      return cached.config;
    },
  };
}
