/**
 * Imperative playback clock.
 *
 * Owns the playhead position and the app's only animation-frame loop, so
 * playback never touches React state. The loop runs only while something
 * moves: it stops by itself when the deck is paused and every subscriber has
 * settled.
 */

/** Called once per frame. Return true to keep the loop alive for another frame. */
export type FrameSubscriber = (ms: number, dtMs: number) => boolean | void;

/** The audio side of the deck, driven by the clock. */
export interface Transport {
  /** Next playhead position while playing freely. */
  advance(ms: number, dtMs: number): number;
  /** Playback speed, 1 = real time. */
  rate(): number;
  /** The platter was grabbed: silence the audio. */
  grab(): void;
  /** The playhead came to rest at `ms`: move the audio there and resume if playing. */
  settle(ms: number): void;
}

type Mode = "free" | "held" | "glide";

const GLIDE_TAU_MS = 325;
const GLIDE_REST = 0.03;

export class PlaybackClock {
  ms = 0;
  durationMs = 0;
  playing = false;
  transport: Transport | null = null;

  private mode: Mode = "free";
  private velocity = 0;
  private raf = 0;
  private last = 0;
  private readonly subscribers = new Set<FrameSubscriber>();

  subscribe(fn: FrameSubscriber): () => void {
    this.subscribers.add(fn);
    this.invalidate();
    return () => {
      this.subscribers.delete(fn);
    };
  }

  /** Schedule a frame. Any number of calls before it runs collapse into one. */
  invalidate(): void {
    if (this.raf === 0) this.raf = requestAnimationFrame(this.tick);
  }

  setPlaying(playing: boolean): void {
    this.playing = playing;
    this.invalidate();
  }

  /** Whether a drag or its follow-through currently owns the playhead. */
  get scrubbing(): boolean {
    return this.mode !== "free";
  }

  /** Jump to a position. Cancels any drag or glide in progress. */
  seek(ms: number): void {
    this.mode = "free";
    this.velocity = 0;
    this.ms = this.clamp(ms);
    this.invalidate();
  }

  grab(): void {
    this.mode = "held";
    this.velocity = 0;
    this.transport?.grab();
  }

  scrubTo(ms: number): void {
    // A seek during the drag (hot cue, new track) takes the playhead away from it.
    if (this.mode !== "held") return;
    this.ms = this.clamp(ms);
    this.invalidate();
  }

  /** Let go with a velocity in track-ms per real ms; 0 stops dead. */
  release(velocity: number): void {
    if (this.mode !== "held") return;
    if (velocity === 0) {
      this.settle();
      return;
    }
    this.mode = "glide";
    this.velocity = velocity;
    this.invalidate();
  }

  /** Cancel the pending frame. Subscribing or invalidating starts the loop again. */
  stop(): void {
    if (this.raf !== 0) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.last = 0;
  }

  private clamp(ms: number): number {
    return Math.max(0, Math.min(this.durationMs, ms));
  }

  private settle(): void {
    this.mode = "free";
    this.velocity = 0;
    this.transport?.settle(this.ms);
    this.invalidate();
  }

  private glide(dt: number): void {
    // Friction pulls the platter to playback speed when playing, to a stop when paused.
    const rest = this.playing ? (this.transport?.rate() ?? 1) : 0;
    this.velocity = rest + (this.velocity - rest) * Math.exp(-dt / GLIDE_TAU_MS);
    const target = this.ms + this.velocity * dt;
    this.ms = this.clamp(target);
    if (this.ms !== target || Math.abs(this.velocity - rest) < GLIDE_REST) this.settle();
  }

  private readonly tick = (now: number): void => {
    this.raf = 0;
    const dt = this.last === 0 ? 0 : now - this.last;
    this.last = now;

    if (this.mode === "glide") {
      this.glide(Math.min(dt, 64));
    } else if (this.mode === "free" && this.playing && this.transport) {
      this.ms = this.clamp(this.transport.advance(this.ms, dt));
    }

    let more = this.mode === "glide" || (this.mode === "free" && this.playing);
    for (const fn of this.subscribers) {
      if (fn(this.ms, dt)) more = true;
    }

    if (more) this.invalidate();
    else if (this.raf === 0) this.last = 0;
  };
}
