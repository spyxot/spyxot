// The screen viewer: a selected screen at full size, with everything known about it. Several selected screens are
// paged through one at a time (‹ › or the arrow keys). On one screen, a comment starts from a box or pin drawn on it;
// with several selected, a composer at the bottom writes one comment for all of them (a mark is optional).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { boardShots } from "../board";
import { CommentBubble, postComment } from "../components/CommentBubble";
import { Img, Marks, type Mark } from "../components/Shot";
import { isTypingTarget, relTime, shotTitle } from "../lib";
import { type Frame, frameId, go, href, latestFrame } from "../route";
import { type Draft, type Tool, useStore } from "../store";
import type { AppState, Note, Region, ShotView } from "../types";

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const r4 = (v: number) => Math.round(v * 10000) / 10000;
const PAD = 16;
const MIN_COL = 180;

const orientation = (s: ShotView): string => (s.width === s.height ? "square" : s.width > s.height ? "landscape" : "portrait");
const tagOrder = (a: string, b: string): number => {
  const rank = (k: string) => (k === "screen" ? 0 : k === "state" ? 1 : 2);
  return rank(a) - rank(b) || a.localeCompare(b);
};

/** One line on what the screenshot shows, its parameters, and the facts Spyxot measured. */
export function ShotDetails({ shot, state }: { shot: ShotView; state: AppState }) {
  const tags = Object.entries(shot.tags).sort(([a], [b]) => tagOrder(a, b));
  const rows: [string, string][] = [
    ["Size", `${shot.width} × ${shot.height} px`],
    ["Orientation", orientation(shot)],
    ...(shot.viewport
      ? [["Length", `${(shot.height / shot.viewport.height).toFixed(1)} screens, joined from ${shot.viewport.frames} scroll frames`] as [string, string]]
      : []),
    ...(shot.step ? [["Capture step", shot.step] as [string, string]] : []),
    ["Captured", shot.live ? "just now, round not saved yet" : `${relTime(shot.capturedAt)} · ${new Date(shot.capturedAt).toLocaleString()}`],
    ...(shot.source ? [["Source", shot.source] as [string, string]] : []),
    ["File", shot.file],
  ];
  return (
    <section className="shot-details" aria-label="Screenshot details" data-testid="shot-details" data-key={shot.key}>
      <h3 className="shot-details-title">{shotTitle(state, shot.tags, shot.key)}</h3>
      {shot.about ? (
        <p className="shot-about" data-testid="shot-about">{shot.about}</p>
      ) : (
        <p className="shot-about is-guessed" data-testid="shot-about">Not in the catalog: these tags are guessed from the file name.</p>
      )}
      <ul className="shot-tags" aria-label="Parameters">
        {tags.map(([k, v]) => (
          <li key={k} className="shot-tag">
            <span className="shot-tag-k">{k}</span>
            <span className="shot-tag-v">{String(v)}</span>
          </li>
        ))}
      </ul>
      <details className="shot-facts-toggle">
        <summary>Details</summary>
        <dl className="shot-facts">
          {rows.map(([k, v]) => (
            <div key={k} className="shot-fact">
              <dt>{k}</dt>
              <dd className={k === "File" || k === "Source" ? "mono" : ""} title={v}>{v}</dd>
            </div>
          ))}
        </dl>
      </details>
    </section>
  );
}

interface DrawState {
  pointerId: number;
  key: string;
  rect: DOMRect;
  x0: number;
  y0: number;
  moved: boolean;
}

/** A selected card as the viewer shows it: an earlier round is for looking only (comments go on the latest round). */
interface Shown {
  id: string;
  frame: Frame;
  shot: ShotView;
  earlier: boolean;
}

