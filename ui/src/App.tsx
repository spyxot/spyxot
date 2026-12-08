import { useEffect, useMemo, useRef } from "react";
import { api } from "./api";
import { buildBoard, usesRoundAxis } from "./board";
import { AxisBar, Menu } from "./canvas/AxisBar";
import { DockWorkspace, dock } from "./Dock";
import { Kbd } from "./components/bits";
import { isTypingTarget, relTime } from "./lib";
import { type Frame, frameId, href, latestFrame, useRoute } from "./route";
import { connectLive, useStore } from "./store";

function Logo() {
  return <img src="/icon.svg" width="24" height="24" alt="" aria-hidden="true" className="logo" />;
}

function SnapshotButton() {
  const busy = useStore((s) => s.snapshotting);
  const run = async () => {
    const st = useStore.getState();
    st.setSnapshotting(true);
    try {
      const r = await api.snapshot();
      if (!r.written) st.toast(r.reason ?? `No changes since round ${r.round}`);
      else {
        const s = r.summary;
        const parts = [
          s.changed.length && `${s.changed.length} changed`,
          s.minor.length && `${s.minor.length} minor`,
          s.added.length && `${s.added.length} added`,
          s.removed.length && `${s.removed.length} removed`,
        ].filter(Boolean);
        st.toast(`Round ${r.round} taken${parts.length ? `: ${parts.join(", ")}` : ""}`, "good");
      }
      await st.refresh();
    } catch (e) {
      st.toast((e as Error).message, "bad");
    } finally {
      st.setSnapshotting(false);
    }
  };
  return (
    <button type="button" className="btn btn-primary btn-sm" onClick={run} disabled={busy} title="Freeze the source folders as a new round">
      {busy ? <span className="spinner" aria-hidden="true" /> : null}
      {busy ? "Taking snapshot" : "Snapshot"}
    </button>
  );
}

/** With capture set up, one button recaptures every screen and makes the round; progress comes from the server. */
function CaptureButton() {
  const running = useStore((s) => s.state?.capture.running ?? null);
  const runningId = running?.run ?? null;
  const prev = useRef<string | null>(null);
  // When a run ends, say how it went.
  useEffect(() => {
    const was = prev.current;
    prev.current = runningId;
    if (!was || runningId) return;
    void (async () => {
      const st = useStore.getState();
      // The run may have been started here or by the agent's CLI: judge it by the state, not by who started it.
      const last = await api.lastCapture().catch(() => null);
      await st.refresh();
      const now = useStore.getState().state;
      const cap = now?.capture.last;
      const round = now?.latest?.round ?? null;
      if (last?.run === was && last.error) st.toast(last.error, "bad");
      else if (!cap || cap.run !== was) return;
      else if (round === null) st.toast(cap.ok ? "Captured, but no round was made" : "Capture failed: no round was made", "bad");
      else if (cap.stale) st.toast(`Round ${round} taken · ${cap.stale} screen${cap.stale === 1 ? "" : "s"} not recaptured`, "bad");
      else if (last?.run === was && !last.written) st.toast(`Captured · no changes since round ${round}`);
      else st.toast(`Round ${round} captured`, "good");
    })();
  }, [runningId]);
  const start = async () => {
    const st = useStore.getState();
    try {
      await api.capture();
      await st.refresh();
    } catch (e) {
      st.toast((e as Error).message, "bad");
    }
  };
  return (
    <button
      type="button"
      className="btn btn-primary btn-sm"
      onClick={start}
      disabled={!!running}
      data-testid="capture"
      title={running ? `Step ${running.index} of ${running.total}: ${running.step}` : "Recapture every screen and make a new round"}
    >
      {running ? <span className="spinner" aria-hidden="true" /> : null}
      {running ? (running.phase === "saving" ? "Saving round" : `Capturing ${running.index}/${running.total}`) : "Capture"}
    </button>
  );
}

