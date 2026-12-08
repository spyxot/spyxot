---
name: spyxot
description: Use when the user mentions spyxot, wants every screen or state of their app captured and reviewed on one board, asks to set up or run screen capture, asks for the review link, or asks to work on review comments (notes) they left in spyxot. Covers first-time setup in a project, capture for iOS/Android/web, fixing capture failures, and the fix-and-recapture loop.
---

# Spyxot

Spyxot puts every screen of an app, in every state, on one 3D board the user reviews in a browser. The user leaves
comments (box or pin) on screens; you fix them and recapture. You do all the setup and running: **never ask the user to
run a command, copy a file or fix a test.** The user looks at the board and comments. The one thing you ask them is a
choice that is theirs: which device sizes to capture (at first setup, or when they want to change it).

Everything runs through the `spyxot` CLI (also exposed as MCP tools when `.mcp.json` lists it). Add `--json` to any
command when you need to parse the output.

## Golden rules

- **Judge capture by the screenshots it wrote, never by an exit code.** Spyxot already does this: a step that exits 0
  but writes no PNG is a failure. Read `spyxot status` after every capture.
- **Capture into Spyxot's run folder (`{out}`), never into a folder the project commits** (like `docs/screens`).
  Spyxot gives each run a fresh, empty folder so nothing stale is mistaken for new.
- **Fix capture failures at their cause** (the UI test, the script, the simulator). Never weaken the config to make a
  failure disappear, and never edit files under `.review/` by hand.
- Captures and builds are slow (2–20 min). Run them in the background (or with a long timeout), and give the user the
  board link **before** you start: screens appear on the board one by one as they are captured, so they can start
  looking while the rest is still running.
- The user may have uncommitted work. Do not reset, stash or reformat anything to make capture pass. Small, targeted
  fixes to the project's own screenshot tests are fine; mention them when you report back.

## The loop (once set up)

1. `spyxot status` — open comments, and how the last capture went.
2. Fix comments: `spyxot notes list --status open`, `spyxot notes show <id>` (the region and image paths tell you
   exactly where), change the code, then `spyxot notes fix <id> --summary "<what changed>" --file <path>…`.
   A comment can apply to several screens (`affects` in `notes show`): the user selected them together and meant all
   of them. The region is drawn on the first one; fix every screen it lists.
3. `spyxot open` — prints the review link (starts the page in the background if needed). Do not open it in a browser
   yourself unless asked (`--browser` does that).
4. `spyxot snapshot --run` (in the background) — captures every screen into a fresh folder and makes a new round. Tell
   the user, with the link, that the new screens are coming in now. Exit 0: all captured. Exit 3: round made, some
   screens not recaptured (see the brief). Exit 1: no round.
5. If anything failed: read the brief path it prints (also in `spyxot status`), fix the cause, run step 4 again.
6. One line to the user on what changed, with the link.

## First-time setup in a project

There is no `review.config.json` yet. Do all of this yourself; the user only answers the sizes question and then watches
the board fill in.

1. `spyxot setup` in the project root (skill + MCP entry; harmless to repeat).
2. **Find how the project already makes screenshots** (prefer reusing it over writing something new):
   - iOS: UI tests that call `XCUIScreen.main.screenshot()` / `XCUIApplication().screenshot()`, read an env var like
     `SCREENSHOT_DIR`, or fastlane `snapshot` (Snapfile). `grep -rn "screenshot()" --include=*.swift .`
   - Android: Paparazzi / Roborazzi / Compose Preview Screenshot Testing (renders, no emulator), fastlane `screengrab`,
     instrumentation tests that save bitmaps.
   - Web: Playwright or Cypress screenshot specs, Storybook stories.
   - If nothing exists, write a small screenshot test in the project's own test target that visits each screen and
     state and saves PNGs to the folder given in an env var. Use the app's launch arguments / deep links / seed data
     to reach empty, error and loading states.
3. **Ask which sizes to capture** — one question, before writing the config. Offer what you found, 2–4 options, the
   project's main device first and marked recommended, several allowed:
   - iOS: the simulators that exist (`xcrun simctl list devices available`), the device the project's scripts and CI
     use, a small phone (iPhone SE / mini class), a large phone (Pro Max class), and an iPad only if the app supports
     it (`TARGETED_DEVICE_FAMILY` includes 2).
   - Android: the AVDs that exist (`emulator -list-avds`) or, for rendered tests, the device specs the previews use
     (phone, small phone, tablet, foldable).
   - Web: viewports (mobile 390×844, tablet 834×1194, desktop 1440×900).
   Every size multiplies capture time; say so in the question. Use your question tool if you have one.
