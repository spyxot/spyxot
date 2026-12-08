# Shotloop (working name): MVP design

Date: 2026-11-29. Status: design decided, ready to plan. Supersedes the open questions in `docs/2026-11-27-brainstorm.md` section 7.

The owner delegated all open decisions ("answer the questions yourself, stop asking questions and build it, it should be stack-agnostic"). Every decision below was made on that basis. The ones most worth a second look are listed in section 16.

## 1. What the MVP is

A local tool that turns a folder of screenshots into **review rounds** and answers one question reliably: *did each fix land, and did anything else change or go missing?*

The loop:

1. The user's own script (XCUITest, Playwright, Espresso, Flutter, or a person pressing cmd+shift+4) writes images into a folder, overwriting in place.
2. `shotloop snapshot` freezes the folder as round N.
3. The reviewer opens the UI, drops pin/box notes on screenshots.
4. An agent reads open notes (file, CLI or MCP), fixes them, marks each "fixed, pending check".
5. The capture script runs again; `shotloop snapshot` makes round N+1.
6. The UI shows a check queue: before/after per fixed note (approve or reopen), screens that changed with no note explaining it, and declared states with no screenshot.
7. The round is done when all three lists are empty.

Capture is not built. A capture adapter is "anything that writes image files".

## 2. Decisions on the brainstorm's open questions

| # | Question | Decision |
|---|---|---|
| 7.2 | Name | Working name **Shotloop**; npm package and binary both `shotloop` (unclaimed on npm on 2026-11-29). Alternates: **Shotproof**, **Pinproof** (both also unclaimed). No name appears in any on-disk path: the data folder is `.review/` and the config is `review.config.json`, so renaming later costs one package.json edit. |
| 7.3 | Revpulse as dogfood | **Yes, read-only.** Revpulse is the first real workspace and the source of test fixtures. The Revpulse repo is not modified: the workspace lives outside it and points at `~/Projects/revpulse/docs/screens` (section 5.1). |
| 7.4 | Hosted tier | **Local-first only.** Nothing hosted is planned in the MVP. The only concession is that all state lives in plain versioned files, so a sync layer can be added later without a migration. |
| 7.5 | Figma | **Neither import from nor replace it.** Shotloop reviews built UI; Figma stays where design happens. A note can carry reference images (any PNG, including a Figma export) and URL links (including Figma links). No Figma API. |
| 7.6 | Flow edges | **Declared in the manifest** (`edges`), written by the capture adapter, an agent, or by hand. Not recorded automatically (that would be stack-specific) and not drawn on a canvas in the MVP. The field is in format v1 now; the MVP validates and stores it but renders no flow view. |

## 3. Approaches considered

**A. Static report generator.** `snapshot` emits a self-contained HTML report, like a Playwright report. Simplest to ship and to share. Rejected: a static page cannot write notes back to disk, so notes would need a download/upload step, and that breaks the persistence that the whole product is about.

**B. Local Node server + SPA over a plain-file store (chosen).** One npm package. A core library owns all reads and writes of `.review/`. Three thin front ends call it: the CLI, an HTTP server that serves the React UI, and an MCP stdio server. Files are the source of truth and are git-diffable; an agent with no MCP support can still use the CLI or read the JSON. Cost: two processes (UI server and MCP server) can write the same file, handled with a lock and atomic writes (section 9).

**C. Desktop app (Tauri/Electron) with SQLite.** Better windowing and a real database. Rejected: heavier to build and distribute, state is opaque to agents and to git, and nothing in the MVP needs more than a browser tab.

Within B, two sub-choices:

- **Free-form canvas (React Flow) vs CSS grid.** The MVP pivot view is a plain CSS grid. A grid already gives across/down/stack, costs no dependency, and the review loop does not need pan/zoom or arrows. React Flow arrives with the flow view, after the MVP.
- **Round folders of copied files vs content-addressed blobs.** Blobs. Most screenshots are unchanged between rounds (Revpulse is 25 MB per full copy), so each image is stored once by hash and a round is a small JSON index.

## 4. Concepts

- **Workspace**: a directory holding `review.config.json` and `.review/`. Usually the app repo root; can be anywhere.
- **Shot**: one screenshot file in a source folder.
- **Key**: the shot's identity across rounds. The source-relative POSIX path without extension, e.g. `app/drives-empty`. A manifest entry may override it with `id`. Identity never depends on tags.
- **Tags**: `screen`, `state`, `flow`, `step`, `theme`, `textSize`, plus anything else. Derived at load time from manifest + config rules. Changing rules never breaks notes or history, because those hang off keys.
- **Round**: an immutable index of key → image blob, numbered from 1.
- **Note**: a piece of feedback anchored to one key, with an optional pin or box, and an event history.
- **Ack**: the reviewer accepting an unexpected change on one key in one round.

