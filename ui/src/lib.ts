import type { AppState, ShotView, Tags } from "./types";

/** "coach / default", using the screen's declared title when it has one. */
export function shotTitle(state: AppState | null, tags: Tags | undefined, key: string): string {
  if (!tags) return key;
  const screen = String(tags.screen ?? key);
  const title = state?.screens?.[screen]?.title ?? screen;
  return tags.state && tags.state !== "default" ? `${title} / ${tags.state}` : title;
}

export function latestShot(state: AppState | null, key: string): ShotView | undefined {
  return state?.latest?.shots.find((s) => s.key === key);
}

export function relTime(iso: string): string {
  const d = (Date.now() - new Date(iso).getTime()) / 1000;
  if (d < 45) return "just now";
  if (d < 3600) return `${Math.round(d / 60)} min ago`;
  if (d < 86400) return `${Math.round(d / 3600)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}
