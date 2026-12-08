// Capture runs real shell commands that write real PNGs (copied from the Revpulse fixtures) into the run folder.
import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { SpyxotError, latestCaptureReport, latestRound, listRoundNumbers, openWorkspace, runCapture, takeSnapshot } from "../src/core/index.js";
import { FIXTURES, cleanupTmp, cli, cliAsync, readJson, tmpDir } from "./support/helpers.js";

afterAll(cleanupTmp);

const A = path.join(FIXTURES, "a");
const B = path.join(FIXTURES, "b");
/** Copy one fixture folder (app or share, from set a or b) into the run's output folder. */
const copy = (set: string, dir: "app" | "share", to = "{out}") => `mkdir -p "${to}/${dir}" && cp "${set}/${dir}/"*.png "${to}/${dir}/"`;

function workspace(capture: unknown): string {
  const root = tmpDir("spyxot-capture-");
  fs.writeFileSync(path.join(root, "review.config.json"), JSON.stringify({ version: 1, capture }, null, 2));
  return root;
}
const ws = (root: string) => openWorkspace(root);
const setCapture = (root: string, capture: unknown) =>
  fs.writeFileSync(path.join(root, "review.config.json"), JSON.stringify({ version: 1, capture }, null, 2));
const keys = (set: string, dir: string) => fs.readdirSync(path.join(set, dir)).map((f) => `${dir}/${f.replace(/\.png$/, "")}`).sort();