export function Viewer({ state, frames, selectedNote }: { state: AppState; frames: Frame[]; selectedNote: string | null }) {
  const tool = useStore((s) => s.tool);
  const setTool = useStore((s) => s.setTool);
  const draft = useStore((s) => s.draft);
  const setDraft = useStore((s) => s.setDraft);
  const hoverNote = useStore((s) => s.hoverNote);
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(400);
  const [zoom, setZoom] = useState(1);
  const drawRef = useRef<DrawState | null>(null);
  const [drawing, setDrawing] = useState(false);

  const rounds = useStore((s) => s.rounds);
  const all = useMemo(() => boardShots(state).shots, [state]);
  // An earlier round's screens come from that round's index (fetched once, then kept).
  const wantsRounds = frames.some((f) => f.round !== null && !rounds[f.round]);
  useEffect(() => {
    if (wantsRounds) void useStore.getState().ensureRounds();
  }, [wantsRounds]);
  const shots = useMemo(
    () =>
      frames.flatMap((f): Shown[] => {
        const shot = f.round === null ? all.find((s) => s.key === f.key) : rounds[f.round]?.shots.find((s) => s.key === f.key);
        return shot ? [{ id: frameId(f), frame: f, shot, earlier: f.round !== null }] : [];
      }),
    [all, rounds, frames],
  );
  // Comments go on the latest round only.
  const shown = shots.filter((s) => !s.earlier).map((s) => s.shot.key);

  // The page: which selected screen is on show. A new selection starts at its first screen (the one clicked); screens
  // added to it (Shift-click, Shift-drag) are shown as they are added; a picked comment shows the screen it was made on.
  const [pageId, setPageId] = useState<string | null>(null);
  const prevIds = useRef<string[]>([]);
  const idsKey = frames.map(frameId).join("\n");
  useEffect(() => {
    const ids = idsKey ? idsKey.split("\n") : [];
    const prev = prevIds.current;
    prevIds.current = ids;
    const added = ids.filter((id) => !prev.includes(id));
    setPageId((cur) => (prev.length && added.length ? added[0]! : !prev.length ? ids[0] ?? null : cur && ids.includes(cur) ? cur : ids[0] ?? null));
  }, [idsKey]);
  useEffect(() => {
    const note = selectedNote ? state.notes.find((n) => n.id === selectedNote) : null;
    if (note) setPageId(note.shot);
  }, [selectedNote, state.notes]);
  const idx = Math.max(0, shots.findIndex((s) => s.id === pageId));
  const cur = shots[idx];
  const step = useCallback((d: number) => {
    const next = shots[idx + d];
    if (next) setPageId(next.id);
  }, [shots, idx]);

  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, [shots.length]);

  // The screen fits the panel's width (never wider than its own pixels), times the zoom.
  const fitCol = Math.max(MIN_COL, width - PAD * 2);
  const colOf = (s: Shown) => Math.round(Math.min(fitCol, s.shot.width) * zoom);

  // A screen taken out of the selection takes the mark drawn on it along: an empty comment goes, a written one stays
  // (without its mark) while any screen is left to put it on.
  const shownKey = shown.join("\n");
  useEffect(() => {
    if (!draft || shown.includes(draft.shot)) return;
    if (draft.text.trim() && shown.length) setDraft({ shot: shown[0]!, region: null, text: draft.text });
    else setDraft(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, shownKey, setDraft]);
  // Several screens: the composer at the bottom takes the comment. It also keeps a written comment that lost its mark.
  const composing = shown.length > 1 || (shown.length === 1 && !!draft && draft.region === null);

  // Tools: V select, B box, P pin. Esc: the comment being written, then the tool.
  useEffect(() => {
    if (!shots.length) return;
    const down = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target) || useStore.getState().help || e.metaKey || e.ctrlKey || e.altKey) return;
      const tools: Record<string, Tool> = { v: "select", b: "box", p: "pin" };
      const t = tools[e.key.toLowerCase()];
      if (t && !e.shiftKey) return setTool(t);
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        return step(e.key === "ArrowLeft" ? -1 : 1);
      }
      if (e.key === "Escape") {
        const s = useStore.getState();
        if (s.draft) (s.setDraft(null), e.stopImmediatePropagation());
        else if (s.tool !== "select") (s.setTool("select"), e.stopImmediatePropagation());
      }
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, [shots.length, setTool, step]);

  // Each page starts at the top of its screen.
  useLayoutEffect(() => {
    bodyRef.current?.scrollTo({ top: 0, left: 0 });
  }, [cur?.id]);

  // A comment picked in the comments panel: scroll its mark into the middle of the viewer.
  useEffect(() => {
    const note = selectedNote ? state.notes.find((n) => n.id === selectedNote) : null;
    const body = bodyRef.current;
    if (!note?.region || !body) return;
    const id = requestAnimationFrame(() => {
      const img = body.querySelector<HTMLElement>(`.viewer-img[data-key="${CSS.escape(note.shot)}"]`);
      if (!img) return;
      const br = body.getBoundingClientRect();
      const ir = img.getBoundingClientRect();
      const y = ir.top - br.top + body.scrollTop + note.region!.y * ir.height;
      const x = ir.left - br.left + body.scrollLeft + note.region!.x * ir.width;
      body.scrollTo({ top: Math.max(0, y - body.clientHeight / 3), left: Math.max(0, x - body.clientWidth / 2), behavior: "smooth" });
    });
    return () => cancelAnimationFrame(id);
  }, [selectedNote, state.notes, cur?.id]);

  const frac = (d: DrawState, cx: number, cy: number) => ({ x: clamp01((cx - d.rect.left) / d.rect.width), y: clamp01((cy - d.rect.top) / d.rect.height) });
  const putDraft = (key: string, region: Region) => {
    setDraft({ shot: key, region, text: useStore.getState().draft?.text ?? "" });
  };

  const onDown = (e: React.PointerEvent, item: Shown) => {
    if (tool === "select" || e.button !== 0) return;
    const s = item.shot;
    if (item.earlier) {
      useStore.getState().toast(`Round ${item.frame.round} is an earlier round: comment on the latest one`);
      return;
    }
    if (s.live) {
      useStore.getState().toast("Still capturing: comment once the round is saved");
      return;
    }
    const el = e.currentTarget as HTMLElement;
    const d: DrawState = { pointerId: e.pointerId, key: s.key, rect: el.getBoundingClientRect(), x0: 0, y0: 0, moved: false };
    const p = frac(d, e.clientX, e.clientY);
    d.x0 = p.x;
    d.y0 = p.y;
    drawRef.current = d;
    el.setPointerCapture(e.pointerId);
    setDrawing(true);
    e.preventDefault();
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drawRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    if (!d.moved && Math.hypot((e.clientX - d.rect.left) / d.rect.width - d.x0, (e.clientY - d.rect.top) / d.rect.height - d.y0) * d.rect.width > 4) d.moved = true;
    if (d.moved && tool === "box") {
      const p = frac(d, e.clientX, e.clientY);
      putDraft(d.key, { type: "box", x: r4(Math.min(d.x0, p.x)), y: r4(Math.min(d.y0, p.y)), w: r4(Math.abs(p.x - d.x0)), h: r4(Math.abs(p.y - d.y0)) });
    }
  };
  const onUp = (e: React.PointerEvent) => {
    const d = drawRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    drawRef.current = null;
    setDrawing(false);
    const cur = useStore.getState().draft;
    const tiny = cur?.region?.type === "box" && (cur.region.w < 0.01 || cur.region.h < 0.004);
    if (tool === "pin" || !d.moved || tiny) putDraft(d.key, { type: "pin", x: r4(d.x0), y: r4(d.y0) });
  };

  const anchor = useCallback((root: HTMLElement, shot: string) => root.querySelector<HTMLElement>(`.viewer-img[data-key="${CSS.escape(shot)}"]`), []);
  const nameOf = useCallback((k: string) => shotTitle(state, all.find((s) => s.key === k)?.tags, k), [state, all]);

  if (!shots.length)
    return (
      <div className="viewer viewer-empty" data-testid="viewer">
        <p>Click a screen on the board to see it here at full size. Shift-click or Shift-drag to select several and give them one comment.</p>
      </div>
    );

  return (
    <div ref={rootRef} className={`viewer tool-${tool} ${drawing ? "is-drawing" : ""}`} data-testid="viewer">
      <div className="viewer-bar" role="toolbar" aria-label="Viewer tools">
        <ToolButton tool="select" cur={tool} onClick={setTool} label="Select" k="V">
          <path d="M3.5 2.5 12 8l-4 1-2 4z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
        </ToolButton>
        <ToolButton tool="box" cur={tool} onClick={setTool} label="Draw a box to comment on" k="B">
          <rect x="2.5" y="3.5" width="11" height="9" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" strokeDasharray="2.4 1.6" />
        </ToolButton>
        <ToolButton tool="pin" cur={tool} onClick={setTool} label="Drop a pin to comment on" k="P">
          <path d="M8 14s4.5-4.2 4.5-7.5a4.5 4.5 0 0 0-9 0C3.5 9.8 8 14 8 14z" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <circle cx="8" cy="6.5" r="1.5" fill="currentColor" />
        </ToolButton>
        <span className="toolbar-sep" />
        <button type="button" className="tbtn" onClick={() => setZoom((z) => Math.max(0.25, z / 1.25))} aria-label="Zoom out" title="Zoom out">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 8h8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
        </button>
        <button type="button" className="zoom-pct" onClick={() => setZoom(1)} title="Fit to the panel" data-testid="viewer-zoom">
          {zoom === 1 ? "Fit" : `${Math.round(zoom * 100)}%`}
        </button>
        <button type="button" className="tbtn" onClick={() => setZoom((z) => Math.min(6, z * 1.25))} aria-label="Zoom in" title="Zoom in">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 8h8M8 4v8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
        </button>
      </div>
      {shots.length > 1 && cur ? (
        <div className="viewer-pager" data-testid="viewer-pager">
          <button type="button" className="tbtn" disabled={idx === 0} onClick={() => step(-1)} aria-label="Previous screen" title="Previous screen (←)" data-testid="viewer-prev">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>
          </button>
          <span className="viewer-pager-name" data-testid="viewer-page-name">
            {nameOf(cur.shot.key)}
            {cur.earlier ? <span className="viewer-pager-round"> · round {cur.frame.round}</span> : null}
          </span>
          <span className="viewer-pager-count" data-testid="viewer-page">
            {idx + 1} / {shots.length}
          </span>
          <button type="button" className="tbtn" disabled={idx === shots.length - 1} onClick={() => step(1)} aria-label="Next screen" title="Next screen (→)" data-testid="viewer-next">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>
          </button>
        </div>
      ) : null}
      <div ref={bodyRef} className="viewer-body">
        <div className="viewer-strip" style={{ padding: PAD }}>
          {cur ? (
            <ViewerScreen
              key={cur.id}
              item={cur}
              state={state}
              width={colOf(cur)}
              notes={state.notes}
              draft={!cur.earlier && draft?.shot === cur.shot.key ? draft.region : null}
              hoverNote={hoverNote}
              selectedNote={selectedNote}
              onDown={onDown}
              onMove={onMove}
              onUp={onUp}
            />
          ) : null}
        </div>
      </div>
      {/* One screen: the comment box sits by its mark. */}
      {!composing && draft?.region && cur && !cur.earlier && draft.shot === cur.shot.key ? (
        <CommentBubble rootRef={rootRef} anchor={anchor} draft={{ ...draft, region: draft.region }} hidden={drawing} />
      ) : null}
      {composing ? (
        <Composer
          keys={shown}
          curKey={cur && !cur.earlier ? cur.shot.key : null}
          leftOut={shots.length - shown.length}
          draft={draft}
          drawing={drawing}
          nameOf={nameOf}
          onPage={(k) => setPageId(frameId(latestFrame(k)))}
          onDrop={(k) => go(href.frames(frames.filter((f) => !(f.round === null && f.key === k))), true)}
        />
      ) : null}
    </div>
  );
}

