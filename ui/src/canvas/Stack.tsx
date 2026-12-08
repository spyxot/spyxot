import { memo, useEffect, useRef, useState } from "react";
import { type Cell, type Layer, SLOT_H, SLOT_W, SLOT_X, SLOT_Y, cardBox, cellOrigin } from "../board";
import { Img, Marks, type Mark } from "../components/Shot";
import { frameId } from "../route";
import type { Note } from "../types";

export interface StackProps {
  cell: Cell;
  layers: Layer[];
  zTag: string;
  testid: string;
  /** 0: off screen, 1: on screen (thumbnail), 2: on screen and large enough for the full image. */
  lod: 0 | 1 | 2;
  /** Ids (frameId) of the selected cards in this stack only (null when none), so other stacks keep their memo. */
  selectedIds: ReadonlySet<string> | null;
  /** Only set for the stack that holds a selected card or the hovered note: keeps memo effective. */
  notes: Note[] | null;
  hoverNote: string | null;
  /** The selected comment, drawn emphasised on its card. */
  selectedNote: string | null;
  /** The board is rotated: spread the layers further apart in depth so each one can be pointed at. */
  deep: boolean;
  /**
   * Fan the stack out side by side while the pointer rests on it. Off on the board (orbiting shows the layers
   * now); the fan layout and its styles are kept for reuse elsewhere.
   */
  fanOnHover?: boolean;
}

const MAX_LAYERS = 6;
const MAX_FAN = 10;
const FAN_GAP = 16;

/** Fan layout, kept for reuse: each layer's x offset when the stack is spread out side by side. */
export function fanOffsets(widths: number[]): { x: number[]; total: number } {
  const x: number[] = [];
  let acc = 0;
  for (const w of widths) {
    x.push(acc);
    acc += w + FAN_GAP;
  }
  return { x, total: acc };
}

function missingText(tags: Record<string, string>, fallback: string): string {
  const t = Object.entries(tags);
  return t.length ? t.map(([k, v]) => `${k} ${v}`).join(", ") : fallback;
}

/** Where layer i of a stack sits: compact when flat, spread out in depth when the board is rotated. */
function layerTransform(i: number, deep: boolean): string {
  return deep ? `translate3d(${i * 6}px, ${-i * 6}px, ${-i * 170}px)` : `translate3d(${i * 20}px, ${-i * 20}px, ${-i * 80}px)`;
}

