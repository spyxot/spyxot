import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { computeCoverage, computeQueue, deriveTags, loadRound, openWorkspace, takeSnapshot } from "../src/core/index.js";
import { REPO, cleanupTmp, tmpDir } from "./support/helpers.js";

afterAll(cleanupTmp);

const REVPULSE = process.env.REVPULSE_DIR?.replace(/^~/, process.env.HOME ?? "~");

// Opt-in: REVPULSE_DIR=~/Projects/revpulse npm run test:dogfood
// Reads Revpulse's screenshots only; the workspace and every written file live in a temp dir.
describe.skipIf(!REVPULSE)("dogfood: Revpulse", () => {
  it("snapshots all live screenshots into a temp workspace", () => {
    const screens = path.join(REVPULSE!, "docs/screens");
    const root = tmpDir("spyxot-dogfood-");
    const cfg = fs.readFileSync(path.join(REPO, "test/support/revpulse.config.json"), "utf8").replace("__SCREENS__", screens);
    fs.writeFileSync(path.join(root, "review.config.json"), cfg);
    const ws = openWorkspace(root);

    const t0 = Date.now();
    const r = takeSnapshot(ws, { label: "dogfood" });
    const ms = Date.now() - t0;
    expect(r.written).toBe(true);
    expect(r.skipped).toEqual([]);
    const round = loadRound(ws, 1);
    const keys = Object.keys(round.shots);
    expect(keys).toHaveLength(49);
    expect(new Set(keys).size).toBe(49); // no key collisions (a collision would have thrown)

    // gaps the brainstorm recorded: no error shots for Faults, Settings and Drive detail
    const cov = computeCoverage(ws);
    const missing = cov.missing.map((m) => m.label);
    for (const l of ["faults / error", "settings / error", "drive-detail / error"]) expect(missing).toContain(l);
    const errorShots = keys.filter((k) => deriveTags(ws.config, { key: k }).state === "error");
    expect(errorShots).toEqual([]);

    // a second snapshot of the unchanged folder is a no-op
    expect(takeSnapshot(ws).written).toBe(false);

    // nothing was written into the Revpulse repo
    expect(fs.existsSync(path.join(REVPULSE!, ".review"))).toBe(false);
    expect(fs.existsSync(path.join(REVPULSE!, "review.config.json"))).toBe(false);

    console.log(`DOGFOOD shots=${keys.length} firstSnapshotMs=${ms} missing(${missing.length})=${JSON.stringify(missing)} queue=${JSON.stringify(computeQueue(ws).counts)}`);
  });
});
