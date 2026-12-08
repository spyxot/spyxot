// The catalog in review.config.json: every screenshot the project should have, with a one-liner and its tags as
// written, so nothing is guessed from file names. Real capture runs copy real screenshots (Revpulse fixtures).
import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkCatalog, computeCoverage, computeQueue, openWorkspace, parseConfig, runCapture, shotInfo, takeSnapshot } from "../src/core/index.js";
import { buildState } from "../src/server/state.js";
import { FIXTURES, cleanupTmp, cli, tmpDir } from "./support/helpers.js";

afterAll(cleanupTmp);

const A = path.join(FIXTURES, "a");
const config = (extra: Record<string, unknown>) =>
  parseConfig(JSON.stringify({ version: 1, sources: [{ dir: "." }], derive: { vocab: { theme: ["light", "dark"], textSize: ["ax3"] }, defaults: { theme: "dark", textSize: "default" } }, ...extra }));

describe("catalog: tags as written, never guessed", () => {
  const c = config({
    shots: {
      "app/coach-connecting": { about: "Coach while the adapter is still connecting", tags: { screen: "coach", state: "connecting" }, source: "App/Coach/CoachView.swift" },
      // A name that would parse wrongly: "-ax" is not in the vocab, "-light" would read as theme=light.
      "modals/settings-price-ax-light": { about: "Price sheet at the largest text size", tags: { screen: "settings", state: "price", textSize: "ax3" } },
    },
  });

  it("a cataloged screenshot takes the entry's tags, the one-liner and the source; the file name is not read", () => {
    expect(shotInfo(c, { key: "app/coach-connecting" })).toEqual({
      tags: { screen: "coach", state: "connecting", theme: "dark", textSize: "default" },
      about: "Coach while the adapter is still connecting",
      catalogKey: "app/coach-connecting",
      source: "App/Coach/CoachView.swift",
    });
    const t = shotInfo(c, { key: "modals/settings-price-ax-light" }).tags;
    expect(t).toEqual({ screen: "settings", state: "price", textSize: "ax3", theme: "dark" });
    expect(t).not.toHaveProperty("flow");
  });

  it("a screenshot the catalog does not know falls back to the file name, and says so", () => {
    const i = shotInfo(c, { key: "app/drives-empty-light" });
    expect(i).toMatchObject({ about: null, catalogKey: null, tags: { flow: "app", screen: "drives-empty", state: "default", theme: "light" } });
  });

  it("an entry covers the same file under a device folder; the step's tags add the device", () => {
    const d = parseConfig(
      JSON.stringify({
        version: 1,
        capture: { steps: [{ name: "app-se", command: "true", tags: { device: "iphone-se" } }] },
        shots: { "app/coach-connecting": { about: "Coach connecting", tags: { screen: "coach", state: "connecting" } } },
      }),
    );
    expect(shotInfo(d, { key: "iphone-se/app/coach-connecting", step: "app-se" })).toMatchObject({
      catalogKey: "app/coach-connecting",
      tags: { screen: "coach", state: "connecting", device: "iphone-se" },
    });
    // An exact entry wins over a shorter one.
    const e = parseConfig(JSON.stringify({ version: 1, sources: [{ dir: "." }], shots: { "a/b": { about: "short", tags: { screen: "b" } }, "x/a/b": { about: "exact", tags: { screen: "b" } } } }));
    expect(shotInfo(e, { key: "x/a/b" }).about).toBe("exact");
    expect(shotInfo(e, { key: "y/a/b" }).about).toBe("short");
  });

  it("checkCatalog reports missing entries, screenshots not in the catalog, and values outside the vocab", () => {
    const bad = config({
      shots: {
        "app/coach": { about: "Coach", tags: { screen: "coach" } },
        "modals/price-ax": { about: "Price, big text", tags: { screen: "price", textSize: "ax" } },
      },
    });
    expect(checkCatalog(bad, ["app/coach", "app/extra"])).toEqual({
      used: true,
      entries: 2,
      missing: ["modals/price-ax"],
      uncataloged: ["app/extra"],
      badValues: [{ key: "modals/price-ax", tag: "textSize", value: "ax", expected: ["ax3"] }],
    });
    // No catalog: nothing to compare, and every screenshot is guessed (reported as "no catalog", not per file).
    expect(checkCatalog(config({}), ["app/coach"])).toMatchObject({ used: false, uncataloged: [], missing: [] });
  });

  it("rejects entries without a screen or with a multi-line one-liner", () => {
    expect(() => config({ shots: { "a/b": { about: "x", tags: { state: "y" } } } })).toThrow(/screen/);
    expect(() => config({ shots: { "a/b": { about: "line one\nline two", tags: { screen: "b" } } } })).toThrow(/one line/);
    expect(() => config({ shots: { "a/b": { about: "x", tags: { screen: "b" }, extra: 1 } } })).toThrow();
  });
});