## 5. On-disk formats

All JSON files carry `"version": 1`, are validated with zod on every read, are written atomically (temp file + rename), and are pretty-printed with stable key order so git diffs stay readable. JSON Schemas are generated from the zod types into `schemas/` and published with the package: they are the open spec.

```
<workspace>/
  review.config.json            committed
  .review/
    feedback.json               committed  (notes + acks)
    rounds/0001.json            committed  (round index)
    attachments/N7-1.png        committed  (note reference images)
    blobs/ab/abcdef….png        gitignored by default
    cache/                      gitignored (thumbnails, diff images, decode cache)
    .gitignore                  written by init: blobs/ and cache/
```

Blobs are ignored by default because screenshots bloat git. A user who wants history on another machine deletes the `blobs/` line (or uses LFS). When a blob is missing, the UI shows a "image not on this machine" placeholder and everything else still works.

### 5.1 `review.config.json`

The example is the real Revpulse dogfood config. It lives in a separate workspace directory, so `dir` is an absolute path.

```json
{
  "version": 1,
  "sources": [
    { "dir": "/Users/kishor/Projects/revpulse/docs/screens", "include": ["**/*.png"] }
  ],
  "derive": {
    "rules": [
      { "match": "^onboarding/onboarding-ax3-(?<screen>.+)$", "tags": { "flow": "onboarding", "textSize": "ax3" } },
      { "match": "^onboarding/(?<step>\\d+)-(?<rest>.+)$", "tags": { "flow": "onboarding" } },
      { "match": "^(?<flow>[^/]+)/(?<rest>.+)$" }
    ],
    "vocab": {
      "theme": ["light", "dark"],
      "textSize": ["ax3"],
      "orientation": ["portrait", "landscape"],
      "aspect": ["1x1", "9x16"]
    },
    "defaults": { "state": "default", "theme": "dark", "textSize": "default" }
  },
  "screens": {
    "coach":        { "title": "Coach", "states": ["default", "connecting", "connection-failed", "live-data"] },
    "drives":       { "title": "Drives", "states": ["default", "empty", "error"] },
    "drive-detail": { "title": "Drive detail", "states": ["default", "scrolled", "error"] },
    "faults":       { "title": "Faults", "source": "App/Faults/FaultsView.swift", "states": ["default", "empty", "error"] },
    "settings":     { "states": ["default", "error"] },
    "prices":       { "states": ["empty", "filled"] }
  },
  "require": [
    { "for": { "state": "default" }, "tags": { "textSize": "ax3" } }
  ],
  "ignore": [
    { "match": "{app,onboarding}/**", "rects": [{ "x": 0, "y": 0, "w": 1, "h": 0.045 }] }
  ],
  "diff": { "pixelTolerance": 0.1, "minorRatio": 0.001 },
  "aliases": { "app/share-format": "app/share-picker" },
  "capture": { "command": "xcodebuild test -scheme App -only-testing:AppUITests/AppScreenshotUITests", "cwd": "/Users/kishor/Projects/revpulse" }
}
```

Only `version` and `sources` are required. With nothing else, every file is its own screen in state `default`, and the whole review loop works; `screens`, `derive` and `require` only improve the pivot and coverage views.

- `sources[].prefix` (optional) is prepended to keys when several sources would collide. A key collision is a snapshot error.
- `ignore[].rects` are fractions of width/height, masked out before comparing. Needed in practice: Revpulse's tests do not pin the status-bar clock.
- `aliases` maps an old key to its new key so notes and history follow a rename.
- `capture.command` is optional and only used by `snapshot --run` (section 7).

### 5.2 Tag derivation

For each key, in order, later steps never overwrite earlier ones:

1. **Manifest tags**, if the shot has a manifest entry.
2. **Rules.** The first rule whose `match` (a JavaScript regex, tested against the key) matches wins. Named groups become tags; `tags` adds constants. `step` is parsed as a number.
3. **`rest` parsing.** If the rule captured `rest` (or no rule matched, in which case `rest` is the basename and `flow` is the first folder):
   a. split on `-`; remove every token found in `vocab` and set that tag;
   b. if no `screen` yet, take the longest id in `screens` that is a prefix of the remaining tokens; if none matches, the whole remainder is the screen;
   c. whatever is left after the screen becomes `state`.
