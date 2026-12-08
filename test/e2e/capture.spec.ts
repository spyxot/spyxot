import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";

// Capture from the review page: real CLI, real background server (`spyxot open`), real shell capture steps that copy
// real screenshots, one of which is broken the way a UI test breaks.

const REPO = path.resolve(import.meta.dirname, "../..");
const BIN = path.join(REPO, "dist/cli/main.js");
const A = path.join(REPO, "test/fixtures/revpulse/a");
let root = "";
let base = "";

const cli = (...args: string[]) => spawnSync(process.execPath, [BIN, "--root", root, ...args], { cwd: root, encoding: "utf8" });
const copy = (dir: string) => `mkdir -p "{out}/${dir}" && cp "${A}/${dir}/"*.png "{out}/${dir}/"`;
function config(shareCommand: string) {
  const cfg = JSON.parse(fs.readFileSync(path.join(REPO, "test/support/revpulse.config.json"), "utf8"));
  delete cfg.sources;
  cfg.capture = {
    retries: 0,
    steps: [
      // Slow enough to see progress in the page.
      { name: "app", command: `sleep 1.5 && ${copy("app")}`, produces: ["app/**"] },
      { name: "share", command: shareCommand, produces: ["share/**"] },
    ],
  };
  fs.writeFileSync(path.join(root, "review.config.json"), JSON.stringify(cfg, null, 2));
}

test.beforeAll(() => {
  expect(fs.existsSync(path.join(REPO, "dist/ui/index.html")), "run `npm run build` first").toBe(true);
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "spyxot-e2e-capture-")));
  config(copy("share"));
  const open = cli("open", "--json");
  expect(open.status, open.stderr).toBe(0);
  base = JSON.parse(open.stdout).url;
});

test.afterAll(() => {
  if (root) cli("stop");
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

test("capture from the page: progress, a round, then a broken step keeps its screens as not recaptured", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(base);
  await expect(page.locator('.app[data-live="1"]')).toBeVisible();
  await expect(page.getByTestId("round")).toHaveText("No rounds yet");

  // Capture set up: the button is Capture, not Snapshot. It shows progress while the steps run.
  const button = page.getByTestId("capture");
  await expect(button).toHaveText("Capture");
  await button.click();
  await expect(button).toHaveText(/Capturing [12]\/2/);
  await expect(button).toBeDisabled();
  await expect(button).toHaveText("Capture", { timeout: 30_000 });
  await expect(page.getByTestId("round")).toHaveText("Round 1");
  await expect(page.locator(".toast")).toContainText("Round 1 captured");
  await expect(page.getByTestId("capture-notice")).toHaveCount(0);
  await expect(page.getByTestId("cell-coach-default")).toBeVisible();

  // The share UI test breaks. The round still comes, app screens are fresh, share screens keep their last image.
  config(`echo 'ShareUITests.swift:11: error: Failed to tap "Trips" Button: Multiple matching elements found.'; exit 65`);
  await button.click();
  await expect(page.getByTestId("round")).toHaveText("Round 2", { timeout: 30_000 });
  await expect(page.locator(".toast.toast-bad")).toContainText("Round 2 taken · 5 screens not recaptured");
  const notice = page.getByTestId("capture-notice");
  await expect(notice).toContainText("5 not recaptured");
  await notice.click();
  await expect(page.locator(".notice-body")).toContainText("share failed");
  await expect(page.locator(".notice-body")).toContainText("spyxot status");
  await expect(page.getByRole("button", { name: "Copy fix brief" })).toBeVisible();
  await expect(page.locator(".layer.is-stale")).toHaveCount(5);
  await expect(page.locator(".layer.is-stale .stale-flag").first()).toHaveText("Not recaptured");

  // The agent's view of the same run.
  const status = cli("status");
  expect(status.stdout).toContain("step share failed, 5 screens not recaptured");
  expect(fs.readFileSync(status.stdout.match(/Fix brief: (\S+)/)![1]!, "utf8")).toContain("Multiple matching elements found");

  expect(errors).toEqual([]);
});

test("a capture the agent starts from the CLI fills the open page one screen at a time", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(base);
  await expect(page.locator('.app[data-live="1"]')).toBeVisible();
  await expect(page.getByTestId("round")).toHaveText("Round 2");

  // The share suite writes its five screenshots one by one, the way a UI test run does.
  const files = fs.readdirSync(path.join(A, "share"));
  const oneByOne = files.map((f) => `cp "${A}/share/${f}" "{out}/share/" && sleep 0.7`).join(" && ");
  config(`mkdir -p "{out}/share" && sleep 0.5 && ${oneByOne}`);
  const agent = spawn(process.execPath, [BIN, "--root", root, "snapshot", "--run"], { cwd: root, stdio: "ignore" });
  const exited = new Promise<number | null>((r) => agent.on("exit", r));

  const button = page.getByTestId("capture");
  await expect(button).toHaveText(/Capturing [12]\/2/);
  // Screens not rewritten yet wait with their old image; new ones arrive while the capture is still running.
  await expect(page.locator(".layer.is-waiting").first()).toBeVisible();
  const live = page.locator(".layer.is-live");
  await expect(live.first()).toBeVisible();
  const seen: number[] = [];
  while ((await button.textContent())?.startsWith("Capturing")) {
    seen.push(await page.locator(".layer.is-live").count());
    await page.waitForTimeout(150);
  }
  // It grew in steps, not all at once at the end.
  const distinct = [...new Set(seen.filter((n) => n > 0))];
  expect(distinct.length, `live counts seen: ${seen.join(",")}`).toBeGreaterThanOrEqual(3);
  expect(Math.max(...seen)).toBeLessThanOrEqual(3 + files.length);

  await expect(page.getByTestId("round")).toHaveText("Round 3", { timeout: 30_000 });
  await expect(page.locator(".toast").last()).toContainText("Round 3 captured");
  await expect(page.locator(".layer.is-live")).toHaveCount(0);
  await expect(page.locator(".layer.is-waiting")).toHaveCount(0);
  await expect(page.locator(".layer.is-stale")).toHaveCount(0);
  expect(await exited).toBe(0);
  expect(errors).toEqual([]);
});
