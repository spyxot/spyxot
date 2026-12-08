import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cleanupTmp, cli, makeWorkspace, paint, readJson, solid, tmpDir, writePng } from "./support/helpers.js";

afterAll(cleanupTmp);

describe("CLI (built binary)", () => {
  it("init -> snapshot -> status, with files on disk", () => {
    const root = tmpDir();
    writePng(path.join(root, "shots/app/home.png"), solid(40, 40));
    writePng(path.join(root, "shots/app/home-empty.png"), solid(40, 40, [9, 9, 9, 255]));

    const init = cli(["init", "--source", "shots"], root);
    expect(init.status).toBe(0);
    expect(init.stdout).toContain("app/home-empty");
    expect(readJson(path.join(root, "review.config.json"))).toMatchObject({ version: 1, sources: [{ dir: "shots" }] });
    expect(fs.readFileSync(path.join(root, ".review/.gitignore"), "utf8")).toMatch(/blobs\/\ncache\//);
    expect(cli(["init"], root).status).toBe(1);

    const snap = cli(["snapshot", "--label", "first"], root);
    expect(snap.status).toBe(0);
    expect(snap.stdout).toContain("Round 1 created: 2 shots");
    const round = readJson(path.join(root, ".review/rounds/0001.json"));
    expect(round).toMatchObject({ version: 1, round: 1, label: "first" });
    expect(fs.readdirSync(path.join(root, ".review/blobs")).length).toBeGreaterThan(0);

    const again = cli(["snapshot"], root);
    expect(again.status).toBe(0);
    expect(again.stdout).toContain("no changes since round 1");
    expect(fs.readdirSync(path.join(root, ".review/rounds"))).toEqual(["0001.json"]);
    expect(cli(["snapshot", "--force"], root).stdout).toContain("Round 2 created");

    const st = cli(["status", "--json"], root);
    expect(JSON.parse(st.stdout)).toMatchObject({ round: 2, done: true });
    expect(cli(["status", "--strict"], root).status).toBe(0);
  });

  it("finds the workspace from a nested directory and honours --root", () => {
    const { root, shots } = makeWorkspace();
    writePng(path.join(shots, "a.png"), solid(10, 10));
    const nested = path.join(root, "deep/er");
    fs.mkdirSync(nested, { recursive: true });
    expect(cli(["snapshot"], nested).stdout).toContain("Round 1 created");
    const elsewhere = tmpDir();
    expect(cli(["status", "--json"], elsewhere)).toMatchObject({ status: 1 });
    expect(cli(["status", "--json"], elsewhere).stderr).toContain("review.config.json");
    expect(JSON.parse(cli(["--root", root, "status", "--json"], elsewhere).stdout).round).toBe(1);
  });

  it("full agent loop through notes commands; status --strict exits 1 until resolved", () => {
    const { root, shots } = makeWorkspace({ screens: { home: { states: ["default"] } } });
    writePng(path.join(shots, "home.png"), solid(100, 100));
    expect(cli(["snapshot"], root).status).toBe(0);
    expect(cli(["status", "--strict"], root).status).toBe(0);

    const add = cli(["notes", "add", "--shot", "home", "--text", "dead band", "--kind", "spacing", "--box", "0.1,0.1,0.5,0.2", "--by", "human", "--json"], root);
    expect(add.status).toBe(0);
    expect(JSON.parse(add.stdout)).toMatchObject({ id: "N1", status: "open", region: { type: "box", x: 0.1, y: 0.1, w: 0.5, h: 0.2 } });
    expect(cli(["notes", "add", "--shot", "home", "--text", "pin", "--pin", "0.3,0.4"], root).stdout).toContain("created N2");
    expect(cli(["status", "--strict"], root).status).toBe(1);

    const list = JSON.parse(cli(["notes", "list", "--status", "open", "--json"], root).stdout);
    expect(list.map((n: any) => n.id)).toEqual(["N1", "N2"]);
    expect(list[0]).toMatchObject({ tags: { screen: "home", state: "default" } });
    expect(fs.existsSync(list[0].images.latest)).toBe(true);
    expect(fs.existsSync(list[0].images.baseline)).toBe(true);
    expect(cli(["notes", "list", "--screen", "nope"], root).stdout).toContain("no notes");

    expect(cli(["notes", "claim", "N1", "--by", "agent:claude-code"], root).status).toBe(0);
    expect(cli(["notes", "claim", "N1"], root)).toMatchObject({ status: 1 });
    expect(cli(["notes", "comment", "N1", "touching", "the", "header"], root).status).toBe(0);
    const fix = cli(["notes", "fix", "N1", "--summary", "removed spacer", "--file", "A.swift", "--file", "B.swift", "--affects", "other", "--by", "agent:claude-code", "--json"], root);
    expect(JSON.parse(fix.stdout)).toMatchObject({ status: "fixed", affects: ["other"] });
    const fb = readJson(path.join(root, ".review/feedback.json"));
    expect(fb.notes[0].events.map((e: any) => e.type)).toEqual(["created", "claimed", "comment", "fixed"]);
    expect(fb.notes[0].events[3]).toMatchObject({ files: ["A.swift", "B.swift"], by: "agent:claude-code" });
    expect(cli(["notes", "show", "N1"], root).stdout).toContain("removed spacer");

    // recapture with a change inside the box, then the fix is ready
    writePng(path.join(shots, "home.png"), paint(solid(100, 100), 15, 15, 20, 10, [255, 255, 255, 255]));
    cli(["snapshot"], root);
    const q = JSON.parse(cli(["status", "--json"], root).stdout);
    expect(q.fixes[0].state).toBe("ready");
    expect(cli(["status", "--strict"], root).status).toBe(1);
  });

  it("there is no approve/reopen/dismiss/ack command", () => {
    const { root, shots } = makeWorkspace();
    writePng(path.join(shots, "a.png"), solid(10, 10));
    cli(["snapshot"], root);
    cli(["notes", "add", "--shot", "a", "--text", "x"], root);
    for (const sub of ["approve", "reopen", "dismiss"]) expect(cli(["notes", sub, "N1"], root).status).toBe(2);
    expect(cli(["ack", "a"], root).status).toBe(2);
  });

  it("coverage and tags", () => {
    const { root, shots } = makeWorkspace({ screens: { home: { states: ["default", "empty"] } } });
    writePng(path.join(shots, "home.png"), solid(10, 10));
    cli(["snapshot"], root);
    const cov = JSON.parse(cli(["coverage", "--json"], root).stdout);
    expect(cov.missing.map((m: any) => m.label)).toEqual(["home / empty"]);
    expect(cli(["coverage"], root).stdout).toContain("MISSING home / empty");
    expect(cli(["tags"], root).stdout).toContain("home  screen=home state=default");
    expect(cli(["status", "--strict"], root).status).toBe(1);
  });

  it("--run executes capture.command, and a failing capture aborts without a round", () => {
    const { root, shots } = makeWorkspace({ capture: { command: "node -e \"require('fs').copyFileSync('seed.png','shots/a.png')\"" } });
    writePng(path.join(root, "seed.png"), solid(10, 10));
    const ok = cli(["snapshot", "--run"], root);
    expect(ok.status).toBe(0);
    expect(fs.existsSync(path.join(shots, "a.png"))).toBe(true);
    expect(ok.stdout).toContain("Round 1 created");

    fs.writeFileSync(path.join(root, "review.config.json"), JSON.stringify({ version: 1, sources: [{ dir: "shots" }], capture: { command: "exit 3" } }));
    const bad = cli(["snapshot", "--run", "--force"], root);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("capture command failed");
    expect(fs.readdirSync(path.join(root, ".review/rounds"))).toEqual(["0001.json"]);
  });

  it("surfaces an invalid hand-edited feedback.json and leaves it alone", () => {
    const { root, shots } = makeWorkspace();
    writePng(path.join(shots, "a.png"), solid(10, 10));
    cli(["snapshot"], root);
    fs.writeFileSync(path.join(root, ".review/feedback.json"), JSON.stringify({ version: 1, notes: [{ id: "bad" }], acks: [] }));
    const r = cli(["notes", "add", "--shot", "a", "--text", "x"], root);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/invalid/);
    expect(fs.readFileSync(path.join(root, ".review/feedback.json"), "utf8")).toContain('"bad"');
  });

  it("key collisions and non-PNG files are reported", () => {
    const { root, shots } = makeWorkspace();
    writePng(path.join(shots, "a.png"), solid(10, 10));
    fs.writeFileSync(path.join(shots, "photo.jpg"), "x");
    const r = cli(["snapshot"], root);
    expect(r.stdout).toContain("photo.jpg");
    expect(r.stdout).toContain("only PNG");
  });

  it("serve needs a workspace, mcp does not, serve validates --port, bad usage exits 2", () => {
    const { root } = makeWorkspace();
    const empty = tmpDir();
    expect(cli(["serve"], empty)).toMatchObject({ status: 1 });
    // The MCP server starts before a project is set up; its tools report the missing workspace instead.
    expect(cli(["mcp"], empty).status).toBe(0);
    expect(cli(["serve", "--port", "99999"], root).status).toBe(2);
    expect(cli(["bogus"], root).status).toBe(2);
    expect(cli(["--nope"], root).status).toBe(2);
    expect(cli(["notes", "add", "--shot", "a"], root).status).toBe(2);
    expect(cli([], root).status).toBe(2);
    expect(cli(["--help"], root).status).toBe(0);
  });
});