describe("catalog with a real capture: two device steps, the board and the CLI", () => {
  it("records the step, adds device tags, reports missing and uncataloged, and the state carries the one-liner", async () => {
    const root = tmpDir("spyxot-catalog-");
    const copy = (device: string) => `mkdir -p "{out}/${device}/app" && cp "${A}/app/coach-portrait.png" "${A}/app/coach-ax3.png" "{out}/${device}/app/"`;
    const cfg = {
      version: 1,
      capture: {
        steps: [
          { name: "app-17", command: copy("iphone-17"), produces: ["iphone-17/**"], tags: { device: "iphone-17" } },
          { name: "app-se", command: copy("iphone-se"), produces: ["iphone-se/**"], tags: { device: "iphone-se" } },
        ],
      },
      derive: { vocab: { textSize: ["ax3"] }, defaults: { textSize: "default" } },
      screens: { coach: { title: "Coach" } },
      shots: {
        "app/coach-portrait": { about: "Coach with live data, portrait", tags: { screen: "coach", state: "live" } },
        "app/coach-landscape": { about: "Coach with live data, landscape", tags: { screen: "coach", state: "live", orientation: "landscape" } },
      },
    };
    fs.writeFileSync(path.join(root, "review.config.json"), JSON.stringify(cfg, null, 2));
    const ws = openWorkspace(root);
    const report = await runCapture(ws);
    expect(report.ok).toBe(true);
    expect(report.files).toMatchObject({ "iphone-17/app/coach-portrait.png": "app-17", "iphone-se/app/coach-ax3.png": "app-se" });
    takeSnapshot(ws, { capture: report });

    const state = buildState(openWorkspace(root));
    const se = state.latest!.shots.find((s) => s.key === "iphone-se/app/coach-portrait")!;
    expect(se).toMatchObject({ about: "Coach with live data, portrait", cataloged: true, step: "app-se", tags: { screen: "coach", state: "live", device: "iphone-se" } });
    expect(state.latest!.shots.find((s) => s.key === "iphone-17/app/coach-ax3")).toMatchObject({ about: null, cataloged: false, step: "app-17" });

    const cov = computeCoverage(openWorkspace(root));
    expect(cov.missing.map((m) => [m.label, m.about])).toEqual([["app/coach-landscape", "Coach with live data, landscape"]]);
    expect(cov.catalog.uncataloged).toEqual(["iphone-17/app/coach-ax3", "iphone-se/app/coach-ax3"]);
    expect(computeQueue(openWorkspace(root)).counts.missing).toBe(1);

    const tags = cli(["tags"], root).stdout;
    expect(tags).toContain("iphone-se/app/coach-portrait  screen=coach state=live device=iphone-se textSize=default");
    // Not cataloged: the name is read without the device folder the step already named (no flow=iphone-se).
    expect(tags).toContain("iphone-se/app/coach-ax3  screen=coach state=default device=iphone-se flow=app textSize=ax3");
    expect(tags).toContain("    Coach with live data, portrait");
    expect(tags).toContain("(not in the catalog: tags guessed from the file name)");
    expect(tags).toContain("1 entry has no screenshot: app/coach-landscape");
    const status = cli(["status"], root).stdout;
    expect(status).toContain("app/coach-landscape  · Coach with live data, landscape");
    expect(status).toContain("2 screenshots are not in the catalog");
    const json = JSON.parse(cli(["tags", "--json"], root).stdout);
    expect(json.catalog.missing).toEqual(["app/coach-landscape"]);
  });
});