/** Shown when the last capture missed screens: what failed, and the brief the agent works from. */
function CaptureNotice() {
  const last = useStore((s) => s.state?.capture.last ?? null);
  if (!last || (last.ok && !last.stale)) return null;
  const failed = last.steps.filter((s) => s.status === "failed");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(last.brief ?? "");
      useStore.getState().toast("Fix brief copied", "good");
    } catch {
      useStore.getState().toast(`Copy failed; the brief is at ${last.briefPath}`, "bad");
    }
  };
  return (
    <Menu
      className="menu-right capture-notice"
      testid="capture-notice"
      title="The last capture missed some screens"
      label={<span className="notice-label">{last.stale ? `${last.stale} not recaptured` : "Capture failed"}</span>}
    >
      {() => (
        <div className="notice-body">
          <p className="notice-title">Last capture had problems</p>
          <ul className="notice-steps">
            {failed.map((s) => (
              <li key={s.name}>
                <span className="mono">{s.name}</span>{" "}
                {s.reason === "no_files" ? "ran but wrote no screenshots" : s.reason === "timeout" ? "timed out" : s.reason === "spawn" ? "could not start" : "failed"}
                {s.kind ? <span className="notice-kind">{s.kind === "environment" ? "machine" : "code"}</span> : null}
              </li>
            ))}
          </ul>
          {last.stale ? <p className="notice-text">{last.stale} screen{last.stale === 1 ? " keeps its" : "s keep their"} previous image, marked “not recaptured” on the board.</p> : null}
          <p className="notice-text">Your agent sees the details with <span className="mono">spyxot status</span> and fixes them on its next run.</p>
          {last.brief ? (
            <button type="button" className="btn btn-sm" onClick={copy}>
              Copy fix brief
            </button>
          ) : null}
        </div>
      )}
    </Menu>
  );
}

function ThemeToggle() {
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const next = theme === "dark" ? "light" : "dark";
  return (
    <button type="button" className="btn btn-icon btn-ghost" onClick={() => setTheme(next)} aria-label={`Switch to ${next} theme`} title={`Switch to ${next} theme`}>
      {theme === "dark" ? (
        <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3.2" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
      ) : (
        <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 9.6A5.8 5.8 0 0 1 6.4 2.5a5.8 5.8 0 1 0 7.1 7.1z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /></svg>
      )}
    </button>
  );
}

/** The one bar above the canvas: brand and round, the three axes in the middle, theme and snapshot on the right. */
function TopBar({ children }: { children?: React.ReactNode }) {
  const state = useStore((s) => s.state);
  const latest = state?.latest;
  return (
    <header className="topbar">
      <a className="brand" href={href.home()}>
        <Logo />
        <span>spyxot</span>
      </a>
      <div className="topbar-round" data-testid="round">
        {latest ? (
          <span className="round-no" title={`Taken ${relTime(latest.createdAt)}, ${new Date(latest.createdAt).toLocaleString()}`}>Round {latest.round}</span>
        ) : state ? (
          <span className="round-label">No rounds yet</span>
        ) : null}
      </div>
      {children}
      <div className="topbar-right">
        <CaptureNotice />
        <PanelsMenu />
        <ThemeToggle />
        {state?.capture.configured ? <CaptureButton /> : <SnapshotButton />}
      </div>
    </header>
  );
}