describe("capture", () => {
  it("runs into a fresh folder each time and snapshots what came out", async () => {
    const root = workspace({ steps: [{ name: "all", command: `${copy(A, "app")} && ${copy(A, "share")}` }] });
    const r1 = await runCapture(ws(root));
    expect(r1.ok).toBe(true);
    expect(r1.steps[0]).toMatchObject({ name: "all", status: "ok", reason: null, attempts: 1, files: 8 });
    expect(r1.produced).toEqual([...keys(A, "app"), ...keys(A, "share")]);
    expect(r1.brief).toBeNull();
    const s1 = takeSnapshot(ws(root), { capture: r1 });
    expect(s1).toMatchObject({ written: true, round: 1, shotCount: 8 });

    const r2 = await runCapture(ws(root));
    expect(r2.outDir).not.toBe(r1.outDir);
    expect(fs.readdirSync(path.join(r2.outDir, "app")).length).toBe(3);
    // Same pixels: nothing to record. Without an explicit report, snapshot reads the latest run.
    expect(takeSnapshot(ws(root))).toMatchObject({ written: false, reason: "no changes since round 1" });
    expect(latestCaptureReport(ws(root))!.run).toBe(r2.run);
    // .review ignores capture runs.
    expect(fs.readFileSync(path.join(root, ".review/.gitignore"), "utf8")).toContain("capture/");
  });

  it("a failed step keeps its screens as not recaptured (stale), never removed, and writes a brief", async () => {
    const root = workspace({
      steps: [
        { name: "app", command: copy(A, "app"), produces: ["app/**"] },
        { name: "share", command: copy(A, "share"), produces: ["share/**"] },
      ],
    });
    takeSnapshot(ws(root), { capture: await runCapture(ws(root)) });
    const round1 = latestRound(ws(root))!;

    // Round 2: app is recaptured from set b (real changes); the share step breaks like a UI test does.
    setCapture(root, {
      retries: 0,
      steps: [
        { name: "app", command: copy(B, "app"), produces: ["app/**"] },
        {
          name: "share",
          produces: ["share/**"],
          command: `echo "Test Case '-[AppUITests.ShareUITests testCapture]' started."; echo "ShareUITests.swift:11: error: Failed to tap \\"Trips\\" Button: Multiple matching elements found."; exit 65`,
        },
      ],
    });
    const r = await runCapture(ws(root));
    expect(r.ok).toBe(false);
    expect(r.steps[1]).toMatchObject({ name: "share", status: "failed", reason: "exit", exitCode: 65, kind: "code", files: 0 });
    expect(r.steps[1]!.excerpt.join("\n")).toContain("Multiple matching elements found");
    expect(r.stale.map((s) => s.key)).toEqual(keys(A, "share"));
    expect(r.stale.every((s) => s.step === "share")).toBe(true);
    expect(r.removed).toEqual([]);
    const brief = fs.readFileSync(r.brief!, "utf8");
    expect(brief).toContain('Step "share": exited with 65');
    expect(brief).toContain("Multiple matching elements found");
    expect(brief).toContain("share/video-1");
    expect(brief).toContain("project's own capture code");

    const s = takeSnapshot(ws(root), { capture: r });
    expect(s.written).toBe(true);
    expect(s.summary.removed).toEqual([]);
    expect(s.summary.stale).toEqual(keys(A, "share"));
    expect(s.summary.changed.length + s.summary.minor.length).toBeGreaterThan(0);
    const round2 = latestRound(ws(root))!;
    // The stale shot is the previous image, marked with when it was last captured.
    expect(round2.shots["share/video-1"]!.blob).toBe(round1.shots["share/video-1"]!.blob);
    expect(round2.shots["share/video-1"]!.stale).toEqual({ since: 1, run: r.run, step: "share" });
    expect(round2.shots["app/coach-ax3"]!.stale).toBeUndefined();
    expect(round2.changes!.stale).toEqual(keys(A, "share"));

    // Still broken next time: still stale, still dated from round 1.
    const r3 = await runCapture(ws(root));
    takeSnapshot(ws(root), { capture: r3, force: true });
    expect(latestRound(ws(root))!.shots["share/video-1"]!.stale).toMatchObject({ since: 1, run: r3.run });

    // Fixed: back to a normal shot, and the change of status is a round of its own.
    setCapture(root, { steps: [{ name: "app", command: copy(B, "app"), produces: ["app/**"] }, { name: "share", command: copy(A, "share"), produces: ["share/**"] }] });
    const r4 = await runCapture(ws(root));
    expect(r4.ok).toBe(true);
    const s4 = takeSnapshot(ws(root), { capture: r4 });
    expect(s4.written).toBe(true);
    expect(latestRound(ws(root))!.shots["share/video-1"]!.stale).toBeUndefined();
  });

  it("exit 0 with no screenshots is a failure, and a capture that made nothing makes no round", async () => {
    const root = workspace({ retries: 0, command: 'echo "** TEST EXECUTE SUCCEEDED **"' });
    const r = await runCapture(ws(root));
    expect(r.ok).toBe(false);
    expect(r.steps[0]).toMatchObject({ status: "failed", reason: "no_files", exitCode: 0, kind: "code" });
    expect(fs.readFileSync(r.brief!, "utf8")).toContain("exited 0 but wrote no PNG");
    expect(() => takeSnapshot(ws(root), { capture: r })).toThrow(SpyxotError);
    expect(listRoundNumbers(ws(root))).toEqual([]);
  });

  it("retries a flaky step once and reports it", async () => {
    const root = workspace({ command: `if [ -f "$SPYXOT_OUT/../tried" ]; then ${copy(A, "app")}; else touch "$SPYXOT_OUT/../tried"; echo flaky; exit 1; fi` });
    const r = await runCapture(ws(root));
    expect(r.ok).toBe(true);
    expect(r.steps[0]).toMatchObject({ status: "flaky", attempts: 2, files: 3 });
    expect(fs.readFileSync(r.steps[0]!.log, "utf8")).toContain("attempt 1 failed (exit); retrying");
  });

  it("stops a step that runs too long", async () => {
    const root = workspace({ retries: 0, steps: [{ name: "slow", command: "sleep 30", timeoutSec: 1 }] });
    const t0 = Date.now();
    const r = await runCapture(ws(root));
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(r.steps[0]).toMatchObject({ status: "failed", reason: "timeout" });
  });

  it("tells machine problems from code problems, and a failed build stops the run", async () => {
    const root = workspace({
      retries: 0,
      steps: [
        { name: "build", images: false, command: `echo "xcodebuild: error: Unable to find a destination matching the provided destination specifier"; exit 70` },
        { name: "app", command: copy(A, "app") },
      ],
    });
    const r = await runCapture(ws(root));
    expect(r.steps.map((s) => s.name)).toEqual(["build"]);
    expect(r.steps[0]).toMatchObject({ status: "failed", kind: "environment" });
    expect(fs.readFileSync(r.brief!, "utf8")).toContain("machine or tooling problem");
  });

  it("a build step that succeeds without images is fine", async () => {
    const root = workspace({ steps: [{ name: "build", images: false, command: "true" }, { name: "app", command: copy(A, "app") }] });
    const r = await runCapture(ws(root));
    expect(r.ok).toBe(true);
    expect(r.steps.map((s) => [s.name, s.status, s.files])).toEqual([["build", "ok", 0], ["app", "ok", 3]]);
  });

  it("a screen that a successful step no longer makes is really removed", async () => {
    const root = workspace({ command: `${copy(A, "app")} && ${copy(A, "share")}` });
    takeSnapshot(ws(root), { capture: await runCapture(ws(root)) });
    setCapture(root, { command: `${copy(A, "app")} && ${copy(A, "share")} && rm "$SPYXOT_OUT/share/video-1.png"` });
    const r = await runCapture(ws(root));
    expect(r.ok).toBe(true);
    expect(r.removed).toEqual(["share/video-1"]);
    expect(r.stale).toEqual([]);
    expect(takeSnapshot(ws(root), { capture: r }).summary.removed).toEqual(["share/video-1"]);
  });

  it("refuses to start a second capture while one runs", async () => {
    const root = workspace({ command: `sleep 2 && ${copy(A, "app")}` });
    const first = runCapture(ws(root));
    await new Promise((r) => setTimeout(r, 300));
    await expect(runCapture(ws(root))).rejects.toThrow(/already running/);
    expect((await first).ok).toBe(true);
  });
});

