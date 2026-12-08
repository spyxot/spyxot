import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { computeCoverage, parseConfig, takeSnapshot, requirements } from "../src/core/index.js";
import { FIXTURES, REPO, cleanupTmp, makeWorkspace, solid, writePng } from "./support/helpers.js";

afterAll(cleanupTmp);

describe("coverage (design 6.4)", () => {
  it("screens + require against the real Revpulse fixture set", () => {
    const cfg = JSON.parse(fs.readFileSync(path.join(REPO, "test/support/revpulse.config.json"), "utf8"));
    const { ws, shots } = makeWorkspace({ derive: cfg.derive, screens: cfg.screens, require: cfg.require });
    fs.cpSync(path.join(FIXTURES, "a"), shots, { recursive: true });
    fs.rmSync(path.join(shots, "README.md"), { force: true });
    takeSnapshot(ws);
    const c = computeCoverage(ws);
    const label = (l: string) => c.required.find((r) => r.label === l)!;
    // portrait and landscape both are coach/default at default textSize
    expect(label("coach / default").shots.sort()).toEqual(["app/coach-landscape", "app/coach-portrait"]);
    // require rule adds the AX3 variant, satisfied by coach-ax3 only
    expect(label("coach / default (textSize=ax3)").shots).toEqual(["app/coach-ax3"]);
    expect(c.missing.map((m) => m.label)).toContain("coach / connecting");
    expect(c.missing.map((m) => m.label)).toContain("drives / error");
    expect(c.missing.map((m) => m.label)).toContain("faults / default (textSize=ax3)");
    expect(c.present.map((m) => m.label).sort()).toEqual(["coach / default", "coach / default (textSize=ax3)"]);
    // undeclared screens (share/*) are extra, never an error
    expect(c.extra.sort()).toEqual(expect.arrayContaining(["share/card-1x1-dark", "share/photo-1x1"]));
    expect(c.extra).not.toContain("app/coach-portrait");
    expect(requirements(ws)).toHaveLength(c.required.length);
  });

  it("other tags must be at their defaults to satisfy a base requirement", () => {
    const { ws, shots } = makeWorkspace({
      derive: { vocab: { theme: ["light", "dark"] }, defaults: { theme: "dark" } },
      screens: { home: { states: ["default"] } },
    });
    writePng(path.join(shots, "home-light.png"), solid(10, 10));
    takeSnapshot(ws);
    expect(computeCoverage(ws).missing.map((m) => m.label)).toEqual(["home / default"]);
    writePng(path.join(shots, "home.png"), solid(12, 12));
    takeSnapshot(ws);
    expect(computeCoverage(ws).missing).toEqual([]);
  });

  it("with nothing declared there is nothing required and nothing extra", () => {
    const { ws, shots } = makeWorkspace();
    writePng(path.join(shots, "x.png"), solid(10, 10));
    takeSnapshot(ws);
    expect(computeCoverage(ws)).toMatchObject({ required: [], missing: [], extra: [] });
  });

  it("require rules only apply to tuples matching `for`", () => {
    const { ws } = makeWorkspace({
      screens: { a: { states: ["default", "empty"] } },
      require: [{ for: { state: "empty" }, tags: { theme: "light" } }],
    });
    expect(requirements(ws).map((r) => r.label)).toEqual(["a / default", "a / empty", "a / empty (theme=light)"]);
    expect(parseConfig).toBeTypeOf("function");
  });
});
