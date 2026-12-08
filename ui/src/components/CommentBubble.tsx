import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { api } from "../api";
import { go, href } from "../route";
import { act, type Draft, useStore } from "../store";
import type { Region } from "../types";

const W = 288;
const GAP = 14;
const EDGE = 10;

/** Post a comment (on `shot`, and on `affects` too), clear the draft, then select the new comment. */
export async function postComment(c: { shot: string; region: Region | null; text: string; affects: string[] }): Promise<boolean> {
  const created = await act(() =>
    api.createNote({ shot: c.shot, text: c.text.trim(), kind: "other", region: c.region, ...(c.affects.length ? { affects: c.affects } : {}) }),
  );
  if (!created) return false;
  useStore.getState().setDraft(null);
  go(href.note(created.id), true);
  return true;
}

/**
 * The comment box that opens next to a freshly drawn box or pin on a single selected screen (with several selected,
 * the viewer's composer takes the comment instead). It is placed beside the mark and follows it as the
 * view moves or scrolls, flipping to the other side when it would run out of `root`. `anchor` finds the image the
 * draft's region is a fraction of.
 */
export function CommentBubble({
  rootRef,
  anchor,
  draft,
  hidden,
}: {
  rootRef: RefObject<HTMLElement | null>;
  anchor: (root: HTMLElement, shot: string) => HTMLElement | null;
  draft: Draft & { region: Region };
  hidden: boolean;
}) {
  const setDraft = useStore((s) => s.setDraft);
  const formRef = useRef<HTMLFormElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [saving, setSaving] = useState(false);

  // Track the mark every frame: the camera animates and layers transition, so one measurement is not enough.
  useLayoutEffect(() => {
    let raf = 0;
    const tick = () => {
      const root = rootRef.current;
      const img = root ? anchor(root, draft.shot) : null;
      if (root && img) {
        const rr = root.getBoundingClientRect();
        const lr = img.getBoundingClientRect();
        const g = draft.region;
        const x0 = lr.left - rr.left + g.x * lr.width;
        const y0 = lr.top - rr.top + g.y * lr.height;
        const x1 = g.type === "box" ? x0 + g.w * lr.width : x0;
        const h = formRef.current?.offsetHeight ?? 130;
        const y1 = g.type === "box" ? y0 + g.h * lr.height : y0;
        const pinPad = g.type === "pin" ? 8 : 0;
        // Beside the mark (right, else left); when neither side has room, below it (else above), never over it.
        let left = x1 + GAP + pinPad;
        let top = y0 - (g.type === "pin" ? 18 : 0);
        if (left + W > rr.width - EDGE) left = x0 - GAP - W - pinPad;
        if (left < EDGE) {
          left = Math.max(EDGE, Math.min((x0 + x1) / 2 - W / 2, rr.width - W - EDGE));
          top = y1 + GAP + pinPad + h <= rr.height - EDGE ? y1 + GAP + pinPad : y0 - GAP - pinPad - h;
        }
        left = Math.max(EDGE, Math.min(left, rr.width - W - EDGE));
        top = Math.max(EDGE, Math.min(top, rr.height - h - EDGE));
        setPos((p) => (p && Math.abs(p.left - left) < 0.5 && Math.abs(p.top - top) < 0.5 ? p : { left, top }));
      } else setPos(null);
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [rootRef, anchor, draft.shot, draft.region]);

  // Focus once the bubble is placed, and again whenever a new mark is drawn for the same draft.
  const placed = !!pos && !hidden;
  useLayoutEffect(() => {
    if (placed) taRef.current?.focus({ preventScroll: true });
  }, [placed, draft.region]);

  if (!pos || hidden) return null;
  const save = async () => {
    if (!draft.text.trim() || saving) return;
    setSaving(true);
    await postComment({ ...draft, affects: [] });
    setSaving(false);
  };
  return (
    <form
      ref={formRef}
      className="bubble canvas-ui"
      style={{ left: pos.left, top: pos.top, width: W }}
      aria-label="New comment"
      data-testid="comment-bubble"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setDraft(null);
        }
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          void save();
        }
      }}
    >
      <textarea ref={taRef} aria-label="Comment" placeholder="Add a comment" rows={3} value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} />
      <div className="bubble-actions">
        <span className="bubble-hint">
          <kbd className="kbd">⌘</kbd>
          <kbd className="kbd">↵</kbd>
        </span>
        <span className="spacer" />
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => setDraft(null)}>
          Cancel
        </button>
        <button type="submit" className="btn btn-sm btn-primary" disabled={!draft.text.trim() || saving}>
          {saving ? "Posting" : "Post"}
        </button>
      </div>
    </form>
  );
}