4. Write `review.config.json` at the project root (format below): a `capture` with one step per test suite (per size),
   and the **catalog** (`shots`): one entry per screenshot the tests make, with a one-line `about` and its `tags`. Read
   each test to write them: the tags are what the test sets up (state, theme, text size, orientation, seed data), not
   what the file name suggests. The catalog is also the list of what should exist: an entry with no screenshot shows as
   missing on the board.
5. `spyxot open` and give the user the link right away: the board is up and screens will appear on it as they are
   captured (say the first build takes a few minutes).
6. `spyxot snapshot --run` in the background, and handle failures until `spyxot status` shows the capture ok.
   Then **check the catalog against the run** with `spyxot tags`: it must end with "all screenshots described", no
   entry without a screenshot, no value outside `derive.vocab`. Open a few images: every tag must be true of the image.
   - A `light`/`dark` tag only if the app really switches (a dark-only app makes "light" shots that are dark: drop
     them from the test rather than tag them light).
   - One value per setting across suites (the same text size is `ax3` everywhere, whatever the files are called).
   - Variants of one thing (`card-1x1`, `card-9x16`) are one screen with a tag (`aspect`), not separate screens.
   - A scrollable screen is one tall screenshot (see "Scrollable screens"), not `-scrolled` / `-bottom` states.
7. One line to the user when the round is in, with the link again.

### review.config.json

```json
{
  "version": 1,
  "capture": {
    "steps": [
      { "name": "build", "images": false, "timeoutSec": 1800,
        "command": "xcodebuild -project App.xcodeproj -scheme App -destination 'platform=iOS Simulator,name=iPhone 17' -derivedDataPath .review/cache/dd build-for-testing -quiet" },
      { "name": "app", "produces": ["app/**"],
        "command": "xcodebuild test-without-building -xctestrun \"$(ls .review/cache/dd/Build/Products/*.xctestrun | head -1)\" -destination 'platform=iOS Simulator,name=iPhone 17' -only-testing:AppUITests/AppScreenshotUITests",
        "env": { "TEST_RUNNER_SCREENSHOT_DIR": "{out}" } },
      { "name": "share", "produces": ["share/**"],
        "command": "xcodebuild test-without-building -xctestrun \"$(ls .review/cache/dd/Build/Products/*.xctestrun | head -1)\" -destination 'platform=iOS Simulator,name=iPhone 17' -only-testing:AppUITests/ShareUITests/testCaptureScreenshots",
        "env": { "TEST_RUNNER_SCREENSHOT_DIR": "{out}/share" } }
    ]
  },
  "derive": {
    "vocab": { "theme": ["light", "dark"], "textSize": ["ax3"], "orientation": ["portrait", "landscape"] },
    "defaults": { "theme": "light", "textSize": "default" }
  },
  "screens": {
    "coach":  { "title": "Coach" },
    "drives": { "title": "Drives" }
  },
  "shots": {
    "app/coach-connecting": {
      "about": "Coach while the adapter is still connecting",
      "tags": { "screen": "coach", "state": "connecting" },
      "source": "App/Coach/CoachView.swift" },
    "app/coach-ax3": {
      "about": "Coach mid-drive at the largest accessibility text size",
      "tags": { "screen": "coach", "state": "live", "textSize": "ax3" } },
    "app/drives-empty": {
      "about": "Trips list before the first drive",
      "tags": { "screen": "drives", "state": "empty" } },
    "share/card-9x16-dark": {
      "about": "Share card in story format, dark",
      "tags": { "screen": "card", "state": "default", "aspect": "9x16", "theme": "dark" } }
  }
}
```

- **Steps** run in order. `{out}` (also `$SPYXOT_OUT`) is this run's fresh output folder; give each step its own
  subfolder when its tool writes to the top of the folder. `produces` (globs on shot keys) tells Spyxot which screens a
  step makes: if that step fails, only those screens are kept as "not recaptured", and the rest of the run still
  counts. `"images": false` marks a preparation step (a build); if it fails, the run stops there.
  `timeoutSec` (default 1800) and `retries` (default 1, for flaky runs) are per step or for the whole capture.
- **Several sizes.** One size: write files straight into `{out}` (keys like `app/coach-connecting`). Several sizes: give
  each size its own top folder and run each suite once per size, so keys become `iphone-17/app/coach-connecting`. Build
  once for all sizes (`build-for-testing -destination 'generic/platform=iOS Simulator'`), then one step per suite and
  size (`"name": "app-iphone-se"`, `"produces": ["iphone-se/app/**"]`, `TEST_RUNNER_SCREENSHOT_DIR` = `{out}/iphone-se/app`,
  `-destination 'platform=iOS Simulator,name=iPhone SE (3rd generation)'`) with `"tags": { "device": "iphone-se" }`:
  every screenshot the step writes gets that tag, so the user can put device on an axis of the board. Catalog keys
  leave the size folder out: the entry `app/coach-connecting` describes `iphone-se/app/coach-connecting` too.
