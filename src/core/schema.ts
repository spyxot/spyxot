import { z } from "zod";

/** Tag values are strings, except `step` which is a number. */
export const tagValueSchema = z.union([z.string(), z.number()]);
export const tagsSchema = z.record(z.string(), tagValueSchema);
export type Tags = z.infer<typeof tagsSchema>;

const sha = z.string().regex(/^sha256:[0-9a-f]{64}$/, "expected sha256:<64 hex>");
const fraction = z.number().min(0).max(1);

export const rectSchema = z.object({ x: fraction, y: fraction, w: fraction, h: fraction }).strict();
export type Rect = z.infer<typeof rectSchema>;

// ---------- review.config.json ----------

export const catalogEntrySchema = z
  .object({
    /** One line on what the screenshot shows and why it exists: "Coach while the adapter is still connecting". */
    about: z.string().min(1).refine((s) => !/[\r\n]/.test(s), "one line, no line breaks"),
    /** screen, state and any other parameters (theme, textSize, orientation...), as set up by the test. */
    tags: z.record(z.string(), z.union([z.string(), z.number()])).refine((t) => typeof t.screen === "string" && t.screen !== "", "tags need a \"screen\""),
    /** Code that renders this screen. */
    source: z.string().optional(),
  })
  .strict();
export type CatalogEntry = z.infer<typeof catalogEntrySchema>;

const sourceSchema = z.object({
  dir: z.string().min(1),
  include: z.array(z.string()).default(["**/*.png"]),
  prefix: z.string().optional(),
});

const ruleSchema = z.object({
  match: z.string().refine((s) => {
    try {
      new RegExp(s);
      return true;
    } catch {
      return false;
    }
  }, "not a valid regular expression"),
  tags: z.record(z.string(), z.string()).optional(),
});

/** Where a capture run writes its screenshots: a source with this dir reads the latest capture run. */
export const CAPTURE_SOURCE = "@capture";

const captureStepSchema = z.object({
  /** Short id, also used for the log file name. */
  name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "use letters, digits, . _ -"),
  /** Shell command. `{out}` is replaced with the run's output folder (also in env as SPYXOT_OUT). */
  command: z.string().min(1),
  cwd: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
  /** Globs (on shot keys) this step is responsible for. When the step fails, only these keys are kept as stale. */
  produces: z.array(z.string()).optional(),
  timeoutSec: z.number().int().positive().optional(),
  retries: z.number().int().min(0).max(5).optional(),
  /** false for preparation steps (a build) that write no screenshots: judged by exit code alone. */
  images: z.boolean().optional(),
  /** Tags for every screenshot this step writes, e.g. { "device": "iphone-se" } when a step runs on one device. */
  tags: z.record(z.string(), z.string()).optional(),
});
export type CaptureStep = z.infer<typeof captureStepSchema>;

const captureSchema = z
  .object({
    /** One-command form; same as a single step named "capture". */
    command: z.string().min(1).optional(),
    steps: z.array(captureStepSchema).min(1).optional(),
    cwd: z.string().optional(),
    env: z.record(z.string(), z.string()).optional(),
    timeoutSec: z.number().int().positive().default(1800),
    retries: z.number().int().min(0).max(5).default(1),
  })
  .refine((c) => !!c.command !== !!c.steps, "capture needs either \"command\" or \"steps\", not both");

