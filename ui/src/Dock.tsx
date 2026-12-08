// The work area as dockable panels (dockview): the board, the screen viewer and the comments. Any panel can be
// tabbed with another, docked beside, above or below one, or floated over the board; the layout is remembered.
import { createContext, useContext, useEffect, useRef, useState } from "react";
import {
  type DockviewApi,
  DockviewDefaultTab,
  type DockviewReadyEvent,
  DockviewReact,
  type IDockviewHeaderActionsProps,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
} from "dockview-react";
import "dockview-react/dist/styles/dockview.css";
import type { Board } from "./board";
import { Canvas } from "./canvas/Canvas";
import { NotesPanel } from "./canvas/NotesPanel";
import { type Frame, frameId, go, href } from "./route";
import type { AppState } from "./types";
import { Viewer } from "./viewer/Viewer";

interface Work {
  board: Board;
  state: AppState;
  selected: Frame[];
  selectedNote: string | null;
}
const WorkContext = createContext<Work | null>(null);
const useWork = (): Work => useContext(WorkContext)!;

const LAYOUT_KEY = "spyxot.layout.v1";
/** Given as the theme (not a class name) so floating panels, which live outside the grid, get it too. */
const THEME = { name: "spyxot", className: "dockview-theme-light spyxot-dock", colorScheme: "light" as const };
const VIEWER_W = 460;
const COMMENTS_W = 320;

function CanvasPanel() {
  const w = useWork();
  return <Canvas board={w.board} state={w.state} selected={w.selected} selectedNote={w.selectedNote} />;
}
function ViewerPanel(p: IDockviewPanelProps) {
  const w = useWork();
  // Hidden (nothing selected, or another tab in front): render nothing, so no full-size screenshots sit in the page.
  // A group restored hidden from a saved layout does not tell its panel, so ask the group too.
  const isShown = () => p.api.isVisible && p.api.group.api.isVisible;
  const [shown, setShown] = useState(isShown);
  useEffect(() => {
    const check = () => setShown(isShown());
    check();
    const ds = [p.api.onDidVisibilityChange(check), p.containerApi.onDidLayoutChange(check)];
    return () => ds.forEach((d) => d.dispose());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.api, p.containerApi]);
  return shown ? <Viewer state={w.state} frames={w.selected} selectedNote={w.selectedNote} /> : null;
}
function CommentsPanel(p: IDockviewPanelProps) {
  const w = useWork();
  const count = w.state.notes.filter((n) => n.status !== "dismissed").length;
  useEffect(() => p.api.setTitle(count ? `Comments · ${count}` : "Comments"), [p.api, count]);
  const first = w.selected[0];
  return <NotesPanel selectedKey={first && first.round === null ? first.key : null} selectedNote={w.selectedNote} />;
}

const components = { canvas: CanvasPanel, viewer: ViewerPanel, comments: CommentsPanel };
const tabComponents = {
  /** The board's tab cannot be closed. */
  fixed: (p: IDockviewPanelHeaderProps) => <DockviewDefaultTab {...p} hideClose />,
  /** Closing the viewer clears the selection, which hides it where it is (so it comes back in the same place). */
  viewer: (p: IDockviewPanelHeaderProps) => <DockviewDefaultTab {...p} closeActionOverride={() => go(href.home(), true)} />,
};