describe("capture from the CLI", () => {
  it("snapshot --run exits 3 when some screens were not recaptured, status shows the brief", async () => {
    const root = workspace({
      retries: 0,
      steps: [
        { name: "app", command: copy(A, "app"), produces: ["app/**"] },
        { name: "share", command: copy(A, "share"), produces: ["share/**"] },
      ],
    });
    const first = await cliAsync(["snapshot", "--run", "--label", "first"], root);
    expect(first.status).toBe(0);
    expect(first.stdout).toContain("Round 1 created: 8 shots");
    expect(first.stderr).toContain("[1/2] app");

    setCapture(root, { retries: 0, steps: [{ name: "app", command: copy(B, "app"), produces: ["app/**"] }, { name: "share", command: "echo boom; exit 2", produces: ["share/**"] }] });
    const second = await cliAsync(["snapshot", "--run"], root);
    expect(second.status).toBe(3);
    expect(second.stdout).toMatch(/share\s+FAILED \(exit 2, code problem\)/);
    expect(second.stdout).toContain("5 screens not recaptured");
    expect(second.stdout).toContain("not recaptured (kept the previous image): 5 shots");

    const st = cli(["status"], root);
    expect(st.stdout).toContain("step share failed, 5 screens not recaptured");
    expect(st.stdout).toMatch(/Fix brief: .*brief\.md/);
    const sj = JSON.parse(cli(["status", "--json"], root).stdout);
    expect(sj.capture.last.stale).toHaveLength(5);
    expect(cli(["status", "--strict"], root).status).toBe(1);
  });

  it("open starts one background review page per workspace and reuses it; stop ends it", async () => {
    const root = workspace({ command: copy(A, "app") });
    expect((await cliAsync(["snapshot", "--run"], root)).status).toBe(0);
    const a = await cliAsync(["open", "--json"], root);
    expect(a.status).toBe(0);
    const info = JSON.parse(a.stdout);
    expect(info).toMatchObject({ started: true, root });
    const state = await (await fetch(`${info.url}api/state`)).json();
    expect(state.latest.round).toBe(1);
    expect(state.capture).toMatchObject({ configured: true, last: { ok: true, produced: 3 } });
    const b = JSON.parse((await cliAsync(["open", "--json"], root)).stdout);
    expect(b).toMatchObject({ started: false, url: info.url, pid: info.pid });
    expect(readJson(path.join(root, ".review/server.json")).port).toBe(info.port);
    const stop = await cliAsync(["stop"], root);
    expect(stop.stdout).toContain("Review page stopped");
    await expect(fetch(`${info.url}api/state`, { signal: AbortSignal.timeout(1000) })).rejects.toThrow();
    expect(fs.existsSync(path.join(root, ".review/server.json"))).toBe(false);
  });

  it("setup installs the skill and merges the MCP server into .mcp.json", () => {
    const root = tmpDir("spyxot-setup-");
    fs.writeFileSync(path.join(root, ".mcp.json"), JSON.stringify({ mcpServers: { other: { command: "x" } } }));
    const r = cli(["setup"], root);
    expect(r.status).toBe(0);
    const skill = fs.readFileSync(path.join(root, ".claude/skills/spyxot/SKILL.md"), "utf8");
    expect(skill).toMatch(/^---\nname: spyxot\n/);
    const mcp = readJson(path.join(root, ".mcp.json"));
    expect(Object.keys(mcp.mcpServers).sort()).toEqual(["other", "spyxot"]);
    expect(mcp.mcpServers.spyxot.args.at(-1)).toBe("mcp");
  });
});