4. **Defaults** fill any tag still unset.

A capture script that wants no ambiguity writes `<screen>--<state>` and uses the rule `^(?<flow>[^/]+)/(?<screen>.+?)--(?<state>.+)$`.

Expected results on real Revpulse files (this table is a test, section 13):

| Key | screen | state | Other tags |
|---|---|---|---|
| `app/drives` | drives | default | flow=app |
| `app/drives-empty` | drives | empty | flow=app |
| `app/drive-detail-scrolled` | drive-detail | scrolled | flow=app |
| `app/coach-connection-failed` | coach | connection-failed | flow=app |
| `app/coach-ax3` | coach | default | flow=app, textSize=ax3 |
| `app/coach-landscape` | coach | default | flow=app, orientation=landscape |
| `onboarding/09-prices-empty` | prices | empty | flow=onboarding, step=9 |
| `onboarding/onboarding-ax3-welcome` | welcome | default | flow=onboarding, textSize=ax3 |
| `share/card-9x16-dark` | card | default | flow=share, aspect=9x16, theme=dark |
| `share/video-11` | video-11 | default | flow=share (no `video` screen is declared, so the remainder is the screen) |

### 5.3 Manifest (optional, written by a capture adapter)

`screens.manifest.json` in a source dir. An adapter that can emit it gets exact tags with no regex.

```json
{
  "version": 1,
  "shots": [
    {
      "file": "app/drives-empty.png",
      "id": "app/drives-empty",
      "title": "Drives, no trips yet",
      "source": "App/Drives/DrivesView.swift",
      "tags": { "screen": "drives", "state": "empty", "flow": "app", "theme": "dark" }
    }
  ],
  "edges": [
    { "from": "onboarding/01-welcome", "to": "onboarding/02-dongle", "label": "Get started" }
  ]
}
```

Files not listed in the manifest are still picked up and derived by rules.

### 5.4 Round index, `.review/rounds/0003.json`

```json
{
  "version": 1,
  "round": 3,
  "createdAt": "2026-11-29T10:42:07Z",
  "label": "after spacing fixes",
  "git": { "commit": "ae274d6", "dirty": true },
  "shots": {
    "app/drives-empty": {
      "blob": "sha256:9f2c…", "pixels": "sha256:77ab…",
      "width": 1206, "height": 2622, "bytes": 412233,
      "file": "docs/screens/app/drives-empty.png",
      "source": "App/Drives/DrivesView.swift",
      "manifestTags": { "screen": "drives", "state": "empty" }
    }
  },
  "edges": [],
  "changes": {
    "base": 2,
    "added": ["app/faults-empty"],
    "removed": [],
    "changed": {
      "app/drives-empty": { "class": "changed", "diffPixels": 98120, "ratio": 0.0325, "bbox": { "x": 0.08, "y": 0.58, "w": 0.84, "h": 0.17 } },
      "app/settings":     { "class": "minor",   "diffPixels": 212,   "ratio": 0.00007, "bbox": { "x": 0.1, "y": 0.2, "w": 0.3, "h": 0.02 } }
    },
    "unchanged": 46,
    "renameHints": [{ "from": "app/share-format", "to": "app/share-picker" }]
  }
}
```

`git` is the commit of the repo containing the source dir, when there is one. `manifestTags` and `source` are stored only if a manifest supplied them; effective tags are always computed at load from the current config, so editing rules takes effect on all rounds at once.

### 5.5 `.review/feedback.json`

```json
{
  "version": 1,
  "notes": [
    {
      "id": "N7",
      "shot": "app/drives-empty",
      "region": { "type": "box", "x": 0.08, "y": 0.61, "w": 0.84, "h": 0.12 },
      "text": "Dead band under the CTA. Pull the illustration down or tighten the stack.",
      "kind": "spacing",
      "status": "fixed",
      "baseline": { "round": 2, "blob": "sha256:1c0d…" },
      "affects": ["app/drives"],
      "refs": [
        { "type": "image", "path": ".review/attachments/N7-1.png" },
        { "type": "url", "url": "https://www.figma.com/design/…" }
      ],
      "events": [
        { "type": "created", "at": "2026-11-29T09:10:00Z", "by": "human", "round": 2 },
        { "type": "claimed", "at": "2026-11-29T09:31:00Z", "by": "agent:claude-code", "round": 2 },
        { "type": "fixed", "at": "2026-11-29T09:40:00Z", "by": "agent:claude-code", "round": 2,
          "summary": "Removed the fixed 120pt spacer; stack is now centred.",
          "files": ["App/Drives/DrivesEmptyView.swift"] },
        { "type": "comment", "at": "2026-11-29T09:41:00Z", "by": "agent:claude-code", "round": 2, "text": "Also touches the filled list header." }
      ]
    }
  ],
  "acks": [
    { "shot": "app/settings", "round": 3, "at": "2026-11-29T10:50:00Z", "by": "human" }
  ]
}
```

