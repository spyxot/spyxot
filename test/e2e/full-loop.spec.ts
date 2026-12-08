import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { PNG } from "pngjs";

// Section 13 "UI": one real loop. Real CLI binary, real server, real files in a temp workspace, no mocks.

const REPO = path.resolve(import.meta.dirname, "../..");
const BIN = path.join(REPO, "dist/cli/main.js");
const FIXTURES = path.join(REPO, "test/fixtures/revpulse");

let root = "";
let shots = "";
let server: ChildProcess | null = null;
let base = "";

const cli = (...args: string[]) => {
  const r = spawnSync(process.execPath, [BIN, "--root", root, ...args], { cwd: root, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`spyxot ${args.join(" ")} failed: ${r.stderr || r.stdout}`);
  return r.stdout;
};
const feedback = () => {
  const f = path.join(root, ".review/feedback.json");
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : { notes: [] };
};

/** Paint a solid rectangle (fractions of the image) into a real PNG on disk, like a recapture would. */
function paint(file: string, x: number, y: number, w: number, h: number, rgb: [number, number, number]): void {
  const png = PNG.sync.read(fs.readFileSync(file));
  const X = Math.round(x * png.width), Y = Math.round(y * png.height);
  const W = Math.round(w * png.width), H = Math.round(h * png.height);
  for (let yy = Y; yy < Y + H; yy++)
    for (let xx = X; xx < X + W; xx++) png.data.set([...rgb, 255], (yy * png.width + xx) * 4);
  fs.writeFileSync(file, PNG.sync.write(png));
}

test.beforeAll(async () => {
  expect(fs.existsSync(path.join(REPO, "dist/ui/index.html")), "run `npm run build` first").toBe(true);
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "spyxot-e2e-")));
  shots = path.join(root, "shots");
  fs.cpSync(path.join(FIXTURES, "a"), shots, { recursive: true });
  const cfg = fs.readFileSync(path.join(REPO, "test/support/revpulse.config.json"), "utf8").replace("__SCREENS__", shots);
  fs.writeFileSync(path.join(root, "review.config.json"), cfg);
  cli("snapshot", "--label", "first capture");

  server = spawn(process.execPath, [BIN, "--root", root, "serve", "--port", "0", "--no-open"], { cwd: root });
  base = await new Promise<string>((resolve, reject) => {
    let out = "";
    const t = setTimeout(() => reject(new Error(`server did not start: ${out}`)), 20_000);
    server!.stdout!.on("data", (d) => {
      out += d;
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (m) {
        clearTimeout(t);
        resolve(m[0]);
      }
    });
    server!.stderr!.on("data", (d) => (out += d));
    server!.on("exit", (code) => reject(new Error(`server exited ${code}: ${out}`)));
  });
});

