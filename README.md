# Spyxot

Every screen of your app, in every state, on one 3D board you review in the browser. Missing empty and error states
can't hide, and each comment you leave stays open until a new capture shows it fixed. Your coding agent does the
setup, the capturing and the fixing; you look and comment.

Home: [kishor.design/spyxot](https://kishor.design/spyxot)

## Install

```sh
brew install spyxot/tap/spyxot     # once published; installs Homebrew's Node if needed
spyxot setup --global              # teaches Claude Code about Spyxot (one time)
```

From this checkout, before it is published:

```sh
scripts/install-local.sh           # packs this checkout and installs it with Homebrew via a local tap
scripts/install-local.sh --remove  # uninstall and drop the local tap
```

## Use

Open Claude Code in your app's folder and say **"set up spyxot"**. The agent finds (or writes) your screenshot tests,
asks which device sizes to capture, writes `review.config.json` and hands you the board's link before capturing starts:
screens appear on the board one by one as they are taken. After that:

- Click a screen on the board to open it full size in the viewer, and draw a box (B) or drop a pin (P) there to write
  a comment. Shift-click or Shift-drag selects several screens: the viewer pages through them one at a time (‹ › or
  the arrow keys), and a comment box at the bottom of the viewer writes one comment for all of them. Its chips are the
  screens it goes on (× leaves one out); a box or pin is optional. With rounds stacked in Z, a card from an earlier
  round opens too, to compare with the latest (comments go on the latest round). Click empty board to clear the
  selection; the viewer goes away until you pick a screen again.
- The board, the viewer and the comments are panels: drag a tab to put them side by side, above each other or in one
  group, or float one over the board (drag it by the dotted bar on top). The layout is remembered.
- Tell the agent to work on the comments. It fixes them, recaptures with `spyxot snapshot --run`, and sends a new link.
- If a capture breaks (a flaky UI test, a missing simulator), the screens it missed keep their last image and are
  marked "not recaptured"; the agent gets a brief explaining what failed and fixes it. Nothing is shown as removed
  because a test broke.

The board can be installed as an app from the browser (Chrome: the install icon in the address bar; Safari: File ›
Add to Dock).

## Commands

| Command | |
|---|---|
| `spyxot setup [--global]` | Install the Claude Code skill (+ the MCP server in the project's `.mcp.json`) |
| `spyxot snapshot --run` | Capture every screen into a fresh folder and make a new round (exit 3: some screens not recaptured) |
| `spyxot capture` | Capture only, to test the setup |
| `spyxot status` | The last capture, the review queue, open comments |
| `spyxot open` / `spyxot stop` | Start (or reuse) the board in the background and print its link / stop it |
| `spyxot notes list/show/fix/comment/add` | Work with comments |
| `spyxot tags`, `spyxot coverage` | How files map to screens and states; which required states are missing |

The full guide the agent works from is [agent/skill/SKILL.md](agent/skill/SKILL.md).

## The catalog

`review.config.json` lists every screenshot the project should have under `shots`, each with a one-line `about` and its
`tags` (screen, state, theme, text size…) as the test sets them up. Tags come from the catalog, never guessed from file
names; an entry with no screenshot shows as missing on the board, and a screenshot with no entry is reported. Spyxot adds
what it measures: size, orientation, the capture step that wrote it (and that step's `tags`, such as the device), when.
Select a screenshot on the board to see all of it.

## Capture

`review.config.json` lists capture `steps`, each a shell command from the project's own tooling (xcodebuild UI tests,
Gradle screenshot tasks, Playwright). Each run gets a fresh, empty folder (`{out}`, also `$SPYXOT_OUT`). A step is
judged by the PNGs it writes, not just its exit code; `produces` globs tie screens to the step that makes them, so one
broken suite doesn't cost the rest. Runs, logs and failure briefs live in `.review/capture/` (git-ignored).

## Develop

```sh
npm install
npm run build          # CLI, server, UI, JSON schemas
npm test               # unit and integration tests
npm run test:e2e       # browser tests against the built CLI and server
npm run dev:ui         # UI with hot reload; needs `spyxot serve --port 4810` running in a workspace
```

The design system lives at `ui/design-system.html` (served at `/design-system.html`).

## Release (not done yet)

1. `npm publish` (the `spyxot` name is free).
2. In the `spyxot/homebrew-tap` repo, add `Formula/spyxot.rb` from `packaging/homebrew/spyxot.rb.template` with the
   registry URL `https://registry.npmjs.org/spyxot/-/spyxot-<version>.tgz` and its sha256.
