// Scroll frames are cut from a known tall page with a fixed top bar, a fixed tab bar and a scroll indicator that
// moves, exactly the way a phone shows a scrolled screen. Joined, they must give back the page.
import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  type Raster, StitchError, decodePng, encodePng, latestRound, liveCaptureShots, openWorkspace, runCapture, stitchFrames, stitchOutput, takeSnapshot,
} from "../src/core/index.js";
import { cleanupTmp, tmpDir } from "./support/helpers.js";

afterAll(cleanupTmp);

const W = 240;
const VIEW = 520;
const TOP = 60; // status + navigation bar
const BOTTOM = 70; // tab bar
const MID = VIEW - TOP - BOTTOM;
const CONTENT = 1700;
const INDICATOR = 8;

/** Deterministic content: rows of "text" blocks and cards of varying height, no two stretches alike. */
function content(): Raster {
  const d = new Uint8Array(W * CONTENT * 4);
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  let y = 0;
  while (y < CONTENT) {
    const h = 30 + Math.floor(rnd() * 90);
    const bg = [230 + Math.floor(rnd() * 20), 230, 225];
    const ink = [Math.floor(rnd() * 120), Math.floor(rnd() * 120), Math.floor(rnd() * 160)];
    const textW = 40 + Math.floor(rnd() * (W - 80));
    for (let yy = y; yy < Math.min(CONTENT, y + h); yy++)
      for (let x = 0; x < W; x++) {
        const i = (yy * W + x) * 4;
        const text = yy - y > 8 && yy - y < 22 && x > 14 && x < textW && (x >> 3) % 3 !== 2;
        const c = text ? ink : bg;
        d[i] = c[0]!; d[i + 1] = c[1]!; d[i + 2] = c[2]!; d[i + 3] = 255;
      }
    y += h;
  }
  return { width: W, height: CONTENT, data: d };
}

function frameAt(page: Raster, scroll: number, indicator: boolean): Raster {
  const d = new Uint8Array(W * VIEW * 4);
  for (let y = 0; y < VIEW; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      let c: number[];
      if (y < TOP) c = y < 20 ? [20, 20, 20] : [245, 245, 250];
      else if (y >= VIEW - BOTTOM) c = [250, 250, 252];
      else {
        const j = ((scroll + y - TOP) * W + x) * 4;
        c = [page.data[j]!, page.data[j + 1]!, page.data[j + 2]!];
      }
      // The scroll indicator: a dark bar at the right edge whose position follows the scroll.
      const barY = TOP + Math.round(((scroll / (CONTENT - MID)) * (MID - 80)));
      if (indicator && x >= W - INDICATOR && x < W - 3 && y >= barY && y < barY + 80) c = [90, 90, 90];
      d[i] = c[0]!; d[i + 1] = c[1]!; d[i + 2] = c[2]!; d[i + 3] = 255;
    }
  return { width: W, height: VIEW, data: d };
}

/** The page as one tall screenshot: top bar, all content, tab bar. */
function expected(page: Raster): Raster {
  const top = frameAt(page, 0, false);
  const end = frameAt(page, CONTENT - MID, false);
  const d = new Uint8Array(W * (TOP + CONTENT + BOTTOM) * 4);
  d.set(top.data.subarray(0, TOP * W * 4), 0);
  d.set(page.data, TOP * W * 4);
  d.set(end.data.subarray((VIEW - BOTTOM) * W * 4), (TOP + CONTENT) * W * 4);
  return { width: W, height: TOP + CONTENT + BOTTOM, data: d };
}

/** Compare two rasters, leaving out the indicator columns (they show the bar wherever a frame had it). */
function sameAside(a: Raster, b: Raster): boolean {
  if (a.width !== b.width || a.height !== b.height) return false;
  for (let y = 0; y < a.height; y++)
    for (let x = 0; x < a.width - INDICATOR; x++) {
      const i = (y * a.width + x) * 4;
      if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2]) return false;
    }
  return true;
}

