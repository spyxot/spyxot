import type { CatalogCheck } from "./derive.js";
import picomatch from "picomatch";
import { compareShots, maskPixelsInBox } from "./diff.js";
import { type Requirement, computeCoverage } from "./coverage.js";
import { readFeedback } from "./notes.js";
import { listRoundNumbers, loadRound, latestRound } from "./rounds.js";
import { type ChangeStat, type Note, type NoteStatus, type Region, type Round, replayStatus } from "./schema.js";
import { type Workspace, resolveAlias } from "./workspace.js";

export type CheckState = "awaiting_capture" | "shot_missing" | "unchanged" | "changed_elsewhere" | "ready";

export interface FixCheck {
  note: Note;
  /** round of the note's latest `fixed` event */
  fixedRound: number;
  state: CheckState;
  /** diff of the shot between the fix round and the latest round, when computed */
  diff?: { class: string; ratio: number; diffPixels: number };
}

export interface UnexpectedChange {
  key: string;
  kind: "added" | "removed" | "changed" | "minor";
  stat?: ChangeStat;
}

export interface Queue {
  round: number | null;
  label?: string | undefined;
  fixes: FixCheck[];
  unexpected: UnexpectedChange[];
  missing: Requirement[];
  /** How the latest round lines up with the catalog: screenshots it does not describe, values it should not use. */
  catalog: CatalogCheck;
  notes: Record<NoteStatus, number>;
  counts: { fixes: number; unexpected: number; missing: number; openNotes: number };
  done: boolean;
}

const REGION_PAD = 0.02;

function lastFixedRound(note: Note): number {
  for (let i = note.events.length - 1; i >= 0; i--) {
    const e = note.events[i]!;
    if (e.type === "fixed") return e.round;
  }
  return 0;
}

const covers = (ws: Workspace, note: Note, key: string): boolean =>
  resolveAlias(ws.config, note.shot) === key ||
  note.affects.some((p) => p === key || picomatch.isMatch(key, p));

/** Status of a note at the moment round R was taken: only events from before R count. */
function statusBeforeRound(note: Note, R: number): NoteStatus | null {
  const r = replayStatus(note.events.filter((e) => e.round < R));
  return "status" in r ? r.status : null;
}

function checkFix(ws: Workspace, note: Note, R: Round): FixCheck {
  const F = lastFixedRound(note);
  const key = resolveAlias(ws.config, note.shot);
  if (R.round <= F) return { note, fixedRound: F, state: "awaiting_capture" };
  const after = R.shots[key];
  if (!after) return { note, fixedRound: F, state: "shot_missing" };

  // "before" is the shot as it stood in the round the fix was marked in.
  let before = undefined as Round["shots"][string] | undefined;
  if (listRoundNumbers(ws).includes(F)) {
    const fr = loadRound(ws, F);
    for (const [k, v] of Object.entries(fr.shots)) if (resolveAlias(ws.config, k) === key) before = v;
  }
  if (!before) return { note, fixedRound: F, state: "ready" };

  const cmp = compareShots(ws, key, before, after);
  const diff = { class: cmp.class, ratio: cmp.ratio, diffPixels: cmp.diffPixels };
  if (cmp.compared === false) return { note, fixedRound: F, state: "ready", diff };
  if (cmp.class === "identical") return { note, fixedRound: F, state: "unchanged", diff };
  const region: Region | null = note.region;
  if (region?.type === "box" && cmp.mask) {
    const inside = maskPixelsInBox(cmp.mask, cmp.width, cmp.height, region, REGION_PAD);
    if (inside === 0) return { note, fixedRound: F, state: "changed_elsewhere", diff };
  }
  return { note, fixedRound: F, state: "ready", diff };
}

export function computeQueue(ws: Workspace): Queue {
  const R = latestRound(ws);
  const fb = readFeedback(ws);
  const notes: Record<NoteStatus, number> = { open: 0, in_progress: 0, fixed: 0, approved: 0, dismissed: 0 };
  for (const n of fb.notes) notes[n.status]++;
  const openNotes = notes.open + notes.in_progress;

  if (!R) {
    const cov = computeCoverage(ws, null);
    return {
      round: null, fixes: [], unexpected: [], missing: cov.missing, catalog: cov.catalog, notes,
      counts: { fixes: notes.fixed, unexpected: 0, missing: 0, openNotes }, done: false,
    };
  }

  const fixes = fb.notes.filter((n) => n.status === "fixed").map((n) => checkFix(ws, n, R));

  const unexpected: UnexpectedChange[] = [];
  const ch = R.changes;
  if (ch) {
    const candidates: UnexpectedChange[] = [
      ...ch.added.map((key) => ({ key, kind: "added" as const })),
      ...ch.removed.map((key) => ({ key, kind: "removed" as const })),
      ...Object.entries(ch.changed).map(([key, stat]) => ({ key, kind: stat.class, stat })),
    ];
    const pending = fb.notes.filter((n) => statusBeforeRound(n, R.round) === "fixed");
    for (const c of candidates) {
      const explained = pending.some((n) => covers(ws, n, c.key));
      const acked = fb.acks.some((a) => a.round === R.round && resolveAlias(ws.config, a.shot) === c.key);
      if (!explained && !acked) unexpected.push(c);
    }
    unexpected.sort((a, b) => (a.key < b.key ? -1 : 1));
  }

  const cov = computeCoverage(ws, R);
  const missing = cov.missing;
  const counts = { fixes: fixes.length, unexpected: unexpected.length, missing: missing.length, openNotes };
  const done = notes.open + notes.in_progress + notes.fixed === 0 && unexpected.length === 0 && missing.length === 0;
  return { round: R.round, label: R.label, fixes, unexpected, missing, catalog: cov.catalog, notes, counts, done };
}