- **The catalog (`shots`).** A screenshot's key is its path in `{out}` without `.png` (`app/coach-connecting.png` →
  `app/coach-connecting`). Each entry: `about` (one line: what the screen shows, in which situation), `tags` (`screen`
  is required, `state` defaults to "default", plus any parameter the test sets: theme, textSize, orientation, aspect,
  step…), optional `source` (the code that renders it). Tags are taken as written; `derive.defaults` fill the rest.
  `screens` only gives screens their titles. Spyxot adds what it measures itself: size, orientation, the step that
  wrote the file, when.
- **Keep the catalog in step with the tests.** When you add, rename or remove a screenshot in a test, change its entry
  in the same edit. `spyxot capture` and `spyxot status` list entries with no screenshot and screenshots with no entry
  (their tags are only guessed from the file name, which is how wrong tags get in).
- `derive.rules` / name parsing are a fallback for screenshots not in the catalog; don't rely on them.
- Commit `review.config.json` and `.review/` (rounds, feedback). Spyxot git-ignores its blobs, cache and capture runs.

## Scrollable screens

A screen that scrolls is reviewed as **one tall screenshot**, not as "top" and "bottom" states. The board folds a tall
card to its first screen ("2.4 screens") and unfolds it when selected; comments work anywhere along it. Ways to get one,
best first:

1. **Scroll frames, joined by Spyxot** (iOS and Android UI tests). The test scrolls and saves a frame each time:
   `<name>.scroll-1.png`, `<name>.scroll-2.png`, … Spyxot joins them into `<name>.png` after the step, finding the bars
   that stay put (status, navigation, tab bar) and how far the content moved. Rules for the test: scroll **about a third of the
   screen** between frames (they must overlap well; Spyxot lines them up on the middle of the screen, since glass bars
   and collapsing large titles change at the edges), hold before lifting so the content does not fling, stop
   when a drag no longer moves anything, and fix the status bar (below) so the clock does not change between frames.
   Frames that cannot be joined fail the step with a reason in the brief. The catalog entry is the joined name
   (`app/settings`), not the frames.
2. **Offscreen rendering at full height**, where the project already renders views in tests (SwiftUI `ImageRenderer`,
   swift-snapshot-testing, Paparazzi/Roborazzi/Compose Preview with a tall device or shrink mode). Keep using it; it
   has no system bars.
3. **Web: Playwright `page.screenshot({ fullPage: true })`.** Already one tall image.

iOS helper for 1 (add it to the UI test target once, then `try saveScrollFrames(app, named: "settings", in: dir)`):

```swift
import XCTest

/// Saves a scrollable screen as scroll frames, `<name>.scroll-1.png`, `-2`, ... in `directory`. Spyxot joins them
/// into one tall screenshot, working out from the pixels how far the content moved, so the drags here need not be
/// exact. Each drag moves about a third of the screen (frames must overlap well) and holds before lifting, so the
/// content does not fling. Stops when a drag no longer moves the content.
func saveScrollFrames(
    _ app: XCUIApplication,
    named name: String,
    in directory: URL,
    scrollView: XCUIElement? = nil,
    maxFrames: Int = 15
) throws {
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let target = scrollView ?? [app.collectionViews.firstMatch, app.scrollViews.firstMatch, app.tables.firstMatch]
        .first(where: { $0.exists }) ?? app.windows.firstMatch
    var previous: XCUIScreenshot?
    for n in 1 ... maxFrames {
        // Let the scroll settle and the scroll indicator fade before each frame.
        Thread.sleep(forTimeInterval: n == 1 ? 0.8 : 1.2)
        let shot = XCUIScreen.main.screenshot()
        if let previous, sameScrollContent(previous.image, shot.image) { break }
        try shot.pngRepresentation.write(to: directory.appendingPathComponent("\(name).scroll-\(n).png"))
        previous = shot
        let from = target.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
        let to = target.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4))
        from.press(forDuration: 0.05, thenDragTo: to, withVelocity: .slow, thenHoldForDuration: 0.3)
    }
}

/// True when the middle of two screenshots is the same: the drag did not move the content (the end was reached).
/// The right edge is left out, where the scroll indicator may still show.
private func sameScrollContent(_ a: UIImage, _ b: UIImage) -> Bool {
    guard let ca = a.cgImage, let cb = b.cgImage, ca.width == cb.width, ca.height == cb.height,
          let da = ca.dataProvider?.data as Data?, let db = cb.dataProvider?.data as Data? else { return false }
    let rowBytes = ca.bytesPerRow, bpp = ca.bitsPerPixel / 8
    let x1 = Int(Double(ca.width) * 0.94) * bpp
    for y in stride(from: ca.height / 5, to: ca.height * 4 / 5, by: 3) {
        let start = y * rowBytes
        if da[start ..< start + x1] != db[start ..< start + x1] { return false }
    }
    return true
}
```