describe("stitching scroll frames", () => {
  const page = content();
  const end = CONTENT - MID;

  it("joins uneven scrolls with a fixed top bar, tab bar and moving indicator back into the page", () => {
    // Uneven steps the way a drag gesture scrolls (each under 70% of the scrolling area); the last one is short
    // because the content ends.
    const at = [0, 241, 470, 733, 980, 1251, end];
    const r = stitchFrames(at.map((s) => frameAt(page, s, true)));
    expect(r.header).toBeGreaterThanOrEqual(TOP);
    expect(r.footer).toBeGreaterThanOrEqual(BOTTOM);
    expect(r.offsets).toEqual(at.slice(1).map((s, i) => s - at[i]!));
    expect(r.viewportHeight).toBe(VIEW);
    expect(r.raster.height).toBe(TOP + CONTENT + BOTTOM);
    expect(sameAside(r.raster, expected(page))).toBe(true);
  });

  it("drops frames that add nothing (the test scrolled again after reaching the end)", () => {
    const r = stitchFrames([0, 260, 520, 780, 1040, end, end, end].map((s) => frameAt(page, s, true)));
    expect(r.dropped).toBe(2);
    expect(sameAside(r.raster, expected(page))).toBe(true);
  });

  it("a single frame, or frames that never moved, give back one screen", () => {
    expect(stitchFrames([frameAt(page, 0, false)]).raster.height).toBe(VIEW);
    const still = stitchFrames([frameAt(page, 0, false), frameAt(page, 0, false)]);
    expect(still.raster.height).toBe(VIEW);
    expect(still.dropped).toBe(1);
  });

  it("refuses frames that do not overlap, or are not the same size, instead of joining them wrongly", () => {
    // Scrolled further than one screen between frames: there is no shared content to line up.
    expect(() => stitchFrames([frameAt(page, 0, false), frameAt(page, MID + 200, false)])).toThrow(StitchError);
    // Scrolled almost a whole screen: the little overlap left is blank background, which lines up anywhere.
    expect(() => stitchFrames([frameAt(page, 557, false), frameAt(page, 905, false)])).toThrow(/overlap too little/);
    expect(() => stitchFrames([frameAt(page, 0, false), { width: W, height: VIEW - 2, data: new Uint8Array(W * (VIEW - 2) * 4) }])).toThrow(/same size/);
  });

  it("stitchOutput joins each <name>.scroll-<n>.png group in a capture folder and moves the frames aside", () => {
    const root = tmpDir("spyxot-stitch-");
    const out = path.join(root, "out");
    fs.mkdirSync(path.join(out, "app"), { recursive: true });
    for (const [i, s] of [0, 260, 520, 780, 1040, end].entries())
      fs.writeFileSync(path.join(out, "app", `settings.scroll-${i + 1}.png`), encodePng(frameAt(page, s, true), 1));
    // A broken group: frame 2 is another screen entirely.
    fs.writeFileSync(path.join(out, "app", "faults.scroll-1.png"), encodePng(frameAt(page, 0, false), 1));
    fs.writeFileSync(path.join(out, "app", "faults.scroll-2.png"), encodePng(frameAt(content2(), 0, false), 1));
    const r = stitchOutput(out, path.join(root, "frames"));
    expect(r.stitched).toEqual([{ rel: "app/settings.png", frames: 6, viewportHeight: VIEW, height: TOP + CONTENT + BOTTOM }]);
    expect(r.errors.map((e) => e.rel)).toEqual(["app/faults.png"]);
    expect(sameAside(decodePng(fs.readFileSync(path.join(out, "app/settings.png"))), expected(page))).toBe(true);
    expect(fs.readdirSync(path.join(out, "app")).sort()).toEqual(["faults.scroll-1.png", "faults.scroll-2.png", "settings.png"]);
    expect(fs.readdirSync(path.join(root, "frames/app")).length).toBe(6);
  });
});

function content2(): Raster {
  const d = new Uint8Array(W * CONTENT * 4);
  for (let i = 0; i < d.length; i += 4) { d[i] = (i / 4) % 251; d[i + 1] = 40; d[i + 2] = ((i / 4) * 7) % 253; d[i + 3] = 255; }
  return { width: W, height: CONTENT, data: d };
}

