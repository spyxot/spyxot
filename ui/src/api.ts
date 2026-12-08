import type { AppState, Note, NoteKind, Region, RoundView } from "./types";

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, init);
  const text = await r.text();
  const body = text ? JSON.parse(text) : null;
  if (!r.ok) throw new ApiError(body?.error ?? `${r.status} ${r.statusText}`, r.status);
  return body as T;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export const hex = (ref: string): string => ref.replace(/^sha256:/, "");
export const blobUrl = (ref: string): string => `/api/blob/${hex(ref)}`;
export const thumbUrl = (ref: string): string => `/api/thumb/${hex(ref)}`;
export const diffUrl = (a: string, b: string, key: string): string =>
  `/api/diff?a=${hex(a)}&b=${hex(b)}&key=${encodeURIComponent(key)}`;
export const attachmentUrl = (p: string): string => `/api/attachments/${p.split("/").pop()}`;

export interface SnapshotResponse {
  written: boolean;
  round: number;
  shotCount: number;
  reason?: string;
  summary: { added: string[]; removed: string[]; changed: string[]; minor: string[]; unchanged: number };
  queue: { fixes: number; unexpected: number; missing: number; openNotes: number };
  done: boolean;
}

export type NoteEventBody =
  | { type: "claim" }
  | { type: "approve" }
  | { type: "reopen"; reason: string }
  | { type: "dismiss"; reason?: string }
  | { type: "comment"; text: string };

export const api = {
  state: () => req<AppState>("/api/state"),
  round: (n: number) => req<RoundView>(`/api/rounds/${n}`),
  createNote: (b: { shot: string; text: string; kind: NoteKind; region: Region | null; affects?: string[]; refs?: { type: "url"; url: string }[] }) =>
    req<Note>("/api/notes", json("POST", b)),
  patchNote: (id: string, b: { text?: string; kind?: NoteKind; region?: Region | null }) =>
    req<Note>(`/api/notes/${id}`, json("PATCH", b)),
  event: (id: string, b: NoteEventBody) => req<Note>(`/api/notes/${id}/events`, json("POST", b)),
  attach: (id: string, file: File) =>
    req<{ path: string; url: string }>(`/api/notes/${id}/attachments`, {
      method: "POST",
      headers: { "content-type": "image/png" },
      body: file,
    }),
  ack: (shot: string, round?: number) => req<unknown>("/api/acks", json("POST", { shot, round })),
  snapshot: () => req<SnapshotResponse>("/api/snapshot", json("POST", {})),
  /** Starts capture + snapshot in the background; progress shows up in state.capture.running. */
  capture: () => req<{ started: boolean }>("/api/capture", json("POST", {})),
  lastCapture: () => req<{ run: string; round: number | null; written: boolean; error: string | null } | null>("/api/capture/last"),
};
