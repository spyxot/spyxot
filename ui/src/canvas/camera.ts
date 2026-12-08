// The canvas camera: screen = world * z + (x, y). Applied straight to the DOM (CSS variables and one transform),
// so panning and zooming never re-render React. Listeners hear about settled positions, throttled.

export interface Cam {
  x: number;
  y: number;
  z: number;
  /** Orbit, in degrees: pitch tilts the board around the horizontal axis, yaw around the vertical one. */
  rx?: number;
  ry?: number;
}
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const Z_MIN = 0.04;
export const Z_MAX = 4;
/** Screen space taken by the sticky headers: the left column of row names and the top strip of column names. */
export const ROWHEAD = 132;
export const COLHEAD = 30;
export const PITCH_MAX = 75;
export const YAW_MAX = 80;
/** Distance from the eye to the screen while orbiting, in CSS pixels. */
export const PERSPECTIVE = 2200;

const clampDeg = (v: number, m: number) => Math.min(m, Math.max(-m, v));

const clampZ = (z: number) => Math.min(Z_MAX, Math.max(Z_MIN, z));
const reduced = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

type Listener = (c: Cam, moving: boolean) => void;

class Camera {
  cam: Required<Cam> = { x: ROWHEAD + 20, y: COLHEAD + 16, z: 0.6, rx: 0, ry: 0 };
  root: HTMLElement | null = null;
  world: HTMLElement | null = null;
  zoomLabel: HTMLElement | null = null;
  /** Screen inset on the right (the notes panel covers part of the canvas when it floats over it). */
  size = { w: 1, h: 1 };
  private listeners = new Set<Listener>();
  private anim = 0;
  private settle: ReturnType<typeof setTimeout> | undefined;
  private notifyQueued = false;

  attach(root: HTMLElement, world: HTMLElement, zoomLabel: HTMLElement | null) {
    this.root = root;
    this.world = world;
    this.zoomLabel = zoomLabel;
    this.apply(false);
  }

