import { useEffect, useState } from "react";
import { camera } from "./camera";
import { canvasApi } from "./Canvas";

/** Rotate a unit vector the way the board is rotated (rotateX(pitch) rotateY(yaw)), then drop depth. */
function project(v: [number, number, number], rx: number, ry: number): { x: number; y: number; z: number } {
  const a = (ry * Math.PI) / 180, b = (rx * Math.PI) / 180;
  const x1 = v[0] * Math.cos(a) + v[2] * Math.sin(a);
  const z1 = -v[0] * Math.sin(a) + v[2] * Math.cos(a);
  const y2 = v[1] * Math.cos(b) - z1 * Math.sin(b);
  const z2 = v[1] * Math.sin(b) + z1 * Math.cos(b);
  return { x: x1, y: y2, z: z2 };
}

/** A small orientation gizmo, shown only while the board is rotated. Click to level it. */
export function Gizmo() {
  const [rot, setRot] = useState({ rx: camera.cam.rx, ry: camera.cam.ry });
  useEffect(() => camera.on((c) => setRot({ rx: c.rx ?? 0, ry: c.ry ?? 0 })), []);
  if (Math.abs(rot.rx) < 0.05 && Math.abs(rot.ry) < 0.05) return null;
  const R = 24;
  const axes = [
    { k: "X", v: [1, 0, 0] as [number, number, number], c: "gz-x" },
    { k: "Y", v: [0, 1, 0] as [number, number, number], c: "gz-y" },
    // The layers of a stack go back into the board, so Z points away from the viewer.
    { k: "Z", v: [0, 0, -1] as [number, number, number], c: "gz-z" },
  ]
    .map((a) => ({ ...a, p: project(a.v, rot.rx, rot.ry) }))
    .sort((a, b) => a.p.z - b.p.z);
  return (
    <button
      type="button"
      className="gizmo canvas-ui"
      onClick={() => canvasApi.resetView()}
      title={`Tilt ${Math.round(rot.rx)}°, turn ${Math.round(rot.ry)}°. Click to reset the view (0)`}
      aria-label="Reset view"
      data-testid="gizmo"
    >
      <svg width="76" height="76" viewBox="-38 -38 76 76" aria-hidden="true">
        <circle r="36" className="gz-ring" />
        {axes.map((a) => (
          <g key={a.k} className={a.c} opacity={a.p.z < -0.2 ? 0.55 : 1}>
            <line x1="0" y1="0" x2={a.p.x * R} y2={a.p.y * R} />
            <circle cx={a.p.x * R} cy={a.p.y * R} r="7.5" />
            <text x={a.p.x * R} y={a.p.y * R} dy="3.5" textAnchor="middle">{a.k}</text>
          </g>
        ))}
      </svg>
    </button>
  );
}
