import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { decodePng, diffRasters, maskPixelsInBox, pixelHash, thumbnail } from "../src/core/index.js";
import { FIXTURES, paint, solid } from "./support/helpers.js";

const opts = { pixelTolerance: 0.1, minorRatio: 0.001, ignore: [] };

describe("diffRasters", () => {
  it("identical", () => {
    const r = diffRasters(solid(50, 50), solid(50, 50), opts);
    expect(r).toMatchObject({ class: "identical", diffPixels: 0, bbox: null });
  });

  it("one changed pixel is minor, with an exact bbox", () => {
    const a = solid(100, 100);
    const b = paint(solid(100, 100), 40, 20, 1, 1, [255, 255, 255, 255]);
    const r = diffRasters(a, b, opts);
    expect(r.class).toBe("minor");
    expect(r.diffPixels).toBe(1);
    expect(r.ratio).toBeCloseTo(1 / 10000);
    expect(r.bbox).toEqual({ x: 0.4, y: 0.2, w: 0.01, h: 0.01 });
  });

  it("a big change is changed; bbox covers it", () => {
    const r = diffRasters(solid(100, 100), paint(solid(100, 100), 10, 50, 80, 20, [255, 255, 0, 255]), opts);
    expect(r).toMatchObject({ class: "changed", diffPixels: 1600 });
    expect(r.bbox).toEqual({ x: 0.1, y: 0.5, w: 0.8, h: 0.2 });
  });

  it("a change only inside an ignored rect is identical; ratio uses unmasked pixels", () => {
    const ignore = [{ x: 0, y: 0, w: 1, h: 0.1 }];
    const a = solid(100, 100);
    expect(diffRasters(a, paint(solid(100, 100), 0, 0, 100, 10, [255, 0, 0, 255]), { ...opts, ignore }).class).toBe("identical");
    const r = diffRasters(a, paint(solid(100, 100), 0, 50, 90, 1, [255, 0, 0, 255]), { ...opts, ignore });
    expect(r.diffPixels).toBe(90);
    expect(r.ratio).toBeCloseTo(90 / 9000);
  });

  it("different dimensions are changed with ratio 1", () => {
    expect(diffRasters(solid(10, 10), solid(10, 11), opts)).toMatchObject({ class: "changed", ratio: 1, sizeChanged: true });
  });

  it("pixelTolerance decides whether a subtle colour shift counts", () => {
    const a = solid(20, 20, [100, 100, 100, 255]);
    const b = solid(20, 20, [104, 100, 100, 255]);
    expect(diffRasters(a, b, opts).class).toBe("identical");
    expect(diffRasters(a, b, { ...opts, pixelTolerance: 0 }).class).toBe("changed");
  });

  it("maskPixelsInBox honours padding", () => {
    const r = diffRasters(solid(100, 100), paint(solid(100, 100), 50, 50, 5, 5, [255, 255, 255, 255]), opts);
    const box = { x: 0.3, y: 0.3, w: 0.18, h: 0.18 };
    expect(maskPixelsInBox(r.mask!, 100, 100, box, 0)).toBe(0);
    expect(maskPixelsInBox(r.mask!, 100, 100, box, 0.02)).toBe(0);
    expect(maskPixelsInBox(r.mask!, 100, 100, box, 0.04)).toBe(4);
  });
});

describe("pixel hash and real Revpulse images", () => {
  const load = (set: string, f: string) => decodePng(fs.readFileSync(path.join(FIXTURES, set, f)));

  it("pixel hash depends on dimensions and content", () => {
    expect(pixelHash(solid(2, 8))).not.toBe(pixelHash(solid(8, 2)));
    expect(pixelHash(solid(4, 4))).toBe(pixelHash(solid(4, 4)));
  });

  it("identical Revpulse files diff to zero; changed ones report a bbox inside the image", () => {
    const same = diffRasters(load("a", "share/card-1x1-dark.png"), load("b", "share/card-1x1-dark.png"), opts);
    expect(same.class).toBe("identical");
    const a = load("a", "share/composer-card-dark.png"), b = load("b", "share/composer-card-dark.png");
    expect([a.width, a.height]).toEqual([b.width, b.height]);
    const ch = diffRasters(a, b, opts);
    expect(ch.class).not.toBe("identical");
    expect(ch.bbox!.x + ch.bbox!.w).toBeLessThanOrEqual(1.0000001);
    expect(ch.bbox!.y + ch.bbox!.h).toBeLessThanOrEqual(1.0000001);
    // brute-force cross-check of the pixel count against the mask
    expect(ch.mask!.reduce((s, v) => s + v, 0)).toBe(ch.diffPixels);
  });

  it("a Revpulse pair whose size changed between commits is changed with ratio 1", () => {
    const a = load("a", "app/coach-portrait.png"), b = load("b", "app/coach-portrait.png");
    const r = diffRasters(a, b, opts);
    expect(r.class).toBe("changed");
    if (a.width !== b.width || a.height !== b.height) expect(r.ratio).toBe(1);
  });

  it("thumbnail is 480 wide", () => {
    const t = thumbnail(load("a", "share/card-1x1-dark.png"), 480);
    expect([t.width, t.height]).toEqual([480, 480]);
  });
});