test.afterAll(async () => {
  server?.kill();
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

/** Wait until an element stops moving (the camera animates when it focuses a card). */
async function settledBox(loc: import("@playwright/test").Locator) {
  let prev = "";
  for (let i = 0; i < 40; i++) {
    const b = await loc.boundingBox();
    const cur = JSON.stringify(b);
    if (b && cur === prev) return b;
    prev = cur;
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error("element never settled");
}

/**
 * A point inside a layer's projected rect where hit-testing (elementFromPoint) lands on that layer itself,
 * not on a card in front of it. null when no part of the layer can be pointed at.
 */
async function pointOnLayer(page: import("@playwright/test").Page, testid: string) {
  return page.evaluate((tid) => {
    const el = document.querySelector(`[data-testid="${CSS.escape(tid)}"]`);
    const cv = document.querySelector('[data-testid="canvas"]')!.getBoundingClientRect();
    if (!el) return null;
    const r = el.getBoundingClientRect();
    for (let fy = 0.04; fy < 1; fy += 0.04)
      for (let fx = 0.04; fx < 1; fx += 0.04) {
        const x = r.left + r.width * fx, y = r.top + r.height * fy;
        if (x < cv.left + 4 || x > cv.right - 4 || y < cv.top + 34 || y > cv.bottom - 70) continue;
        if (document.elementFromPoint(x, y)?.closest("[data-card]") === el) return { x, y };
      }
    return null;
  }, testid);
}

test("board and viewer: hover, click opens the viewer, multi-select, comments drawn in the viewer, comments panel, three axes", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  // 1. The board, the comments panel; no viewer until a screen is picked. Coach/default is a stack of three dark shots.
  await page.goto(`${base}/#/`);
  await expect(page.locator('.app[data-live="1"]')).toBeVisible();
  const panel = page.getByTestId("comments-panel");
  await expect(panel).toContainText("No comments yet");
  await expect(page.getByTestId("viewer")).toHaveCount(0);
  // Stripped features stay gone.
  await expect(page.getByTestId("review-count")).toHaveCount(0);
  await expect(page.getByTestId("filter-menu")).toHaveCount(0);
  await expect(page.getByTestId("views-menu")).toHaveCount(0);
  await expect(page.getByTestId("round")).toHaveText("Round 1");

  const world = page.getByTestId("world");
  const camera = () => world.evaluate((el) => (el as HTMLElement).style.transform);
  const coach = page.getByTestId("cell-coach-default");
  await expect(coach).toHaveAttribute("data-front", "app/coach-ax3");
  // Hover only labels the card (corner brackets are CSS); the stack never fans out.
  await coach.locator(".layer.is-front").hover();
  await page.waitForTimeout(400);
  await expect(coach).not.toHaveClass(/is-fanned/);
  await expect(coach.locator(".layer.is-front .layer-tab")).toBeVisible();
  await expect(coach.locator(".layer.is-front .layer-tab")).toContainText("app/coach-ax3");

  // A back layer's visible edge is its own target: clicking it selects that card and opens it in the viewer.
  // The board does not move and the stack is not reordered.
  const portrait = page.getByTestId("layer-app/coach-portrait");
  const edge = await pointOnLayer(page, "layer-app/coach-portrait");
  expect(edge, "the back layer's edge can be pointed at").not.toBeNull();
  const cam0 = await camera();
  await page.mouse.click(edge!.x, edge!.y);
  await expect(page).toHaveURL(/#\/card\/app\/coach-portrait$/);
  await expect(portrait).toHaveClass(/is-selected/);
  await expect(page.getByTestId("viewer-screen-app/coach-portrait")).toBeVisible();
  await page.waitForTimeout(400);
  expect(await camera()).toBe(cam0);
  await expect(coach).toHaveAttribute("data-front", "app/coach-ax3");
  // Double-click is the one way to move the board onto a card: it comes to the front and the board zooms to it.
  const edge2 = (await pointOnLayer(page, "layer-app/coach-portrait"))!;
  await page.mouse.dblclick(edge2.x, edge2.y);
  await expect(coach).toHaveAttribute("data-front", "app/coach-portrait");
  await expect.poll(async () => Number((await page.getByTestId("zoom").innerText()).replace("%", ""))).toBeGreaterThan(100);

  // 2. Comments are drawn in the viewer. B, drag a box: a comment box opens beside it, focused; Cmd+Enter posts it.
  const vimg = (key: string) => page.locator(`.viewer-img[data-key="${key}"]`);
  await page.keyboard.press("b");
  const box = await settledBox(vimg("app/coach-portrait"));
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.4, { steps: 6 });
  // While dragging, the comment box waits.
  await expect(page.getByTestId("comment-bubble")).toHaveCount(0);
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.5, { steps: 6 });
  await page.mouse.up();
  const bubble = page.getByTestId("comment-bubble");
  await expect(bubble).toBeVisible();
  await expect(bubble.getByLabel("Comment")).toBeFocused();
  await expect(vimg("app/coach-portrait").locator(".mark.is-draft")).toHaveCount(1);
  await expect(page.getByTestId("bubble-affects")).toHaveCount(0);
  // The box never covers the mark: beside it, or below/above it when the viewer is too narrow for either side.
  const bb = (await bubble.boundingBox())!;
  const mark = { l: box.x + box.width * 0.2, r: box.x + box.width * 0.8, t: box.y + box.height * 0.3, b: box.y + box.height * 0.5 };
  expect(bb.x >= mark.r || bb.x + bb.width <= mark.l || bb.y >= mark.b || bb.y + bb.height <= mark.t).toBe(true);
  await page.keyboard.type("Ring renders as a donut");
  await page.keyboard.press("Meta+Enter");
  await expect(bubble).toHaveCount(0);
  await expect(page).toHaveURL(/#\/note\/N1$/);
  await expect(page.getByTestId("comment-N1")).toContainText("Ring renders as a donut");
  await expect(page.getByTestId("comment-N1")).toHaveClass(/is-active/);
  await expect(vimg("app/coach-portrait").locator(".mark")).toHaveCount(1);
  const n1 = feedback().notes.find((n: { id: string }) => n.id === "N1");
  expect(n1).toMatchObject({ shot: "app/coach-portrait", text: "Ring renders as a donut", status: "open", region: { type: "box" }, affects: [] });
  expect(n1.region.x).toBeCloseTo(0.2, 1);
  expect(n1.region.y).toBeCloseTo(0.3, 1);
  expect(n1.region.w).toBeCloseTo(0.6, 1);
  expect(n1.region.h).toBeCloseTo(0.2, 1);
  // The board never gets drawing tools: B on the board's card does not draw there.
  await expect(portrait.locator(".mark.is-draft")).toHaveCount(0);

  // 3. A pin with P; Esc cancels the comment box and leaves nothing behind.
  await page.keyboard.press("p");
  const pb = await settledBox(vimg("app/coach-portrait"));
  await page.mouse.click(pb.x + pb.width * 0.7, pb.y + pb.height * 0.8);
  await expect(bubble).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(bubble).toHaveCount(0);
  expect(feedback().notes).toHaveLength(1);
  // Pin again and post with the button.
  await page.mouse.click(pb.x + pb.width * 0.7, pb.y + pb.height * 0.8);
  await bubble.getByLabel("Comment").fill("Tab bar icon is cut off");
  await bubble.getByRole("button", { name: "Post" }).click();
  await expect(page.getByTestId("comment-N2")).toBeVisible();
  const n2 = feedback().notes.find((n: { id: string }) => n.id === "N2");
  expect(n2.region).toMatchObject({ type: "pin" });
  expect(n2.region.x).toBeCloseTo(0.7, 1);
  expect(n2.region.y).toBeCloseTo(0.8, 1);
  await page.keyboard.press("v");

  // 4. Several screens: Shift-click adds one, the viewer pages through them (the added one on show), and the composer at
  // the bottom of the viewer writes one comment for all of them, with or without a mark.
  // (The double-click above zoomed onto Coach: fit the whole board so other screens are in sight.)
  await page.keyboard.press("Shift+Digit1");
  await page.waitForTimeout(600);
  const cam1 = await camera();
  // Another screen in view on the board, in a different stack.
  const other = await page.locator('.layer-shot.is-front[data-latest="1"]').evaluateAll((els) => {
    const cv = document.querySelector('[data-testid="canvas"]')!.getBoundingClientRect();
    for (const e of els) {
      const key = (e as HTMLElement).dataset.key!;
      const r = e.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (!key.startsWith("app/coach") && x > cv.left + 40 && x < cv.right - 20 && y > cv.top + 40 && y < cv.bottom - 80 && document.elementFromPoint(x, y)?.closest("[data-card]") === e)
        return { key, x, y };
    }
    return null;
  });
  expect(other, "another screen is in view").not.toBeNull();
  await page.keyboard.down("Shift");
  await page.mouse.click(other!.x, other!.y);
  await page.keyboard.up("Shift");
  await expect(page.getByTestId(`layer-${other!.key}`)).toHaveClass(/is-selected/);
  await expect(page.getByTestId("viewer-page")).toHaveText("2 / 2");
  await expect(page.getByTestId(`viewer-screen-${other!.key}`)).toBeVisible();
  // One screen at a time: the first is a page back.
  await expect(page.getByTestId("viewer-screen-app/coach-portrait")).toHaveCount(0);
  await expect(page.getByTestId("viewer-next")).toBeDisabled();
  expect(await camera()).toBe(cam1);
  // The composer names both screens (the one on show marked); a chip shows its screen.
  const composer = page.getByTestId("composer");
  const text = page.getByTestId("composer-text");
  await expect(composer).toBeVisible();
  await expect(text).toHaveAttribute("placeholder", "Comment on 2 screens…");
  await expect(composer.locator(".composer-chip")).toHaveCount(2);
  await expect(page.getByTestId(`composer-chip-${other!.key}`)).toHaveClass(/is-on/);
  await page.getByTestId("composer-chip-app/coach-portrait").getByRole("button", { name: "Coach", exact: true }).click();
  await expect(page.getByTestId("viewer-page")).toHaveText("1 / 2");
  await expect(page.getByTestId("composer-chip-app/coach-portrait")).toHaveClass(/is-on/);
  await page.getByTestId(`composer-chip-${other!.key}`).locator(".composer-chip-name").click();
  await expect(page.getByTestId("viewer-page")).toHaveText("2 / 2");
  // No drawing needed: type and post. It goes on the screen on show and applies to the other, with no mark.
  await text.click();
  await page.keyboard.type("Same blue as the brand palette, please");
  await expect(page.getByTestId("comment-bubble")).toHaveCount(0);
  await page.keyboard.press("Meta+Enter");
  await expect(page.getByTestId("comment-N3")).toContainText("2 screens");
  const n3 = feedback().notes.find((n: { id: string }) => n.id === "N3");
  expect(n3.shot).toBe(other!.key);
  expect(n3.affects).toEqual(["app/coach-portrait"]);
  expect(n3.region).toBeNull();
  await expect(text).toHaveValue("");
  // Posted, the comment is selected: its own screen first, the one it was given to next (the › button). There it shows
  // as a comment that applies there too. The arrow keys page back and forth.
  await page.keyboard.press("v");
  await expect(page.getByTestId("viewer-page")).toHaveText("1 / 2");
  await expect(page.getByTestId(`viewer-screen-${other!.key}`)).toBeVisible();
  await expect(page.getByTestId("viewer-prev")).toBeDisabled();
  await page.getByTestId("viewer-next").click();
  await expect(page.getByTestId("viewer-page")).toHaveText("2 / 2");
  await expect(page.getByTestId("viewer-screen-app/coach-portrait").locator(".viewer-shared")).toContainText("Same blue");
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByTestId(`viewer-screen-${other!.key}`)).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("viewer-screen-app/coach-portrait")).toBeVisible();
  // A pin points at a spot: the composer (not a bubble) takes it, names it, and the words go with it.
  await page.keyboard.press("p");
  const cb = await settledBox(vimg("app/coach-portrait"));
  await page.mouse.click(cb.x + cb.width * 0.3, cb.y + cb.height * 0.2);
  await expect(page.getByTestId("comment-bubble")).toHaveCount(0);
  await expect(page.getByTestId("composer-mark")).toContainText("Pin on");
  await expect(text).toBeFocused();
  // Its × takes the mark off again; a second pin puts it back.
  await page.getByTestId("composer-mark").getByRole("button", { name: "Remove the mark" }).click();
  await expect(page.getByTestId("composer-mark")).toHaveCount(0);
  await page.mouse.click(cb.x + cb.width * 0.3, cb.y + cb.height * 0.2);
  await expect(page.getByTestId("composer-mark")).toBeVisible();
  await page.keyboard.type("Avatar crop is off on both");
  await page.keyboard.press("Meta+Enter");
  await expect(page.getByTestId("comment-N4")).toContainText("2 screens");
  const n4 = feedback().notes.find((n: { id: string }) => n.id === "N4");
  expect(n4.shot).toBe("app/coach-portrait");
  expect(n4.affects).toEqual([other!.key]);
  expect(n4.region).toMatchObject({ type: "pin" });
  expect(n4.region.x).toBeCloseTo(0.3, 1);
  await page.keyboard.press("v");
  // A chip's × leaves its screen out of the selection.
  await page.getByTestId(`composer-chip-${other!.key}`).getByRole("button", { name: /^Leave out/ }).click();
  await expect(page).toHaveURL(/#\/card\/app\/coach-portrait$/);
  await expect(page.getByTestId("composer")).toHaveCount(0);
  // Cmd-click takes a screen out again; Shift-drag selects every screen in a box.
  await page.evaluate((k) => (window.location.hash = `#/card/app/coach-portrait?and=${encodeURIComponent(k)}`), other!.key);
  await expect(page.getByTestId("viewer-page")).toHaveText(/\/ 2$/);
  await page.keyboard.down("Meta");
  await page.mouse.click(other!.x, other!.y);
  await page.keyboard.up("Meta");
  await expect(page).toHaveURL(/#\/card\/app\/coach-portrait$/);
  await expect(page.getByTestId("viewer-pager")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/#\/?$/);
  const cv = (await page.getByTestId("canvas").boundingBox())!;
  const cardRects = await page.locator('.layer-shot.is-front[data-latest="1"]').evaluateAll((els) =>
    els.map((e) => ({ key: (e as HTMLElement).dataset.key!, r: e.getBoundingClientRect().toJSON() as DOMRect })),
  );
  const visible = cardRects.filter((c) => c.r.top > cv.y + 40 && c.r.bottom < cv.y + cv.height - 80 && c.r.left > cv.x + 40 && c.r.right < cv.x + cv.width);
  expect(visible.length).toBeGreaterThanOrEqual(2);
  const [a1, a2] = [visible[0]!, visible[1]!];
  await page.keyboard.down("Shift");
  await page.mouse.move(Math.min(a1.r.left, a2.r.left) - 8, Math.min(a1.r.top, a2.r.top) - 8);
  await page.mouse.down();
  await page.mouse.move(Math.max(a1.r.right, a2.r.right) + 8, Math.max(a1.r.bottom, a2.r.bottom) + 8, { steps: 8 });
  await expect(page.getByTestId("box-select")).toBeVisible();
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(page.getByTestId("box-select")).toHaveCount(0);
  for (const c of [a1, a2]) await expect(page.getByTestId(`layer-${c.key}`)).toHaveClass(/is-selected/);
  await page.keyboard.press("Escape");

  // 5. The panel lists every comment, newest first, including ones written elsewhere (an agent via the CLI, over SSE).
  cli("notes", "add", "--shot", "share/video-1", "--text", "Play button has no accessible label", "--pin", "0.5,0.5", "--by", "agent:e2e");
  await expect(panel.locator(".comment")).toHaveCount(5);
  await expect(panel.locator(".comment").first()).toContainText("Play button has no accessible label");
  // One person uses this: no names on comments, whoever wrote them.
  await expect(panel.locator(".comment").first()).not.toContainText("e2e");
  // Clicking a comment selects its screen and shows it in the viewer; the board stays where it is.
  const cam2 = await camera();
  await page.getByTestId("comment-N5").getByRole("button").click();
  await expect(page).toHaveURL(/#\/note\/N5$/);
  await expect(page.getByTestId("layer-share/video-1")).toHaveClass(/is-selected/);
  await expect(page.getByTestId("viewer-screen-share/video-1")).toBeVisible();
  await page.waitForTimeout(300);
  expect(await camera()).toBe(cam2);

  // 6. Snapshot freezes the source folder as a new round; comments carry over.
  paint(path.join(shots, "app/coach-portrait.png"), 0.35, 0.35, 0.3, 0.1, [250, 40, 120]);
  await page.getByRole("button", { name: "Snapshot" }).click();
  await expect(page.getByTestId("round")).toHaveText("Round 2");
  await expect(panel.locator(".comment")).toHaveCount(5);

  // 7. The three axes: map Z to "aspect". The share card stack holds a 1x1 and a 9x16 shot; picking a Z value
  //    brings that layer to the front of the stack, and [ steps back. Swap exchanges X and Y.
  await page.keyboard.press("v");
  await page.getByTestId("axis-z-tag").click();
  await page.getByRole("menuitemradio", { name: /^aspect/ }).click();
  const share = page.getByTestId("cell-card-default");
  await expect(share).toHaveAttribute("data-front", "share/card-1x1-dark");
  await page.getByTestId("axis-z").getByRole("radio", { name: "9x16" }).click();
  await expect(share).toHaveAttribute("data-front", "share/card-9x16-dark");
  await page.locator("body").press("[");
  await expect(share).toHaveAttribute("data-front", "share/card-1x1-dark");
  await page.getByRole("button", { name: "Swap X and Y" }).click();
  await expect(page.getByTestId("axis-x-tag")).toContainText("screen");
  await expect(page.getByTestId("axis-y-tag")).toContainText("state");
  await expect(page.getByTestId("cell-default-card")).toBeVisible();

  expect(errors).toEqual([]);
});

test("canvas: Alt and Cmd drag orbit the board in 3D, reset levels it, the viewer draws while the board stays tilted", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${base}/#/`);
  await expect(page.locator('.app[data-live="1"]')).toBeVisible();
  const canvas = page.getByTestId("canvas");
  const world = page.getByTestId("world");
  const angle = async (a: "yaw" | "pitch") => Number(await canvas.getAttribute(`data-${a}`));
  const transform = () => world.evaluate((el) => (el as HTMLElement).style.transform);
  await expect(canvas).toHaveAttribute("data-yaw", "0.0");
  expect(await transform()).not.toContain("rotate");

  // Measured before each drag: the board narrows when the viewer opens.
  const orbit = async (mod: "Alt" | "Meta", dx: number, dy: number) => {
    const cb = (await canvas.boundingBox())!;
    const sx = cb.x + cb.width * 0.6, sy = cb.y + cb.height * 0.6;
    await page.keyboard.down(mod);
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.mouse.move(sx + dx / 2, sy + dy / 2, { steps: 5 });
    await page.mouse.move(sx + dx, sy + dy, { steps: 5 });
    await page.mouse.up();
    await page.keyboard.up(mod);
  };

  // Alt+drag: right turns (yaw), up tilts (pitch). The board is now a real 3D scene.
  await orbit("Alt", 120, -80);
  expect(await angle("yaw")).toBeGreaterThan(20);
  expect(await angle("pitch")).toBeGreaterThan(15);
  expect(await transform()).toMatch(/rotateX\([^)]+\) rotateY\(/);
  await expect(canvas).toHaveClass(/is-orbit/);
  expect(await world.evaluate((el) => getComputedStyle(el).transformStyle)).toBe("preserve-3d");
  expect(await page.getByTestId("cell-coach-default").evaluate((el) => getComputedStyle(el).transformStyle)).toBe("preserve-3d");
  await expect(page.getByTestId("gizmo")).toBeVisible();
  // Nothing was selected by the drag.
  await expect(page).toHaveURL(/#\/?$/);

  // Rotated, every layer of a stack is its own target: each one can be hit through preserve-3d, hovering
  // labels just that layer, clicking selects it and leaves the global Z and the camera alone.
  const coach = page.getByTestId("cell-coach-default");
  const layersOfCoach = ["layer-app/coach-ax3", "layer-app/coach-landscape", "layer-app/coach-portrait"];
  for (const id of layersOfCoach) expect(await pointOnLayer(page, id), `${id} is targetable`).not.toBeNull();
  const back = (await pointOnLayer(page, "layer-app/coach-portrait"))!;
  await page.mouse.move(back.x, back.y);
  await expect(page.getByTestId("layer-app/coach-portrait").locator(".layer-tab")).toBeVisible();
  await expect(page.getByTestId("layer-app/coach-ax3").locator(".layer-tab")).toBeHidden();
  await expect(coach.locator(".is-fanned")).toHaveCount(0);
  const yaw0 = await angle("yaw");
  const darkChecked = page.getByTestId("axis-z").getByRole("radio", { name: "dark" });
  await expect(darkChecked).toHaveAttribute("aria-checked", "true");
  await page.mouse.click(back.x, back.y);
  await expect(page).toHaveURL(/#\/card\/app\/coach-portrait$/);
  await expect(page.getByTestId("layer-app/coach-portrait")).toHaveClass(/is-selected/);
  await expect(coach).toHaveAttribute("data-front", "app/coach-ax3");
  await expect(darkChecked).toHaveAttribute("aria-checked", "true");
  expect(await angle("yaw")).toBe(yaw0);
  await page.keyboard.press("Escape");

  // Cmd+drag rotates too; the angles are clamped so the board never flips.
  const yaw1 = await angle("yaw");
  await orbit("Meta", 600, 0);
  expect(await angle("yaw")).toBeGreaterThan(yaw1);
  expect(await angle("yaw")).toBeLessThanOrEqual(80);
  for (const id of layersOfCoach) expect(await pointOnLayer(page, id), `${id} is targetable at yaw ${await angle("yaw")}`).not.toBeNull();

  // Reset view (toolbar): back to flat, gizmo gone.
  await page.getByTestId("reset-view").click();
  await expect(canvas).toHaveAttribute("data-yaw", "0.0");
  await expect(canvas).toHaveAttribute("data-pitch", "0.0");
  await expect.poll(transform).not.toContain("rotate");
  await expect(page.getByTestId("gizmo")).toHaveCount(0);

  // Rotate again: the 0 key resets too.
  await orbit("Alt", -100, 60);
  expect(await angle("yaw")).toBeLessThan(-10);
  await page.keyboard.press("0");
  await expect(canvas).toHaveAttribute("data-yaw", "0.0");

  // Tilted, the board stays tilted while a comment is drawn in the viewer, and the comment maps to the screenshot.
  await orbit("Alt", 90, -40);
  const yawT = await angle("yaw");
  await page.evaluate(() => (window.location.hash = "#/card/share/video-1"));
  const img = page.locator('.viewer-img[data-key="share/video-1"]');
  await expect(img).toBeVisible();
  await page.keyboard.press("b");
  const box = await settledBox(img);
  await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.6);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.7, { steps: 6 });
  await page.mouse.up();
  const bubble = page.getByTestId("comment-bubble");
  await expect(bubble.getByLabel("Comment")).toBeFocused();
  await page.keyboard.type("Caption overlaps the scrubber");
  await page.keyboard.press("Meta+Enter");
  const drawn = () => feedback().notes.find((n: { text: string }) => n.text === "Caption overlaps the scrubber");
  await expect.poll(() => drawn()?.region ?? null).not.toBeNull();
  const note = drawn();
  expect(note.shot).toBe("share/video-1");
  expect(note.region).toMatchObject({ type: "box" });
  expect(note.region.x).toBeCloseTo(0.1, 1);
  expect(note.region.y).toBeCloseTo(0.6, 1);
  expect(note.region.w).toBeCloseTo(0.4, 1);
  expect(note.region.h).toBeCloseTo(0.1, 1);
  expect(await angle("yaw")).toBe(yawT);

  expect(errors).toEqual([]);
});
