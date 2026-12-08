import { create } from "zustand";
import { api } from "./api";
import type { AppState, Region, RoundView } from "./types";

export type Theme = "dark" | "light";
export interface Toast {
  id: number;
  text: string;
  tone: "neutral" | "good" | "bad";
}

export type Tool = "select" | "box" | "pin";

/** Which tag is mapped to each axis of the board, plus filters and the layer at the front. */
export interface View {
  x: string;
  y: string;
  z: string;
  /** The Z value whose layer is at the front of every stack. null: the first value. */
  zActive: string | null;
  filters: [string, string][];
}

/**
 * A comment being written. `region` is the box or pin it points at on `shot`; with several screens selected it may
 * have none (it is about the screens as a whole), and which screens it covers is the selection when it is posted.
 */
export interface Draft {
  shot: string;
  region: Region | null;
  text: string;
}

const VIEW_KEY = "spyxot.view.v2";
/** The same setting saved under the app's old name, read once so a rename does not reset the board. */
const OLD_VIEW_KEY = "shotloop.view.v2";
export const DEFAULT_VIEW: View = { x: "state", y: "screen", z: "theme", zActive: null, filters: [] };
function loadView(): View {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY) ?? localStorage.getItem(OLD_VIEW_KEY) ?? "null");
    // Filters have no UI any more: a saved one would hide shots with no way to clear it.
    if (v && typeof v.x === "string" && typeof v.y === "string" && typeof v.z === "string") return { ...DEFAULT_VIEW, ...v, filters: [] };
  } catch {
    /* ignore */
  }
  return DEFAULT_VIEW;
}

interface Store {
  view: View;
  setView: (patch: Partial<View>) => void;
  tool: Tool;
  setTool: (t: Tool) => void;
  draft: Draft | null;
  setDraft: (d: Draft | null) => void;
  hoverNote: string | null;
  setHoverNote: (id: string | null) => void;
  help: boolean;
  setHelp: (b: boolean) => void;

  state: AppState | null;
  error: string | null;
  live: boolean;
  rounds: Record<number, RoundView>;
  theme: Theme;
  toasts: Toast[];
  snapshotting: boolean;
  refresh: () => Promise<void>;
  ensureRounds: () => Promise<void>;
  setTheme: (t: Theme) => void;
  toast: (text: string, tone?: Toast["tone"]) => void;
  dismissToast: (id: number) => void;
  setSnapshotting: (b: boolean) => void;
}

let toastId = 0;
let inflight: Promise<void> | null = null;
let again = false;

export const useStore = create<Store>((set, get) => ({
  view: loadView(),
  setView: (patch) => {
    const view = { ...get().view, ...patch };
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify(view));
    } catch {
      /* private mode */
    }
    set({ view });
  },
  tool: "select",
  setTool: (tool) => set({ tool }),
  draft: null,
  setDraft: (draft) => set({ draft }),
  hoverNote: null,
  setHoverNote: (hoverNote) => set({ hoverNote }),
  help: false,
  setHelp: (help) => set({ help }),
  state: null,
  error: null,
  live: false,
  rounds: {},
  theme: (document.documentElement.dataset.theme as Theme) === "light" ? "light" : "dark",
  toasts: [],
  snapshotting: false,

  // Coalesces bursts of SSE events into at most one request in flight plus one follow-up.
  refresh: async () => {
    if (inflight) {
      again = true;
      return inflight;
    }
    inflight = (async () => {
      do {
        again = false;
        try {
          const state = await api.state();
          set({ state, error: null });
        } catch (e) {
          set({ error: (e as Error).message });
        }
      } while (again);
    })();
    try {
      await inflight;
    } finally {
      inflight = null;
    }
  },

  // Round indexes are immutable, so each is fetched once.
  ensureRounds: async () => {
    const s = get().state;
    if (!s) return;
    const have = get().rounds;
    const need = s.rounds.map((r) => r.round).filter((n) => !have[n]);
    if (need.length === 0) return;
    const got = await Promise.all(need.map((n) => api.round(n).catch(() => null)));
    const next = { ...get().rounds };
    for (const r of got) if (r) next[r.round] = r;
    set({ rounds: next });
  },

  setTheme: (theme) => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("spyxot.theme", theme);
    } catch {
      /* private mode */
    }
    set({ theme });
  },

  toast: (text, tone = "neutral") => {
    const id = ++toastId;
    set({ toasts: [...get().toasts.slice(-2), { id, text, tone }] });
    setTimeout(() => get().dismissToast(id), tone === "bad" ? 7000 : 3600);
  },
  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
  setSnapshotting: (snapshotting) => set({ snapshotting }),
}));

/** Live refresh: the server pushes `change` when feedback.json or a round changes. */
export function connectLive(): () => void {
  let es: EventSource | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const open = () => {
    es = new EventSource("/api/events");
    es.addEventListener("hello", () => {
      useStore.setState({ live: true });
      void useStore.getState().refresh();
    });
    es.addEventListener("change", () => void useStore.getState().refresh());
    es.onerror = () => {
      useStore.setState({ live: false });
      es?.close();
      retry = setTimeout(open, 2000);
    };
  };
  open();
  return () => {
    clearTimeout(retry);
    es?.close();
  };
}

/** Run a reviewer action, report errors as a toast, refresh state afterwards. */
export async function act<T>(fn: () => Promise<T>, ok?: string): Promise<T | undefined> {
  const s = useStore.getState();
  try {
    const r = await fn();
    if (ok) s.toast(ok, "good");
    await s.refresh();
    return r;
  } catch (e) {
    s.toast((e as Error).message, "bad");
    return undefined;
  }
}