/** Float a docked group over the board, or dock a floating one back at the right. */
function GroupActions(p: IDockviewHeaderActionsProps) {
  const floating = p.api.location.type === "floating";
  return (
    <div className="dock-actions">
      <button
        type="button"
        className="dock-action"
        data-testid={`dock-${floating ? "dock" : "float"}-${p.activePanel?.id ?? "group"}`}
        title={floating ? "Dock this panel" : "Float this panel over the board"}
        aria-label={floating ? "Dock this panel" : "Float this panel"}
        onClick={() => {
          if (floating) p.api.moveTo({ position: "right" });
          else if (p.activePanel) {
            const r = p.containerApi.width;
            p.containerApi.addFloatingGroup(p.activePanel, { position: { top: 56, right: 24 }, width: Math.min(VIEWER_W, r * 0.45), height: Math.max(320, p.containerApi.height - 112) });
          }
        }}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
          {floating ? (
            <path d="M2.5 3.5h11v9h-11zM9.5 3.5v9" fill="none" stroke="currentColor" strokeWidth="1.4" />
          ) : (
            <path d="M5.5 2.5h8v8h-8zM2.5 5.5v8h8" fill="none" stroke="currentColor" strokeWidth="1.4" />
          )}
        </svg>
      </button>
    </div>
  );
}

/** What the rest of the app can ask of the layout (the Panels menu). */
export const dock = {
  api: null as DockviewApi | null,
  showViewer(): void {
    const api = this.api;
    if (!api) return;
    const existing = api.getPanel("viewer");
    if (existing) {
      if (!existing.group.api.isVisible) existing.group.api.setVisible(true);
      return existing.api.setActive();
    }
    // Back as a tab beside the panel it was tabbed with when it was hidden, else between the board and the comments.
    const home = viewerTabbedWith ? api.getPanel(viewerTabbedWith) : undefined;
    viewerTabbedWith = null;
    api.addPanel({
      id: "viewer",
      component: "viewer",
      tabComponent: "viewer",
      title: "Viewer",
      position: home ? { referencePanel: home.id, direction: "within" } : { referencePanel: "canvas", direction: "right" },
      initialWidth: VIEWER_W,
    });
  },
  /** Nothing selected: the viewer goes out of sight but keeps its place (docked, floating or tabbed). */
  hideViewer(): void {
    const v = this.api?.getPanel("viewer");
    if (!v) return;
    if (v.group.panels.length === 1) {
      if (v.group.api.isVisible) v.group.api.setVisible(false);
      return;
    }
    // Tabbed with other panels: hiding the group would hide them too, so take the tab out and remember where it was.
    viewerTabbedWith = v.group.panels.find((x) => x.id !== "viewer")!.id;
    quiet = true;
    v.api.close();
    quiet = false;
  },
  showComments(): void {
    const api = this.api;
    if (!api) return;
    const existing = api.getPanel("comments");
    if (existing) return existing.api.setActive();
    api.addPanel({ id: "comments", component: "comments", title: "Comments", position: { direction: "right" }, initialWidth: COMMENTS_W });
  },
  reset(): void {
    const api = this.api;
    if (!api) return;
    resetting = true;
    api.clear();
    widths.clear();
    viewerTabbedWith = null;
    defaultLayout(api);
    resetting = false;
    localStorage.removeItem(LAYOUT_KEY);
    if (selectionShown) this.showViewer();
  },
};
let resetting = false;
/** True while the layout itself removes a panel (not the person closing it). */
let quiet = false;
let viewerTabbedWith: string | null = null;
/** Whether anything is selected now (the viewer belongs on screen). */
let selectionShown = false;

// Panels beside the board keep their width when another panel floats, docks, hides or comes back; the board takes
// up the difference. Left to itself the grid shares freed space out in proportion, so floating the viewer would
// double the comments column. Only a single row of panels is kept like this; a layout with stacked panels is left
// as the grid makes it.
const widths = new Map<string, number>();
let rowSig = "";
let relayoutPending = false;

const rowGroups = (api: DockviewApi) => api.groups.filter((g) => g.api.location.type === "grid" && g.api.isVisible);

function recordWidths(api: DockviewApi): void {
  for (const g of rowGroups(api)) if (g.api.width > 0) widths.set(g.id, g.api.width);
}