/** Bring back the comments, or put every panel back where it started. (The viewer comes and goes with the selection.) */
function PanelsMenu() {
  return (
    <Menu className="menu-right" label="Panels" title="Show panels or reset their layout" testid="panels-menu">
      {(close) => (
        <div className="menu-pad">
          {(
            [
              ["Comments", () => dock.showComments()],
              ["Reset layout", () => dock.reset()],
            ] as [string, () => void][]
          ).map(([label, fn]) => (
            <button
              type="button"
              role="menuitem"
              key={label}
              onClick={() => {
                fn();
                close();
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </Menu>
  );
}

const KEYS: [string, string][] = [
  ["Click", "Open a screen in the viewer (any card in Z, earlier rounds too)"],
  ["Shift or Cmd + click", "Add or remove a screen from the selection"],
  ["Shift + drag", "Select every screen in a box"],
  ["B  P", "In the viewer: draw a box or drop a pin to comment"],
  ["←  →", "In the viewer: previous or next selected screen"],
  ["V", "In the viewer: back to selecting"],
  ["[  ]", "Previous or next Z layer, on every stack"],
  ["Alt + scroll", "Step through Z layers"],
  ["Space + drag", "Pan"],
  ["Alt or Cmd + drag", "Rotate the board in 3D"],
  ["Drag a panel's tab", "Tab it with another panel, or dock it beside, above or below one"],
  ["0", "Reset view: flat and fitted"],
  ["Scroll", "Pan"],
  ["Ctrl or Cmd + scroll", "Zoom at the pointer (pinch works too)"],
  ["+  −", "Zoom in or out"],
  ["Shift 1", "Fit everything"],
  ["Shift 2", "Zoom to the selected card"],
  ["Shift 0", "Zoom to 100%"],
  ["Double-click", "Zoom the board to a card"],
  ["Cmd or Ctrl + Enter", "Post the comment"],
  ["Esc", "Cancel the comment, then the tool, then clear the selection"],
];

function Help() {
  const open = useStore((s) => s.help);
  const setHelp = useStore((s) => s.setHelp);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      if (e.key === "?") setHelp(!useStore.getState().help);
      else if (e.key === "Escape" && useStore.getState().help) setHelp(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setHelp]);
  if (!open) return null;
  return (
    <div className="sheet-scrim is-fixed" onPointerDown={(e) => e.target === e.currentTarget && setHelp(false)}>
      <div className="help" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">
        <h2>Keyboard</h2>
        <dl>
          {KEYS.map(([k, v]) => (
            <div key={k}>
              <dt><Kbd>{k}</Kbd></dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}

function Toasts() {
  const toasts = useStore((s) => s.toasts);
  const dismiss = useStore((s) => s.dismissToast);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <button type="button" key={t.id} className={`toast toast-${t.tone}`} onClick={() => dismiss(t.id)}>
          {t.text}
        </button>
      ))}
    </div>
  );
}

function Workspace() {
  const state = useStore((s) => s.state)!;
  const rounds = useStore((s) => s.rounds);
  const view = useStore((s) => s.view);
  const ensureRounds = useStore((s) => s.ensureRounds);
  const route = useRoute();
  const usesRound = usesRoundAxis(view);
  useEffect(() => {
    if (usesRound) void ensureRounds();
  }, [usesRound, ensureRounds, state.rounds.length]);

  const board = useMemo(() => buildBoard(state, rounds, view), [state, rounds, view]);

  // The selection: the routed card(s), or a comment's screen plus any screens it applies to.
  let selected: Frame[] = [];
  let selectedNote: string | null = null;
  if (route.name === "card") selected = route.frames;
  else if (route.name === "note") {
    selectedNote = route.id;
    const n = state.notes.find((x) => x.id === route.id);
    if (n) selected = [n.shot, ...n.affects.filter((k) => k !== n.shot)].map(latestFrame);
  }
  const selectedIds = selected.map(frameId).join("\n");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stableSelected = useMemo(() => selected, [selectedIds]);

  return (
    <>
      <TopBar>
        <AxisBar board={board} state={state} />
      </TopBar>
      <div className="stage">
        <DockWorkspace board={board} state={state} selected={stableSelected} selectedNote={selectedNote} />
      </div>
    </>
  );
}

export function App() {
  const state = useStore((s) => s.state);
  const error = useStore((s) => s.error);
  const live = useStore((s) => s.live);

  useEffect(() => {
    void useStore.getState().refresh();
    return connectLive();
  }, []);

  return (
    <div className="app" data-live={live ? "1" : "0"}>
      {state ? null : <TopBar />}
      {error && state ? <div className="banner banner-bad">{error}</div> : null}
      <main className="main">
        {state ? <Workspace /> : <div className="boot">{error ? <p className="boot-error">Cannot reach the spyxot server: {error}</p> : <span className="spinner" aria-label="Loading" />}</div>}
      </main>
      <Toasts />
      <Help />
    </div>
  );
}
