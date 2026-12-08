# App Review Canvas: brainstorm notes (2026-11-27)

Working name only. Status: design written 2026-11-29 (see section 7); nothing is built yet.

## 1. The problem (in the owner's words)

- "States getting missed, empty and error screens never reviewed."
- "The back and forth of going through the app, feedback and then missing something."
- Wanted: a Figma-like canvas for reviewing every screen and modal of an app, with a **third dimension** for organising screens in a better way than a flat board, plus a way to **see the UI flows**.

### Evidence from a real project (Revpulse iOS, `~/Projects/revpulse`)

- Feedback came as "the UI looks lame and half effort, make it look like a 9". Session notes record "Screenshots had no titles; the agent never looked". Problems were caught late: an empty bottom band, a ring that came out as a solid donut, captions showing "—", stretched tiles.
- 49 screenshots exist in `docs/screens/`, but state coverage is patchy and nothing shows the gaps:
  - Empty state: only Drives (`drives-empty.png`) and onboarding prices.
  - Error state: only Coach (`coach-connection-failed.png`). No error shots for Faults, Settings or Drive detail.
  - Dark mode: only the share screens.
  - Large text (AX3): only Coach, Drives and two onboarding screens.
- The sample data wasn't fixed, so some screenshots changed between runs and before/after comparisons stopped meaning anything.

## 2. Earlier steps in this conversation (still valid)

1. **Script the screenshots** with a UI test that walks every screen and state using fixed sample data. Rerunnable, so before/after is free. The same script can produce App Store screenshots later.
2. **Capture states, not just pages:** empty, loading, error, long text, no permission, dark mode, largest text size.
3. **Name files so they point back to code:** `<flow>-<step>-<screen>--<state>.png`, plus the source file for each screen.
4. **Review board** (option 2): open the screenshot folder, draw boxes and pins, tag each note (spacing / copy / flow / redesign / bug), attach a redesign image, export `feedback.json`. After a fix round it shows before/after per note, and the owner approves or reopens each one.
5. **Mark-up from the running app** (option 3): shake the phone in a debug build, mark up the screen, and the note lands in the same feedback store. This catches animation and interaction problems that a still screenshot can't show. Prior art: PinpointKit.

## 3. Prior art found

