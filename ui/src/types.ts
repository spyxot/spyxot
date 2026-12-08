// The API's own types, imported type-only from the server so the UI cannot drift from it.
import type { buildState, roundView } from "../../src/server/state";
import type { Region, NoteKind, NoteStatus } from "../../src/core/schema";
import type { CheckState } from "../../src/core/queue";

export type AppState = ReturnType<typeof buildState>;
export type RoundView = ReturnType<typeof roundView>;
export type ShotView = RoundView["shots"][number];
export type Note = AppState["notes"][number];
export type FixItem = AppState["queue"]["fixes"][number];
export type UnexpectedItem = AppState["queue"]["unexpected"][number];
export type Requirement = AppState["queue"]["missing"][number];
export type Tags = ShotView["tags"];
export type { Region, NoteKind, NoteStatus, CheckState };

export const NOTE_KINDS: NoteKind[] = ["spacing", "copy", "flow", "redesign", "bug", "other"];
