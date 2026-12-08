import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type Board, CELL_H, CELL_W, SLOT_H, SLOT_W, SLOT_X, SLOT_Y, axisLabel, cardRect, layersOf } from "../board";
import { isTypingTarget } from "../lib";
import { type Frame, frameId, go, href } from "../route";
import { useStore } from "../store";
import type { AppState } from "../types";
import { COLHEAD, PERSPECTIVE, ROWHEAD, camera } from "./camera";
import { Gizmo } from "./Gizmo";
import { Stack } from "./Stack";

/** The thumbnail is 480px on its long side: past that on screen, load the full image. */
const THUMB_PX = 480;

/** Camera moves the rest of the UI asks for (note clicks, "pan to missing", fit). */
export const canvasApi = {
  focusKey: (_key: string, _mode: "fit" | "pan" = "fit") => {},
  focusCell: (_row: string, _col: string) => {},
  fitAll: () => {},
  resetView: () => {},
  revealCol: (_col: string) => {},
  revealRow: (_row: string) => {},
  zoomBy: (f: number) => camera.zoomAt(f),
  setZoom: (z: number) => camera.zoomAt(z / camera.cam.z),
};

interface Drag {
  /**
   * maybe-click: a plain press on a card (a click selects it, a drag pans). maybe-toggle: ⌘/Ctrl on a card (a click
   * adds or removes it, a drag orbits). maybe-box: Shift (a click toggles the card, a drag draws a selection box).
   */
  mode: "pan" | "maybe-click" | "maybe-toggle" | "maybe-box" | "box" | "orbit";
  pointerId: number;
  sx: number;
  sy: number;
  lastX: number;
  lastY: number;
  moved: boolean;
  /** For clicks: the card under the pointer. */
  card?: { id: string; frame: Frame };
}

function zoomFactorFromWheel(e: WheelEvent): number {
  // Pinch on a trackpad arrives as ctrl+wheel with small deltas; mouse wheels send ~100 per notch.
  const d = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
  return Math.exp(-Math.max(-60, Math.min(60, d)) * 0.0085);
}

/**
 * The 3D board. Clicking a screen selects it (the viewer shows it); the board itself never moves on a click.
 * Shift- or ⌘-click adds or removes a screen, Shift-drag draws a box that selects every screen it touches.
 * Comments are drawn in the viewer, not here.
 */
