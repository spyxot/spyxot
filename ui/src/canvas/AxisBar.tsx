import { useEffect, useRef, useState } from "react";
import { type Board, axisLabel } from "../board";
import { useStore } from "../store";
import type { AppState } from "../types";
import { canvasApi } from "./Canvas";

/** A button that opens a small list below it; closes on outside click and Escape. */
export function Menu({ label, title, children, className = "", testid }: { label: React.ReactNode; title?: string; children: (close: () => void) => React.ReactNode; className?: string; testid?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);
  return (
    <div className={`menu ${className}`} ref={ref}>
      <button type="button" className="menu-btn" aria-haspopup="menu" aria-expanded={open} title={title} onClick={() => setOpen(!open)} data-testid={testid}>
        {label}
        <svg width="9" height="9" viewBox="0 0 10 10" aria-hidden="true" className="chev"><path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>
      </button>
      {open ? (
        <div className="menu-list" role="menu">
          {children(() => setOpen(false))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * One axis: its letter, what it means, and the tag mapped to it. X and Y keep their values inside the picker
 * (as "go to" shortcuts); Z shows its values inline because they are the depth stepper.
 */
function Axis({ axis, name, hint, tag, names, onTag, values, active, onValue, state, testid }: {
  axis: "x" | "y" | "z";
  name: string;
  hint: string;
  tag: string;
  names: string[];
  onTag: (t: string) => void;
  values: string[];
  active?: string | null;
  onValue: (v: string) => void;
  state: AppState;
  testid: string;
}) {
  const isZ = axis === "z";
  const inline = isZ && values.length <= 5;
  const step = (d: 1 | -1) => {
    if (!values.length) return;
    const i = Math.max(0, values.indexOf(active ?? values[0]!));
    onValue(values[(i + d + values.length) % values.length]!);
  };
  return (
    <div className={`axis axis-${axis}`} data-testid={testid}>
      <span className="axis-key" title={hint}>
        <span className="axis-letter">{axis.toUpperCase()}</span>
        <span className="axis-name">{name}</span>
      </span>
      <Menu
        label={
          <span className="axis-tag">
            {tag || "none"}
            {!isZ && tag ? <span className="axis-count">{values.length}</span> : null}
          </span>
        }
        title={`${name}: ${hint}`}
        testid={`${testid}-tag`}
      >
        {(close) => (
          <>
            <span className="menu-group-label menu-pad">Tag</span>
            {[...names, ""].map((n) => (
              <button
                type="button"
                role="menuitemradio"
                aria-checked={n === tag}
                key={n || "none"}
                className={n === tag ? "is-on" : ""}
                onClick={() => {
                  onTag(n);
                  close();
                }}
              >
                {n || "none"}
                {n ? <span className="menu-meta">{(state.tags.values[n] ?? []).length}</span> : null}
              </button>
            ))}
            {values.length && !inline ? (
              <div className="menu-values">
                <span className="menu-group-label">{isZ ? "Front layer" : "Go to"}</span>
                <div className="menu-chips">
                  {values.map((v) => (
                    <button
                      type="button"
                      key={v}
                      className={`vchip ${active === v ? "is-on" : ""}`}
                      onClick={() => {
                        onValue(v);
                        close();
                      }}
                    >
                      {axisLabel(tag, v, state) || "all"}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </>
        )}
      </Menu>
      {isZ && values.length ? (
        inline ? (
          <div className="axis-values" role="radiogroup" aria-label="Layer at the front">
            {values.map((v) => (
              <button
                type="button"
                key={v}
                className={`vchip ${active === v ? "is-on" : ""}`}
                role="radio"
                aria-checked={active === v}
                title={`Bring ${v} to the front of every stack ([ and ])`}
                onClick={() => onValue(v)}
              >
                {axisLabel(tag, v, state) || "all"}
              </button>
            ))}
          </div>
        ) : (
          <div className="axis-stepper" role="group" aria-label="Layer at the front">
            <button type="button" className="tbtn tbtn-sm" onClick={() => step(-1)} aria-label="Previous layer" title="Previous layer ([)">‹</button>
            <span className="vchip is-on" role="radio" aria-checked="true">{axisLabel(tag, active ?? "", state)}</span>
            <button type="button" className="tbtn tbtn-sm" onClick={() => step(1)} aria-label="Next layer" title="Next layer (])">›</button>
          </div>
        )
      ) : null}
    </div>
  );
}

export function AxisBar({ board, state }: { board: Board; state: AppState }) {
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const names = state.tags.names;

  return (
    <div className="axisbar" role="toolbar" aria-label="Board axes">
      <Axis axis="x" name="Across" hint="the tag that makes the columns" tag={view.x} names={names} onTag={(x) => setView({ x })} values={board.cols} onValue={(v) => canvasApi.revealCol(v)} state={state} testid="axis-x" />
      <button type="button" className="btn btn-icon btn-ghost swap" aria-label="Swap X and Y" title="Swap X and Y" onClick={() => setView({ x: view.y, y: view.x })}>
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 4.5h9M9 2.2l2.3 2.3L9 6.8M12 9.5H3M5 7.2 2.7 9.5 5 11.8" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      <Axis axis="y" name="Down" hint="the tag that makes the rows" tag={view.y} names={names} onTag={(y) => setView({ y })} values={board.rows} onValue={(v) => canvasApi.revealRow(v)} state={state} testid="axis-y" />
      <Axis
        axis="z"
        name="Depth"
        hint="the tag that stacks shots in layers. [ and ] or Alt+scroll change the front layer"
        tag={view.z}
        names={names}
        onTag={(z) => setView({ z, zActive: null })}
        values={board.zValues}
        active={board.zActive}
        onValue={(v) => setView({ zActive: v })}
        state={state}
        testid="axis-z"
      />
    </div>
  );
}
