// The board as data: which shots sit in which cell, and how each cell's stack is layered in depth.
import type { View } from "./store";
import type { AppState, Requirement, RoundView, ShotView } from "./types";

/** World-space geometry of a cell, in CSS pixels at 100% zoom. */
export const CELL_W = 252;
export const CELL_H = 452;
export const SLOT_W = 176;
export const SLOT_H = 352;
/** Where the card slot sits inside its cell: room above and to the right for the layers behind. */
export const SLOT_X = 30;
export const SLOT_Y = 52;

export interface Item {
  /** Unique on the board: a key can appear once per round in "By round". */
  id: string;
  key: string;
  round: number;
  latest: boolean;
  tags: Record<string, string>;
  shot: ShotView;
  /** A capture is running and has not rewritten this screen yet: the image is the round's. */
  waiting: boolean;
}

export type Layer =
  | { kind: "shot"; id: string; z: string; item: Item }
  | { kind: "ghost"; id: string; z: string }
  | { kind: "missing"; id: string; z: string; req: Requirement };

export interface Cell {
  id: string;
  row: string;
  col: string;
  r: number;
  c: number;
  items: Item[];
  /** Required tuples with no shot that land in this cell whatever the Z value. */
  missing: Requirement[];
  /** Required tuples with no shot that are tied to a Z value: drawn as a red layer at that depth. */
  zMissing: { z: string; req: Requirement }[];
}

export interface Board {
  cols: string[];
  rows: string[];
  zValues: string[];
  zActive: string | null;
  cells: Cell[];
  usesRound: boolean;
  shotCount: number;
  missingCount: number;
}

export const reqTags = (r: Requirement): Record<string, string> => ({ screen: r.screen, state: r.state, ...r.tags });
const NONE = "none";

export function orderValues(tag: string, values: string[], state: AppState): string[] {
  const uniq = [...new Set(values)];
  if (tag === "round" || tag === "step") return uniq.sort((a, b) => Number(a) - Number(b));
  const declared: string[] = [];
  if (tag === "screen") declared.push(...Object.keys(state.screens));
  if (tag === "state") for (const s of Object.values(state.screens)) for (const st of s.states) if (!declared.includes(st)) declared.push(st);
  const vocab = (tag === "theme" ? ["dark", "light"] : []) as string[];
  const rank = (v: string) => {
    if (v === "default") return -2;
    if (v === NONE) return 20_000;
    const i = declared.indexOf(v);
    if (i >= 0) return i;
    const j = vocab.indexOf(v);
    return j < 0 ? 10_000 : j;
  };
  return uniq.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, undefined, { numeric: true }));
}

/**
 * The latest round's shots, with a running capture's screenshots laid over them as they arrive: a recaptured
 * screen shows its new image at once, a new screen appears, and the rest wait with their round image.
 */
export function boardShots(state: AppState): { shots: ShotView[]; waiting: Set<string> } {
  const base = state.latest?.shots ?? [];
  const live = state.capture.live;
  if (!live) return { shots: base, waiting: new Set() };
  const fresh = new Map(live.map((s) => [s.key, s]));
  const shots = base.map((s) => fresh.get(s.key) ?? s);
  for (const s of live) if (s.live?.fresh) shots.push(s);
  return { shots, waiting: new Set(base.filter((s) => !fresh.has(s.key)).map((s) => s.key)) };
}

export const usesRoundAxis = (v: View): boolean => [v.x, v.y, v.z].includes("round") || v.filters.some(([k]) => k === "round");

export function buildBoard(state: AppState, rounds: Record<number, RoundView>, view: View): Board {
  const { x, y, z, filters } = view;
  const usesRound = usesRoundAxis(view);
  const latestNo = state.latest?.round ?? 0;
  const current = boardShots(state);
  const mk = (s: ShotView, round: number): Item => {
    const tags: Record<string, string> = { round: String(round) };
    for (const [k, v] of Object.entries(s.tags)) tags[k] = String(v);
    const latest = round === latestNo;
    return { id: `${round}:${s.key}`, key: s.key, round, latest, tags, shot: s, waiting: latest && current.waiting.has(s.key) };
  };
  const all: Item[] = usesRound
    ? state.rounds.flatMap((r) => rounds[r.round]?.shots.map((s) => mk(s, r.round)) ?? [])
    : current.shots.map((s) => mk(s, latestNo));
  const items = all.filter((it) => filters.every(([k, v]) => it.tags[k] === v));

  const missing = usesRound
    ? []
    : state.coverage.missing.filter((m) => {
        const t = reqTags(m);
        return filters.every(([k, v]) => !(k in t) || t[k] === v) && (!x || x in t) && (!y || y in t);
      });

  const at = (t: Record<string, string>, tag: string) => (tag ? t[tag] ?? NONE : "all");
  const cols = orderValues(x, [...items.map((i) => at(i.tags, x)), ...missing.map((m) => at(reqTags(m), x))], state);
  const rows = orderValues(y, [...items.map((i) => at(i.tags, y)), ...missing.map((m) => at(reqTags(m), y))], state);
  const zMissingAll = z ? missing.filter((m) => z in reqTags(m)) : [];
  const zValues = z ? orderValues(z, [...items.map((i) => at(i.tags, z)), ...zMissingAll.map((m) => reqTags(m)[z]!)], state) : [];
  const zActive = z ? (view.zActive && zValues.includes(view.zActive) ? view.zActive : zValues[0] ?? null) : null;

  const byId = new Map<string, Cell>();
  const cellFor = (row: string, col: string): Cell => {
    const id = `${row}\u0000${col}`;
    let cell = byId.get(id);
    if (!cell) {
      cell = { id, row, col, r: rows.indexOf(row), c: cols.indexOf(col), items: [], missing: [], zMissing: [] };
      byId.set(id, cell);
    }
    return cell;
  };
  for (const it of items) cellFor(at(it.tags, y), at(it.tags, x)).items.push(it);
  for (const m of missing) {
    const t = reqTags(m);
    const cell = cellFor(at(t, y), at(t, x));
    if (z && z in t) cell.zMissing.push({ z: t[z]!, req: m });
    else cell.missing.push(m);
  }
  for (const cell of byId.values()) cell.items.sort((a, b) => a.key.localeCompare(b.key) || a.round - b.round);
  return {
    cols,
    rows,
    zValues,
    zActive,
    cells: [...byId.values()],
    usesRound,
    shotCount: items.length,
    missingCount: missing.length,
  };
}

