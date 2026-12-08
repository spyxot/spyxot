import fs from "node:fs";
import path from "node:path";
import {
  type Ack, type Feedback, type Note, type NoteEvent, type NoteKind, type NoteStatus, type Region,
  feedbackSchema, formatZodError, noteKindSchema, regionSchema,
} from "./schema.js";
import { isPng } from "./png.js";
import { latestRound } from "./rounds.js";
import { SpyxotError, atomicWrite, nowIso, sleepSync } from "./util.js";
import { type Workspace, resolveAlias } from "./workspace.js";

export const feedbackPath = (ws: Workspace): string => path.join(ws.dir, "feedback.json");
const lockPath = (ws: Workspace): string => path.join(ws.dir, ".lock");

const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 20_000;

const emptyFeedback = (): Feedback => ({ version: 1, notes: [], acks: [] });

/** Read and validate feedback.json. A missing file is an empty store; an invalid file throws. */
export function readFeedback(ws: Workspace): Feedback {
  const file = feedbackPath(ws);
  if (!fs.existsSync(file)) return emptyFeedback();
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    throw new SpyxotError(
      `${file} is not valid JSON (${(e as Error).message}). Fix it by hand; spyxot will not overwrite it.`,
      "feedback_invalid",
    );
  }
  const r = feedbackSchema.safeParse(raw);
  if (!r.success)
    throw new SpyxotError(
      `${file} is invalid: ${formatZodError(r.error)}. Fix it by hand; spyxot will not overwrite it.`,
      "feedback_invalid",
    );
  return r.data;
}

