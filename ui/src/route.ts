import { useSyncExternalStore } from "react";

/**
 * One screen; the hash only says what is selected or open on top of the canvas.
 *   #/card/<key>[?and=<key>…][&at=<i>.<round>…]  one card is selected, or several (the first is the primary); `at`
 *                                                says selected card i is an earlier round of its screen
 *   #/note/<id>                                  a comment (and its card) is selected
 * Older links (#/shot/..., #/board, #/check/...) still resolve.
 */
export type Route =
  | { name: "home"; q: URLSearchParams }
  | { name: "card"; frames: Frame[]; q: URLSearchParams }
  | { name: "note"; id: string; q: URLSearchParams };

/** One selected card: a screen as of the latest round (round null), or as of an earlier round. */
export interface Frame {
  key: string;
  round: number | null;
}
/** A frame's identity, for sets and React keys (NUL cannot occur in a file path, so it cannot collide). */
export const frameId = (f: Frame): string => (f.round === null ? f.key : `${f.key}\u0000${f.round}`);
export const latestFrame = (key: string): Frame => ({ key, round: null });

function framesOf(keys: string[], at: string[]): Frame[] {
  const frames = keys.map(latestFrame);
  for (const a of at) {
    const m = /^(\d+)\.(\d+)$/.exec(a);
    const f = m ? frames[Number(m[1])] : undefined;
    if (f) f.round = Number(m![2]);
  }
  const seen = new Set<string>();
  return frames.filter((f) => !seen.has(frameId(f)) && !!seen.add(frameId(f)));
}

export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#/, "") || "/";
  const [pathPart = "/", query = ""] = raw.split("?");
  const q = new URLSearchParams(query);
  const parts = pathPart.split("/").filter(Boolean).map(decodeURIComponent);
  const rest = (i: number) => parts.slice(i).join("/");
  if ((parts[0] === "card" || parts[0] === "shot") && parts[1]) {
    const note = q.get("note");
    if (note) return { name: "note", id: note, q };
    return { name: "card", frames: framesOf([rest(1), ...q.getAll("and").filter(Boolean)], q.getAll("at")), q };
  }
  if (parts[0] === "note" && parts[1]) return { name: "note", id: parts[1], q };
  if ((parts[0] === "check" || parts[0] === "compare") && parts[1] === "note" && parts[2]) return { name: "note", id: parts[2], q };
  if ((parts[0] === "check" || parts[0] === "compare") && parts[1] === "change" && parts[2]) return { name: "card", frames: [latestFrame(rest(2))], q };
  return { name: "home", q };
}

const subscribe = (cb: () => void) => {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
};

export function useHash(): string {
  return useSyncExternalStore(subscribe, () => window.location.hash);
}

export function useRoute(): Route {
  return parseHash(useHash());
}

/** Keys keep their slashes readable in the URL: each segment is encoded on its own. */
const encKey = (key: string): string => key.split("/").map(encodeURIComponent).join("/");
export const href = {
  home: () => "#/",
  card: (key: string) => `#/card/${encKey(key)}`,
  /** Several cards: the first is the primary, the rest ride along as ?and=; earlier rounds as ?at=<index>.<round>. */
  frames: (frames: Frame[]) => {
    if (frames.length === 0) return "#/";
    const q = [
      ...frames.slice(1).map((f) => `and=${encodeURIComponent(f.key)}`),
      ...frames.flatMap((f, i) => (f.round === null ? [] : [`at=${i}.${f.round}`])),
    ];
    return `#/card/${encKey(frames[0]!.key)}${q.length ? `?${q.join("&")}` : ""}`;
  },
  cards: (keys: string[]) => href.frames(keys.map(latestFrame)),
  note: (id: string) => `#/note/${id}`,
};

export function go(h: string, replace = false): void {
  if (window.location.hash === h || (h === "#/" && !window.location.hash)) return;
  if (replace) {
    window.history.replaceState(null, "", h);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  } else window.location.hash = h.replace(/^#/, "");
}