Android, same idea in an instrumentation test: drag with `UiDevice.swipe(x, y0, x, y1, steps)` using many steps (slow,
no fling) over half the list, save `<name>.scroll-<n>.png` after each, stop when two frames match.

## iOS notes (learned the hard way)

- Fix the simulator's status bar in a first step, so screenshots do not change with the clock or battery (and scroll
  frames line up): `xcrun simctl bootstatus <udid> -b && xcrun simctl status_bar <udid> override --time 9:41
  --batteryState charged --batteryLevel 100 --wifiBars 3 --cellularBars 4` (`"images": false`).

- Build once (`build-for-testing`, `"images": false`), then run each screenshot suite as its own step with
  `test-without-building -xctestrun …`, so one broken suite doesn't cost the others.
- Pass settings to the test process with the `TEST_RUNNER_` prefix: `TEST_RUNNER_SCREENSHOT_DIR` arrives in the test as
  `SCREENSHOT_DIR`. Point it at `{out}` (or a subfolder), never at the repo.
- Pick a simulator that exists: `xcrun simctl list devices available`. Prefer the one the project's scripts use.
- Keep DerivedData out of the project tree's tracked files: `-derivedDataPath .review/cache/dd` (ignored).
- `Multiple matching elements found` on a tap (often a tab bar exposing each tab twice): tap
  `app.tabBars.buttons["Settings"].firstMatch`, or give tabs an `accessibilityIdentifier`. Fix it once in a shared
  helper used by every test.
- "TEST EXECUTE SUCCEEDED" with no images usually means the tests skipped (env var not reaching the runner, wrong
  `-only-testing` name). Spyxot reports it as "exit 0 but no PNG written".

## Android and web notes

- Android, rendered (fast, no emulator): `./gradlew :app:updateDebugScreenshotTest` (Compose Preview Screenshot
  Testing) or `./gradlew recordPaparazziDebug`, then copy the reference images into `{out}` in the same step
  (`… && cp -R app/src/debug/screenshotTest/reference/. "$SPYXOT_OUT"/app/`).
- Android, on an emulator: instrumentation tests that save to a folder, pulled with
  `adb pull /sdcard/Pictures/screens "$SPYXOT_OUT"/app` in the same step. Boot the emulator in an earlier
  `"images": false` step if needed.
- Web: a Playwright script that visits each route/state at the viewports you want and saves
  `page.screenshot({ path: process.env.SPYXOT_OUT + "/web/<screen>-<state>.png", fullPage: true })`.

## When capture fails

`spyxot snapshot --run` exit 3, or `spyxot status` says the last capture had problems:

1. Read the brief (path printed by the command and by `spyxot status`; MCP: `capture_status`). It has the failing
   step, the key log lines, the full log path, and which screens were not recaptured.
2. "environment" problem: fix the machine side (boot or pick another simulator, install the missing tool, accept the
   Xcode license). "code" problem: fix the project's test or script.
3. Rerun only what you need with `spyxot capture` to check, then `spyxot snapshot --run` for the round.
4. Report to the user in one or two lines what was wrong and what you changed. Don't ask them to do anything.

## Commands

| Command | What it does |
|---|---|
| `spyxot setup [--global]` | Install this skill (+ MCP server in `.mcp.json` for the project). |
| `spyxot snapshot --run [--label <text>]` | Capture, then make a new round. |
| `spyxot capture [--verbose]` | Capture only (to test a config); `--verbose` streams the tool output. |
| `spyxot status [--json]` | Last capture + review queue + open comments. |
| `spyxot open [--browser]` | Print the review link, starting the page in the background if needed. |
| `spyxot stop` | Stop the background review page. |
| `spyxot notes list/show/claim/fix/comment/add` | Work with the user's comments. |
| `spyxot tags` / `spyxot coverage` | Every screenshot's tags and one-liner, and how the run lines up with the catalog / what is missing. |

MCP tools (same workspace): `get_status`, `capture_status`, `open_review`, `list_notes`, `get_note`, `mark_fixed`,
`add_comment`, `create_note`, `snapshot`, `list_changes`, `get_coverage`. Long captures are better run with the CLI.