describe("stitching inside a capture run", () => {
  it("a step's scroll frames become one tall screenshot with its screen height; unjoinable frames fail the step", async () => {
    const page = content();
    const root = tmpDir("spyxot-stitch-capture-");
    const frames = path.join(root, "frames-src");
    fs.mkdirSync(path.join(frames, "good"), { recursive: true });
    fs.mkdirSync(path.join(frames, "bad"), { recursive: true });
    for (const [i, s] of [0, 260, 520, 780, 1040, CONTENT - MID].entries())
      fs.writeFileSync(path.join(frames, "good", `settings.scroll-${i + 1}.png`), encodePng(frameAt(page, s, true), 1));
    fs.writeFileSync(path.join(frames, "bad", "faults.scroll-1.png"), encodePng(frameAt(page, 0, false), 1));
    fs.writeFileSync(path.join(frames, "bad", "faults.scroll-2.png"), encodePng(frameAt(content2(), 0, false), 1));
    fs.copyFileSync(path.join(frames, "good", "settings.scroll-1.png"), path.join(frames, "bad", "faults.png.keep"));
    const steps = (bad: string) => [
      { name: "settings", produces: ["app/settings"], command: `mkdir -p "{out}/app" && cp "${frames}/good/"*.png "{out}/app/"` },
      { name: "faults", produces: ["app/faults"], command: bad },
    ];
    const write = (bad: string) =>
      fs.writeFileSync(path.join(root, "review.config.json"), JSON.stringify({ version: 1, capture: { retries: 0, steps: steps(bad) } }));

    // Round 1: faults is a single screen.
    write(`mkdir -p "{out}/app" && cp "${frames}/bad/faults.png.keep" "{out}/app/faults.png"`);
    const r1 = await runCapture(openWorkspace(root));
    expect(r1.ok).toBe(true);
    expect(r1.stitched).toEqual({ "app/settings.png": { frames: 6, viewportHeight: VIEW } });
    takeSnapshot(openWorkspace(root), { capture: r1 });
    const rec = latestRound(openWorkspace(root))!.shots["app/settings"]!;
    expect(rec).toMatchObject({ height: TOP + CONTENT + BOTTOM, viewport: { height: VIEW, frames: 6 }, step: "settings" });
    expect(Object.keys(latestRound(openWorkspace(root))!.shots).sort()).toEqual(["app/faults", "app/settings"]);

    // Round 2: the faults test now scrolls, but its frames do not continue each other.
    write(`mkdir -p "{out}/app" && cp "${frames}/bad/"*.scroll-*.png "{out}/app/"`);
    const r2 = await runCapture(openWorkspace(root));
    expect(r2.ok).toBe(false);
    expect(r2.steps[1]).toMatchObject({ name: "faults", status: "failed", reason: "stitch", kind: "code" });
    expect(r2.steps[1]!.excerpt.join("\n")).toContain("could not join the scroll frames of app/faults.png");
    expect(r2.stale).toEqual([{ key: "app/faults", step: "faults" }]);
    expect(fs.readFileSync(r2.brief!, "utf8")).toContain("scroll frames could not be joined");
    // The leftover frames are not screenshots of their own, on the board or in the round.
    expect(r2.produced).toEqual(["app/settings"]);
    expect(liveCaptureShots(openWorkspace(root), r2.outDir).map((l) => l.key)).toEqual(["app/settings"]);
  });
});

describe("stitching real-phone frames: see-through bars and a large title that collapses", () => {
  // iOS 26: the navigation bar and the floating tab bar are glass, so content shows through them and they differ in
  // every frame; the large title shrinks after the first scroll. Only the middle of the screen can be trusted.
  const page = content();
  const end = CONTENT - MID;
  function glassFrame(scroll: number): Raster {
    const f = frameAt(page, scroll, true);
    const d = f.data;
    for (let y = 0; y < VIEW; y++) {
      const underTop = y < TOP;
      const underBottom = y >= VIEW - BOTTOM;
      if (!underTop && !underBottom) continue;
      // What scrolls under the bar at this row, blended half and half with the bar colour.
      const pageRow = Math.min(CONTENT - 1, Math.max(0, scroll + y - TOP));
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const j = (pageRow * W + x) * 4;
        for (let c = 0; c < 3; c++) d[i + c] = Math.round((d[i + c]! + page.data[j + c]!) / 2);
      }
    }
    // The bar's shadow over the first content rows below it, a little different in every frame (it blurs what is
    // under it). These rows come first when lining frames up and must not throw the right offset away.
    const shadowTop = Math.round(VIEW * 0.15);
    for (let y = shadowTop; y < shadowTop + 14; y++)
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const k = 6 + ((scroll / 10 + x) % 9);
        for (let c = 0; c < 3; c++) d[i + c] = Math.max(0, d[i + c]! - k);
      }
    // Frame 1 only: the large title, drawn into the top of the content area.
    if (scroll === 0)
      for (let y = TOP; y < TOP + 30; y++) for (let x = 12; x < 140; x++) { const i = (y * W + x) * 4; d[i] = 255; d[i + 1] = 255; d[i + 2] = 255; }
    return f;
  }

  it("lines frames up on the middle of the screen and rebuilds the content exactly", () => {
    const at = [0, 160, 330, 505, 690, 860, 1040, 1200, end];
    const r = stitchFrames(at.map(glassFrame));
    expect(r.offsets).toEqual(at.slice(1).map((s, i) => s - at[i]!));
    const total = VIEW + end;
    expect(r.raster.height).toBe(total);
    // Every content row below frame 1's large title, down to the last frame's bottom bar, is the page itself.
    const from = Math.round(VIEW * 0.15) + 14;
    const to = total - BOTTOM;
    for (let y = from; y < to; y += 1)
      for (let x = 0; x < W - INDICATOR; x += 3) {
        const i = (y * W + x) * 4;
        const j = ((y - TOP) * W + x) * 4;
        if (r.raster.data[i] !== page.data[j]) throw new Error(`row ${y} differs from page row ${y - TOP}`);
      }
  });
});
