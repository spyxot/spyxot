import { type CatalogCheck, catalogEntry, checkCatalog, shotInfo } from "./derive.js";
import { latestRound } from "./rounds.js";
import type { Round, Tags } from "./schema.js";
import type { Workspace } from "./workspace.js";

export interface Requirement {
  screen: string;
  state: string;
  /** extra tag overrides from a `require` rule (e.g. textSize=ax3) */
  tags: Record<string, string>;
  label: string;
  /** Set when the requirement is a catalog entry: met by a screenshot that entry describes. */
  catalogKey?: string;
  /** The entry's one-liner. */
  about?: string;
}

export interface CoverageResult {
  round: number | null;
  required: (Requirement & { shots: string[] })[];
  missing: Requirement[];
  present: Requirement[];
  /** shots whose screen/state is not declared (shown, never an error) */
  extra: string[];
  /** How the screenshots line up with the catalog in review.config.json. */
  catalog: CatalogCheck;
}

const labelOf = (screen: string, state: string, tags: Record<string, string>): string => {
  const extra = Object.entries(tags).map(([k, v]) => `${k}=${v}`);
  return `${screen} / ${state}${extra.length ? ` (${extra.join(", ")})` : ""}`;
};

/**
 * What should exist. With a catalog, every catalog entry. Without one, the (screen, state, extra tags) tuples from
 * `screens` and `require` (design 6.4).
 */
export function requirements(ws: Workspace): Requirement[] {
  const catalog = Object.entries(ws.config.shots);
  if (catalog.length)
    return catalog.map(([key, e]) => {
      const { screen, state, ...rest } = e.tags;
      const tags = Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, String(v)]));
      return { screen: String(screen), state: state === undefined ? "default" : String(state), tags, label: key, catalogKey: key, about: e.about };
    });
  const base: Requirement[] = [];
  for (const [screen, def] of Object.entries(ws.config.screens))
    for (const state of def.states) base.push({ screen, state, tags: {}, label: labelOf(screen, state, {}) });
  const out = [...base];
  const seen = new Set(out.map((r) => r.label));
  for (const rule of ws.config.require) {
    for (const b of base) {
      const tuple: Record<string, string> = { screen: b.screen, state: b.state };
      if (!Object.entries(rule.for).every(([k, v]) => tuple[k] === v)) continue;
      const tags = { ...b.tags, ...rule.tags };
      const label = labelOf(b.screen, b.state, tags);
      if (seen.has(label)) continue;
      seen.add(label);
      out.push({ screen: b.screen, state: b.state, tags, label });
    }
  }
  return out;
}

export function satisfies(ws: Workspace, req: Requirement, tags: Tags, catalogKey: string | null = null): boolean {
  if (req.catalogKey) return catalogKey === req.catalogKey;
  if (String(tags.screen) !== req.screen || String(tags.state) !== req.state) return false;
  for (const [k, v] of Object.entries(req.tags)) if (String(tags[k]) !== v) return false;
  // every other defaulted tag (theme, textSize, ...) must be at its default
  for (const [k, v] of Object.entries(ws.config.derive.defaults)) {
    if (k === "screen" || k === "state" || k in req.tags) continue;
    if (String(tags[k]) !== v) return false;
  }
  return true;
}

export function computeCoverage(ws: Workspace, round: Round | null = latestRound(ws)): CoverageResult {
  const reqs = requirements(ws);
  const infoByKey = new Map(
    Object.entries(round?.shots ?? {}).map(([key, rec]) => [key, shotInfo(ws.config, { key, manifestTags: rec.manifestTags, step: rec.step })]),
  );
  const tagsByKey = new Map([...infoByKey].map(([k, i]) => [k, i.tags] as [string, Tags]));
  const required = reqs.map((r) => ({
    ...r,
    shots: [...infoByKey].filter(([, i]) => satisfies(ws, r, i.tags, i.catalogKey)).map(([k]) => k),
  }));
  const declared = new Set(reqs.map((r) => `${r.screen}\u0000${r.state}`));
  const extra =
    reqs.length === 0
      ? []
      : reqs[0]!.catalogKey
        ? [...tagsByKey.keys()].filter((k) => !catalogEntry(ws.config, k))
        : [...tagsByKey].filter(([, t]) => !declared.has(`${t.screen}\u0000${t.state}`)).map(([k]) => k);
  return {
    round: round?.round ?? null,
    required,
    missing: required.filter((r) => r.shots.length === 0).map(({ shots: _s, ...r }) => r),
    present: required.filter((r) => r.shots.length > 0).map(({ shots: _s, ...r }) => r),
    extra,
    catalog: checkCatalog(ws.config, tagsByKey.keys()),
  };
}
