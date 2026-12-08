import {
  type Round, type Tags, type Workspace, computeCoverage, computeQueue, effectiveTags, shotInfo,
  enrichNote, latestRound, listRoundNumbers, loadRound, readFeedback, hasBlob, captureSteps, latestCaptureReport, readRunning, liveCaptureShots,
} from "../core/index.js";
import fs from "node:fs";

const hex = (ref: string): string => ref.replace(/^sha256:/, "");

export function shotView(ws: Workspace, round: Round, key: string) {
  const rec = round.shots[key]!;
  const h = hex(rec.blob);
  const info = shotInfo(ws.config, { key, manifestTags: rec.manifestTags, step: rec.step });
  return {
    key,
    tags: info.tags,
    /** The catalog's one-liner; null when the screenshot is not in the catalog (its tags are guessed). */
    about: info.about,
    cataloged: info.catalogKey !== null,
    /** The capture step that wrote it. */
    step: rec.step ?? null,
    /** Joined from scroll frames: the height of one screen and how many frames. */
    viewport: rec.viewport ?? null,
    capturedAt: round.createdAt,
    blob: rec.blob,
    pixels: rec.pixels,
    width: rec.width,
    height: rec.height,
    bytes: rec.bytes,
    file: rec.file,
    source: info.source ?? rec.source ?? null,
    blobUrl: `/api/blob/${h}`,
    thumbUrl: `/api/thumb/${h}`,
    blobAvailable: hasBlob(ws, rec.blob),
    /** Not recaptured: its capture step failed and this is the last good image. */
    stale: rec.stale ?? null,
    /** Set on screenshots from a capture that is still running (not in a round yet). */
    live: null as { run: string; fresh: boolean } | null,
    change: round.changes
      ? round.changes.added.includes(key)
        ? { class: "added" as const }
        : (round.changes.changed[key] ?? null)
      : null,
  };
}

export function roundView(ws: Workspace, round: Round) {
  return {
    round: round.round,
    createdAt: round.createdAt,
    label: round.label ?? null,
    git: round.git ?? null,
    edges: round.edges,
    changes: round.changes,
    shots: Object.keys(round.shots).map((k) => shotView(ws, round, k)),
  };
}

/** Capture as the UI shows it: is it set up, is it running, and how did the last run go. */
export function captureView(ws: Workspace) {
  const steps = captureSteps(ws.config).map((s) => s.name);
  const last = latestCaptureReport(ws);
  let brief: string | null = null;
  if (last?.brief) {
    try {
      brief = fs.readFileSync(last.brief, "utf8");
    } catch {
      brief = null;
    }
  }
  const running = readRunning(ws);
  const latest = running ? latestRound(ws) : null;
  // While a capture runs, the screenshots it has written so far, shaped like round shots so the board can show them.
  const live = running
    ? liveCaptureShots(ws, running.out).map((l) => {
        const url = `/api/live/${encodeURIComponent(running.run)}/${l.rel.split("/").map(encodeURIComponent).join("/")}?v=${Math.round(l.mtimeMs)}`;
        const info = shotInfo(ws.config, { key: l.key });
        return {
          key: l.key,
          tags: info.tags,
          about: info.about,
          cataloged: info.catalogKey !== null,
          step: null as string | null,
          viewport: null as { height: number; frames: number } | null,
          capturedAt: new Date(l.mtimeMs).toISOString(),
          blob: `live:${running.run}/${l.rel}`,
          pixels: `live:${running.run}/${l.rel}@${Math.round(l.mtimeMs)}`,
          width: l.width,
          height: l.height,
          bytes: l.bytes,
          file: l.rel,
          source: info.source,
          blobUrl: url,
          thumbUrl: url,
          blobAvailable: true,
          stale: null,
          live: { run: running.run, fresh: !latest?.shots[l.key] },
          change: null,
        };
      })
    : null;
  return {
    configured: steps.length > 0,
    steps,
    running,
    live,
    last: last
      ? {
          run: last.run,
          ok: last.ok,
          finishedAt: last.finishedAt,
          produced: last.produced.length,
          steps: last.steps.map((s) => ({ name: s.name, status: s.status, reason: s.reason, kind: s.kind, files: s.files, attempts: s.attempts })),
          stale: last.stale.length,
          removed: last.removed,
          briefPath: last.brief,
          brief,
        }
      : null,
  };
}

/** Everything the UI needs in one call. */
export function buildState(ws: Workspace) {
  const nums = listRoundNumbers(ws);
  const rounds = nums.map((n) => {
    const r = loadRound(ws, n);
    const c = r.changes;
    return {
      round: n,
      createdAt: r.createdAt,
      label: r.label ?? null,
      git: r.git ?? null,
      shotCount: Object.keys(r.shots).length,
      changes: c
        ? { base: c.base, added: c.added.length, removed: c.removed.length, changed: Object.values(c.changed).filter((s) => s.class === "changed").length, minor: Object.values(c.changed).filter((s) => s.class === "minor").length, unchanged: c.unchanged }
        : null,
    };
  });
  const latest = latestRound(ws);
  const shots = latest ? Object.keys(latest.shots).map((k) => shotView(ws, latest, k)) : [];

  const names = new Set<string>(["round"]);
  const values: Record<string, (string | number)[]> = { round: nums };
  const tagMaps: Tags[] = latest ? [...effectiveTags(ws, latest).values()] : [];
  for (const t of tagMaps)
    for (const [k, v] of Object.entries(t)) {
      names.add(k);
      const list = (values[k] ??= []);
      if (!list.includes(v)) list.push(v);
    }
  for (const list of Object.values(values)) list.sort((a, b) => (typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b))));

  const queue = computeQueue(ws);
  const roundCache = new Map<number, Round>();
  const roundOf = (n: number): Round | null => {
    if (!nums.includes(n)) return null;
    if (!roundCache.has(n)) roundCache.set(n, loadRound(ws, n));
    return roundCache.get(n)!;
  };
  const fixes = queue.fixes.map((f) => ({
    ...f,
    note: enrichNote(ws, f.note),
    beforeBlob: roundOf(f.fixedRound)?.shots[f.note.shot]?.blob ?? null,
    afterBlob: latest?.shots[f.note.shot]?.blob ?? null,
  }));
  const fb = readFeedback(ws);

  return {
    root: ws.root,
    rounds,
    latest: latest ? { round: latest.round, label: latest.label ?? null, createdAt: latest.createdAt, shots } : null,
    notes: fb.notes.map((n) => enrichNote(ws, n)),
    acks: fb.acks,
    queue: { ...queue, fixes },
    coverage: computeCoverage(ws),
    screens: ws.config.screens,
    require: ws.config.require,
    tags: { names: [...names], values },
    capture: captureView(ws),
  };
}
