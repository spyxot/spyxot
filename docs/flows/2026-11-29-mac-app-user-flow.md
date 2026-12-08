# Shotloop for Mac: full user flow (example: Revpulse, iOS)

Status: draft for review. Covers both starting points: a project that already has
screenshot tests, and one with no screenshots at all.

```text
 SHOTLOOP FOR MAC: FULL USER FLOW            example project: Revpulse (iOS)
 ═════════════════════════════════════════════════════════════════════════════

 ⓪ INSTALL (once per Mac)
 ┌───────────────────────────────────────────────┐
 │ Download Shotloop.app ▸ drag to Applications  │
 │ First launch asks for:                        │
 │  • Screen Recording  (for hotkey capture)     │
 │  • Connect your agent: Claude Code / Cursor / │
 │    Codex  ▸ adds the Shotloop MCP server      │
 └──────────────────────┬────────────────────────┘
                        ▼
 ① OPEN PROJECT
 ┌───────────────────────────────────────────────┐
 │ Open project ▸ ~/Projects/revpulse            │
 │ (or drag the folder onto the window)          │
 └──────────────────────┬────────────────────────┘
                        ▼
 ┌───────────────────────────────────────────────┐
 │ Detect                                        │
 │  • iOS app, Xcode scheme "App"                │
 │  • Screenshot tests?   • Screenshot folder?   │
 └───────┬──────────────────────────────┬────────┘
         │ found                        │ none
         ▼                              ▼
 ┌────────────────────────────┐  ┌────────────────────────────────────────┐
 │ AppScreenshotUITests,      │  │ No screenshots, no UI test target      │
 │ Onboarding…, Modal…        │  │                                        │
 │ write to docs/screens/     │  │ How do you want to start?              │
 │ 49 PNGs                    │  │  [ By hand, 2 min ] [ With AI, ~20 min ]│
 │                            │  └──────┬──────────────────────┬──────────┘
 │ Use as capture command?    │         │ by hand              │ with AI
 │ [ Yes ]                    │         ▼                      ▼
 └─────────────┬──────────────┘  ┌─────────────────┐  ┌──────────────────────┐
               │                 │ Boot Simulator, │  │ ✦ Agent reads App/   │
               │                 │ build and run;  │  │ PLAN, nothing        │
               │                 │ status bar      │  │ changed yet:         │
               │                 │ pinned 9:41     │  │  screens found       │
               │                 │                 │  │  states + how to     │
               │                 │ ⌃⌥S ▸ card,     │  │   reach each one     │
               │                 │ name it:        │  │   (launch args,      │
               │                 │ [drives][empty] │  │   replay fixtures)   │
               │                 │ (autocomplete)  │  │  files to add/change │
               │                 └────────┬────────┘  │   (#if DEBUG only)   │
               │                          │           │ [Review diff]        │
               │                          │           │ [Approve]            │
               │                          │           └──────────┬───────────┘
               │                          │                      ▼ approved
               │                          │           ┌──────────────────────┐
               │                          │           │ Agent writes the     │
               │                          │           │ test + hooks, runs   │
               │                          │           │ xcodebuild test,     │
               │                          │           │ fixes until green    │
               │                          │           │ Unreachable states   │
               │                          │           │ ▸ left as hotkey     │
               │                          │           │   slots              │
               │                          │           └──────────┬───────────┘
               └─────────────┬────────────┴──────────────────────┘
                             ▼
 ② DECLARE WHAT SHOULD EXIST
 ┌───────────────────────────────────────────────────────────────────────┐
 │ Screens & states                            [ ✦ Draft with AI ]       │
 │  coach         default · connecting · connection-failed · live-data   │
 │  drives        default · empty · error                                │
 │  drive-detail  default · scrolled · error                             │
 │  faults        default · empty · error                                │
 │  settings      default · error                                        │
 │  onboarding    01 welcome … 16 demo-coach                             │
 │  share         card · photo · video   (1x1, 9x16)                     │
 │ Rules:  every default state also needs textSize = ax3                 │
 │ Depth:  Z = theme [dark, light]                                       │
 └──────────────────────────────────┬────────────────────────────────────┘
   ✦ the agent proposes; you edit. Saved to review.config.json (committed)
                                    ▼
 ③ SNAPSHOT ▸ ROUND 1
 ┌───────────────────────────────────────────────────────────────────────┐
 │ Runs the capture command (or takes the hand shots as they are)        │
 │ Stores every image once by content hash ▸ .review/rounds/0001.json    │
 └──────────────────────────────────┬────────────────────────────────────┘
                                    ▼
 ④ BOARD: what exists, what's missing
 ┌───────────────────────────────────────────────────────────────────────┐
 │ shotloop  Round 1   X state ▾ ⇄ Y screen ▾  Z theme [dark|light]  ⓻8  │
 │                                                                       │
 │                 default   empty      error      scrolled              │
 │  drives         ▣▣        ▣          ┆MISSING┆                        │
 │  drive-detail   ▣                    ┆MISSING┆  ▣                     │
 │  faults         ▣         ┆MISSING┆  ┆MISSING┆                        │
 │  settings       ▣                    ┆MISSING┆                        │
 │                                                                       │
 │  ▣ shot   ▣▣ stack (Z layers)   ┆MISSING┆ red gap   (blank) not       │
 │                                                     declared          │
 │  ⌥/⌘-drag orbit · scroll pan · ⌘-scroll zoom · 0 reset view           │
 └──────────────────────────────────┬────────────────────────────────────┘
                                    ▼
 ⑤ RESOLVE EACH RED GAP: click the slot
 ┌───────────────────────────────────────────────────────────────────────┐
 │ faults / error                                         MISSING        │
 │ [ Arm hotkey ]  [ Make repeatable ✦ ]  [ Drop file ]  [ Not needed… ] │
 └──────┬─────────────────┬──────────────────┬───────────────┬───────────┘
        ▼                 ▼                  ▼               ▼
 ┌─────────────┐  ┌────────────────┐  ┌─────────────┐  ┌──────────────────┐
 │ A. HOTKEY   │  │ B. SCRIPT      │  │ C. FILE     │  │ D. NOT NEEDED    │
 │ Put the app │  │ Agent adds a   │  │ Drag a PNG  │  │ Why? (optional)  │
 │ in that     │  │ replay fixture │  │ onto the    │  │ "reads cached    │
 │ state in    │  │ "obd-read-     │  │ slot        │  │  data, can't     │
 │ Simulator,  │  │ fails" + test  │  │             │  │  fail"           │
 │ press ⌃⌥S   │  │ step; shows    │  │             │  │ ▸ slot turns     │
 │ ▸ window    │  │ the diff,      │  │             │  │   grey ╌n/a╌     │
 │ lands in    │  │ waits for OK   │  │             │  │ ▸ saved in       │
 │ the slot    │  │                │  │             │  │   config, with   │
 │             │  │                │  │             │  │   author + date  │
 │ manual each │  │ repeats every  │  │ manual      │  │ ▸ undo: click,   │
 │ round       │  │ round          │  │             │  │   "Needed after  │
 │             │  │                │  │             │  │   all"           │
 └──────┬──────┘  └───────┬────────┘  └──────┬──────┘  └────────┬─────────┘
        └─────────────────┴────────┬─────────┴──────────────────┘
                                   ▼
                   ┌───────────────────────────────┐
                   │ Snapshot (automatic when the  │
                   │ capture finishes) ▸ board     │
                   │ updates                       │
                   └───────────────┬───────────────┘
                                   ▼
 ⑥ REVIEW: notes on the screens
 ┌───────────────────────────────────────────────────────────────────────┐
 │ Click a card ▸ B box / P pin / whole screen ▸ type ▸ kind ▸ Save      │
 │ Optional: attach a reference image or a Figma link                    │
 │                                                                       │
 │  N1  drives/empty     "Dead band under the CTA"         spacing  open │
 │  N2  coach/default    "Ring renders as a donut"         bug      open │
 │  N3  faults/default   "Caption shows — with no data"    copy     open │
 │                                                                       │
 │ Saved to .review/feedback.json (committed, readable by any agent)     │
 └──────────────────────────────────┬────────────────────────────────────┘
                                    ▼
 ⑦ HAND OFF TO YOUR AGENT
 ┌───────────────────────────────────────────────────────────────────────┐
 │ You (in Claude Code): "fix the open shotloop notes"                   │
 │                                                                       │
 │ Agent ▸ list_notes                                                    │
 │       ▸ get_note N1  (sees the cropped box + source file)             │
 │       ▸ claim N1 ▸ edits App/Drives/DrivesEmptyView.swift             │
 │       ▸ mark_fixed N1 "removed the fixed 120pt spacer"                │
 │       ▸ … N2 CoachRing.swift, N3 FaultsView.swift                     │
 │                                                                       │
 │ Board updates live:  N1 N2 N3  ● fixed, pending check                 │
 │ (agents can claim, fix, comment; only you approve or reopen)          │
 └──────────────────────────────────┬────────────────────────────────────┘
                                    ▼
 ⑧ RECAPTURE ▸ ROUND 2
 ┌───────────────────────────────────────────────────────────────────────┐
 │ Script path: [ Recapture ] runs the screenshot tests                  │
 │              (or the agent runs them itself and calls snapshot)       │
 │ Hotkey path: the board lists only the slots whose note is fixed       │
 │ ▸ Snapshot ▸ Round 2, compared pixel by pixel with round 1            │
 └──────────────────────────────────┬────────────────────────────────────┘
                                    ▼
 ⑨ CHECK (Review button)
 ┌───────────────────────────────────────────────────────────────────────┐
 │ TO CHECK                                                              │
 │  N1 drives/empty    ● Ready      changed inside your box  [Check ▸]   │
 │  N2 coach/default   ● Unchanged  marked fixed, same pixels            │
 │  N3 faults/default  ● Elsewhere  changed, not where you pointed       │
 │ UNEXPECTED (changed, no note explains it)                             │
 │  app/settings       changed 4.6%                   [Accept] [Note]    │
 │ MISSING                                                               │
 │  settings/error · drive-detail/error               [Resolve ▸]        │
 │                                                                       │
 │ Check ▸ ┌─ before: round 1 ─┐ ┌─ after: round 2 ─┐                    │
 │         │   ┌╌╌╌╌╌┐         │ │   ┌╌╌╌╌╌┐        │  side-by-side      │
 │         │   ╎ N1  ╎         │ │   ╎ N1  ╎        │  slider · blink    │
 │         │   └╌╌╌╌╌┘         │ │   └╌╌╌╌╌┘        │  diff              │
 │         └───────────────────┘ └──────────────────┘                    │
 │         A approve · R reopen (with a reason) · J/K next/previous      │
 └──────────────────────────────────┬────────────────────────────────────┘
                                    ▼
                 ┌─────────────────────────────────────┐
                 │ Every note approved or dismissed,   │
                 │ no unexpected change, no red gap?   │
                 └───────┬─────────────────────┬───────┘
                       no│                     │yes
                         ▼                     ▼
        ┌──────────────────────────┐   ┌──────────────────────────────┐
        │ Reopened notes (N2, N3)  │   │ ROUND DONE ✓                 │
        │ go back to the agent     │   │ grey n/a slots stay visible  │
        │ with your reason         │   │ with their reasons           │
        │ ▸ back to ⑦              │   │ `shotloop status --strict`   │
        └──────────────────────────┘   │ exits 0 (usable in CI)       │
                                       └──────────────────────────────┘

 ─────────────────────────────────────────────────────────────────────────────
  ANY TIME: UPGRADE HAND CAPTURE TO A SCRIPT
 ┌───────────────────────────────────────────────────────────────────────┐
 │ Board ▸ "Make repeatable" ▸ the agent uses your named cards (screen + │
 │ state + screenshot) as the spec for the test it writes ▸ same plan,   │
 │ diff and approve steps as ① "With AI" ▸ from then on, ⑧ is one click  │
 └───────────────────────────────────────────────────────────────────────┘
```

## Where things live

| What | Where | In git |
|---|---|---|
| Screens, states, rules, n/a decisions | `review.config.json` | yes |
| Notes and their history | `.review/feedback.json` | yes |
| Round records | `.review/rounds/NNNN.json` | yes |
| Screenshot images | `.review/blobs/` | no (local by default) |
| Capture code the agent writes | the app's own UI test target and `#if DEBUG` hooks | yes, after you approve the diff |
