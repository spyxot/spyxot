// `spyxot setup`: teach Claude Code about Spyxot.
//   project (default): <project>/.claude/skills/spyxot/SKILL.md and a "spyxot" MCP server in <project>/.mcp.json
//   --global:          ~/.claude/skills/spyxot/SKILL.md, so every project's agent knows Spyxot
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SpyxotError, atomicWrite, writeJson } from "../core/index.js";

const SKILL_SRC = path.resolve(import.meta.dirname, "../../agent/skill/SKILL.md");
const CLI = path.resolve(import.meta.dirname, "main.js");

export interface SetupResult {
  skill: string;
  mcp: string | null;
  lines: string[];
}

/** How an MCP client should start this install: the `spyxot` on PATH when it is this one, else node + this file. */
function mcpCommand(): { command: string; args: string[] } {
  try {
    const onPath = execFileSync("/bin/sh", ["-c", "command -v spyxot"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (onPath && fs.realpathSync(onPath) === fs.realpathSync(CLI)) return { command: "spyxot", args: ["mcp"] };
  } catch {
    /* not on PATH */
  }
  return { command: process.execPath, args: [CLI, "mcp"] };
}

export function setupAgent(opts: { global: boolean; cwd: string }): SetupResult {
  if (!fs.existsSync(SKILL_SRC)) throw new SpyxotError(`skill file missing from this install: ${SKILL_SRC}`, "install_broken");
  const base = opts.global ? path.join(os.homedir(), ".claude") : path.join(opts.cwd, ".claude");
  const skill = path.join(base, "skills", "spyxot", "SKILL.md");
  atomicWrite(skill, fs.readFileSync(SKILL_SRC));
  const lines = [`Installed the spyxot skill: ${skill}`];

  let mcp: string | null = null;
  if (!opts.global) {
    mcp = path.join(opts.cwd, ".mcp.json");
    let cur: { mcpServers?: Record<string, unknown> } = {};
    if (fs.existsSync(mcp)) {
      try {
        cur = JSON.parse(fs.readFileSync(mcp, "utf8"));
      } catch (e) {
        throw new SpyxotError(`${mcp} is not valid JSON (${(e as Error).message}); fix it, then run setup again`, "invalid_input");
      }
    }
    writeJson(mcp, { ...cur, mcpServers: { ...(cur.mcpServers ?? {}), spyxot: mcpCommand() } });
    lines.push(`Added the spyxot MCP server to ${mcp} (Claude Code asks once to allow it)`);
  }
  lines.push("", opts.global ? 'Open Claude Code in your app\'s folder and say: "set up spyxot"' : 'In Claude Code, say: "set up spyxot" (or "capture the screens and open the review")');
  return { skill, mcp, lines };
}