export function Canvas({ board, state, selected, selectedNote }: { board: Board; state: AppState; selected: Frame[]; selectedNote: string | null }) {
  const selectedKey = selected[0]?.key ?? null;
  const selectedSet = useMemo(() => new Set(selected.map(frameId)), [selected]);
  const rootRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef<HTMLSpanElement>(null);
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const hoverNote = useStore((s) => s.hoverNote);

  /** The card last brought to the front of its stack (double-click, deep link, note click, drawing). */
  const [frontKey, setFrontKey] = useState<string | null>(null);
  const bringForward = useRef((_key: string) => {});
  bringForward.current = (key: string) => {
    const b = boardRef.current;
    for (const c of b.cells) {
      const it = c.items.find((i) => i.key === key && i.latest);
      if (!it) continue;
      const z = view.z ? it.tags[view.z] ?? "none" : "";
      if (view.z && z !== b.zActive) setView({ zActive: z });
      break;
    }
    setFrontKey(key);
  };
  const [space, setSpace] = useState(false);
  const [dragging, setDragging] = useState<null | "pan" | "box" | "orbit">(null);
  /** The selection box being drawn, in canvas pixels. */
  const [boxSel, setBoxSel] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const drag = useRef<Drag | null>(null);
  const lastClick = useRef<{ id: string; t: number } | null>(null);
  const [vis, setVis] = useState(() => ({ ...camera.visible(), z: camera.cam.z, rot: camera.rotated }));
  const [orbitKey, setOrbitKey] = useState(false);
  const cellOfKeyRef = useRef<(key: string) => { cell: Board["cells"][number]; item: Board["cells"][number]["items"][number] } | null>(() => null);
  const boardRef = useRef(board);
  boardRef.current = board;

  // ---- camera wiring ----
  useLayoutEffect(() => {
    const root = rootRef.current!, world = worldRef.current!;
    camera.attach(root, world, zoomRef.current);
    // Panels opening or moving resize the board: it keeps its camera as it is.
    const measure = () => {
      const r = root.getBoundingClientRect();
      camera.size = { w: r.width, h: r.height };
      setVis({ ...camera.visible(), z: camera.cam.z, rot: camera.rotated });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    const off = camera.on((c) => setVis({ ...camera.visible(), z: c.z, rot: camera.rotated }));
    return () => {
      ro.disconnect();
      off();
    };
  }, []);

  const contentRect = useCallback(() => {
    const b = boardRef.current;
    return { x: 0, y: 0, w: Math.max(1, b.cols.length) * CELL_W, h: Math.max(1, b.rows.length) * CELL_H };
  }, []);

  const cellOfKey = useCallback((key: string) => {
    const b = boardRef.current;
    for (const c of b.cells) {
      const it = c.items.find((i) => i.key === key && i.latest) ?? c.items.find((i) => i.key === key);
      if (it) return { cell: c, item: it };
    }
    return null;
  }, []);

  cellOfKeyRef.current = cellOfKey;
  useEffect(() => {
    canvasApi.focusKey = (key, mode = "fit") => {
      bringForward.current(key);
      const hit = cellOfKey(key);
      if (!hit) return;
      const r = cardRect(hit.cell, hit.item);
      if (mode === "pan" && camera.cam.z >= 0.55) camera.animateTo(camera.centering(r));
      else camera.animateTo(camera.fitting({ x: r.x - 24, y: r.y - 24, w: r.w + 48, h: r.h + 48 }, 24, 3));
    };
    canvasApi.focusCell = (row, col) => {
      const b = boardRef.current;
      const r = b.rows.indexOf(row), c = b.cols.indexOf(col);
      if (r < 0 || c < 0) return;
      const rect = { x: c * CELL_W + SLOT_X, y: r * CELL_H + SLOT_Y, w: SLOT_W, h: SLOT_H };
      camera.animateTo(camera.cam.z >= 0.55 ? camera.centering(rect) : camera.fitting({ x: rect.x - 40, y: rect.y - 40, w: rect.w + 80, h: rect.h + 80 }, 24, 1.2));
    };
    canvasApi.revealCol = (col) => {
      const c = boardRef.current.cols.indexOf(col);
      if (c >= 0) camera.animateTo({ ...camera.cam, x: ROWHEAD + 12 - c * CELL_W * camera.cam.z });
    };
    canvasApi.revealRow = (row) => {
      const r = boardRef.current.rows.indexOf(row);
      if (r >= 0) camera.animateTo({ ...camera.cam, y: COLHEAD + 4 - r * CELL_H * camera.cam.z });
    };
    canvasApi.fitAll = () => camera.animateTo(camera.fitting(contentRect(), 24, 1.5));
    canvasApi.resetView = () => camera.animateTo(homeCam(boardRef.current.cols.length), 420);
  }, [cellOfKey, contentRect]);

  // First layout: fit the columns across, starting at the top.
  const placed = useRef(false);
  useLayoutEffect(() => {
    if (placed.current || !board.cols.length) return;
    placed.current = true;
    camera.set(homeCam(board.cols.length));
  }, [board.cols.length]);

  // ---- wheel: pan, ctrl/cmd zoom, alt steps through Z ----
  const zAcc = useRef(0);
  const stepZ = useCallback(
    (dir: 1 | -1) => {
      const b = boardRef.current;
      if (!b.zValues.length) return;
      const i = Math.max(0, b.zValues.indexOf(b.zActive ?? b.zValues[0]!));
      const next = b.zValues[(i + dir + b.zValues.length) % b.zValues.length]!;
      useStore.getState().setView({ zActive: next });
    },
    [],
  );
  useEffect(() => {
    const el = rootRef.current!;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest(".bubble")) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) camera.zoomAt(zoomFactorFromWheel(e), e.clientX - r.left, e.clientY - r.top);
      else if (e.altKey) {
        zAcc.current += e.deltaY || e.deltaX;
        if (Math.abs(zAcc.current) > 60) {
          stepZ(zAcc.current > 0 ? 1 : -1);
          zAcc.current = 0;
        }
      } else {
        const k = e.deltaMode === 1 ? 16 : 1;
        camera.panBy(-e.deltaX * k, -e.deltaY * k);
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [stepZ]);

  // ---- keyboard ----
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target) || useStore.getState().help) return;
      if (e.key === "Alt" || e.key === "Meta") setOrbitKey(true);
      if (e.key === " ") {
        e.preventDefault();
        setSpace(true);
        return;
      }
      if (e.metaKey || e.ctrlKey) {
        if (e.key === "=" || e.key === "+") (e.preventDefault(), camera.zoomAt(1.25));
        else if (e.key === "-") (e.preventDefault(), camera.zoomAt(0.8));
        else if (e.key === "0") (e.preventDefault(), canvasApi.setZoom(1));
        return;
      }
      if (e.altKey) return;
      const k = e.key;
      if (k === "[") return stepZ(-1);
      if (k === "]") return stepZ(1);
      if (k === "=" || k === "+") return camera.zoomAt(1.25);
      if (k === "-" || k === "_") return camera.zoomAt(0.8);
      if (k === "!" || (e.shiftKey && e.code === "Digit1")) return canvasApi.fitAll();
      if (k === "0") return canvasApi.resetView();
      if (k === "@" || (e.shiftKey && e.code === "Digit2")) return selectedKey ? canvasApi.focusKey(selectedKey) : undefined;
      if (k === ")" || (e.shiftKey && e.code === "Digit0")) return canvasApi.setZoom(1);
      if (k === "Escape") {
        // The viewer takes Esc first (a comment being written, then its tool); after that Esc clears the selection.
        const s = useStore.getState();
        if (!s.draft && s.tool === "select" && selectedKey) go(href.home(), true);
        return;
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === " ") setSpace(false);
      if (e.key === "Alt" || e.key === "Meta") setOrbitKey(false);
    };
    const blur = () => {
      setSpace(false);
      setOrbitKey(false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, [selectedKey, stepZ]);

  // ---- pointer: pan, select, box-select, orbit ----
  /** The card element's frame: its screen, and its round when that is not the latest (any card in Z can be picked). */
  const frameOfEl = (el: HTMLElement): Frame => ({ key: el.dataset.key!, round: el.dataset.latest === "1" ? null : Number(el.dataset.round) });
  const cardAt = (target: EventTarget | null) => {
    const el = (target as HTMLElement | null)?.closest<HTMLElement>(".layer-shot[data-card]");
    if (!el) return undefined;
    return { id: el.dataset.card!, frame: frameOfEl(el) };
  };
  const setSelection = (frames: Frame[]) => go(href.frames(frames), true);
  const toggle = (f: Frame) => setSelection(selectedSet.has(frameId(f)) ? selected.filter((x) => frameId(x) !== frameId(f)) : [...selected, f]);
  /** Cards at the front of their stack that touch the box (canvas pixels). */
  const framesInBox = (b: { x0: number; y0: number; x1: number; y1: number }): Frame[] => {
    const root = rootRef.current!.getBoundingClientRect();
    const box = { l: Math.min(b.x0, b.x1) + root.left, r: Math.max(b.x0, b.x1) + root.left, t: Math.min(b.y0, b.y1) + root.top, btm: Math.max(b.y0, b.y1) + root.top };
    const out: Frame[] = [];
    for (const el of rootRef.current!.querySelectorAll<HTMLElement>(".layer-shot.is-front")) {
      const r = el.getBoundingClientRect();
      const f = frameOfEl(el);
      if (r.right >= box.l && r.left <= box.r && r.bottom >= box.t && r.top <= box.btm && !out.some((x) => frameId(x) === frameId(f))) out.push(f);
    }
    return out;
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 && e.button !== 1) return;
    if ((e.target as HTMLElement).closest(".canvas-ui")) return;
    const card = cardAt(e.target);
    const base = { pointerId: e.pointerId, sx: e.clientX, sy: e.clientY, lastX: e.clientX, lastY: e.clientY, moved: false };
    let d: Drag;
    if (e.button === 1 || space) d = { ...base, mode: "pan" };
    else if (e.shiftKey) d = { ...base, mode: "maybe-box", card };
    else if (e.altKey) d = { ...base, mode: "orbit" };
    else if (e.metaKey || e.ctrlKey) d = card ? { ...base, mode: "maybe-toggle", card } : { ...base, mode: "orbit" };
    else if (card) d = { ...base, mode: "maybe-click", card };
    else d = { ...base, mode: "pan" };
    drag.current = d;
    rootRef.current!.setPointerCapture(e.pointerId);
    if (d.mode === "pan") setDragging("pan");
    if (d.mode === "orbit") setDragging("orbit");
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const dist = Math.hypot(e.clientX - d.sx, e.clientY - d.sy);
    if (!d.moved && dist > 4) {
      d.moved = true;
      if (d.mode === "maybe-click") (d.mode = "pan"), setDragging("pan");
      else if (d.mode === "maybe-toggle") (d.mode = "orbit"), setDragging("orbit");
      else if (d.mode === "maybe-box") (d.mode = "box"), setDragging("box");
    }
    if (d.mode === "pan" && d.moved) camera.panBy(e.clientX - d.lastX, e.clientY - d.lastY);
    if (d.mode === "orbit") camera.orbitBy((e.clientX - d.lastX) * 0.32, -(e.clientY - d.lastY) * 0.32);
    if (d.mode === "box") {
      const r = rootRef.current!.getBoundingClientRect();
      setBoxSel({ x0: d.sx - r.left, y0: d.sy - r.top, x1: e.clientX - r.left, y1: e.clientY - r.top });
    }
    d.lastX = e.clientX;
    d.lastY = e.clientY;
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    drag.current = null;
    setDragging(null);
    rootRef.current?.releasePointerCapture(e.pointerId);
    if (d.mode === "box") {
      const r = rootRef.current!.getBoundingClientRect();
      const hit = framesInBox({ x0: d.sx - r.left, y0: d.sy - r.top, x1: e.clientX - r.left, y1: e.clientY - r.top });
      setBoxSel(null);
      if (hit.length) setSelection([...selected, ...hit.filter((f) => !selectedSet.has(frameId(f)))]);
      return;
    }
    if ((d.mode === "maybe-toggle" || d.mode === "maybe-box") && d.card) return toggle(d.card.frame);
    if (d.mode === "maybe-click" && d.card) {
      const now = performance.now();
      const dbl = lastClick.current && lastClick.current.id === d.card.id && now - lastClick.current.t < 350;
      lastClick.current = { id: d.card.id, t: now };
      // Any card opens in the viewer, wherever it sits in Z: an earlier round as well as the latest.
      setSelection([d.card.frame]);
      // Double-click: bring that layer's Z value to the front of every stack and zoom the board onto the card.
      if (dbl) canvasApi.focusKey(d.card.frame.key, "fit");
      return;
    }
    // A click on empty board clears the selection (a comment being written stays until it is posted or cancelled).
    if (d.mode === "pan" && !d.moved && !space && e.button === 0 && selected.length && !useStore.getState().draft) go(href.home(), true);
  };

  // ---- derived per-stack data ----
  const notesByKey = useMemo(() => {
    const m = new Map<string, AppState["notes"]>();
    for (const n of state.notes) (m.get(n.shot) ?? m.set(n.shot, []).get(n.shot)!).push(n);
    return m;
  }, [state.notes]);
  const hoverKey = hoverNote ? state.notes.find((n) => n.id === hoverNote)?.shot ?? null : null;

  const margin = CELL_W;
  const dpr = window.devicePixelRatio || 1;
  const wantFull = SLOT_W * 0.9 * vis.z * dpr > THUMB_PX * 1.1;

  return (
    <div
      ref={rootRef}
      className={`canvas ${space ? "is-space" : ""} ${orbitKey ? "is-orbit-ready" : ""} ${vis.rot ? "is-orbit" : ""} ${dragging ? `is-${dragging === "orbit" ? "orbiting" : dragging === "box" ? "boxing" : dragging}` : ""}`}
      style={{ "--cw": CELL_W, "--ch": CELL_H, "--rowhead": `${ROWHEAD}px`, "--colhead": `${COLHEAD}px`, "--sx": SLOT_X, "--sy": SLOT_Y } as React.CSSProperties}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        drag.current = null;
        setDragging(null);
      }}
      data-testid="canvas"
      aria-label="Board canvas. Click a screen to view it, Shift-click or Shift-drag to select several. Drag to pan, Ctrl or Cmd and scroll to zoom."
      role="application"
    >
      <div className="world" ref={worldRef} data-testid="world">
        <WorldHeads board={board} state={state} x={view.x} y={view.y} />
        {board.cells.map((cell) => {
          const ox = cell.c * CELL_W, oy = cell.r * CELL_H;
          // Rotated, the flat visible rect no longer applies: everything may be in view, but stacks that would
          // swing past the eye at steep angles are hidden.
          const near = vis.rot && camera.depthAt(camera.cam.x + (ox + CELL_W / 2) * vis.z, camera.cam.y + (oy + CELL_H / 2) * vis.z) > PERSPECTIVE * 0.8;
          if (near) return null;
          const on = vis.rot || (ox + CELL_W * 2.2 > vis.x - margin && ox < vis.x + vis.w + margin && oy + CELL_H > vis.y - margin && oy < vis.y + vis.h + margin);
          const layers = layersOf(cell, view.z, board.zValues, board.zActive, frontKey);
          const keys = new Set(cell.items.map((i) => i.key));
          const mine = selected.filter((f) => keys.has(f.key));
          const rel = mine.length > 0 || (hoverKey && keys.has(hoverKey));
          const topKey = layers[0]?.kind === "shot" ? layers[0].item.key : null;
          const isSel = mine.length > 0;
          return (
            <Stack
              key={cell.id}
              cell={cell}
              layers={layers}
              zTag={view.z}
              testid={`cell-${cell.row}-${cell.col}`}
              lod={on ? (wantFull || (isSel && vis.z > 0.5) ? 2 : 1) : 0}
              selectedIds={isSel ? new Set(mine.map(frameId)) : null}
              notes={topKey ? notesByKey.get(topKey) ?? null : null}
              hoverNote={rel ? hoverNote : null}
              selectedNote={isSel ? selectedNote : null}
              deep={vis.rot}
            />
          );
        })}
      </div>

      <ColumnHeads board={board} state={state} tag={view.x} />
      <RowHeads board={board} state={state} tag={view.y} />
      <Gizmo />
      <div className="heads-corner" aria-hidden="true">
        <span className="corner-y" title="Rows (Y)">{view.y || "all"}</span>
        <span className="corner-x" title="Columns (X)">{view.x || "all"}</span>
      </div>

      {boxSel ? (
        <div
          className="box-select"
          data-testid="box-select"
          style={{ left: Math.min(boxSel.x0, boxSel.x1), top: Math.min(boxSel.y0, boxSel.y1), width: Math.abs(boxSel.x1 - boxSel.x0), height: Math.abs(boxSel.y1 - boxSel.y0) }}
        />
      ) : null}

      {!board.cells.length ? <div className="canvas-empty">{state.latest ? "No screenshot matches these filters." : state.capture.running ? "Capturing: screens appear here as they are taken." : state.capture.configured ? "No screenshots yet. Press Capture to take round 1." : "No screenshots yet. Press Snapshot to take round 1."}</div> : null}

      <div className="toolbar canvas-ui" role="toolbar" aria-label="Tools">
        <button type="button" className="tbtn" onClick={() => camera.zoomAt(0.8)} aria-label="Zoom out" title="Zoom out (−)">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 8h8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
        </button>
        <button type="button" className="zoom-pct" onClick={() => canvasApi.setZoom(1)} title="Zoom to 100% (Shift 0)" data-testid="zoom">
          <span ref={zoomRef}>{Math.round(camera.cam.z * 100)}%</span>
        </button>
        <button type="button" className="tbtn" onClick={() => camera.zoomAt(1.25)} aria-label="Zoom in" title="Zoom in (+)">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 8h8M8 4v8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
        </button>
        <button type="button" className="tbtn" onClick={() => canvasApi.resetView()} aria-label="Reset view" title="Reset view: flat, fitted (0)" data-testid="reset-view">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" fill="none" stroke="currentColor" strokeWidth="1.4" /><rect x="5.5" y="5.5" width="5" height="5" rx="1" fill="currentColor" opacity="0.5" /></svg>
        </button>
        <span className="toolbar-sep" />
        <button type="button" className="tbtn" onClick={() => useStore.getState().setHelp(true)} aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)">
          <span className="tbtn-q">?</span>
        </button>
      </div>
    </div>
  );
}

