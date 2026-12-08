import type { CaptureReport, CatalogCheck, CoverageResult, Note, Queue, RunningCapture, SnapshotResult } from "../core/index.js";

const pct = (r: number): string => `${(r * 100).toFixed(r < 0.001 ? 4 : 2)}%`;

export function formatQueue(q: Queue): string {
  if (q.round === null) return "No rounds yet. Run `spyxot snapshot`.";
  const L: string[] = [`Round ${q.round}${q.label ? ` · ${q.label}` : ""}`];
  L.push("", `Fixes to check (${q.fixes.length})`);
  for (const f of q.fixes) L.push(`  ${f.note.id.padEnd(4)} ${f.state.padEnd(18)} ${f.note.shot}  "${f.note.text}"`);
  L.push("", `Unexpected changes (${q.unexpected.length})`);
  for (const u of q.unexpected) L.push(`  ${u.kind.padEnd(8)} ${u.key}${u.stat ? `  ${pct(u.stat.ratio)}` : ""}`);
  L.push("", `Missing (${q.missing.length})`);
  for (const m of q.missing) L.push(`  ${m.label}${m.about ? `  · ${m.about}` : ""}`);
  L.push("", ...formatCatalog(q.catalog));
  L.push("", `Notes: ${Object.entries(q.notes).map(([k, n]) => `${k} ${n}`).join(", ")}`);
  L.push(q.done ? "Done: yes" : "Done: no");
  return L.join("\n");
}

export function formatSnapshot(r: SnapshotResult, q: Queue): string {
  const L: string[] = [];
  if (!r.written) L.push(`${r.reason}; nothing written (use --force to make a round anyway)`);
  else {
    const s = r.summary;
    L.push(
      `Round ${r.round} created: ${r.shotCount} shots` +
        (s.base ? ` (vs round ${s.base}: ${s.added.length} added, ${s.removed.length} removed, ${s.changed.length} changed, ${s.minor.length} minor, ${s.unchanged} unchanged)` : ""),
    );
    for (const k of s.removed) L.push(`  removed: ${k}`);
    if (s.stale.length) L.push(`  not recaptured (kept the previous image): ${s.stale.length} shot${s.stale.length === 1 ? "" : "s"}`);
    for (const h of s.renameHints) L.push(`  rename? ${h.from} -> ${h.to} (add to "aliases" to keep notes and history)`);
  }
  for (const k of r.skipped) L.push(`  skipped ${k.file}: ${k.reason}`);
  L.push(`Queue: ${q.counts.fixes} fixes to check, ${q.counts.unexpected} unexpected changes, ${q.counts.missing} missing states, ${q.counts.openNotes} open notes`);
  return L.join("\n");
}

/** How the screenshots line up with the catalog, in a few lines. */
export function formatCatalog(c: CatalogCheck, missing?: string[]): string[] {
  if (!c.used) return ['Catalog: none, so tags are guessed from file names. Add "shots" to review.config.json (spyxot skill: "The catalog").'];
  const L = [`Catalog: ${c.entries} entries`];
  const list = (xs: string[]) => `${xs.slice(0, 12).join(", ")}${xs.length > 12 ? `, … (${xs.length - 12} more)` : ""}`;
  if (missing?.length) L.push(`  ${missing.length} entr${missing.length === 1 ? "y has" : "ies have"} no screenshot: ${list(missing)}`);
  if (c.uncataloged.length) L.push(`  ${c.uncataloged.length} screenshot${c.uncataloged.length === 1 ? " is" : "s are"} not in the catalog (tags guessed from the file name): ${list(c.uncataloged)}`);
  for (const b of c.badValues) L.push(`  ${b.key}: ${b.tag}=${b.value} is not one of the declared values (${b.expected.join(", ")})`);
  if (L.length === 1) L[0] += ", all screenshots described";
  return L;
}