export const configSchema = z.object({
  version: z.literal(1),
  /** Where screenshots come from. Defaults to the latest capture run when `capture` is set. */
  sources: z.array(sourceSchema).min(1).optional(),
  derive: z
    .object({
      rules: z.array(ruleSchema).default([]),
      vocab: z.record(z.string(), z.array(z.string())).default({}),
      defaults: z.record(z.string(), z.string()).default({}),
    })
    .default({ rules: [], vocab: {}, defaults: {} }),
  screens: z
    .record(
      z.string(),
      z.object({
        title: z.string().optional(),
        source: z.string().optional(),
        states: z.array(z.string()).default([]),
      }),
    )
    .default({}),
  require: z
    .array(z.object({ for: z.record(z.string(), z.string()), tags: z.record(z.string(), z.string()) }))
    .default([]),
  ignore: z.array(z.object({ match: z.string(), rects: z.array(rectSchema).min(1) })).default([]),
  diff: z
    .object({
      pixelTolerance: z.number().min(0).max(1).default(0.1),
      minorRatio: z.number().min(0).max(1).default(0.001),
    })
    .default({ pixelTolerance: 0.1, minorRatio: 0.001 }),
  aliases: z.record(z.string(), z.string()).default({}),
  capture: captureSchema.optional(),
  /**
   * The catalog: every screenshot the project should have, keyed by its path without ".png" (app/coach-connecting).
   * Its tags are taken as written, never guessed from the file name, and an entry with no screenshot is missing.
   * An entry also covers the same file under a folder in front (iphone-se/app/coach-connecting), for device folders.
   */
  shots: z.record(z.string().min(1), catalogEntrySchema).default({}),
}).transform((c, ctx) => {
  if (c.sources) return { ...c, sources: c.sources };
  if (c.capture) return { ...c, sources: [{ dir: CAPTURE_SOURCE, include: ["**/*.png"] }] };
  ctx.addIssue({ code: "custom", path: ["sources"], message: "add \"sources\" (folders of screenshots) or \"capture\" (a command that makes them)" });
  return z.NEVER;
});
export type Config = z.infer<typeof configSchema>;
export type ConfigInput = z.input<typeof configSchema>;

// ---------- screens.manifest.json ----------

export const manifestSchema = z.object({
  version: z.literal(1),
  shots: z
    .array(
      z.object({
        file: z.string(),
        id: z.string().optional(),
        title: z.string().optional(),
        source: z.string().optional(),
        tags: tagsSchema.optional(),
      }),
    )
    .default([]),
  edges: z.array(z.object({ from: z.string(), to: z.string(), label: z.string().optional() })).default([]),
});
export type Manifest = z.infer<typeof manifestSchema>;

// ---------- rounds/NNNN.json ----------

export const diffClassSchema = z.enum(["identical", "minor", "changed"]);
export type DiffClass = z.infer<typeof diffClassSchema>;

export const shotRecordSchema = z.object({
  blob: sha,
  pixels: sha,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  bytes: z.number().int().nonnegative(),
  file: z.string(),
  source: z.string().optional(),
  manifestTags: tagsSchema.optional(),
  /** The capture step that wrote this screenshot. */
  step: z.string().optional(),
  /** Joined from scroll frames: the height of one screen, where the board folds the card, and how many frames. */
  viewport: z.object({ height: z.number().int().positive(), frames: z.number().int().positive() }).optional(),
  /** Not recaptured: the capture step that makes this shot failed, so the last good image was carried over. */
  stale: z.object({ since: z.number().int().positive(), run: z.string(), step: z.string() }).optional(),
});
export type ShotRecord = z.infer<typeof shotRecordSchema>;

export const changeStatSchema = z.object({
  class: z.enum(["minor", "changed"]),
  diffPixels: z.number().int().nonnegative(),
  ratio: z.number().min(0).max(1),
  bbox: rectSchema.nullable(),
});
export type ChangeStat = z.infer<typeof changeStatSchema>;

export const roundSchema = z.object({
  version: z.literal(1),
  round: z.number().int().positive(),
  createdAt: z.string(),
  label: z.string().optional(),
  git: z.object({ commit: z.string(), dirty: z.boolean() }).optional(),
  shots: z.record(z.string(), shotRecordSchema),
  edges: z.array(z.object({ from: z.string(), to: z.string(), label: z.string().optional() })).default([]),
  /** null for round 1, which has nothing to compare against. */
  changes: z
    .object({
      base: z.number().int().positive(),
      added: z.array(z.string()),
      removed: z.array(z.string()),
      /** Carried over from the previous round because their capture step failed. */
      stale: z.array(z.string()).default([]),
      changed: z.record(z.string(), changeStatSchema),
      unchanged: z.number().int().nonnegative(),
      renameHints: z.array(z.object({ from: z.string(), to: z.string() })),
    })
    .nullable(),
});
export type Round = z.infer<typeof roundSchema>;

// ---------- feedback.json ----------

export const noteKindSchema = z.enum(["spacing", "copy", "flow", "redesign", "bug", "other"]);
export type NoteKind = z.infer<typeof noteKindSchema>;
export const noteStatusSchema = z.enum(["open", "in_progress", "fixed", "approved", "dismissed"]);
export type NoteStatus = z.infer<typeof noteStatusSchema>;