describe("live capture: screenshots show up on the board as they are written", () => {
  it("state lists complete screenshots while the run goes, serves them, and hands over to the round", async () => {
    const { startServer } = await import("../src/server/index.js");
    const { readRunning } = await import("../src/core/index.js");
    // Round 1 has the three app screens. The next run rewrites coach-portrait, adds share/video-1 later,
    // and writes a half-finished PNG in between (the way a tool streams a file to disk).
    const root = workspace({ steps: [{ name: "app", command: copy(A, "app") }] });
    takeSnapshot(ws(root), { capture: await runCapture(ws(root)) });
    const w = ws(root);
    const srv = await startServer(w, { port: 0, uiDir: path.join(root, "no-ui") });
    const base = `http://127.0.0.1:${srv.port}`;
    const state = async () => (await (await fetch(`${base}/api/state`)).json()) as {
      capture: { running: { phase: string; out: string } | null; live: { key: string; blobUrl: string; width: number; live: { fresh: boolean } }[] | null };
      latest: { round: number } | null;
    };
    const half = path.join(root, "half.png");
    fs.writeFileSync(half, fs.readFileSync(path.join(A, "share/video-1.png")).subarray(0, 4000));
    setCapture(root, {
      steps: [
        {
          name: "slow",
          command:
            `mkdir -p "{out}/app" "{out}/share" && cp "${A}/app/coach-portrait.png" "{out}/app/" && cp "${half}" "{out}/share/video-1.png" && sleep 1.2 && ` +
            `cp "${A}/share/video-1.png" "{out}/share/video-1.png" && sleep 1.2 && cp "${A}/app/coach-ax3.png" "${A}/app/coach-landscape.png" "{out}/app/"`,
        },
      ],
    });
    try {
      let duringFinish: ReturnType<typeof readRunning> = null;
      const run = runCapture(ws(root), {
        finish: (rep) => {
          duringFinish = readRunning(ws(root));
          takeSnapshot(ws(root), { capture: rep });
        },
      });
      // First look: the complete PNG is there, the half-written one is not.
      await new Promise((r) => setTimeout(r, 500));
      let s = await state();
      expect(s.capture.running?.phase).toBe("capturing");
      expect(s.capture.live!.map((l) => l.key)).toEqual(["app/coach-portrait"]);
      expect(s.capture.live![0]!.live.fresh).toBe(false);
      expect(s.capture.live![0]!.width).toBeGreaterThan(0);
      const img = await fetch(base + s.capture.live![0]!.blobUrl);
      expect(img.status).toBe(200);
      expect(Buffer.from(await img.arrayBuffer()).equals(fs.readFileSync(path.join(A, "app/coach-portrait.png")))).toBe(true);
      // Once the file is whole it appears, as a screen round 1 did not have.
      await new Promise((r) => setTimeout(r, 1200));
      s = await state();
      expect(s.capture.live!.map((l) => [l.key, l.live.fresh])).toEqual([["app/coach-portrait", false], ["share/video-1", true]]);
      // Paths outside the run's folder are refused.
      expect((await fetch(`${base}/api/live/${path.basename(path.dirname(s.capture.running!.out))}/..%2F..%2F..%2Freview.config.json`)).status).toBe(404);

      const report = await run;
      expect(report.ok).toBe(true);
      expect(duringFinish).toMatchObject({ phase: "saving", run: report.run });
      s = await state();
      expect(s.capture.running).toBeNull();
      expect(s.capture.live).toBeNull();
      expect(s.latest!.round).toBe(2);
    } finally {
      await srv.close();
    }
  });
});