- `id`: `N` + the next integer after the highest existing id. Stable, short, easy to say to an agent.
- `region`: `{"type":"box",x,y,w,h}`, `{"type":"pin",x,y}` or `null` (whole-screen note). Coordinates are fractions of the image, so they survive resolution changes.
- `kind`: one of `spacing`, `copy`, `flow`, `redesign`, `bug`, `other`.
- `baseline`: the round and blob the note was written against. This is the "before".
- `affects`: other keys (or globs) the fix is expected to change. Set by whoever marks it fixed. Used to explain changes (section 6.3).
- `round` on an event is the latest round at the moment of the event.

**Lifecycle.** `status` is stored and must equal the state implied by the last status event; a mismatch is a validation error.

```
open ──claim──> in_progress ──fix──> fixed ──approve──> approved
  │                                   │  └──reopen──> open
  └──────────────fix─────────────────┘
open | in_progress | fixed ──dismiss──> dismissed
approved | dismissed ──reopen──> open
```

Event types: `created`, `claimed`, `fixed`, `approved`, `reopened`, `dismissed`, `comment`. Agents may `claim`, `fix`, `comment` and create notes. `approve`, `reopen`, `dismiss` and acks are the reviewer's, and exist only in the UI (not in the CLI or MCP). This is a convention, not a security boundary: the file is editable.

## 6. Behaviour

### 6.1 Snapshot (how a round is made)

1. Scan sources; build key → file. Apply `aliases`.
2. For each file compute the SHA-256 of its bytes. If that blob is new, copy it into `.review/blobs/`, decode it, and store the pixel hash (SHA-256 over width, height and RGBA bytes) plus a 480-px-wide thumbnail in `cache/`.
3. Compare with the previous round (section 6.2) and write `changes`.
4. If nothing was added, removed or changed, print "no changes since round N" and write nothing (`--force` overrides).
5. Write `rounds/NNNN.json`. Print a summary and the three queue counts.

Because the source folder always holds the full set, a partial rerun (one XCUITest suite) is safe: untouched files hash the same. A file that vanished, for instance after a crashed test run, shows as `removed` and is flagged.

Only PNG is accepted in the MVP. Other image files in a source dir are reported and skipped.

### 6.2 Change detection

Per key present in both rounds:

1. Same blob hash → **identical**.
2. Same pixel hash → **identical** (re-encoded file, same pixels).
3. Different dimensions → **changed**, ratio 1.
4. Otherwise mask `ignore` rects, run pixelmatch (`threshold = diff.pixelTolerance`, anti-aliased pixels not counted), and record diff pixel count, ratio over unmasked pixels, and the bounding box of differing pixels. Zero differing pixels → **identical**. Ratio below `diff.minorRatio` → **minor**. Else → **changed**.

Nothing is hidden by a threshold. A one-word copy fix can be 0.01% of a screen, and missing things is the exact pain this tool exists for, so `minor` changes are listed too (collapsed, with one "accept all minor" action). With fixed sample data, captures should be pixel-identical run to run; persistent `minor` noise is itself a finding about the capture script.

### 6.3 The check queue (the heart of the product)

Computed from the latest round R, never stored.

**a. Fixes to check.** Every note in `fixed`, with a derived check state. Let F be the round on its latest `fixed` event:

| Check state | Condition | UI treatment |
|---|---|---|
| `awaiting_capture` | R = F (no round since the fix) | Greyed: "recapture needed" |
| `shot_missing` | key absent from R | Red |
| `unchanged` | key's pixels in R identical to round F | Amber: "marked fixed, screenshot did not change" |
| `changed_elsewhere` | changed, box region given, no differing pixel inside the box (padded 2%) | Amber: "changed, but not where the note points" |
| `ready` | changed inside the region (or note has a pin/no region and the shot changed) | Normal: approve or reopen |