function ViewerScreen({
  item,
  state,
  width,
  notes,
  draft,
  hoverNote,
  selectedNote,
  onDown,
  onMove,
  onUp,
}: {
  item: Shown;
  state: AppState;
  width: number;
  notes: Note[];
  draft: Region | null;
  hoverNote: string | null;
  selectedNote: string | null;
  onDown: (e: React.PointerEvent, s: Shown) => void;
  onMove: (e: React.PointerEvent) => void;
  onUp: (e: React.PointerEvent) => void;
}) {
  const { shot, earlier, frame } = item;
  // Comments belong to the latest round: an earlier round shows none.
  const own = earlier ? [] : notes.filter((n) => n.shot === shot.key && n.status !== "dismissed");
  // Comments made on another screen that were given to this one too.
  const shared = earlier ? [] : notes.filter((n) => n.shot !== shot.key && n.affects.includes(shot.key) && n.status !== "dismissed");
  const marks: Mark[] = own.map((n) => ({ id: n.id, region: n.region, tone: "accent", active: n.id === hoverNote || n.id === selectedNote }));
  const height = Math.round((shot.height / shot.width) * width);
  return (
    <article
      className={`viewer-screen ${earlier ? "is-earlier" : ""}`}
      style={{ width }}
      data-testid={earlier ? `viewer-screen-${shot.key}@r${frame.round}` : `viewer-screen-${shot.key}`}
    >
      {earlier ? (
        <p className="viewer-round" data-testid="viewer-round">
          Round {frame.round}, an earlier round. Comments go on the latest.
        </p>
      ) : null}
      <ShotDetails shot={shot} state={state} />
      {shared.length ? (
        <ul className="viewer-shared" aria-label="Comments that apply here too">
          {shared.map((n) => (
            <li key={n.id}>
              <button type="button" onClick={() => go(href.note(n.id), true)} title={`Made on ${n.shot}`}>
                <span className="viewer-shared-num">{n.id.replace(/^N/, "")}</span> {n.text}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div
        className="viewer-img"
        // Only the latest round is a place for comments (and what a comment's mark is found by).
        data-key={earlier ? undefined : shot.key}
        style={{ width, height }}
        onPointerDown={(e) => onDown(e, item)}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      >
        <Img src={shot.blobAvailable ? shot.blobUrl : shot.thumbUrl} available={shot.blobAvailable} alt={shot.key} />
        {shot.viewport
          ? Array.from({ length: Math.ceil(shot.height / shot.viewport.height) - 1 }, (_, k) => (
              <div key={k} className="viewer-fold" style={{ top: ((k + 1) * shot.viewport!.height * height) / shot.height }} data-n={k + 2} aria-hidden="true" />
            ))
          : null}
        {marks.length || draft ? <Marks marks={marks} draft={draft} /> : null}
      </div>
    </article>
  );
}

/**
 * Several screens selected: one comment for all of them, written at the bottom of the viewer. The chips are the
 * screens it goes on (click one to show it, × to leave it out); a box or pin drawn on one of them is optional.
 */
function Composer({
  keys,
  curKey,
  leftOut,
  draft,
  drawing,
  nameOf,
  onPage,
  onDrop,
}: {
  keys: string[];
  curKey: string | null;
  /** Selected cards the comment cannot go on (earlier rounds). */
  leftOut: number;
  draft: Draft | null;
  drawing: boolean;
  nameOf: (k: string) => string;
  onPage: (k: string) => void;
  onDrop: (k: string) => void;
}) {
  const setDraft = useStore((s) => s.setDraft);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const [saving, setSaving] = useState(false);
  const text = draft?.text ?? "";
  const mark = draft?.region ? draft : null;

  // A box or pin just drawn: on to the words.
  useEffect(() => {
    if (mark && !drawing) taRef.current?.focus({ preventScroll: true });
  }, [mark?.region, drawing]); // eslint-disable-line react-hooks/exhaustive-deps

  const setText = (t: string) => {
    if (mark) setDraft({ ...mark, text: t });
    else setDraft(t ? { shot: curKey ?? keys[0]!, region: null, text: t } : null);
  };
  const save = async () => {
    if (!text.trim() || saving) return;
    // On the screen with the mark; without one, on the screen on show (the comment opens there).
    const shot = mark?.shot ?? (curKey && keys.includes(curKey) ? curKey : keys[0]!);
    setSaving(true);
    // Posted, the keys are the board's and viewer's shortcuts again (← → page, V B P tools).
    if (await postComment({ shot, region: mark?.region ?? null, text, affects: keys.filter((k) => k !== shot) })) taRef.current?.blur();
    setSaving(false);
  };
  const many = keys.length > 1;

  return (
    <form
      className="composer"
      aria-label="New comment"
      data-testid="composer"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <ul className="composer-chips" aria-label="Screens this comment goes on">
        {keys.map((k) => (
          <li key={k} className={`composer-chip ${k === curKey ? "is-on" : ""}`} data-testid={`composer-chip-${k}`}>
            <button type="button" className="composer-chip-name" onClick={() => onPage(k)} title={`Show ${nameOf(k)}`} aria-current={k === curKey}>
              {nameOf(k)}
            </button>
            {many ? (
              <button type="button" className="composer-chip-x" onClick={() => onDrop(k)} aria-label={`Leave out ${nameOf(k)}`} title="Leave this screen out">
                ×
              </button>
            ) : null}
          </li>
        ))}
        {leftOut ? <li className="composer-left-out">Earlier rounds are left out</li> : null}
      </ul>
      <textarea
        ref={taRef}
        aria-label="Comment"
        data-testid="composer-text"
        placeholder={many ? `Comment on ${keys.length} screens…` : `Comment on ${nameOf(keys[0]!)}…`}
        rows={2}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void save();
          }
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            setDraft(null);
            e.currentTarget.blur();
          }
        }}
      />
      <div className="composer-actions">
        {mark ? (
          <span className="composer-mark" data-testid="composer-mark">
            <button type="button" onClick={() => onPage(mark.shot)} title="Show the mark">
              {mark.region!.type === "box" ? "Box" : "Pin"} on {nameOf(mark.shot)}
            </button>
            <button type="button" className="composer-chip-x" onClick={() => setDraft(text ? { ...mark, region: null } : null)} aria-label="Remove the mark" title="Remove the mark">
              ×
            </button>
          </span>
        ) : (
          <span className="composer-hint">Draw a box (B) or pin (P) to point at a spot</span>
        )}
        <span className="spacer" />
        <span className="bubble-hint" aria-hidden="true">
          <kbd className="kbd">⌘</kbd>
          <kbd className="kbd">↵</kbd>
        </span>
        <button type="submit" className="btn btn-sm btn-primary" disabled={!text.trim() || saving} data-testid="composer-post">
          {saving ? "Posting" : "Post"}
        </button>
      </div>
    </form>
  );
}

function ToolButton({ tool, cur, onClick, label, k, children }: { tool: Tool; cur: Tool; onClick: (t: Tool) => void; label: string; k: string; children: React.ReactNode }) {
  return (
    <button type="button" className={`tbtn ${cur === tool ? "is-on" : ""}`} aria-pressed={cur === tool} aria-label={label} title={`${label} (${k})`} onClick={() => onClick(tool)} data-testid={`tool-${tool}`}>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">{children}</svg>
      <span className="tbtn-key">{k}</span>
    </button>
  );
}
