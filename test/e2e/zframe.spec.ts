import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";

// With rounds stacked in Z, any card can be picked, not only the latest round's: an earlier round opens in the
// viewer to look at (paging between it and the latest to compare), and comments stay on the latest round.

const REPO = path.resolve(import.meta.dirname, "../..");
const BIN = path.join(REPO, "dist/cli/main.js");
const FIX = path.join(REPO, "test/fixtures/revpulse");
let root = "";
let base = "";
const cli = (...args: string[]) => spawnSync(process.execPath, [BIN, "--root", root, ...args], { cwd: root, encoding: "utf8" });

test.beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "spyxot-e2e-zframe-")));
  fs.writeFileSync(path.join(root, "review.config.json"), JSON.stringify({ version: 1, sources: [{ dir: "shots" }] }));
  // Round 1 from fixture a, round 2 from fixture b: the same screens, changed.
  fs.cpSync(path.join(FIX, "a/app"), path.join(root, "shots/app"), { recursive: true });
  expect(cli("snapshot").status).toBe(0);
  fs.rmSync(path.join(root, "shots/app"), { recursive: true });
  fs.cpSync(path.join(FIX, "b/app"), path.join(root, "shots/app"), { recursive: true });
  expect(cli("snapshot").status).toBe(0);
  const open = cli("open", "--json");
  expect(open.status, open.stderr).toBe(0);
  base = JSON.parse(open.stdout).url;
});

test.afterAll(() => {
  if (root) cli("stop");
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

test("a card from an earlier round, picked in Z, opens in the viewer to look at", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`${base}#/`);
  await expect(page.locator('.app[data-live="1"]')).toBeVisible();

  // Stack the rounds in Z, then fit the board.
  await page.getByTestId("axis-z-tag").click();
  await page.getByRole("menuitemradio", { name: /^round/ }).click();
  await page.getByTestId("canvas").hover({ position: { x: 8, y: 8 } });
  await page.keyboard.press("Shift+Digit1");

  // Round 1 at the front of every stack: clicking one opens it in the viewer, marked as an earlier round.
  const old = page.getByTestId("layer-app/coach-portrait@r1");
  await expect(old).toHaveClass(/is-front/);
  await old.click();
  await expect(page).toHaveURL(/#\/card\/app\/coach-portrait\?at=0\.1$/);
  const oldScreen = page.getByTestId("viewer-screen-app/coach-portrait@r1");
  await expect(oldScreen).toBeVisible();
  await expect(oldScreen.getByTestId("viewer-round")).toContainText("Round 1");
  await expect(old).toHaveClass(/is-selected/);

  // Bring round 2 (the latest) forward and Shift-click it: the viewer pages between the two rounds.
  await page.keyboard.press("]");
  const latest = page.getByTestId("layer-app/coach-portrait");
  await expect(latest).toHaveClass(/is-front/);
  await latest.click({ modifiers: ["Shift"] });
  await expect(page.getByTestId("viewer-page")).toHaveText("2 / 2");
  await expect(page.getByTestId("viewer-screen-app/coach-portrait")).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(oldScreen).toBeVisible();
  await expect(page.getByTestId("viewer-page-name")).toContainText("round 1");

  // The earlier round takes no comments; the latest does, and the comment is not given to the earlier round.
  await page.getByTestId("tool-pin").click();
  await oldScreen.locator(".viewer-img").click({ position: { x: 40, y: 60 } });
  await expect(page.locator(".bubble")).toHaveCount(0);
  await page.keyboard.press("ArrowRight");
  await page.getByTestId("viewer-screen-app/coach-portrait").locator(".viewer-img").click({ position: { x: 40, y: 60 } });
  await expect(page.locator(".bubble")).toBeVisible();
  // One latest screen plus an earlier round: a comment for one screen, so the bubble, not the composer.
  await expect(page.getByTestId("composer")).toHaveCount(0);
  expect(errors).toEqual([]);
});