/** One cell of the board: its shots drawn as cards stacked back in Z, the active Z value at the front. */
export const Stack = memo(function Stack(p: StackProps) {
  const { cell, layers, lod } = p;
  const o = cellOrigin(cell);
  const [everShown, setEverShown] = useState(lod > 0);
  useEffect(() => {
    if (lod > 0 && !everShown) setEverShown(true);
  }, [lod, everShown]);

  const [fanned, setFanned] = useState(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(hoverTimer.current), []);

  const firstShot = layers.find((l) => l.kind === "shot");
  const firstBox = firstShot?.kind === "shot" ? cardBox(firstShot.item.shot) : null;
  const baseSize = firstBox ? { w: firstBox.w, h: firstBox.h } : { w: Math.round(SLOT_H * 0.46), h: SLOT_H };
  const front = layers[0];
  const frontItem = front?.kind === "shot" ? front.item : null;
  const shown = layers.slice(0, fanned ? MAX_FAN : MAX_LAYERS);
  const hidden = layers.length - shown.length;
  // A catalog entry says what is missing in its own words.
  const missingLabel = cell.missing.map((m) => m.about ?? missingText(m.tags, `${m.screen} / ${m.state}`));

  // A cell with nothing but required-and-missing tuples: a red dashed slot.
  if (!layers.length) {
    if (!cell.missing.length) return null;
    return (
      <div className="stack stack-empty is-missing" style={{ left: o.x, top: o.y }} data-testid={p.testid} data-cell={cell.id}>
        <div
          className="slot-missing is-missing"
          style={{ left: SLOT_X + (SLOT_W - baseSize.w) / 2, top: SLOT_Y + SLOT_H - baseSize.h, width: baseSize.w, height: baseSize.h }}
          title={`Required, no screenshot: ${cell.missing.map((m) => m.label).join("; ")}`}
        >
          <span className="slot-missing-label">Missing</span>
          <span className="slot-missing-detail">{missingLabel.join("; ")}</span>
        </div>
      </div>
    );
  }

  // A tall screenshot stays folded to its first screen on the board: the viewer shows all of it.
  const boxOf = (l: Layer) => (l.kind === "shot" ? cardBox(l.item.shot) : null);
  const sizeOf = (l: Layer) => boxOf(l) ?? baseSize;
  const fan = fanned ? fanOffsets(shown.map((l) => sizeOf(l).w)) : null;
  const fanProps = p.fanOnHover
    ? {
        onPointerEnter: () => {
          if (layers.length < 2) return;
          clearTimeout(hoverTimer.current);
          hoverTimer.current = setTimeout(() => setFanned(true), 140);
        },
        onPointerLeave: () => {
          clearTimeout(hoverTimer.current);
          setFanned(false);
        },
      }
    : {};

  return (
    <div
      className={`stack ${fanned ? "is-fanned" : ""}`}
      style={{ left: o.x, top: o.y }}
      data-testid={p.testid}
      data-cell={cell.id}
      data-front={frontItem?.key ?? ""}
      {...fanProps}
    >
      {fan ? <div className="fan-tray" style={{ left: SLOT_X - 14, top: SLOT_Y - 14, width: fan.total + 12, height: SLOT_H + 80 }} /> : null}
      {shown.map((l, i) => {
        const box = boxOf(l);
        const size = box ?? baseSize;
        const left = SLOT_X + (SLOT_W - size.w) / 2;
        // Cards stand on the slot's bottom edge; a tall one keeps its first screen there and unfolds below it.
        const top = SLOT_Y + SLOT_H - (box?.screen ?? size.h);
        const dim = i === 0 ? 0 : p.deep ? Math.min(0.4, 0.12 * i) : Math.min(0.66, 0.22 + (i - 1) * 0.16);
        const isFront = i === 0;
        const tf = fan ? `translate3d(${(fan.x[i] ?? 0) - (SLOT_W - size.w) / 2}px, 0px, 0px)` : layerTransform(i, p.deep);
        const style = { left, top, width: size.w, height: size.h, transform: tf, zIndex: 100 - i, "--dim": fan ? 0 : dim } as React.CSSProperties;
        if (l.kind !== "shot") {
          const miss = l.kind === "missing";
          return (
            <div
              key={l.id}
              className={`layer ${miss ? "layer-missing is-missing" : "layer-ghost"} ${isFront ? "is-front" : ""}`}
              style={style}
              data-z={l.z}
              title={miss ? `Required, no screenshot: ${l.req.label}${l.req.about ? ` (${l.req.about})` : ""}` : `No shot with ${p.zTag} ${l.z} here`}
            >
              <span className="ghost-label">{miss ? "Missing" : `No ${l.z}`}</span>
              {miss ? <span className="ghost-detail">{l.req.about ?? missingText(l.req.tags, l.req.label)}</span> : null}
            </div>
          );
        }
        const it = l.item;
        const selected = !!p.selectedIds?.has(frameId({ key: it.key, round: it.latest ? null : it.round }));
        const wantImg = lod > 0 || everShown;
        const full = lod === 2 && (isFront || selected);
        const src = full && it.shot.blobAvailable ? it.shot.blobUrl : it.shot.thumbUrl;
        let marks: Mark[] = [];
        if ((isFront || selected) && it.latest) {
          marks = (p.notes ?? [])
            .filter((n) => n.shot === it.key && n.status !== "dismissed")
            .map((n) => ({ id: n.id, region: n.region, tone: "accent" as const, active: n.id === p.hoverNote || n.id === p.selectedNote }));
        }
        const tall = box?.screens ? box : null;
        return (
          <div
            key={l.id}
            className={`layer layer-shot ${tall ? "is-tall" : ""} ${isFront ? "is-front" : ""} ${selected ? "is-selected" : ""} ${it.latest ? "" : "is-old"} ${it.shot.stale ? "is-stale" : ""} ${it.shot.live ? "is-live" : ""} ${it.waiting ? "is-waiting" : ""}`}
            style={style}
            data-card={it.id}
            data-key={it.key}
            data-latest={it.latest ? "1" : "0"}
            data-round={it.round}
            data-z={l.z}
            data-depth={i}
            data-testid={it.latest ? `layer-${it.key}` : `layer-${it.key}@r${it.round}`}
          >
            {/* The whole image, with its marks; a folded tall card shows the top of it. Comment regions are fractions of this. */}
            <div className="layer-img" style={tall ? ({ height: tall.full, "--screen": `${tall.screen}px` } as React.CSSProperties) : undefined}>
              {wantImg ? <Img src={src} available={it.shot.blobAvailable} alt={it.key} /> : <div className="img-wait" />}
              {marks.length ? <Marks marks={marks} /> : null}
            </div>
            {tall ? (
              <span className="tall-flag" title={`${tall.screens} screens tall${it.shot.viewport ? `, joined from ${it.shot.viewport.frames} scroll frames` : ""}. Click it to see all of it in the viewer.`}>
                {tall.screens} screens
              </span>
            ) : null}
            {it.shot.live?.fresh ? <span className="live-flag" title="A screen the last round did not have; part of the next round once the capture finishes">New</span> : null}
            {it.shot.stale ? (
              <span className="stale-flag" title={`Not recaptured: capture step "${it.shot.stale.step}" failed. This is the image from round ${it.shot.stale.since}.`}>
                Not recaptured
              </span>
            ) : null}
            <span className="layer-tab" aria-hidden="true">
              {p.zTag && l.z ? <span className="layer-tab-z">{l.z}</span> : null}
              <span className="layer-tab-key">{it.key}{it.latest ? "" : `, round ${it.round}`}</span>
            </span>
          </div>
        );
      })}
      <div className="stack-caption" style={{ left: SLOT_X, top: SLOT_Y + SLOT_H + 8, width: SLOT_W }}>
        {frontItem ? (
          <span className="caption-name">{frontItem.key.split("/").pop()}{frontItem.latest ? "" : <span className="caption-round"> r{frontItem.round}</span>}</span>
        ) : (
          <span className="caption-name is-ghost" title={firstShot?.kind === "shot" ? `Behind: ${firstShot.item.key}` : undefined}>
            {firstShot?.kind === "shot" ? firstShot.item.key.split("/").pop() : "Missing"}
          </span>
        )}
        {layers.length > 1 ? (
          <span className="caption-depth" title={`${layers.length} layers. Alt or Cmd + drag to look at them from the side`}>
            {layers.length}{hidden > 0 ? "+" : ""}
          </span>
        ) : null}
      </div>
      {cell.missing.length ? (
        <div className="stack-missing is-missing" style={{ left: SLOT_X, top: SLOT_Y + SLOT_H + 30, width: SLOT_W }} title={cell.missing.map((m) => m.label).join("; ")}>
          Missing {missingLabel.join("; ")}
        </div>
      ) : null}
    </div>
  );
});
