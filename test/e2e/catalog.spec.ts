import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";

// The catalog on the board: selecting a screenshot shows its one-liner, parameters and measured details; a screenshot
// outside the catalog says its tags are guessed; a catalog entry with no screenshot is a missing layer with its one-liner.

const REPO = path.resolve(import.meta.dirname, "../..");
const BIN = path.join(REPO, "dist/cli/main.js");
const A = path.join(REPO, "test/fixtures/revpulse/a");
let root = "";
let base = "";
const cli = (...args: string[]) => spawnSync(process.execPath, [BIN, "--root", root, ...args], { cwd: root, encoding: "utf8" });

test.beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "spyxot-e2e-catalog-")));
  fs.cpSync(path.join(A, "app"), path.join(root, "shots/app"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "review.config.json"),
    JSON.stringify({
      version: 1,
      sources: [{ dir: "shots" }],
      derive: { vocab: { textSize: ["ax3"], orientation: ["portrait", "landscape"] }, defaults: { theme: "dark", textSize: "default" } },
      screens: { coach: { title: "Coach" } },
      shots: {
        "app/coach-portrait": { about: "Coach mid-drive with live numbers", tags: { screen: "coach", state: "live", orientation: "portrait" }, source: "App/Coach/CoachView.swift" },
        "app/coach-ax3": { about: "Coach at the largest accessibility text size", tags: { screen: "coach", state: "live", textSize: "ax3" } },
        "app/coach-error": { about: "Coach when the adapter drops mid-drive", tags: { screen: "coach", state: "error" } },
      },
    }),
  );
  expect(cli("snapshot").status).toBe(0);
  const open = cli("open", "--json");
  expect(open.status, open.stderr).toBe(0);
  base = JSON.parse(open.stdout).url;
});

test.afterAll(() => {
  if (root) cli("stop");
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

test("selecting a screenshot shows its one-liner, parameters and details", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(base);
  await expect(page.locator('.app[data-live="1"]')).toBeVisible();
  await expect(page.getByTestId("shot-details")).toHaveCount(0);

  await page.goto(`${base}#/card/${encodeURIComponent("app/coach-portrait")}`);
  const details = page.getByTestId("shot-details");
  await expect(details).toBeVisible();
  await expect(page.getByTestId("shot-about")).toHaveText("Coach mid-drive with live numbers");
  await expect(details.locator(".shot-details-title")).toHaveText("Coach / live");
  await expect(details.locator(".shot-tag")).toHaveText(["screencoach", "statelive", "orientationportrait", "textSizedefault", "themedark"]);
  await expect(details).toContainText("Size");
  await expect(details).toContainText(/\d+ × \d+ px/);
  await expect(details).toContainText("App/Coach/CoachView.swift");
  await page.screenshot({ path: path.join(root, "..", "spyxot-catalog-details.png") });

  // Not in the catalog: said plainly.
  await page.goto(`${base}#/card/${encodeURIComponent("app/coach-landscape")}`);
  await expect(page.getByTestId("shot-about")).toHaveText("Not in the catalog: these tags are guessed from the file name.");
  await expect(page.getByTestId("shot-about")).toHaveClass(/is-guessed/);

  // The entry with no screenshot is a missing layer carrying its one-liner.
  await expect(page.locator(".is-missing", { hasText: "Coach when the adapter drops mid-drive" }).first()).toBeVisible();
  expect(errors).toEqual([]);
});