function ColumnHeads({ board, state, tag }: { board: Board; state: AppState; tag: string }) {
  return (
    <div className="heads-col" aria-hidden="true">
      {board.cols.map((c, i) => (
        <div key={c} className="head-col" style={{ "--i": i } as React.CSSProperties}>
          <span>{axisLabel(tag, c, state) || "All"}</span>
        </div>
      ))}
    </div>
  );
}

function RowHeads({ board, state, tag }: { board: Board; state: AppState; tag: string }) {
  return (
    <div className="heads-row" aria-hidden="true">
      {board.rows.map((r, i) => (
        <div key={r} className="head-row" style={{ "--i": i } as React.CSSProperties}>
          <span>{axisLabel(tag, r, state) || "All"}</span>
        </div>
      ))}
    </div>
  );
}

/** The opening camera: flat, the columns fitted across, starting at the top. */
function homeCam(cols: number) {
  const w = camera.size.w - ROWHEAD - 40;
  const z = Math.min(0.9, Math.max(0.34, w / (Math.max(1, cols) * CELL_W)));
  return { z, x: ROWHEAD + 12, y: COLHEAD + 4, rx: 0, ry: 0 };
}

/** Axis labels drawn on the board itself; they replace the pinned headers while the board is rotated. */
function WorldHeads({ board, state, x, y }: { board: Board; state: AppState; x: string; y: string }) {
  return (
    <div className="world-heads" aria-hidden="true">
      {board.cols.map((c, i) => (
        <span key={c} className="wh-col" style={{ left: i * CELL_W + SLOT_X, width: SLOT_W }}>
          {axisLabel(x, c, state) || "All"}
        </span>
      ))}
      {board.rows.map((r, i) => (
        <span key={r} className="wh-row" style={{ top: i * CELL_H + SLOT_Y }}>
          {axisLabel(y, r, state) || "All"}
        </span>
      ))}
    </div>
  );
}