/**
 * The layers of one stack, front first. The front is the card last brought forward (double-click, deep link,
 * note) if it is in this stack and has the active Z value, otherwise the
 * first shot with the active Z value; if there is none, a ghost (or a red "missing" layer) holds the front.
 * The other Z values follow in board order, starting after the active one.
 */
export function layersOf(cell: Cell, z: string, zValues: string[], zActive: string | null, frontKey: string | null): Layer[] {
  const zOf = (it: Item) => (z ? it.tags[z] ?? NONE : "");
  if (!z || zActive === null) {
    const list = [...cell.items];
    const si = list.findIndex((i) => i.key === frontKey && i.latest);
    if (si > 0) list.unshift(...list.splice(si, 1));
    return list.map((item) => ({ kind: "shot", id: item.id, z: "", item }));
  }
  const start = Math.max(0, zValues.indexOf(zActive));
  const order = [...zValues.slice(start), ...zValues.slice(0, start)];
  const out: Layer[] = [];
  for (const v of order) {
    const group = cell.items.filter((i) => zOf(i) === v);
    const si = group.findIndex((i) => i.key === frontKey);
    if (si > 0) group.unshift(...group.splice(si, 1));
    const miss = cell.zMissing.filter((m) => m.z === v);
    if (group.length) for (const item of group) out.push({ kind: "shot", id: item.id, z: v, item });
    else if (miss.length) out.push({ kind: "missing", id: `missing:${v}`, z: v, req: miss[0]!.req });
    else if (v === zActive && cell.items.length) out.push({ kind: "ghost", id: `ghost:${v}`, z: v });
  }
  return out;
}

/**
 * The height of one screen in a tall screenshot (a scrolled screen joined from frames, or a full-page capture), or null
 * when the screenshot is one screen. Joined screens know it; for a full-page capture it is taken as a phone screen.
 */
export function screenHeight(s: { width: number; height: number; viewport?: { height: number } | null }): number | null {
  const v = s.viewport?.height ?? (s.height / s.width > 2.6 ? Math.round(s.width * 2.17) : null);
  return v && s.height > v * 1.1 ? v : null;
}

export interface CardBox {
  w: number;
  /** Height shown: one screen when folded, the whole image when unfolded. */
  h: number;
  /** Height of the whole image at card scale. */
  full: number;
  /** One screen at card scale, and how many screens tall the image is (null: not tall). */
  screen: number | null;
  screens: number | null;
}

/** Card geometry for a shot: a tall screenshot is folded to its first screen unless unfolded (selected). */
export function cardBox(s: { width: number; height: number; viewport?: { height: number } | null }, unfolded = false): CardBox {
  const sh = screenHeight(s);
  if (!sh) {
    const c = cardSize(s.width, s.height);
    return { w: c.w, h: c.h, full: c.h, screen: null, screens: null };
  }
  const scale = Math.min(SLOT_W / s.width, SLOT_H / sh);
  const w = Math.round(s.width * scale);
  const screen = Math.round(sh * scale);
  const full = Math.round(s.height * scale);
  return { w, h: unfolded ? full : screen, full, screen, screens: Math.round((s.height / sh) * 10) / 10 };
}

/** Fits a w×h image inside the card slot, never wider or taller than the slot. */
export function cardSize(w: number, h: number): { w: number; h: number } {
  const s = Math.min(SLOT_W / w, SLOT_H / h);
  return { w: Math.round(w * s), h: Math.round(h * s) };
}

export const cellOrigin = (cell: { r: number; c: number }) => ({ x: cell.c * CELL_W, y: cell.r * CELL_H });

/** World rect of the front card of a cell. */
export function cardRect(cell: Cell, item?: Item): { x: number; y: number; w: number; h: number } {
  const o = cellOrigin(cell);
  // A tall card's rect is its first screen (folded or not, it unfolds downward from there).
  const size = item ? cardBox(item.shot) : { w: SLOT_W, h: SLOT_H };
  return { x: o.x + SLOT_X + (SLOT_W - size.w) / 2, y: o.y + SLOT_Y + (SLOT_H - size.h), w: size.w, h: size.h };
}

export function axisLabel(tag: string, v: string, state: AppState): string {
  if (tag === "screen") return state.screens[v]?.title ?? v;
  if (tag === "round") return `Round ${v}`;
  if (tag === "step") return `Step ${v}`;
  if (v === "all") return "";
  return v;
}
