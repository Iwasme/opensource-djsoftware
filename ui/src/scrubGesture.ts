import type { PlaybackClock } from "./playbackClock";

interface Point {
  x: number;
  y: number;
}

/** Only movement this recent counts towards the flick. */
const FLICK_WINDOW_MS = 80;
/** Holding still this long before letting go is a stop, not a flick. */
const FLICK_IDLE_MS = 50;
const FLICK_MIN = 0.15;
const FLICK_MAX = 40;

export const prefersReducedMotion = (): boolean =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Let `el` drag the playhead like a platter: grab, move, flick.
 * `deltaMs` turns a pointer movement, in element coordinates, into track time.
 */
export function bindScrub(
  el: HTMLElement,
  clock: PlaybackClock,
  deltaMs: (from: Point, to: Point) => number
): () => void {
  let pointer: number | null = null;
  let last: Point = { x: 0, y: 0 };
  let samples: { t: number; d: number }[] = [];

  const at = (e: PointerEvent): Point => {
    const rect = el.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const onDown = (e: PointerEvent) => {
    if (e.button !== 0 || pointer !== null) return;
    pointer = e.pointerId;
    el.setPointerCapture(e.pointerId);
    last = at(e);
    samples = [{ t: e.timeStamp, d: 0 }];
    clock.grab();
  };

  const onMove = (e: PointerEvent) => {
    if (e.pointerId !== pointer) return;
    const point = at(e);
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
    // The first sample only marks when the window starts.
    const travelled = samples.slice(1).reduce((sum, s) => sum + s.d, 0);
    const velocity = travelled / Math.max(1, latest.t - first.t);
    if (Math.abs(velocity) < FLICK_MIN) return 0;
    return Math.max(-FLICK_MAX, Math.min(FLICK_MAX, velocity));
  };

  const onUp = (e: PointerEvent) => {
    if (e.pointerId !== pointer) return;
    pointer = null;
    clock.release(e.type === "pointerup" ? flick(e.timeStamp) : 0);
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
    if (pointer !== null) clock.release(0);
  };
}
