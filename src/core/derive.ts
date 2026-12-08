import type { CatalogEntry, Config, Tags } from "./schema.js";

export interface DeriveInput {
  key: string;
  manifestTags?: Tags | undefined;
  /** The capture step that wrote the screenshot: its `tags` apply. */
  step?: string | undefined;
}

export interface ShotInfo {
  tags: Tags;
  /** The catalog's one-liner, or null when the screenshot is not in the catalog. */
  about: string | null;
  /** The catalog entry that describes it, or null: then its tags were guessed from the file name. */
  catalogKey: string | null;
  source: string | null;
}

/**
 * The catalog entry for a key: the exact key, else the key with leading folders dropped, so the entry
 * "app/coach" also covers "iphone-se/app/coach" written by a per-device step.
 */
export function catalogEntry(config: Config, key: string): { key: string; entry: CatalogEntry } | null {
  const parts = key.split("/");
  for (let i = 0; i < parts.length; i++) {
    const k = parts.slice(i).join("/");
    const entry = config.shots[k];
    if (entry) return { key: k, entry };
  }
  return null;
}

/** Tags a capture step puts on everything it writes. */
function stepTags(config: Config, step: string | undefined): Record<string, string> {
  if (!step) return {};
  return config.capture?.steps?.find((s) => s.name === step)?.tags ?? {};
}

const compiled = new WeakMap<Config, RegExp[]>();
function rulesFor(config: Config): RegExp[] {
  let r = compiled.get(config);
  if (!r) {
    r = config.derive.rules.map((rule) => new RegExp(rule.match));
    compiled.set(config, r);
  }
  return r;
}

function coerce(tag: string, value: string): string | number {
  if (tag === "step") {
    const n = Number(value);
    if (value.trim() !== "" && Number.isFinite(n)) return n;
  }
  return value;
}

/** Effective tags for a key (design 5.2): see shotInfo. */
export function deriveTags(config: Config, input: DeriveInput): Tags {
  return shotInfo(config, input).tags;
}

/**
 * Tags and description for a screenshot. Earlier sources are never overwritten by later ones:
 * manifest tags, the catalog entry, the capture step's tags; only a screenshot the catalog does not know falls back
 * to reading its file name (rules, then `rest` parsing); defaults last.
 */
export function shotInfo(config: Config, input: DeriveInput): ShotInfo {
  const { key } = input;
  const tags: Tags = {};
  const setIfUnset = (name: string, value: string | number): void => {
    if (tags[name] === undefined) tags[name] = value;
  };

  // 1. manifest
  for (const [k, v] of Object.entries(input.manifestTags ?? {})) tags[k] = v;

  const hit = catalogEntry(config, key);
  const fromStep = stepTags(config, input.step);
  for (const [k, v] of Object.entries(hit?.entry.tags ?? {})) setIfUnset(k, v);
  for (const [k, v] of Object.entries(fromStep)) setIfUnset(k, v);
  if (hit) {
    const defaults = { state: "default", ...config.derive.defaults };
    for (const [name, value] of Object.entries(defaults)) setIfUnset(name, value);
    return { tags, about: hit.entry.about, catalogKey: hit.key, source: hit.entry.source ?? null };
  }

  // Not in the catalog: read the file name. Leading folders the step already named (a device folder) are not part of it.
  const known = new Set(Object.values(fromStep));
  const segs = key.split("/");
  while (segs.length > 1 && known.has(segs[0]!)) segs.shift();
  const name = segs.join("/");

  // 2. first matching rule
  let rest: string | undefined;
  let matched = false;
  const regexes = rulesFor(config);
  for (const [i, re] of regexes.entries()) {
    const m = re.exec(name);
    if (!m) continue;
    matched = true;
    for (const [name, value] of Object.entries(m.groups ?? {})) {
      if (value === undefined) continue;
      if (name === "rest") rest = value;
      else setIfUnset(name, coerce(name, value));
    }
    for (const [name, value] of Object.entries(config.derive.rules[i]!.tags ?? {})) {
      setIfUnset(name, coerce(name, value));
    }
    break;
  }

  // 3. rest parsing
  if (!matched) {
    const slash = name.indexOf("/");
    if (slash > 0) setIfUnset("flow", name.slice(0, slash));
    rest = name.slice(name.lastIndexOf("/") + 1);
  }
  if (rest !== undefined) {
    const vocab = Object.entries(config.derive.vocab);
    const tokens: string[] = [];
    for (const token of rest.split("-")) {
      if (token === "") continue;
      const hit = vocab.find(([, values]) => values.includes(token));
      if (hit) setIfUnset(hit[0], hit[1].find((v) => v === token)!);
      else tokens.push(token);
    }
    let remaining = tokens;
    if (tags.screen === undefined) {
      const ids = Object.keys(config.screens)
        .map((id) => ({ id, n: id.split("-").length }))
        .sort((a, b) => b.n - a.n);
      const hit = ids.find(({ id, n }) => tokens.slice(0, n).join("-") === id);
      if (hit) {
        tags.screen = hit.id;
        remaining = tokens.slice(hit.n);
      } else {
        tags.screen = tokens.join("-") || rest;
        remaining = [];
      }
    }
    if (remaining.length > 0) setIfUnset("state", remaining.join("-"));
  }

  // 4. defaults
  const defaults = { state: "default", ...config.derive.defaults };
  for (const [name, value] of Object.entries(defaults)) setIfUnset(name, value);
  return { tags, about: null, catalogKey: null, source: null };
}

/** Tags in reading order: screen, state, then by name. */
export function orderedTags(tags: Tags): [string, string | number][] {
  const rank = (k: string) => (k === "screen" ? 0 : k === "state" ? 1 : 2);
  return Object.entries(tags).sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
}

export interface CatalogCheck {
  /** The project has a catalog at all. */
  used: boolean;
  entries: number;
  /** Catalog entries no screenshot matches. */
  missing: string[];
  /** Screenshots the catalog does not describe: their tags are guessed from the file name. */
  uncataloged: string[];
  /** Entry tag values outside the values `derive.vocab` declares for that tag ("textSize=ax, expected ax3"). */
  badValues: { key: string; tag: string; value: string; expected: string[] }[];
}

/** Compare the screenshots that exist with the catalog. */
export function checkCatalog(config: Config, keys: Iterable<string>): CatalogCheck {
  const list = [...keys];
  const entries = Object.keys(config.shots);
  const matched = new Set<string>();
  const uncataloged: string[] = [];
  for (const k of list) {
    const hit = catalogEntry(config, k);
    if (hit) matched.add(hit.key);
    else uncataloged.push(k);
  }
  const badValues: CatalogCheck["badValues"] = [];
  for (const [key, e] of Object.entries(config.shots))
    for (const [tag, value] of Object.entries(e.tags)) {
      const expected = config.derive.vocab[tag];
      if (expected && !expected.includes(String(value)) && String(value) !== config.derive.defaults[tag])
        badValues.push({ key, tag, value: String(value), expected });
    }
  return {
    used: entries.length > 0,
    entries: entries.length,
    missing: entries.filter((e) => !matched.has(e)).sort(),
    uncataloged: entries.length ? uncataloged.sort() : [],
    badValues,
  };
}
