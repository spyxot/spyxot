import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  ackShot, addNote, openWorkspace, approveNote, claimNote, computeQueue, dismissNote, fixNote, reopenNote, takeSnapshot,
} from "../src/core/index.js";
import { cleanupTmp, makeWorkspace, paint, solid, writePng } from "./support/helpers.js";

afterAll(cleanupTmp);

const W: [number, number, number, number] = [255, 255, 255, 255];

describe("check queue (design 6.3)", () => {
  function setup() {
    const m = makeWorkspace();
    for (const k of ["a", "b", "c", "d", "e", "f", "h"]) writePng(path.join(m.shots, `${k}.png`), solid(100, 100, [k.charCodeAt(0), 20, 20, 255]));
    takeSnapshot(m.ws);
    return m;
  }
  const states = (ws: ReturnType<typeof setup>["ws"]) => Object.fromEntries(computeQueue(ws).fixes.map((f) => [f.note.shot, f.state]));

  it("covers awaiting_capture, shot_missing, unchanged, changed_elsewhere, ready, and explained vs unexpected", () => {
    const { ws, shots } = setup();
    const box = { type: "box" as const, x: 0, y: 0.6, w: 0.4, h: 0.3 }; // bottom-left
    addNote(ws, { shot: "a", text: "a-note", region: box });
    addNote(ws, { shot: "b", text: "b-note", region: { type: "pin", x: 0.5, y: 0.5 } });
    addNote(ws, { shot: "c", text: "c-note", region: box });
    addNote(ws, { shot: "d", text: "d-note" });
    addNote(ws, { shot: "f", text: "f-note" });
    for (const id of ["N1", "N2", "N3", "N5"]) fixNote(ws, id, { summary: "done" });
    claimNote(ws, "N4");
    fixNote(ws, "N4", { summary: "done", affects: ["e"] });

    // same round as the fix: nothing to compare yet
    let q = computeQueue(ws);
    expect(q.round).toBe(1);
    expect(Object.values(states(ws))).toEqual(Array(5).fill("awaiting_capture"));
    expect(q.done).toBe(false);

    // round 2
    writePng(path.join(shots, "a.png"), paint(solid(100, 100, ["a".charCodeAt(0), 20, 20, 255]), 60, 5, 30, 20, W)); // top-right: outside note box
    writePng(path.join(shots, "b.png"), solid(100, 100, ["b".charCodeAt(0), 20, 20, 255])); // untouched
    writePng(path.join(shots, "c.png"), paint(solid(100, 100, ["c".charCodeAt(0), 20, 20, 255]), 5, 70, 20, 10, W)); // inside box
    writePng(path.join(shots, "d.png"), paint(solid(100, 100, ["d".charCodeAt(0), 20, 20, 255]), 0, 0, 50, 50, W)); // no region
    writePng(path.join(shots, "e.png"), paint(solid(100, 100, ["e".charCodeAt(0), 20, 20, 255]), 0, 0, 50, 50, W)); // via affects
    writePng(path.join(shots, "h.png"), paint(solid(100, 100, ["h".charCodeAt(0), 20, 20, 255]), 3, 3, 1, 1, W)); // one pixel, nobody's
    writePng(path.join(shots, "g.png"), solid(100, 100)); // new
    fs.rmSync(path.join(shots, "f.png"));
    takeSnapshot(ws);

    q = computeQueue(ws);
    expect(states(ws)).toEqual({ a: "changed_elsewhere", b: "unchanged", c: "ready", d: "ready", f: "shot_missing" });
    // changed pixels are explained for a,c,d (own notes), e (affects), f (own note); b unchanged
    expect(q.unexpected.map((u) => `${u.kind}:${u.key}`)).toEqual(["added:g", "minor:h"]);
    expect(q.counts).toMatchObject({ fixes: 5, unexpected: 2 });

    // acks resolve unexpected changes for that round only
    ackShot(ws, "h");
    expect(computeQueue(ws).unexpected.map((u) => u.key)).toEqual(["g"]);
    ackShot(ws, "g");
    expect(computeQueue(ws).unexpected).toEqual([]);

    // reviewer resolves the notes -> done
    expect(computeQueue(ws).done).toBe(false);
    approveNote(ws, "N3");
    reopenNote(ws, "N1", "wrong place");
    dismissNote(ws, "N1");
    approveNote(ws, "N2");
    approveNote(ws, "N4");
    dismissNote(ws, "N5");
    q = computeQueue(ws);
    expect(q.notes).toMatchObject({ approved: 3, dismissed: 2, open: 0, fixed: 0 });
    expect(q.done).toBe(true);
  });

  it("a change is unexpected again once the explaining note is approved before the next round", () => {
    const { ws, shots } = setup();
    addNote(ws, { shot: "a", text: "n" });
    fixNote(ws, "N1", { summary: "x" });
    writePng(path.join(shots, "a.png"), paint(solid(100, 100, ["a".charCodeAt(0), 20, 20, 255]), 0, 0, 40, 40, W));
    takeSnapshot(ws); // round 2: explained by N1
    expect(computeQueue(ws).unexpected).toEqual([]);
    approveNote(ws, "N1");
    writePng(path.join(shots, "a.png"), paint(solid(100, 100, ["a".charCodeAt(0), 20, 20, 255]), 0, 0, 60, 60, W));
    takeSnapshot(ws); // round 3: nobody asked for this
    expect(computeQueue(ws).unexpected.map((u) => u.key)).toEqual(["a"]);
  });

  it("a fix made in the same round the shot changed in is not 'explained' (change predates the fix)", () => {
    const { ws, shots } = setup();
    writePng(path.join(shots, "a.png"), paint(solid(100, 100, ["a".charCodeAt(0), 20, 20, 255]), 0, 0, 40, 40, W));
    takeSnapshot(ws); // round 2 changes a with no note
    addNote(ws, { shot: "a", text: "late" });
    fixNote(ws, "N1", { summary: "x" }); // event round = 2, so it does not explain round 2
    expect(computeQueue(ws).unexpected.map((u) => u.key)).toEqual(["a"]);
  });

  it("notes follow aliases: shot_missing is not reported when the key was renamed and aliased", () => {
    const { ws, shots, root } = setup();
    addNote(ws, { shot: "a", text: "n" });
    fixNote(ws, "N1", { summary: "x" });
    fs.renameSync(path.join(shots, "a.png"), path.join(shots, "a2.png"));
    fs.writeFileSync(path.join(root, "review.config.json"), JSON.stringify({ version: 1, sources: [{ dir: "shots" }], aliases: { a: "a2" } }));
    const ws2 = openWorkspace(root);
    writePng(path.join(shots, "a2.png"), paint(solid(100, 100, ["a".charCodeAt(0), 20, 20, 255]), 0, 0, 40, 40, W));
    takeSnapshot(ws2);
    const q = computeQueue(ws2);
    expect(q.fixes[0]).toMatchObject({ state: "ready" });
    expect(q.unexpected).toEqual([]);
  });

  it("no rounds yet", () => {
    const { ws } = makeWorkspace();
    expect(computeQueue(ws)).toMatchObject({ round: null, done: false });
  });
});
