import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { latestRound, listRoundNumbers, loadRound, scanSources, takeSnapshot, blobPath, thumbPath, decodePng, SpyxotError, hasBlob } from "../src/core/index.js";
import { FIXTURES, cleanupTmp, makeWorkspace, paint, readJson, solid, writePng } from "./support/helpers.js";

afterAll(cleanupTmp);

describe("scan", () => {
  it("applies include, skips and reports non-PNG, ignores .review", () => {
    const { shots, ws } = makeWorkspace({ sources: [{ dir: "shots", include: ["app/**/*.png"] }] });
    writePng(path.join(shots, "app/a.png"), solid(8, 8));
    writePng(path.join(shots, "other/b.png"), solid(8, 8));
    fs.writeFileSync(path.join(shots, "app/c.jpg"), "not really");
    fs.writeFileSync(path.join(shots, "app/fake.png"), "not a png");
    const r = scanSources(ws);
    expect([...r.shots.keys()]).toEqual(["app/a"]);
    expect(r.skipped.map((s) => path.basename(s.file)).sort()).toEqual(["c.jpg", "fake.png"]);
  });

  it("prefix disambiguates sources, a collision is an error", () => {
    const { root, ws } = makeWorkspace();
    const other = path.join(root, "other");
    writePng(path.join(root, "shots/home.png"), solid(8, 8));
    writePng(path.join(other, "home.png"), solid(8, 8));
    const cfg = (sources: unknown) => fs.writeFileSync(path.join(root, "review.config.json"), JSON.stringify({ version: 1, sources }));
    cfg([{ dir: "shots" }, { dir: "other" }]);
    const ws2 = { ...ws, config: JSON.parse(fs.readFileSync(path.join(root, "review.config.json"), "utf8")) };
    expect(() => scanSources(openWs(root))).toThrow(/key collision/);
    cfg([{ dir: "shots" }, { dir: "other", prefix: "o" }]);
    expect([...scanSources(openWs(root)).shots.keys()].sort()).toEqual(["home", "o/home"]);
    void ws2;
  });

  it("manifest supplies id, source and tags", () => {
    const { shots, ws } = makeWorkspace();
    writePng(path.join(shots, "x.png"), solid(8, 8));
    fs.writeFileSync(path.join(shots, "screens.manifest.json"), JSON.stringify({ version: 1, shots: [{ file: "x.png", id: "nice/x", source: "A.swift", tags: { screen: "s" } }], edges: [{ from: "a", to: "b" }] }));
    const r = scanSources(ws);
    expect(r.shots.get("nice/x")).toMatchObject({ source: "A.swift", manifestTags: { screen: "s" } });
    expect(r.edges).toHaveLength(1);
  });
});

import { openWorkspace } from "../src/core/index.js";
const openWs = openWorkspace;