  on(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private notify(moving: boolean) {
    if (this.notifyQueued && moving) return;
    this.notifyQueued = true;
    requestAnimationFrame(() => {
      this.notifyQueued = false;
      for (const l of this.listeners) l(this.cam, moving);
    });
  }

  get rotated(): boolean {
    return Math.abs(this.cam.rx) > 0.05 || Math.abs(this.cam.ry) > 0.05;
  }

  apply(moving = true) {
    const { x, y, z, rx, ry } = this.cam;
    const r = this.root;
    const rot = this.rotated;
    if (r) {
      r.style.setProperty("--px", String(x));
      r.style.setProperty("--py", String(y));
      r.style.setProperty("--z", String(z));
      r.classList.toggle("is-moving", moving);
      r.classList.toggle("is-orbit", rot);
      r.dataset.pitch = rx.toFixed(1);
      r.dataset.yaw = ry.toFixed(1);
    }
    if (this.world) {
      // Flat: a 2D transform keeps text and images crisp. Orbiting: rotate about the middle of the canvas,
      // with depth scaled like x and y so the layers of a stack keep their spacing at every zoom.
      const cx = this.size.w / 2, cy = this.size.h / 2;
      this.world.style.transform = rot
        ? `translate3d(${cx}px, ${cy}px, 0) rotateX(${rx}deg) rotateY(${ry}deg) translate3d(${x - cx}px, ${y - cy}px, 0) scale3d(${z}, ${z}, ${z})`
        : `translate(${x}px, ${y}px) scale(${z})`;
    }
    if (this.zoomLabel) this.zoomLabel.textContent = `${Math.round(z * 100)}%`;
    this.notify(moving);
    clearTimeout(this.settle);
    // Once still, drop the "moving" hint so the browser re-rasterises crisp at the new scale.
    this.settle = setTimeout(() => {
      r?.classList.remove("is-moving");
      this.notify(false);
    }, 140);
  }

  set(c: Partial<Cam>) {
    cancelAnimationFrame(this.anim);
    this.cam = {
      ...this.cam,
      ...c,
      z: clampZ(c.z ?? this.cam.z),
      rx: clampDeg(c.rx ?? this.cam.rx, PITCH_MAX),
      ry: clampDeg(c.ry ?? this.cam.ry, YAW_MAX),
    };
    this.apply();
  }

  orbitBy(dYaw: number, dPitch: number) {
    this.set({ ry: this.cam.ry + dYaw, rx: this.cam.rx + dPitch });
  }

  /** Back to a flat board, keeping pan and zoom. */
  flatten() {
    if (this.rotated) this.animateTo({ ...this.cam, rx: 0, ry: 0 }, 260);
  }

  /**
   * How far a screen point (before rotation) comes towards the eye once the board is rotated.
   * Used to hide stacks that would swing past the camera at steep angles.
   */
  depthAt(sx: number, sy: number): number {
    const { rx, ry } = this.cam;
    if (!rx && !ry) return 0;
    const a = (ry * Math.PI) / 180, b = (rx * Math.PI) / 180;
    const dx = sx - this.size.w / 2, dy = sy - this.size.h / 2;
    const z1 = -dx * Math.sin(a);
    return dy * Math.sin(b) + z1 * Math.cos(b);
  }

  panBy(dx: number, dy: number) {
    this.set({ x: this.cam.x + dx, y: this.cam.y + dy });
  }

  /** Zoom by a factor around a screen point (defaults to the middle of the canvas). */
  zoomAt(factor: number, sx = this.size.w / 2, sy = this.size.h / 2) {
    const z = clampZ(this.cam.z * factor);
    const k = z / this.cam.z;
    this.set({ z, x: sx - (sx - this.cam.x) * k, y: sy - (sy - this.cam.y) * k });
  }

  animateTo(target: Cam, ms = 360) {
    cancelAnimationFrame(this.anim);
    const t = { ...target, z: clampZ(target.z), rx: target.rx ?? 0, ry: target.ry ?? 0 };
    if (reduced()) {
      this.cam = t;
      this.apply();
      return;
    }
    const from = { ...this.cam };
    const t0 = performance.now();
    // Interpolate zoom in log space so the move feels even at every scale.
    const lz0 = Math.log(from.z), lz1 = Math.log(t.z);
    // Keep the screen-space path straight: interpolate the world point under the centre, not (x, y).
    const cx = this.size.w / 2, cy = this.size.h / 2;
    const w0 = { x: (cx - from.x) / from.z, y: (cy - from.y) / from.z };
    const w1 = { x: (cx - t.x) / t.z, y: (cy - t.y) / t.z };
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / ms);
      const e = 1 - Math.pow(1 - p, 3);
      const z = Math.exp(lz0 + (lz1 - lz0) * e);
      const wx = w0.x + (w1.x - w0.x) * e, wy = w0.y + (w1.y - w0.y) * e;
      this.cam = { z, x: cx - wx * z, y: cy - wy * z, rx: from.rx + (t.rx - from.rx) * e, ry: from.ry + (t.ry - from.ry) * e };
      this.apply();
      if (p < 1) this.anim = requestAnimationFrame(step);
    };
    this.anim = requestAnimationFrame(step);
  }

  /** The camera that fits a world rect into the free canvas area, with padding. */
  fitting(r: Rect, pad = 56, maxZ = Z_MAX): Required<Cam> {
    const aw = Math.max(80, this.size.w - ROWHEAD - pad * 2);
    const ah = Math.max(80, this.size.h - COLHEAD - pad * 2);
    const z = clampZ(Math.min(aw / r.w, ah / r.h, maxZ));
    return {
      z,
      x: ROWHEAD + pad + (aw - r.w * z) / 2 - r.x * z,
      y: COLHEAD + pad + (ah - r.h * z) / 2 - r.y * z,
      rx: 0,
      ry: 0,
    };
  }

  /** Keep the zoom, put the rect in the middle of the free area. */
  centering(r: Rect): Required<Cam> {
    const z = this.cam.z;
    const cx = ROWHEAD + (this.size.w - ROWHEAD) / 2, cy = COLHEAD + (this.size.h - COLHEAD) / 2;
    return { z, x: cx - (r.x + r.w / 2) * z, y: cy - (r.y + r.h / 2) * z, rx: 0, ry: 0 };
  }

  /** The world rect currently on screen. */
  visible(): Rect {
    const { x, y, z } = this.cam;
    return { x: -x / z, y: -y / z, w: this.size.w / z, h: this.size.h / z };
  }
}

export const camera = new Camera();
