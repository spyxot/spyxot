import { viewPath } from "./blobs.js";
import { deriveTags, shotInfo } from "./derive.js";
import { latestRound } from "./rounds.js";
import type { Note } from "./schema.js";
import type { Workspace } from "./workspace.js";

/** A note plus the context agents and UIs need: effective tags, source file, absolute image paths. */
export function enrichNote(ws: Workspace, n: Note) {
  const round = latestRound(ws);
  const rec = round?.shots[n.shot];
  const info = shotInfo(ws.config, { key: n.shot, manifestTags: rec?.manifestTags, step: rec?.step });
  const tags = info.tags;
  const screen = typeof tags.screen === "string" ? tags.screen : undefined;
  return {
    ...n,
    tags,
    /** What the screenshot shows, from the catalog. */
    about: info.about,
    source: info.source ?? rec?.source ?? (screen ? ws.config.screens[screen]?.source : undefined) ?? null,
    images: {
      baseline: n.baseline ? viewPath(ws, n.baseline.blob) : null,
      latest: rec ? viewPath(ws, rec.blob) : null,
    },
  };
}
export type EnrichedNote = ReturnType<typeof enrichNote>;

/** Filter notes by status/shot/screen using the latest round's effective tags. */
export function screenOfFor(ws: Workspace): (shot: string) => string {
  const round = latestRound(ws);
  return (shot) => String(deriveTags(ws.config, { key: shot, manifestTags: round?.shots[shot]?.manifestTags, step: round?.shots[shot]?.step }).screen);
}