export function formatCoverage(c: CoverageResult): string {
  if (c.required.length === 0) return "No screens declared in review.config.json; nothing is required.";
  const L = c.required.map((r) => `${r.shots.length ? "ok     " : "MISSING"} ${r.label}${r.shots.length ? `  (${r.shots.join(", ")})` : ""}`);
  L.push("", `${c.present.length} present, ${c.missing.length} missing, ${c.extra.length} extra`);
  for (const e of c.extra) L.push(`  extra: ${e}`);
  L.push("", ...formatCatalog(c.catalog));
  return L.join("\n");
}

export function formatNote(n: Note & { images: { baseline: string | null; latest: string | null }; source: string | null; about?: string | null }): string {
  const L = [`${n.id} [${n.status}] ${n.kind} on ${n.shot}`];
  if (n.about) L.push(`  screenshot: ${n.about}`);
  L.push(`  ${n.text}`);
  if (n.region) L.push(`  region: ${JSON.stringify(n.region)}`);
  if (n.source) L.push(`  source: ${n.source}`);
  if (n.images.latest) L.push(`  latest: ${n.images.latest}`);
  if (n.images.baseline) L.push(`  baseline: ${n.images.baseline}`);
  if (n.affects.length) L.push(`  affects: ${n.affects.join(", ")}`);
  L.push("  history:");
  for (const e of n.events) {
    const detail = e.type === "fixed" ? ` ${e.summary}` : e.type === "comment" ? ` ${e.text}` : "reason" in e && e.reason ? ` ${e.reason}` : "";
    L.push(`    ${e.at} r${e.round} ${e.by} ${e.type}${detail}`);
  }
  return L.join("\n");
}

const secs = (ms: number): string => `${Math.round(ms / 1000)}s`;

export function formatCapture(r: CaptureReport, catalog?: CatalogCheck): string {
  const L: string[] = [`Capture ${r.run}: ${r.ok ? "ok" : "PROBLEMS"} · ${r.produced.length} screenshots`];
  for (const s of r.steps) {
    const what =
      s.status === "failed"
        ? `FAILED (${s.reason === "no_files" ? "exit 0 but no PNG written" : s.reason === "stitch" ? "scroll frames could not be joined" : s.reason === "timeout" ? "timed out" : s.reason === "spawn" ? "could not start" : `exit ${s.exitCode}`}, ${s.kind} problem)`
        : s.status === "flaky" ? `ok after ${s.attempts} attempts` : "ok";
    L.push(`  ${s.name.padEnd(16)} ${what.padEnd(48)} ${String(s.files).padStart(4)} png  ${secs(s.durationMs)}`);
  }
  if (r.stale.length) L.push(`  ${r.stale.length} screen${r.stale.length === 1 ? "" : "s"} not recaptured: kept the previous image, marked in the review`);
  if (r.removed.length) L.push(`  ${r.removed.length} screen${r.removed.length === 1 ? "" : "s"} no longer produced by a step that succeeded: ${r.removed.slice(0, 8).join(", ")}${r.removed.length > 8 ? ", …" : ""}`);
  if (r.brief) L.push(`  What went wrong and how to fix it: ${r.brief}`);
  if (catalog) L.push(...formatCatalog(catalog, catalog.missing).map((l) => `  ${l}`));
  return L.join("\n");
}

export function formatCaptureStatus(c: { configured: boolean; running: RunningCapture | null; last: CaptureReport | null }): string {
  if (!c.configured) return 'Capture: not set up (add "capture" to review.config.json)';
  if (c.running) return `Capture: running (${c.running.index}/${c.running.total}: ${c.running.step}, since ${c.running.startedAt})`;
  if (!c.last) return 'Capture: set up, never run (run "spyxot snapshot --run")';
  const failed = c.last.steps.filter((s) => s.status === "failed").map((s) => s.name);
  if (c.last.ok && !c.last.stale.length) return `Capture: last run ${c.last.run} ok, ${c.last.produced.length} screenshots`;
  return [
    `Capture: last run ${c.last.run} had problems: ${failed.length ? `step${failed.length === 1 ? "" : "s"} ${failed.join(", ")} failed` : "output unreadable"}, ${c.last.stale.length} screen${c.last.stale.length === 1 ? "" : "s"} not recaptured`,
    `  Fix brief: ${c.last.brief}`,
  ].join("\n");
}
