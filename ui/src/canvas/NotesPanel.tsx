import { useEffect, useMemo, useRef } from "react";
import { relTime, shotTitle, latestShot } from "../lib";
import { go, href } from "../route";
import { useStore } from "../store";
import type { Note } from "../types";

/** The number a comment shows on its pin and in the list: N12 -> 12. */
export const noteNum = (id: string): string => id.replace(/^N/, "");

const createdAt = (n: Note): string => n.events[0]?.at ?? "";

function CommentCard({ n, active, onCard, onSelect }: { n: Note; active: boolean; onCard: boolean; onSelect: () => void }) {
  const state = useStore((s) => s.state)!;
  const setHover = useStore((s) => s.setHoverNote);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: "nearest" });
  }, [active]);
  return (
    <article
      ref={ref}
      className={`comment ${active ? "is-active" : ""} ${onCard ? "is-on-card" : ""}`}
      data-testid={`comment-${n.id}`}
      onMouseEnter={() => setHover(n.id)}
      onMouseLeave={() => setHover(null)}
    >
      <button type="button" className="comment-hit" aria-label={`Show comment ${noteNum(n.id)}`} aria-pressed={active} onClick={onSelect} />
      <span className="comment-num" aria-hidden="true">{noteNum(n.id)}</span>
      <div className="comment-body">
        <p className="comment-text">{n.text}</p>
        <footer className="comment-meta">
          <span className="comment-where" title={n.shot}>{shotTitle(state, latestShot(state, n.shot)?.tags, n.shot)}</span>
          {n.affects.length ? (
            <>
              <span aria-hidden="true">·</span>
              <span className="comment-affects" title={n.affects.join(", ")}>{n.affects.length + 1} screens</span>
            </>
          ) : null}
          <span aria-hidden="true">·</span>
          <time className="comment-time" dateTime={createdAt(n)} title={new Date(createdAt(n)).toLocaleString()}>{relTime(createdAt(n))}</time>
        </footer>
      </div>
    </article>
  );
}

/** Every comment on the board, newest first. Selecting one selects its screen and moves the camera to it. */
export function NotesPanel({ selectedKey, selectedNote }: { selectedKey: string | null; selectedNote: string | null }) {
  const state = useStore((s) => s.state)!;
  const list = useMemo(
    () => state.notes.filter((n) => n.status !== "dismissed").sort((a, b) => createdAt(b).localeCompare(createdAt(a)) || Number(noteNum(b.id)) - Number(noteNum(a.id))),
    [state.notes],
  );

  // Picking a comment opens its screen (and any it applies to) in the viewer; the board stays where it is.
  const pick = (n: Note) => go(href.note(n.id), true);

  return (
    <aside className="panel" aria-label="Comments" data-testid="comments-panel">
      <header className="panel-head">
        <h2>Comments</h2>
        <span className="panel-count">{list.length}</span>
      </header>
      <div className="panel-body">
        {list.length ? (
          <div className="comments">
            {list.map((n) => (
              <CommentCard key={n.id} n={n} active={n.id === selectedNote} onCard={n.shot === selectedKey && n.id !== selectedNote} onSelect={() => pick(n)} />
            ))}
          </div>
        ) : (
          <p className="pempty">No comments yet. Pick the box (B) or pin (P) tool and mark a screen.</p>
        )}
      </div>
    </aside>
  );
}
