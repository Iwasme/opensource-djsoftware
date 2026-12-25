import type { PlaybackClock } from "./playbackClock";

export interface Point {
  x: number;
  y: number;
}

/** Movement threshold (CSS px) separating an instant click-to-seek from a vinyl drag-scrub. */
const DRAG_THRESHOLD_PX = 4;
const FLICK_WINDOW_MS = 80;
const FLICK_IDLE_MS = 50;
const FLICK_MIN = 0.15;
const FLICK_MAX = 40;

export const prefersReducedMotion = (): boolean =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Binds both instant click-to-jump (when `onClickPoint` is provided and pointer moves < 4px)
 * and 1:1 vinyl-platter drag + flick momentum scrubbing.
 *
 * Crucially, `clock.grab()` is NOT called on `pointerdown` unless the user actually begins
 * dragging (>= 4px), so clicking on the waveform never causes an audio dropout before pointerup!
 */
export function bindScrub(
  el: HTMLElement,
  clock: PlaybackClock,
  deltaMs: (from: Point, to: Point) => number,
  onClickPoint?: (point: Point, downTrackMs: number) => void
): () => void {
  let pointer: number | null = null;
  let origin: Point = { x: 0, y: 0 };
  let last: Point = { x: 0, y: 0 };
  let downTrackMs = 0;
  let dragging = false;
  let samples: { t: number; d: number }[] = [];

  const at = (e: PointerEvent): Point => {
    const rect = el.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const onDown = (e: PointerEvent) => {
    if (e.button !== 0 || pointer !== null) return;
    pointer = e.pointerId;
    el.setPointerCapture(e.pointerId);
    origin = at(e);
    last = origin;
    downTrackMs = clock.ms;
    dragging = !onClickPoint;
    samples = [{ t: e.timeStamp, d: 0 }];
    if (dragging) {
      clock.grab();
    }
  };

  const onMove = (e: PointerEvent) => {
    if (e.pointerId !== pointer) return;
    const point = at(e);

    if (!dragging) {
      const dist = Math.hypot(point.x - origin.x, point.y - origin.y);
      if (dist < DRAG_THRESHOLD_PX) return;
      dragging = true;
      clock.grab();
      last = origin;
    }

    const d = deltaMs(last, point);
    last = point;
    samples.push({ t: e.timeStamp, d });
    while (samples.length > 2 && e.timeStamp - samples[0].t > FLICK_WINDOW_MS) samples.shift();
    clock.scrubTo(clock.ms + d);
  };

  const flick = (now: number): number => {
    const first = samples[0];
    const latest = samples[samples.length - 1];
    if (samples.length < 2 || now - latest.t > FLICK_IDLE_MS || prefersReducedMotion()) return 0;
    const travelled = samples.slice(1).reduce((sum, s) => sum + s.d, 0);
    const velocity = travelled / Math.max(1, latest.t - first.t);
    if (Math.abs(velocity) < FLICK_MIN) return 0;
    return Math.max(-FLICK_MAX, Math.min(FLICK_MAX, velocity));
  };

  const onUp = (e: PointerEvent) => {
    if (e.pointerId !== pointer) return;
    const point = at(e);
    const wasDragging = dragging;
    pointer = null;
    dragging = false;

    if (!wasDragging && e.type === "pointerup" && onClickPoint) {
      onClickPoint(point, downTrackMs);
      return;
    }

    if (wasDragging) {
      clock.release(e.type === "pointerup" ? flick(e.timeStamp) : 0);
    }
  };

  el.addEventListener("pointerdown", onDown);
  el.addEventListener("pointermove", onMove);
  el.addEventListener("pointerup", onUp);
  el.addEventListener("pointercancel", onUp);
  return () => {
    el.removeEventListener("pointerdown", onDown);
    el.removeEventListener("pointermove", onMove);
    el.removeEventListener("pointerup", onUp);
    el.removeEventListener("pointercancel", onUp);
    if (pointer !== null && dragging) clock.release(0);
  };
}