describe("snapshot", () => {
  it("round 1 stores blobs once, with thumbnails and git-free metadata", () => {
    const { shots, ws, root } = makeWorkspace();
    const a = solid(960, 200);
    writePng(path.join(shots, "a.png"), a);
    writePng(path.join(shots, "copy.png"), a); // same bytes -> same blob
    writePng(path.join(shots, "b.png"), solid(100, 100, [1, 2, 3, 255]));
    const r = takeSnapshot(ws, { label: "first" });
    expect(r).toMatchObject({ written: true, round: 1, shotCount: 3, newBlobs: 2 });
    const round = loadRound(ws, 1);
    expect(round.label).toBe("first");
    expect(round.changes).toBeNull();
    expect(round.shots.a!.blob).toBe(round.shots.copy!.blob);
    expect(fs.existsSync(blobPath(ws, round.shots.a!.blob))).toBe(true);
    const thumb = decodePng(fs.readFileSync(thumbPath(ws, round.shots.a!.blob)));
    expect(thumb.width).toBe(480);
    expect(thumb.height).toBe(100);
    expect(round.shots.a).toMatchObject({ width: 960, height: 200, file: path.join(shots, "a.png") });
    expect(readJson(path.join(root, ".review/rounds/0001.json")).version).toBe(1);
  });

  it("a second run with no changes writes nothing; --force overrides", () => {
    const { shots, ws } = makeWorkspace();
    writePng(path.join(shots, "a.png"), solid(20, 20));
    takeSnapshot(ws);
    const r = takeSnapshot(ws);
    expect(r).toMatchObject({ written: false, round: 1, reason: "no changes since round 1" });
    expect(listRoundNumbers(ws)).toEqual([1]);
    expect(takeSnapshot(ws, { force: true })).toMatchObject({ written: true, round: 2 });
  });

  it("overwriting one file yields exactly one changed; delete is removed; new file is added", () => {
    const { shots, ws } = makeWorkspace();
    writePng(path.join(shots, "a.png"), solid(100, 100));
    writePng(path.join(shots, "b.png"), solid(100, 100, [9, 9, 9, 255]));
    writePng(path.join(shots, "c.png"), solid(100, 100, [200, 0, 0, 255]));
    takeSnapshot(ws);
    writePng(path.join(shots, "a.png"), paint(solid(100, 100), 10, 10, 50, 50, [255, 255, 255, 255]));
    let r = takeSnapshot(ws);
    expect(r.summary).toMatchObject({ changed: ["a"], added: [], removed: [], minor: [], unchanged: 2, base: 1 });
    const ch = loadRound(ws, 2).changes!;
    expect(ch.changed.a).toMatchObject({ class: "changed", diffPixels: 2500 });
    expect(ch.changed.a!.bbox).toEqual({ x: 0.1, y: 0.1, w: 0.5, h: 0.5 });

    fs.rmSync(path.join(shots, "b.png"));
    writePng(path.join(shots, "d.png"), solid(10, 10));
    r = takeSnapshot(ws);
    expect(r.summary).toMatchObject({ removed: ["b"], added: ["d"], changed: [] });
  });

  it("a re-encoded file (different bytes, same pixels) is identical and writes no round", () => {
    const { shots, ws } = makeWorkspace();
    const img = paint(solid(200, 200), 5, 5, 30, 30, [255, 0, 0, 255]);
    writePng(path.join(shots, "a.png"), img, 0);
    const bytes1 = fs.readFileSync(path.join(shots, "a.png"));
    takeSnapshot(ws);
    writePng(path.join(shots, "a.png"), img, 9);
    expect(fs.readFileSync(path.join(shots, "a.png")).equals(bytes1)).toBe(false);
    const r = takeSnapshot(ws);
    expect(r.written).toBe(false);
  });

  it("alias carries a key across a rename; without it a rename hint is produced", () => {
    const { shots, ws, root } = makeWorkspace();
    writePng(path.join(shots, "share-format.png"), paint(solid(50, 50), 1, 1, 5, 5, [7, 7, 7, 255]));
    writePng(path.join(shots, "keep.png"), solid(50, 50));
    takeSnapshot(ws);
    fs.renameSync(path.join(shots, "share-format.png"), path.join(shots, "share-picker.png"));
    const r = takeSnapshot(ws);
    expect(r.summary).toMatchObject({ added: ["share-picker"], removed: ["share-format"], renameHints: [{ from: "share-format", to: "share-picker" }] });

    // now declare the alias in a fresh workspace state
    fs.renameSync(path.join(shots, "share-picker.png"), path.join(shots, "share-format.png"));
    fs.writeFileSync(path.join(root, "review.config.json"), JSON.stringify({ version: 1, sources: [{ dir: "shots" }], aliases: { "share-format": "share-picker" } }));
    const ws2 = openWs(root);
    // the old file name now maps onto the new key, which round 2 already holds
    const r2 = takeSnapshot(ws2);
    expect(r2.written).toBe(false); // identical pixels under the aliased key; round 1 "share-format" resolves to it too
    expect(r2.summary.removed).toEqual([]);
  });

  it("different size is changed with ratio 1", () => {
    const { shots, ws } = makeWorkspace();
    writePng(path.join(shots, "a.png"), solid(50, 50));
    takeSnapshot(ws);
    writePng(path.join(shots, "a.png"), solid(60, 50));
    takeSnapshot(ws);
    expect(loadRound(ws, 2).changes!.changed.a).toMatchObject({ class: "changed", ratio: 1 });
  });

  it("an invalid PNG named .png is skipped and reported, not fatal", () => {
    const { shots, ws } = makeWorkspace();
    writePng(path.join(shots, "a.png"), solid(10, 10));
    fs.writeFileSync(path.join(shots, "junk.png"), "garbage");
    const r = takeSnapshot(ws);
    expect(r.skipped).toHaveLength(1);
    expect(r.shotCount).toBe(1);
  });

  it("records git commit and dirty state of the source repo", async () => {
    const { execFileSync } = await import("node:child_process");
    const { shots, ws, root } = makeWorkspace();
    writePng(path.join(shots, "a.png"), solid(10, 10));
    const g = (...a: string[]) => execFileSync("git", ["-C", root, ...a], { encoding: "utf8" }).trim();
    g("init", "-q");
    g("-c", "user.name=t", "-c", "user.email=t@t", "add", ".");
    g("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
    const head = g("rev-parse", "--short=7", "HEAD");
    let r = takeSnapshot(ws);
    expect(loadRound(ws, r.round).git).toEqual({ commit: head, dirty: false });
    expect(loadRound(ws, 1).shots.a!.file).toBe("shots/a.png");
    writePng(path.join(shots, "a.png"), solid(10, 10, [5, 5, 5, 255])); // tracked file modified, uncommitted
    r = takeSnapshot(ws);
    expect(loadRound(ws, r.round).git).toEqual({ commit: head, dirty: true });
    expect(latestRound(ws)!.round).toBe(2);
  });

  it("real Revpulse screenshots: byte-identical pairs are unchanged, others are classified", () => {
    const { shots, ws } = makeWorkspace();
    const rel = (d: string) => fs.readdirSync(path.join(FIXTURES, d), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".png")).sort();
    const files = rel("a");
    expect(files.length).toBeGreaterThanOrEqual(8);
    for (const f of files) fs.cpSync(path.join(FIXTURES, "a", f), path.join(shots, f));
    takeSnapshot(ws);
    for (const f of files) fs.cpSync(path.join(FIXTURES, "b", f), path.join(shots, f));
    const r = takeSnapshot(ws);
    const same = files.filter((f) => fs.readFileSync(path.join(FIXTURES, "a", f)).equals(fs.readFileSync(path.join(FIXTURES, "b", f))));
    const different = files.filter((f) => !same.includes(f));
    expect(same.length).toBeGreaterThan(0);
    expect(different.length).toBeGreaterThan(0);
    expect(r.summary.unchanged).toBe(same.length);
    expect([...r.summary.changed, ...r.summary.minor].sort()).toEqual(different.map((f) => f.replace(/\.png$/, "")).sort());
    const dims = Object.values(loadRound(ws, 1).shots).map((s) => `${s.width}x${s.height}`);
    expect(dims).toContain("1080x1080");
    expect(dims).toContain("1704x786");
  });

  it("blob missing on this machine does not break a later snapshot", () => {
    const { shots, ws } = makeWorkspace();
    writePng(path.join(shots, "a.png"), solid(30, 30));
    takeSnapshot(ws);
    const b = loadRound(ws, 1).shots.a!.blob;
    fs.rmSync(blobPath(ws, b));
    expect(hasBlob(ws, b)).toBe(false);
    writePng(path.join(shots, "a.png"), solid(30, 30, [1, 1, 1, 255]));
    expect(takeSnapshot(ws).summary.changed).toEqual(["a"]);
  });

  it("an unreadable source dir is a clear error", () => {
    const { ws, root } = makeWorkspace();
    fs.rmSync(path.join(root, "shots"), { recursive: true });
    expect(() => takeSnapshot(ws)).toThrow(SpyxotError);
  });
});
