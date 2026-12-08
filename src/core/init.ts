import fs from "node:fs";
import path from "node:path";
import type { ConfigInput } from "./schema.js";
import { SpyxotError, mkdirp, writeJson } from "./util.js";
import { CONFIG_FILE, openWorkspace, reviewDir } from "./workspace.js";
import { scanSources } from "./scan.js";
import { deriveTags } from "./derive.js";
import type { Tags } from "./schema.js";

export interface InitResult {
  root: string;
  configPath: string;
  source: string;
  keys: { key: string; tags: Tags }[];
}

export function initWorkspace(root: string, opts: { source?: string | undefined } = {}): InitResult {
  const abs = path.resolve(root);
  const configPath = path.join(abs, CONFIG_FILE);
  if (fs.existsSync(configPath)) throw new SpyxotError(`${configPath} already exists`, "already_initialised");
  mkdirp(abs);

  let source = opts.source;
  if (!source) source = ["docs/screens", "screenshots", "screens"].find((d) => fs.existsSync(path.join(abs, d))) ?? ".";
  const resolved = path.resolve(abs, source);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory())
    throw new SpyxotError(`source directory does not exist: ${resolved}`, "source_missing");
  // keep paths inside the workspace relative, anything else absolute
  const rel = path.relative(abs, resolved);
  const dir = rel === "" ? "." : rel.startsWith("..") || path.isAbsolute(rel) ? resolved : rel.split(path.sep).join("/");

  const config: ConfigInput = { version: 1, sources: [{ dir, include: ["**/*.png"] }] };
  writeJson(configPath, config);

  const rv = reviewDir(abs);
  for (const d of ["rounds", "attachments", "blobs", "cache"]) mkdirp(path.join(rv, d));
  fs.writeFileSync(path.join(rv, ".gitignore"), "blobs/\ncache/\n.lock\n");

  const ws = openWorkspace(abs);
  const scan = scanSources(ws);
  const keys = [...scan.shots.keys()].sort().map((key) => ({ key, tags: deriveTags(ws.config, { key, manifestTags: scan.shots.get(key)!.manifestTags }) }));
  return { root: abs, configPath, source: dir, keys };
}