function relayoutRow(api: DockviewApi): void {
  const groups = rowGroups(api).sort((a, b) => a.element.getBoundingClientRect().left - b.element.getBoundingClientRect().left);
  if (groups.length < 2 || groups.some((g) => Math.abs(g.api.height - api.height) > 2)) return;
  const board = api.getPanel("canvas")?.group;
  const want = (g: (typeof groups)[number]): number =>
    widths.get(g.id) ?? (g.panels.some((p) => p.id === "viewer") ? VIEWER_W : g.panels.some((p) => p.id === "comments") ? COMMENTS_W : g.api.width);
  const others = groups.filter((g) => g !== board).reduce((n, g) => n + want(g), 0);
  // Resizing a group moves the edge it shares with its right-hand neighbour, so size left to right.
  for (const g of groups.slice(0, -1)) g.api.setSize({ width: g === board ? Math.max(320, api.width - others) : want(g) });
}

/** Called on every layout change: when the set of panels in the row changed, size them back; else note the widths. */
function onLayout(api: DockviewApi): void {
  const sig = rowGroups(api)
    .map((g) => g.id)
    .sort()
    .join(",");
  if (sig !== rowSig) {
    rowSig = sig;
    if (!relayoutPending) {
      relayoutPending = true;
      requestAnimationFrame(() => {
        relayoutPending = false;
        relayoutRow(api);
        recordWidths(api);
      });
    }
    return;
  }
  if (!relayoutPending) recordWidths(api);
}

/** A floating panel's bar says what it does when hovered. */
function labelTitlebars(): void {
  for (const bar of document.querySelectorAll<HTMLElement>(".spyxot-dock .dv-floating-titlebar:not([title])")) {
    bar.title = "Drag to move · Shift-drag to dock";
    bar.dataset.testid = "dock-titlebar";
  }
}

function defaultLayout(api: DockviewApi): void {
  api.addPanel({ id: "canvas", component: "canvas", title: "Board", tabComponent: "fixed" });
  api.addPanel({ id: "comments", component: "comments", title: "Comments", position: { referencePanel: "canvas", direction: "right" }, initialWidth: COMMENTS_W });
}

export function DockWorkspace(work: Work) {
  const wantViewer = work.selected.length > 0;
  const wantRef = useRef(wantViewer);
  wantRef.current = wantViewer;
  selectionShown = wantViewer;

  const onReady = (e: DockviewReadyEvent) => {
    const api = e.api;
    dock.api = api;
    let restored = false;
    try {
      const saved = localStorage.getItem(LAYOUT_KEY);
      if (saved) {
        api.fromJSON(JSON.parse(saved));
        restored = !!api.getPanel("canvas");
      }
    } catch {
      restored = false;
    }
    if (!restored) {
      api.clear();
      defaultLayout(api);
    }
    rowSig = "";
    widths.clear();
    onLayout(api);
    if (wantRef.current) dock.showViewer();
    else dock.hideViewer();
    api.onDidLayoutChange(() => {
      onLayout(api);
      labelTitlebars();
      if (!resetting) localStorage.setItem(LAYOUT_KEY, JSON.stringify(api.toJSON()));
    });
    // The viewer's tab closes by clearing the selection; if it is removed some other way, clear it too.
    api.onDidRemovePanel((p) => {
      if (p.id === "viewer" && !resetting && !quiet) go(href.home(), true);
    });
  };

  // Selecting a screen opens the viewer (or brings its tab to the front); selecting nothing hides it.
  const selKey = work.selected.map(frameId).join("\n");
  useEffect(() => {
    if (wantViewer) dock.showViewer();
    else dock.hideViewer();
  }, [wantViewer, selKey]);

  useEffect(() => () => void (dock.api = null), []);

  return (
    <WorkContext.Provider value={work}>
      <div className="dock" data-testid="dock">
        <DockviewReact
          theme={THEME}
          floatingGroupBounds="boundedWithinViewport"
          components={components}
          tabComponents={tabComponents}
          rightHeaderActionsComponent={GroupActions}
          onReady={onReady}
        />
      </div>
    </WorkContext.Provider>
  );
}