### Point at UI and send it to an agent (web only)
- [Agentation](https://raw.githubusercontent.com/benjitaylor/agentation/main/README.md): click elements and leave notes, with an MCP server where the agent marks each note in progress and then fixed. The best model for the note lifecycle. Web only, and the license is unclear (PolyForm Shield vs MIT, sources disagree).
- [React Grab](https://www.mintlify.com/aidenybai/react-grab/integrations/claude-code): hover to copy an element's source and component, with an "Edit with Claude Code" action. React only.
- [ZingIt](https://github.com/DanWahlin/zingit) (MIT), onUI (GPL-3.0, browser extension with a local MCP server), [Snap](https://github.com/adjective-rob/snap) (screen mark-up sent to Claude Code).

### In-app feedback on iOS
- [PinpointKit](https://github.com/Lickability/PinpointKit) (about 1.1k stars, needs no server), [Buglife-iOS](https://github.com/Buglife/Buglife-iOS). Built for human bug reports, not agent work queues. Older projects, so maintenance needs checking.

### Canvas libraries
- [tldraw](https://github.com/tldraw/tldraw): the best canvas SDK, but [source-available and needs a commercial licence for production](https://ossalt.com/guides/tldraw-vs-excalidraw-2026). **A problem if the tool is published.**
- [Excalidraw](https://openalternative.co/alternatives/excalidraw) (MIT): its hand-drawn look fights a polished review tool.
- [xyflow / React Flow](https://gist.github.com/dep/358119b65206f7a2b16a6b971a824453) (MIT): nodes and arrows, a natural fit for flows.
- Penpot (open-source Figma alternative): a whole design app, too heavy to modify.

### User-flow tools
- [Wireflow](https://sourceforge.net/projects/wireflow.mirror/) (MIT, diagram boxes, not screenshots). [OpenFlowKit](https://docsearch.algolia.com/mcp/docs/repo/vrun-design/openflowkit) (general diagramming). Overflow (screens with arrows, closed source).

**Conclusion:** no tool combines screens, flows, states, coverage gaps and an agent-readable feedback loop. Building it is justified.

## 4. Core idea so far

**Every screenshot is a point with tags; the canvas is a pivot view over those tags.**

Each capture records tags such as `screen`, `flow`, `step`, `state`, `theme`, `textSize`, `device`, `locale`, `userType` and `round`, plus its source file. The canvas lets you pick which tag runs **across**, which runs **down** and which is **stacked** (the third dimension, flipped through or fanned out), plus filters. Examples:

| Across | Down | Stack | What you see |
|---|---|---|---|
| flow step | flow | state | Flow map; each screen card flips through its states (the default) |
| state | screen | theme | Coverage grid: every screen in every state, light and dark stacked |
| round | screen | — | History: how each screen changed across review rounds |
| device | screen | textSize | Layout stress test: small phone vs large, normal vs AX3 |

- **Flow view** is a special layout: screens are nodes and transitions are arrows (from the capture script or declared), on React Flow or a similar library.
- **Missing states are visible.** Each screen declares which states apply to it (Faults: filled, empty, error). A declared state with no screenshot is a red placeholder, never an absent file.
- **Notes outlive rounds.** A note stays open until a newer screenshot of the same screen and state is approved against it.

### Answer: can the dimensions be dynamic and interchangeable?
Yes, that's what the tag/pivot model gives you. Any tag can go on any axis, and new tags (such as `userType: pro/free` or `locale: ta-IN`) need no code changes. Two cautions:
1. **Combinations explode.** 15 screens × 6 states × 2 themes × 3 text sizes is 540 shots. So required coverage is declared per screen (which states apply), and some dimensions are sampled ("dark mode for every screen in filled state only") instead of crossed with everything.
2. **Stacking needs matching identities.** Two screenshots stack only if they share the same screen and a known state. The capture script has to tag consistently, which is why tags come from code, not from file names typed by hand.

## 5. Answer: what would the new workflow be?

1. **Set up (once):** add the capture package to the app. Declare screens, their states and fixed sample data in a small manifest. An agent can draft this from the code by reading the navigation and views.
2. **Capture:** one command runs the simulator through every screen × state and writes a round folder with screenshots plus `manifest.json` (tags, source file, flow edges).
3. **Review:** open the canvas. Missing states are red. Pin and box notes, tag them, attach redesign frames. Notes from shaking the phone arrive in the same queue.
4. **Hand off:** an agent (Claude Code, Cursor, and so on) reads open notes through MCP or `feedback.json`, fixes them and marks each one "fixed, pending check" with the file it changed.
5. **Recapture and verify:** the next round shows before/after for every note. Approve or reopen each. The round is done when there are no open notes and no missing states.
6. **Ship:** the same capture produces the App Store screenshots. A later compliance pass can reuse the manifest.

## 6. Answer: how could it be published?

- **Pick licence-safe foundations from day one:** React Flow (MIT) plus our own canvas layer. Avoid tldraw unless a hosted paid tier would cover its licence.
- **An open file format is the moat, not the UI.** Publish the `manifest.json` / `feedback.json` spec so anyone can write a capture adapter. iOS (XCUITest) first, then web (Playwright, which is easy), Android (Espresso / Compose) and Flutter.
- **Pieces to ship:**
  - `npx <name>`: a local CLI plus web canvas that reads a folder. Fully open source (MIT or Apache-2.0).
  - Swift package: capture helpers plus shake-to-annotate in debug builds.
  - MCP server: lets agents read notes, claim them, mark them fixed and request a recapture. "Agent-native design review" is the hook that Figma and Overflow lack.
  - Later and optional: a hosted version for teams (shared rounds, comments, sign-off), open-core style.
- **Dogfood on Revpulse,** then launch with a before/after demo built from a real app's gaps (the empty/error coverage grid is the visual that sells it).
- **Check before committing to a name or launch:** existing products in this exact gap, the Agentation licence, and whether app builders want local-first or hosted.

## 6a. Owner's clarification questions and decisions (2026-11-27)

Questions the owner asked, with short answers (details in sections 4–6):

1. **"If I want to publish it, how can I approach it? Many app builders feel this frustration."**
   Build only on permissively licensed foundations (React Flow is MIT; tldraw needs a commercial licence for production). Publish the file format as an open spec so others can add capture for web, Android and Flutter, with iOS first. Ship three pieces: a command-line tool with the local canvas, a Swift package for capture and shake-to-annotate, and a server that lets coding agents read and update notes (what Figma and Overflow don't have). A hosted version for teams can come later. Before launch, try it on a real app, then check for direct competitors and confirm the name.
2. **"What would the new workflow be? How will users use it?"**
   Set up once (list screens, states and sample data; an agent can draft this from the code), then one command captures every screen in every state. Review on the canvas, where gaps are red; notes from shaking the phone join the same queue. An agent fixes open notes and marks each one fixed. Capture again, approve or reopen each note against its before/after, and the round is done when no notes are open and no states are missing. The same capture produces the App Store screenshots.
3. **"Can we make dimensions dynamic and interchangeable?"**
   Yes. Each screenshot carries tags; the canvas is a pivot view where any tag can run across, down or stacked as the third dimension. Adding a tag needs no code. Cautions: combinations explode (15 screens × 6 states × 2 themes × 3 text sizes = 540 shots), so each screen lists the states that apply and some dimensions are sampled; stacking needs the capture script to tag consistently.

Decisions:
- This is now its own project, in this repo. Revpulse work is left as is; the owner continues from here.
- Placeholder name "app-review-canvas"; the real name is still open.
- Docs only so far. Nothing built and nothing committed yet.

## 7. Open questions (all answered 2026-11-29)

The owner delegated the remaining decisions. Answers live in the design doc: [superpowers/specs/2026-11-29-app-review-canvas-design.md](superpowers/specs/2026-11-29-app-review-canvas-design.md) (section 2 unless noted).

1. **Where the back-and-forth hurts most.** *Answered by the owner: checking afterwards that each fix landed.* So the first build is the review loop (notes that persist, before/after per note, approve or reopen, unexpected changes, missing states), not the capture script. Design doc sections 1 and 6.
   - Recon: Revpulse already has scripted screenshot UI tests (`AppUITests/OnboardingScreenshotUITests.swift`, `AppScreenshotUITests.swift`, `ModalScreenshotUITests.swift`) using a replay transport. They write to `docs/screens/` and overwrite it on every run, so there are no rounds and no history. The tool's `snapshot` command turns each run into a round and matches screenshots across rounds by path.
2. **Product name.** Working name Shotloop (package and binary `shotloop`); alternates Shotproof, Pinproof. On-disk names (`.review/`, `review.config.json`) do not contain the product name.
3. **Revpulse as the dogfood app.** Yes, read-only: first workspace and source of test fixtures, with the workspace kept outside the Revpulse repo.
4. **Local-first or hosted.** Local-first only; no hosted tier in the MVP.
5. **Figma.** Neither import nor replace. Notes can carry reference images and URLs (including Figma links); no Figma API.
6. **Flow edges.** Declared in the optional manifest (`edges`). Stored in format v1, not rendered in the MVP (no flow view yet).

Also decided there: stack-agnostic input (a folder of PNGs plus an optional manifest, tags derived from file names by rules), the round and note formats, CLI, MCP tools, UI screens, tech stack, what is out of the MVP, and the test strategy.

## 8. Next step

Done: open questions answered, approach chosen, design doc written (see section 7). Next: write the implementation plan from the design doc, then build.
