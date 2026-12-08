import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";

// The work area is dockable panels: the board, the viewer and the comments can be floated, docked again, tabbed
// together, closed and brought back, and the layout survives a reload. The viewer is only on screen while something
// is selected, and comes back where it was.

const REPO = path.resolve(import.meta.dirname, "../..");
const BIN = path.join(REPO, "dist/cli/main.js");
const A = path.join(REPO, "test/fixtures/revpulse/a");
let root = "";
let base = "";
const cli = (...args: string[]) => spawnSync(process.execPath, [BIN, "--root", root, ...args], { cwd: root, encoding: "utf8" });

test.beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "spyxot-e2e-dock-")));
  fs.cpSync(path.join(A, "app"), path.join(root, "shots/app"), { recursive: true });
  fs.writeFileSync(path.join(root, "review.config.json"), JSON.stringify({ version: 1, sources: [{ dir: "shots" }] }));
  expect(cli("snapshot").status).toBe(0);
  const open = cli("open", "--json");
  expect(open.status, open.stderr).toBe(0);
  base = JSON.parse(open.stdout).url;
});

test.afterAll(() => {
  if (root) cli("stop");
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

test("panels float, dock, tab together, close and come back; the viewer follows the selection", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`${base}#/card/app%2Fcoach-portrait`);
  await expect(page.locator('.app[data-live="1"]')).toBeVisible();
  const tab = (name: string) => page.locator(".dv-tab", { hasText: name });
  // Pick the screen the way a person would: fit the whole board in view (Shift 1), then click it.
  const pick = async () => {
    await page.getByTestId("canvas").hover({ position: { x: 8, y: 8 } });
    await page.keyboard.press("Shift+Digit1");
    await page.getByTestId("layer-app/coach-portrait").click();
  };
  const floating = page.locator(".dv-resize-container");

  // Opening a screen opens the viewer between the board and the comments.
  await expect(page.getByTestId("viewer-screen-app/coach-portrait")).toBeVisible();
  const [board, viewer, comments] = await Promise.all([tab("Board"), tab("Viewer"), tab("Comments")].map((t) => t.boundingBox()));
  expect(board!.x).toBeLessThan(viewer!.x);
  expect(viewer!.x).toBeLessThan(comments!.x);
  // Opened on page load with a screen already selected, the comments keep their width and the viewer gets its own.
  const width = (t: string) => page.locator(".dv-groupview", { has: tab(t) }).evaluate((el) => el.getBoundingClientRect().width);
  await expect.poll(() => width("Comments")).toBeGreaterThan(280);
  await expect.poll(() => width("Viewer")).toBeGreaterThan(400);
  // The board cannot be closed.
  await expect(tab("Board").locator(".dv-default-tab-action")).toHaveCount(0);

  // A click on empty board clears the selection and the viewer goes; the board takes its room, the comments keep
  // theirs. Selecting again brings the viewer back at the width it had.
  const commentsW = await width("Comments");
  const viewerW = await width("Viewer");
  const blank = async () => {
    const c = (await page.getByTestId("canvas").boundingBox())!;
    await page.mouse.click(c.x + 8, c.y + c.height - 8);
  };
  await blank();
  await expect(page).toHaveURL(/#\/?$/);
  await expect(page.getByTestId("viewer")).toBeHidden();
  await expect.poll(() => width("Board")).toBeGreaterThan(1400 - commentsW - 4);
  expect(Math.abs((await width("Comments")) - commentsW)).toBeLessThan(3);
  await pick();
  await expect(page.getByTestId("viewer-screen-app/coach-portrait")).toBeVisible();
  await expect.poll(() => width("Viewer")).toBeCloseTo(viewerW, -1);
  // Reloaded with nothing selected, the viewer stays out of sight.
  await page.goto(`${base}#/`);
  await page.reload();
  await expect(page.locator('.app[data-live="1"]')).toBeVisible();
  await expect(page.getByTestId("viewer")).toBeHidden();
  await pick();
  await expect(page.getByTestId("viewer-screen-app/coach-portrait")).toBeVisible();

  // Float the viewer over the board: the comments keep their width (the grid would otherwise share the freed room).
  await page.getByTestId("dock-float-viewer").click();
  await expect(floating).toHaveCount(1);
  await expect(floating.getByTestId("viewer")).toBeVisible();
  await expect.poll(async () => Math.abs((await width("Comments")) - commentsW)).toBeLessThan(3);
  // The bar above its tabs moves it.
  const bar = page.getByTestId("dock-titlebar");
  await expect(bar).toHaveAttribute("title", /Drag to move/);
  const b0 = (await floating.boundingBox())!;
  const h = (await bar.boundingBox())!;
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2 - 200, h.y + h.height / 2 + 40, { steps: 10 });
  await page.mouse.up();
  const b1 = (await floating.boundingBox())!;
  // (Roughly: dockview waits for a few pixels of movement before it drags, and snaps to nearby edges.)
  expect(b0.x - b1.x).toBeGreaterThan(150);
  expect(b1.y - b0.y).toBeGreaterThan(20);
  // Nothing selected: the floating viewer hides, and comes back where it was moved to.
  await blank();
  await expect(floating).toBeHidden();
  await pick();
  await expect(floating).toBeVisible();
  expect((await floating.boundingBox())!.x).toBeCloseTo(b1.x, -1);
  // It stays floating after a reload; dock it back.
  await page.reload();
  await expect(page.getByTestId("viewer-screen-app/coach-portrait")).toBeVisible();
  await expect(floating).toHaveCount(1);
  await page.getByTestId("dock-dock-viewer").click();
  await expect(floating).toHaveCount(0);
  await expect(page.getByTestId("viewer")).toBeVisible();

  // Drag the viewer's tab into the middle of the comments panel: they share one group, as tabs.
  const from = (await tab("Viewer").boundingBox())!;
  const to = (await page.getByTestId("comments-panel").boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 30, from.y + from.height / 2 + 20, { steps: 5 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 15 });
  await page.mouse.up();
  const group = page.locator(".dv-groupview", { has: tab("Viewer") });
  await expect(group.locator(".dv-tab")).toHaveCount(2);

  // Closing the viewer clears the selection; picking a screen again brings it back, still a tab beside the comments.
  await tab("Viewer").locator(".dv-default-tab-action").click();
  await expect(page.getByTestId("viewer")).toHaveCount(0);
  await expect(page).toHaveURL(/#\/?$/);
  await pick();
  await expect(page.getByTestId("viewer-screen-app/coach-portrait")).toBeVisible();
  await expect(group.locator(".dv-tab")).toHaveCount(2);
  await expect(group.locator(".dv-tab", { hasText: "Comments" })).toBeVisible();

  // Close the comments; the Panels menu brings them back, and resets the layout.
  await tab("Comments").click();
  await tab("Comments").locator(".dv-default-tab-action").click();
  await expect(page.getByTestId("comments-panel")).toHaveCount(0);
  await page.getByTestId("panels-menu").click();
  await page.getByRole("menuitem", { name: "Comments" }).click();
  await expect(page.getByTestId("comments-panel")).toBeAttached();
  await page.getByTestId("panels-menu").click();
  await page.getByRole("menuitem", { name: "Reset layout" }).click();
  await expect(tab("Board")).toBeVisible();
  await expect(tab("Comments")).toBeVisible();
  await expect(floating).toHaveCount(0);
  expect(errors).toEqual([]);
});