function acquireLock(ws: Workspace): () => void {
  const lock = lockPath(ws);
  fs.mkdirSync(ws.dir, { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const fd = fs.openSync(lock, "wx");
      fs.writeSync(fd, `${process.pid} ${nowIso()}\n`);
      fs.closeSync(fd);
      return () => fs.rmSync(lock, { force: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    try {
      if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) {
        fs.rmSync(lock, { force: true });
        continue;
      }
    } catch {
      continue; // lock vanished between checks
    }
    if (Date.now() > deadline) throw new SpyxotError(`could not take ${lock} (held by another process)`, "lock_timeout");
    sleepSync(5 + Math.floor(Math.random() * 15));
  }
}

/** The single writer path for feedback.json: lock, read, validate, apply, validate, atomic write. */
export function mutateFeedback<T>(ws: Workspace, fn: (fb: Feedback) => T): T {
  const release = acquireLock(ws);
  try {
    const fb = readFeedback(ws);
    const result = fn(fb);
    const checked = feedbackSchema.safeParse(fb);
    if (!checked.success)
      throw new SpyxotError(`refusing to write an invalid feedback.json: ${formatZodError(checked.error)}`, "feedback_invalid");
    atomicWrite(feedbackPath(ws), JSON.stringify(checked.data, null, 2) + "\n");
    return result;
  } finally {
    release();
  }
}

const currentRound = (ws: Workspace): number => latestRound(ws)?.round ?? 0;

function find(fb: Feedback, id: string): Note {
  const n = fb.notes.find((x) => x.id === id);
  if (!n) throw new SpyxotError(`no note ${id}`, "no_note");
  return n;
}

export function nextNoteId(fb: Feedback): string {
  const max = fb.notes.reduce((m, n) => Math.max(m, Number(n.id.slice(1))), 0);
  return `N${max + 1}`;
}

function push(ws: Workspace, note: Note, ev: DistributiveOmit<NoteEvent, "at" | "round">): void {
  note.events.push({ ...ev, at: nowIso(), round: currentRound(ws) } as NoteEvent);
}
type DistributiveOmit<T, K extends string> = T extends unknown ? Omit<T, K> : never;

function transition(ws: Workspace, id: string, allowed: NoteStatus[], verb: string, ev: DistributiveOmit<NoteEvent, "at" | "round">, to: NoteStatus, extra?: (n: Note) => void): Note {
  return mutateFeedback(ws, (fb) => {
    const note = find(fb, id);
    if (!allowed.includes(note.status))
      throw new SpyxotError(`cannot ${verb} ${id}: it is ${note.status} (allowed from: ${allowed.join(", ")})`, "illegal_transition");
    push(ws, note, ev);
    note.status = to;
    extra?.(note);
    return structuredClone(note);
  });
}

export interface AddNoteInput {
  shot: string;
  text: string;
  kind?: NoteKind | undefined;
  region?: Region | null | undefined;
  by?: string | undefined;
  affects?: string[] | undefined;
  refs?: Note["refs"] | undefined;
}

export function addNote(ws: Workspace, input: AddNoteInput): Note {
  const round = latestRound(ws);
  if (!round) throw new SpyxotError("no round exists yet; run `spyxot snapshot` first", "no_round");
  const shot = resolveAlias(ws.config, input.shot);
  const rec = round.shots[shot];
  if (!rec) throw new SpyxotError(`unknown shot "${input.shot}" (not in round ${round.round})`, "unknown_shot");
  const kind = noteKindSchema.parse(input.kind ?? "other");
  const region = input.region ? regionSchema.parse(input.region) : null;
  if (!input.text.trim()) throw new SpyxotError("note text is empty", "invalid_input");
  return mutateFeedback(ws, (fb) => {
    const note: Note = {
      id: nextNoteId(fb),
      shot,
      region,
      text: input.text,
      kind,
      status: "open",
      baseline: { round: round.round, blob: rec.blob },
      affects: input.affects ?? [],
      refs: input.refs ?? [],
      events: [],
    };
    note.events.push({ type: "created", at: nowIso(), by: input.by ?? "agent", round: round.round });
    fb.notes.push(note);
    return structuredClone(note);
  });
}

export const claimNote = (ws: Workspace, id: string, by = "agent"): Note =>
  transition(ws, id, ["open"], "claim", { type: "claimed", by }, "in_progress");

export interface FixInput {
  summary: string;
  files?: string[] | undefined;
  affects?: string[] | undefined;
  by?: string | undefined;
}

export function fixNote(ws: Workspace, id: string, input: FixInput): Note {
  if (!input.summary.trim()) throw new SpyxotError("a fix needs a non-empty --summary", "invalid_input");
  return transition(
    ws, id, ["open", "in_progress"], "mark fixed",
    { type: "fixed", by: input.by ?? "agent", summary: input.summary, ...(input.files?.length ? { files: input.files } : {}) },
    "fixed",
    (n) => {
      for (const a of input.affects ?? []) if (!n.affects.includes(a)) n.affects.push(a);
    },
  );
}

export function commentNote(ws: Workspace, id: string, text: string, by = "agent"): Note {
  if (!text.trim()) throw new SpyxotError("comment text is empty", "invalid_input");
  return mutateFeedback(ws, (fb) => {
    const note = find(fb, id);
    push(ws, note, { type: "comment", by, text });
    return structuredClone(note);
  });
}

// Reviewer actions: used by the UI later, deliberately not exposed in the CLI or MCP.
export const approveNote = (ws: Workspace, id: string, by = "human"): Note =>
  transition(ws, id, ["fixed"], "approve", { type: "approved", by }, "approved");

export const reopenNote = (ws: Workspace, id: string, reason?: string, by = "human"): Note =>
  transition(ws, id, ["fixed", "approved", "dismissed"], "reopen", { type: "reopened", by, ...(reason ? { reason } : {}) }, "open");

export const dismissNote = (ws: Workspace, id: string, reason?: string, by = "human"): Note =>
  transition(ws, id, ["open", "in_progress", "fixed"], "dismiss", { type: "dismissed", by, ...(reason ? { reason } : {}) }, "dismissed");

/** Accept an unexpected change on one key in one round (default: the latest). */
export function ackShot(ws: Workspace, shot: string, by = "human", round?: number): Ack {
  const r = round ?? currentRound(ws);
  if (r < 1) throw new SpyxotError("no round exists yet", "no_round");
  const ack: Ack = { shot: resolveAlias(ws.config, shot), round: r, at: nowIso(), by };
  return mutateFeedback(ws, (fb) => {
    if (!fb.acks.some((a) => a.shot === ack.shot && a.round === ack.round)) fb.acks.push(ack);
    return ack;
  });
}

export interface NoteFilter {
  status?: NoteStatus | undefined;
  shot?: string | undefined;
  screen?: string | undefined;
  /** tags by shot key; required for the `screen` filter */
  screenOf?: ((shot: string) => string | undefined) | undefined;
}

export function listNotes(ws: Workspace, filter: NoteFilter = {}): Note[] {
  return readFeedback(ws).notes.filter(
    (n) =>
      (!filter.status || n.status === filter.status) &&
      (!filter.shot || n.shot === resolveAlias(ws.config, filter.shot)) &&
      (!filter.screen || filter.screenOf?.(n.shot) === filter.screen),
  );
}

export function getNote(ws: Workspace, id: string): Note {
  return find(readFeedback(ws), id);
}

export interface UpdateNoteInput {
  text?: string | undefined;
  kind?: NoteKind | undefined;
  /** `null` clears the region */
  region?: Region | null | undefined;
}

/** Edit a note's text, kind or region (reviewer UI). Does not add an event. */
export function updateNote(ws: Workspace, id: string, input: UpdateNoteInput): Note {
  if (input.text !== undefined && !input.text.trim()) throw new SpyxotError("note text is empty", "invalid_input");
  const kind = input.kind === undefined ? undefined : noteKindSchema.parse(input.kind);
  const region = input.region === undefined ? undefined : input.region === null ? null : regionSchema.parse(input.region);
  return mutateFeedback(ws, (fb) => {
    const note = find(fb, id);
    if (input.text !== undefined) note.text = input.text;
    if (kind !== undefined) note.kind = kind;
    if (region !== undefined) note.region = region;
    return structuredClone(note);
  });
}

/** Store a reference image under .review/attachments/ and link it from the note. */
export function addAttachment(ws: Workspace, id: string, bytes: Buffer): { note: Note; path: string } {
  if (!isPng(bytes)) throw new SpyxotError("attachments must be PNG images", "invalid_input");
  return mutateFeedback(ws, (fb) => {
    const note = find(fb, id);
    const n = note.refs.filter((r) => r.type === "image").length + 1;
    let rel = `.review/attachments/${id}-${n}.png`;
    for (let i = n; fs.existsSync(path.join(ws.root, rel)); ) rel = `.review/attachments/${id}-${++i}.png`;
    atomicWrite(path.join(ws.root, rel), bytes);
    note.refs.push({ type: "image", path: rel });
    return { note: structuredClone(note), path: rel };
  });
}
