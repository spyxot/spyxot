import { type ReactNode, useState } from "react";
import type { Region } from "../types";

export function Missing({ label = "Image not on this machine", detail }: { label?: string; detail?: string }) {
  return (
    <div className="missing-img" role="img" aria-label={label}>
      <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
        <rect x="2.5" y="3.5" width="15" height="13" rx="2" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <path d="M3 17 17 3" stroke="currentColor" strokeWidth="1.3" />
      </svg>
      <span>{label}</span>
      {detail ? <small>{detail}</small> : null}
    </div>
  );
}

/** An <img> that turns into the "not on this machine" placeholder when its blob is gone. */
export function Img({ src, available = true, alt, className, style }: { src: string | null; available?: boolean; alt: string; className?: string; style?: React.CSSProperties }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || !available || failed === src)
    return (
      <div className={`img-slot ${className ?? ""}`} style={style}>
        <Missing detail={src ? "Its blob is not in .review/blobs" : undefined} />
      </div>
    );
  return <img className={className} style={style} src={src} alt={alt} draggable={false} onError={() => setFailed(src)} />;
}

const num = (id: string): string => id.replace(/^N/, "");
const pc = (v: number): string => `${(v * 100).toFixed(3)}%`;

export type MarkTone = "accent" | "warn" | "idle" | "good";

export interface Mark {
  id: string;
  region: Region | null;
  tone: MarkTone;
  active?: boolean;
  dim?: boolean;
}

/**
 * Proof marks over a screenshot. Coordinates are fractions of the image, drawn as SVG percentages,
 * so they line up at any display size.
 */
export function Marks({ marks, draft, bbox, children }: { marks: Mark[]; draft?: Region | null; bbox?: { x: number; y: number; w: number; h: number } | null; children?: ReactNode }) {
  return (
    <svg className="marks" width="100%" height="100%" aria-hidden="true">
      {bbox ? <rect className="mark-bbox" x={pc(bbox.x)} y={pc(bbox.y)} width={pc(bbox.w)} height={pc(bbox.h)} /> : null}
      {marks.map((m) =>
        m.region?.type === "box" ? (
          <g key={m.id} className={`mark mark-${m.tone}${m.active ? " is-active" : ""}${m.dim ? " is-dim" : ""}`}>
            <rect className="mark-halo" x={pc(m.region.x)} y={pc(m.region.y)} width={pc(m.region.w)} height={pc(m.region.h)} rx="2" />
            <rect className="mark-box" x={pc(m.region.x)} y={pc(m.region.y)} width={pc(m.region.w)} height={pc(m.region.h)} rx="2" />
            <svg x={pc(m.region.x)} y={pc(m.region.y)} overflow="visible">
              <rect className="mark-tab" x="-1" y="-19" width={10 + m.id.length * 7} height="18" rx="3" />
              <text className="mark-tab-text" x="5" y="-6">{m.id}</text>
            </svg>
          </g>
        ) : m.region?.type === "pin" ? (
          <g key={m.id} className={`mark mark-${m.tone}${m.active ? " is-active" : ""}${m.dim ? " is-dim" : ""}`}>
            <svg x={pc(m.region.x)} y={pc(m.region.y)} overflow="visible">
              <circle className="mark-pin-halo" r="13" />
              <circle className="mark-pin" r="11" />
              <text className="mark-pin-text" textAnchor="middle" dy="4">{num(m.id)}</text>
            </svg>
          </g>
        ) : null,
      )}
      {draft?.type === "box" ? (
        <g className="mark mark-accent is-active is-draft">
          <rect className="mark-halo" x={pc(draft.x)} y={pc(draft.y)} width={pc(draft.w)} height={pc(draft.h)} rx="2" />
          <rect className="mark-box" x={pc(draft.x)} y={pc(draft.y)} width={pc(draft.w)} height={pc(draft.h)} rx="2" />
        </g>
      ) : draft?.type === "pin" ? (
        <g className="mark mark-accent is-active is-draft">
          <svg x={pc(draft.x)} y={pc(draft.y)} overflow="visible">
            <circle className="mark-pin-halo" r="13" />
            <circle className="mark-pin" r="11" />
            <text className="mark-pin-text" textAnchor="middle" dy="4">+</text>
          </svg>
        </g>
      ) : null}
      {children}
    </svg>
  );
}