`unchanged` and `changed_elsewhere` catch the agent that says "done" when nothing landed.

**b. Unexpected changes.** A key that is `added`, `removed`, `changed` or `minor` in round R versus R-1 and is not explained and not acked. A change is *explained* if some note covers the key (its `shot`, or a match in `affects`) and that note had a `fixed` event with round < R that was still unresolved when R was taken. Each item offers: **Accept** (writes an ack) or **Add note** (opens the viewer with a new note, i.e. logs a regression). Explained changes are not listed here; they are reached through their note.

**c. Missing states.** From `screens` and `require`, the set of required (screen, state, extra tags) tuples with no matching shot in R.

**Done** means: no note in `open`, `in_progress` or `fixed`; (b) is empty; (c) is empty. `shotloop status` prints all of this and, with `--strict`, exits 1 when not done.

### 6.4 Coverage

- Each `screens.<id>.states` entry requires a shot with that screen and state (other tags at their defaults).
- Each `require` rule adds, for every required tuple matching `for`, a second requirement with `tags` overridden. The Revpulse example means "every screen's default state also needs an AX3 shot".
- A shot whose screen or state is not declared is **extra**: shown, never an error.

## 7. CLI

`npx shotloop <command>`. Global flags: `--root <dir>` (default: nearest ancestor containing `review.config.json`), `--json` (machine output on every read command).

| Command | Does |
|---|---|
| `init [--source <dir>]` | Writes a starter `review.config.json`, `.review/` and its `.gitignore`. Lists the keys and derived tags it found so the user can adjust rules. |
| `snapshot [--label <text>] [--run] [--force]` | Creates a round. `--run` first executes `capture.command` and aborts if it exits non-zero. |
| `status [--strict]` | Round number, counts for the three queue lists, notes by status. |
| `serve [--port 4810] [--no-open]` | Starts the UI on 127.0.0.1. |
| `mcp` | Runs the MCP server on stdio. |
| `notes list [--status …] [--shot …] [--screen …]` | Lists notes with shot key, tags, source file and absolute image paths. |
| `notes show <id>` | One note with full history. |
| `notes claim <id> [--by <name>]` | `open` → `in_progress`. |
| `notes fix <id> --summary <text> [--file <path>]… [--affects <key-or-glob>]… [--by <name>]` | → `fixed`. |
| `notes comment <id> <text>` | Adds a comment. |
| `notes add --shot <key> --text <text> [--kind …] [--box x,y,w,h \| --pin x,y]` | Creates a note. |
| `coverage` | The coverage table as text or JSON. |
| `tags` | Prints key → effective tags; for debugging rules. |

No `approve`, `reopen`, `dismiss` or `ack` commands, by design (section 5.5).

## 8. MCP server (stdio)

Registered as `{"command": "npx", "args": ["shotloop", "mcp", "--root", "<workspace>"]}`. Same core library as the CLI, so behaviour is identical.

