import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";

// A scrollable screen end to end: the test saves scroll frames, capture joins them, the board folds the tall card to
// its first screen, selecting it unfolds it, and a comment near the bottom of the page lands where it was put.

const REPO = path.resolve(import.meta.dirname, "../..");
const BIN = path.join(REPO, "dist/cli/main.js");
let root = "";
let base = "";
const cli = (...args: string[]) => spawnSync(process.execPath, [BIN, "--root", root, ...args], { cwd: root, encoding: "utf8" });

const W = 300, VIEW = 650, TOP = 70, BOTTOM = 80, MID = VIEW - TOP - BOTTOM, CONTENT = 1500;

test.beforeAll(async () => {
  const { encodePng } = await import(path.join(REPO, "dist/core/index.js"));
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "spyxot-e2e-tall-")));
  // A settings-like page: rows of different heights and shades with a "label" in each.
  const page = new Uint8Array(W * CONTENT * 4);
  let y = 0, n = 0;
  while (y < CONTENT) {
    const h = 44 + ((n * 37) % 70);
    for (let yy = y; yy < Math.min(CONTENT, y + h); yy++)
      for (let x = 0; x < W; x++) {
        const i = (yy * W + x) * 4;
        const label = yy - y > 12 && yy - y < 26 && x > 16 && x < 60 + ((n * 53) % 200);
        page[i] = label ? 30 : 236 - (n % 5) * 6; page[i + 1] = label ? 30 : 236; page[i + 2] = label ? 40 : 240 - (n % 3) * 8; page[i + 3] = 255;
      }
    y += h; n++;
  }
  const frame = (scroll: number) => {
    const d = new Uint8Array(W * VIEW * 4);
    for (let yy = 0; yy < VIEW; yy++)
      for (let x = 0; x < W; x++) {
        const i = (yy * W + x) * 4;
        if (yy < TOP || yy >= VIEW - BOTTOM) { d[i] = 250; d[i + 1] = yy < TOP ? 248 : 252; d[i + 2] = 252; d[i + 3] = 255; continue; }
        const j = ((scroll + yy - TOP) * W + x) * 4;
        d[i] = page[j]!; d[i + 1] = page[j + 1]!; d[i + 2] = page[j + 2]!; d[i + 3] = 255;
      }
    return encodePng({ width: W, height: VIEW, data: d }, 1);
  };
  const src = path.join(root, "frames");
  fs.mkdirSync(src);
  [0, 330, 660, 990, CONTENT - MID].forEach((s, i) => fs.writeFileSync(path.join(src, `settings.scroll-${i + 1}.png`), frame(s)));
  fs.writeFileSync(
    path.join(root, "review.config.json"),
    JSON.stringify({
      version: 1,
      capture: { steps: [{ name: "settings", command: `mkdir -p "{out}/app" && cp "${src}/"*.png "{out}/app/"` }] },
      shots: { "app/settings": { about: "Settings, the whole scrolling list", tags: { screen: "settings" } } },
    }),
  );
  const snap = cli("snapshot", "--run");
  expect(snap.status, snap.stderr + snap.stdout).toBe(0);
  const open = cli("open", "--json");
  expect(open.status, open.stderr).toBe(0);
  base = JSON.parse(open.stdout).url;
});

test.afterAll(() => {
  if (root) cli("stop");
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

test("a scrolled screen is one tall card: folded on the board, full length in the viewer, commentable to the bottom", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto(base);
  await expect(page.locator('.app[data-live="1"]')).toBeVisible();

  // On the board: folded to its first screen, with how many screens it is.
  const card = page.getByTestId("layer-app/settings");
  const full = TOP + CONTENT + BOTTOM;
  await expect(card).toHaveClass(/is-tall/);
  await expect(card.locator(".tall-flag")).toHaveText(`${(full / VIEW).toFixed(1)} screens`);
  const folded = (await card.boundingBox())!;
  expect(folded.height / folded.width).toBeCloseTo(VIEW / W, 1);

  // Click: it stays folded on the board; the viewer shows all of it, with a line where each screen ends.
  await card.click();
  await expect(page).toHaveURL(/#\/card\/app\/settings$/);
  await expect(card).toHaveClass(/is-selected/);
  const stillFolded = (await card.boundingBox())!;
  expect(stillFolded.height).toBeCloseTo(folded.height, 0);
  const img = page.locator('.viewer-img[data-key="app/settings"]');
  await expect(img).toBeVisible();
  const ib = (await img.boundingBox())!;
  expect(ib.height / ib.width).toBeCloseTo(full / W, 1);
  await expect(img.locator(".viewer-fold")).toHaveCount(Math.ceil(full / VIEW) - 1);
  await expect(page.getByTestId("shot-details")).toContainText("joined from 5 scroll frames");

  // Pin near the bottom of the page: scroll the viewer down to it; the region is a fraction of the whole page.
  await page.keyboard.press("p");
  await img.evaluate((el) => el.scrollIntoView({ block: "end" }));
  const now = (await img.boundingBox())!;
  await page.mouse.click(now.x + now.width * 0.5, now.y + now.height * 0.9);
  const bubble = page.locator(".bubble textarea");
  await expect(bubble).toBeVisible();
  await bubble.fill("Last row is cut off by the tab bar");
  await page.keyboard.press("Meta+Enter");
  await expect(page.getByTestId("comments-panel")).toContainText("Last row is cut off by the tab bar");
  const notes = JSON.parse(cli("notes", "list", "--json").stdout) as { region: { type: string; y: number } }[];
  expect(notes[0]!.region.type).toBe("pin");
  expect(notes[0]!.region.y).toBeGreaterThan(0.85);
  expect(notes[0]!.region.y).toBeLessThan(0.95);
  expect(errors).toEqual([]);
});