export const regionSchema = z.union([
  z.object({ type: z.literal("box"), x: fraction, y: fraction, w: fraction, h: fraction }).strict(),
  z.object({ type: z.literal("pin"), x: fraction, y: fraction }).strict(),
]);
export type Region = z.infer<typeof regionSchema>;

const evBase = { at: z.string(), by: z.string(), round: z.number().int().nonnegative() };
export const eventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("created"), ...evBase }),
  z.object({ type: z.literal("claimed"), ...evBase }),
  z.object({
    type: z.literal("fixed"),
    ...evBase,
    summary: z.string(),
    files: z.array(z.string()).optional(),
  }),
  z.object({ type: z.literal("approved"), ...evBase }),
  z.object({ type: z.literal("reopened"), ...evBase, reason: z.string().optional() }),
  z.object({ type: z.literal("dismissed"), ...evBase, reason: z.string().optional() }),
  z.object({ type: z.literal("comment"), ...evBase, text: z.string() }),
]);
export type NoteEvent = z.infer<typeof eventSchema>;

export const refSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("image"), path: z.string() }),
  z.object({ type: z.literal("url"), url: z.string() }),
]);

export const noteSchema = z.object({
  id: z.string().regex(/^N\d+$/),
  shot: z.string(),
  region: regionSchema.nullable(),
  text: z.string(),
  kind: noteKindSchema,
  status: noteStatusSchema,
  baseline: z.object({ round: z.number().int().nonnegative(), blob: sha }).nullable(),
  affects: z.array(z.string()).default([]),
  refs: z.array(refSchema).default([]),
  events: z.array(eventSchema).min(1),
});
export type Note = z.infer<typeof noteSchema>;

export const ackSchema = z.object({
  shot: z.string(),
  round: z.number().int().positive(),
  at: z.string(),
  by: z.string(),
});
export type Ack = z.infer<typeof ackSchema>;

/** Status implied by an event sequence, or an error message for an illegal sequence. */
export function replayStatus(events: readonly NoteEvent[]): { status: NoteStatus } | { error: string } {
  if (events.length === 0) return { error: "a note needs at least a \"created\" event" };
  let status: NoteStatus | null = null;
  for (const [i, e] of events.entries()) {
    if (i === 0) {
      if (e.type !== "created") return { error: `first event must be "created", got "${e.type}"` };
      status = "open";
      continue;
    }
    const s: NoteStatus = status as NoteStatus;
    switch (e.type) {
      case "created":
        return { error: `event ${i}: "created" may only be the first event` };
      case "comment":
        break;
      case "claimed":
        if (s !== "open") return { error: `event ${i}: cannot claim a note that is ${s}` };
        status = "in_progress";
        break;
      case "fixed":
        if (s !== "open" && s !== "in_progress") return { error: `event ${i}: cannot fix a note that is ${s}` };
        status = "fixed";
        break;
      case "approved":
        if (s !== "fixed") return { error: `event ${i}: cannot approve a note that is ${s}` };
        status = "approved";
        break;
      case "reopened":
        if (s !== "fixed" && s !== "approved" && s !== "dismissed")
          return { error: `event ${i}: cannot reopen a note that is ${s}` };
        status = "open";
        break;
      case "dismissed":
        if (s !== "open" && s !== "in_progress" && s !== "fixed")
          return { error: `event ${i}: cannot dismiss a note that is ${s}` };
        status = "dismissed";
        break;
    }
  }
  return { status: status as NoteStatus };
}

export const feedbackBaseSchema = z.object({
  version: z.literal(1),
  notes: z.array(noteSchema),
  acks: z.array(ackSchema),
});

export const feedbackSchema = feedbackBaseSchema.superRefine((fb, ctx) => {
  const seen = new Set<string>();
  fb.notes.forEach((n, ni) => {
    if (seen.has(n.id)) ctx.addIssue({ code: "custom", path: ["notes", ni, "id"], message: `duplicate note id ${n.id}` });
    seen.add(n.id);
    const r = replayStatus(n.events);
    if ("error" in r) ctx.addIssue({ code: "custom", path: ["notes", ni, "events"], message: `${n.id}: ${r.error}` });
    else if (r.status !== n.status)
      ctx.addIssue({
        code: "custom",
        path: ["notes", ni, "status"],
        message: `${n.id}: status "${n.status}" does not match the status implied by its events ("${r.status}")`,
      });
  });
});
export type Feedback = z.infer<typeof feedbackSchema>;

export function formatZodError(err: z.ZodError): string {
  return err.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
}