| Tool | Input | Returns |
|---|---|---|
| `get_status` | – | Round, queue counts, done flag |
| `list_notes` | `status?`, `screen?`, `shot?` | Notes: id, text, kind, status, shot key, tags, `source`, region, absolute paths of the baseline and latest images |
| `get_note` | `id`, `image?: "none" \| "region" \| "full"` | Full note with events and check state; optionally the latest screenshot (or the note's region cropped with padding) as MCP image content |
| `claim_note` | `id`, `by?` | Updated note |
| `mark_fixed` | `id`, `summary`, `files?`, `affects?`, `by?` | Updated note, plus a reminder that it stays pending until a new snapshot |
| `add_comment` | `id`, `text` | Updated note |
| `create_note` | `shot`, `text`, `kind?`, `region?` | New note |
| `snapshot` | `label?` | New round's change summary and queue counts. Does not run `capture.command`: the agent runs its own capture, then calls this. |
| `list_changes` | `round?` | Unexpected changes and their diff stats |
| `get_coverage` | – | Missing, present and extra tuples |

No approve, reopen, dismiss or ack tools.

## 9. Architecture

```
src/core/     config, derive, scan, blobs, rounds, diff, notes, coverage, queue   (pure library, no I/O beyond fs)
src/cli/      argument parsing → core
src/server/   HTTP API + SSE + static UI → core
src/mcp/      MCP tools → core
ui/           Vite + React app, built into dist/ui and served by src/server
schemas/      generated JSON Schemas (the published format spec)
test/         fixtures and tests
```

- **One writer path.** Every mutation of `feedback.json` goes through `core/notes`: take `.review/.lock` (exclusive create, stale after 10 s), read, validate, apply, write temp, rename, release. The UI server and an MCP server can run at once safely.
- **Live updates.** The HTTP server watches `.review/feedback.json` and `.review/rounds/` and pushes a server-sent event; the UI refetches. An agent marking a note fixed appears in the open tab without a reload.
- **Hand edits.** A hand-edited or agent-edited `feedback.json` is accepted if it validates. If it does not, the tool reports the exact error and refuses to write over it.
- **HTTP API** (all under `/api`, JSON): `GET state` (rounds list, latest round with effective tags, coverage, queue), `GET rounds/:n`, `GET blob/:sha`, `GET thumb/:sha`, `GET diff?a=<sha>&b=<sha>` (PNG overlay, cached), `GET notes`, `POST notes`, `PATCH notes/:id` (text, kind, region), `POST notes/:id/events`, `POST notes/:id/attachments`, `POST acks`, `POST snapshot`, `GET events` (SSE).
- **Local safety.** Binds to 127.0.0.1 only and rejects requests whose `Host` or `Origin` is not the local address, so a web page cannot drive the API.
- **Cost of decoding.** pngjs is pure JS: roughly 0.2 s per 1206×2622 image. Only new blobs are decoded, results are cached by blob hash, so the first snapshot of Revpulse takes around 10–15 s and later ones a few seconds. Worker threads are a later optimisation, not MVP.

## 10. Web UI

Four screens. Plain React, CSS grid, an SVG overlay for annotations. No canvas library.

**Queue (home).** What needs the reviewer now.

```
┌ Shotloop ─ Round 3 · after spacing fixes ─────────── [Snapshot] [Board] ┐
│ FIXES TO CHECK (4)                                                      │
│  N7  drives / empty     "Dead band under the CTA"        ready      ▸   │
│  N9  coach / default    "Ring renders as a donut"        ⚠ unchanged ▸  │
│  N12 faults / default   "Caption shows —"                recapture      │
│ UNEXPECTED CHANGES (2)                      [Accept all minor (1)]      │
│  app/settings        changed 3.1%            [Accept] [Add note]   ▸    │
│  app/developer       minor 0.007%            [Accept] [Add note]   ▸    │
│ MISSING STATES (5)                                                      │
│  faults / empty · faults / error · settings / error · drives / error …  │
│ OPEN NOTES (6)   in progress (1)                                        │
└─────────────────────────────────────────────────────────────────────────┘
```

**Board.** The pivot grid. Pick any tag for Across, Down and Stack; filter by any tag. A cell with several shots is a stack with a pager. Missing required cells are red; undeclared cells are blank. Badges show open/fixed note counts and a change dot. The **Coverage** preset is across=state, down=screen, stack=theme.

```
┌ Across [state ▾]  Down [screen ▾]  Stack [textSize ▾]  Filter [flow=app ×]  Presets: Coverage · By flow · By round ┐
│              default      empty        error        connection-failed  │
│ coach        ▣▣ 1/2 ●2    ·            ·            ▣                  │
│ drives       ▣▣ 1/2       ▣ ●1         ▓ MISSING    ·                  │
│ faults       ▣            ▓ MISSING    ▓ MISSING    ·                  │
│ settings     ▣ Δ          ·            ▓ MISSING    ·                  │
└────────────────────────────────────────────────────────────────────────┘
  ▣ shot  ▣▣ stack (pager)  ●n notes  Δ changed this round  ▓ required, missing
```

`round` is available as an axis (the "By round" preset: across=round, down=screen), computed from the round indexes.

**Shot viewer.** One shot at full size. Drag to draw a box, click to drop a pin, type the note, pick a kind, optionally attach an image or URL. Existing notes are drawn on the image and listed at the side. A round strip shows every round in which this key's pixels changed.

```
┌ ‹ app/drives-empty · drives / empty · dark ──────────── rounds: 1 ─ 2 ─ ●3 ┐
│ ┌───────────────┐   NOTES                                                  │
│ │               │   N7 ▢ spacing · fixed                                   │
│ │   ┌───────┐   │   "Dead band under the CTA…"                             │
│ │   │  N7   │   │   agent: Removed the fixed 120pt spacer  [Check ▸]       │
│ │   └───────┘   │   N15 ● copy · open                                      │
│ │        ●N15   │   "Says 'trips', elsewhere 'drives'"                     │
│ └───────────────┘   [+ Box] [+ Pin] [+ Whole screen]                       │
└────────────────────────────────────────────────────────────────────────────┘
```

**Compare (checking a note or a change).** Before on the left (the note's baseline by default; any earlier round selectable), latest on the right, the note's region outlined on both. Modes: side by side, slider, blink, diff overlay. Keyboard: `A` approve, `R` reopen (asks for a reason), `J`/`K` next/previous item, so a queue of twenty checks is twenty key presses.

```
┌ N7 · drives / empty · "Dead band under the CTA" ─ [Side by side|Slider|Blink|Diff] ┐
│  BEFORE  round 2 ▾            AFTER  round 3                                       │
│ ┌───────────────┐            ┌───────────────┐   agent:claude-code                 │
│ │   ┌╌╌╌╌╌╌╌┐   │            │   ┌╌╌╌╌╌╌╌┐   │   Removed the fixed 120pt spacer    │
│ │   ╎       ╎   │            │   ╎ ▒▒▒▒▒ ╎   │   DrivesEmptyView.swift             │
│ │   └╌╌╌╌╌╌╌┘   │            │   └╌╌╌╌╌╌╌┘   │   changed 3.2%, inside region       │
│ └───────────────┘            └───────────────┘   [A Approve]  [R Reopen…]          │
└────────────────────────────────────────────────────────────────────────────────────┘
```

The same screen, without the note panel, serves unexpected changes (Accept / Add note).

## 11. Tech stack

| Choice | Reason |
|---|---|
| Node ≥ 20, TypeScript, ESM | One language for core, CLI, server, MCP and UI; `npx` is the lowest-friction install for the audience. |
| Single npm package `shotloop`, MIT | One thing to install and version; the UI ships prebuilt inside it. |
| `pngjs` (MIT) | Pure-JS PNG decode/encode, no native binary to break installs (rules out `sharp`). |
| `pixelmatch` (ISC) | Small, dependency-free, handles anti-aliasing. ISC is MIT-equivalent; it is the only non-MIT/Apache runtime dependency. |
| `zod` (MIT) | One definition gives validation, TS types and the published JSON Schemas. |
| `@modelcontextprotocol/sdk` (MIT) | The standard stdio MCP server. |
| `hono` + `@hono/node-server` (MIT) | Tiny router with static files and SSE; avoids hand-rolling HTTP. |
| `picomatch` (MIT) | Globs for `include`, `ignore`, `affects`. |
| `node:util.parseArgs`, `node:crypto`, `node:fs` | CLI parsing, hashing and file work need no dependencies. |
| Vite + React (MIT) | Fast to build, widely known by contributors. |
| `zustand` (MIT) + plain CSS | Small client state; no UI kit, no CSS framework. |
| Own SVG overlay for pins/boxes | Fractional coordinates over an `<img>`; a canvas library would be overkill. No tldraw, no Excalidraw. |
| No React Flow in MVP | Only needed for the flow view, which is out of scope. |
| Vitest (MIT), Playwright (Apache-2.0) | Unit/integration and browser end-to-end, both dev-only. |

## 12. Not in the MVP

- Any capture code: no Swift package, no Playwright/Espresso/Flutter helpers, no shake-to-annotate.
- Flow view, arrows, React Flow, free-form pan/zoom canvas. (`edges` is stored only.)
- Figma API integration.
- Hosted or multi-user anything: accounts, sharing links, comments from several reviewers, merge handling for `feedback.json`.
- JPEG/WebP input, video, animated captures.
- Importing rounds from git history (`snapshot --from-git`), watch mode, CI integrations, PR comments.
- AI review of screenshots, auto-drafting the manifest from app code (an agent can do both today through the CLI/MCP, nothing built in).
- App Store screenshot export, compliance passes.
- Semantic/perceptual diffing beyond pixelmatch; per-note custom ignore masks.
- Garbage collection of unreferenced blobs.

## 13. Test strategy

Rule: tests run the real pipeline on real files. No mocks of the file system, the PNG decoder, the differ, the HTTP server or the MCP transport.

**Fixtures.**
- `test/fixtures/revpulse/`: about eight real Revpulse PNGs, committed, in two sets `a/` and `b/` taken from different commits of Revpulse's git history (`git -C ~/Projects/revpulse show <rev>:docs/screens/app/coach-portrait.png`), so there are genuine before/after pairs: some changed, some identical. A script `scripts/pull-revpulse-fixtures.sh` records which commits were used. Include a portrait 1206×2622 RGB file, the 1704×786 RGBA landscape one and a 1080×1080 share card.
- Generated PNGs: tests write real PNG files with pngjs into a temp dir to get exact, known differences: one changed pixel; a change only inside an ignored rect; the same pixels re-encoded at a different compression level (different bytes); a different size.

**Core (Vitest, temp directories).**
- Derivation: the table in section 5.2, using the real file names and the config from section 5.1.
- Snapshot: first round stores blobs once; second run with no changes writes nothing; overwriting one file yields exactly one `changed`; delete → `removed`; new file → `added`; re-encoded file → identical; alias carries a key across a rename; rename hint is produced.
- Diff: classes `identical`/`minor`/`changed`, ignore rects, bbox correctness, on both generated and Revpulse pairs.
- Notes: every legal transition, every illegal one rejected, status/event mismatch rejected, invalid hand-edited file is not overwritten, two processes writing concurrently (spawn two real CLI processes 20 times) lose no event.
- Queue: each check state in section 6.3 from a real two- or three-round workspace; explained vs unexpected changes, including `affects`; acks; done/`--strict` exit code.
- Coverage: `screens` + `require` against the fixture set.

**CLI.** Spawn the built binary against a temp workspace; assert on stdout, exit codes and the files on disk.

**MCP.** Start `shotloop mcp` as a child process and drive it with the SDK's real stdio client: list, claim, fix, snapshot, image content from `get_note`. Assert the resulting `feedback.json`.

**UI (Playwright, real server, temp workspace).** One full-loop scenario: open the viewer, draw a box, save → note is in `feedback.json`; run `shotloop notes fix` in a child process → the page updates by SSE; overwrite the screenshot and snapshot → queue shows the note as `ready`; approve with `A` → file says `approved`; overwrite a second file with no note → it appears under unexpected changes; Accept → ack on disk; Board shows a red cell for a declared missing state.

**Dogfood (opt-in).** `REVPULSE_DIR=~/Projects/revpulse npm run test:dogfood` snapshots all 49 live screenshots into a temp workspace using the section 5.1 config and asserts: 49 shots, no key collisions, and the coverage gaps the brainstorm recorded (no error shots for Faults, Settings and Drive detail). Skipped when the variable is unset. It never writes inside the Revpulse repo.

## 14. Acceptance (definition of done for the MVP)

Run against Revpulse from a separate workspace directory, with no change to the Revpulse repo:

1. `shotloop init --source ~/Projects/revpulse/docs/screens && shotloop snapshot` produces round 1 with 49 shots.
2. `shotloop serve`: the Coverage preset shows red cells for the missing error and empty states.
3. Three notes are drawn in the viewer and appear in `.review/feedback.json`.
4. Claude Code, through MCP, lists the notes, marks two fixed with summaries and files; the UI updates live.
5. Revpulse's own UI tests are rerun; `shotloop snapshot` makes round 2.
6. The queue shows the two fixes as `ready` (or `unchanged` if a fix did not land), any other changed screen under unexpected changes, and the missing states.
7. Approve one, reopen one with a reason; the reopened note is back in the agent's `list_notes`.
8. `shotloop status --strict` exits 1 until everything is resolved, then 0.

## 15. Suggested build order

1. Core: config + derivation + scan + blobs + rounds + diff (with the fixtures and tests).
2. Core: notes, queue, coverage. CLI on top. At this point the loop works headless.
3. MCP server.
4. HTTP server + UI: viewer and compare first, then queue, then board.
5. Dogfood on Revpulse; fix what hurts; write the README and the format spec page.

## 16. Decisions most worth a second look

1. **No canvas and no flow view in the MVP.** The brainstorm's headline was a "Figma-like canvas with a third dimension"; the MVP is a pivot grid plus a check queue. The pivot (across/down/stack with any tag) is in; pan/zoom and arrows are not.
2. **Agents cannot approve.** Approve, reopen, dismiss and ack exist only in the UI.
3. **Image blobs are gitignored by default.** Notes and round indexes are committed; the images stay local unless the user opts in.
4. **Regex rules for filename-derived tags.** Powerful and stack-neutral, but less friendly than a `{screen}-{state}` template. The `<screen>--<state>` convention and the manifest are the friendly paths.
5. **Every pixel change is surfaced** (no "ignore below X%" default). Safer for the stated pain, noisier if a capture script is not deterministic.
