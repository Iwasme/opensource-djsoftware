import { FerriteApi } from "./api";
import { PlaybackClock, type Transport } from "./playbackClock";
import type { Track } from "./types";

export interface LoopRange {
  startMs: number;
  endMs: number;
}

/**
 * Where the sound comes from. `none` is the browser preview, or a file that
 * could not be decoded: the clock runs on its own and a kick marks each beat.
 */
type Source = "none" | "loading" | "file";

/** Further off than this and the playhead jumps to the audio instead of easing to it. */
const DRIFT_SNAP_MS = 120;
const DRIFT_EASE_MS = 180;

/** Plays the loaded track and feeds its position to the playback clock. */
export class DeckAudio implements Transport {
  readonly clock = new PlaybackClock();
  loop: LoopRange | null = null;
  /** Playback stopped without the user asking: end of track, or the system paused it. */
  onStop: (() => void) | null = null;
  onError: ((message: string) => void) | null = null;

  private track: Track | null = null;
  private audio: HTMLAudioElement | null = null;
  private source: Source = "none";
  /** The element has begun producing sound since the last `start`. */
  private live = false;
  private speed = 1;
  private loadToken = 0;
  private startToken = 0;
  private pulseCtx: AudioContext | null = null;
  private lastBeat = -1;

  constructor() {
    this.clock.transport = this;
  }

  /** Load a track, or take the new grid and cues of the one already loaded. */
  setTrack(track: Track): void {
    const changed = this.track?.id !== track.id;
    this.track = track;
    if (changed) this.load(track);
  }

  setPitch(percent: number): void {
    this.speed = 1 + percent / 100;
    this.applySpeed();
  }

  play(): void {
    if (!this.track) return;
    if (this.clock.ms >= this.clock.durationMs) this.clock.seek(0);
    this.clock.setPlaying(true);
    // During a drag or a flick the clock starts the audio itself once it settles.
    if (!this.clock.scrubbing) this.settle(this.clock.ms);
  }

  pause(): void {
    this.clock.setPlaying(false);
    this.grab();
  }

  seek(ms: number): void {
    this.clock.seek(ms);
    this.settle(this.clock.ms);
  }

  dispose(): void {
    this.pause();
    this.clock.stop();
    this.loadToken++;
    this.track = null;
    void this.pulseCtx?.close();
    this.pulseCtx = null;
  }

  // Transport, called by the clock.

  rate(): number {
    return this.speed;
  }

  grab(): void {
    this.startToken++;
    this.live = false;
    this.audio?.pause();
  }

  settle(ms: number): void {
    const track = this.track;
    if (!track) return;
    // One beat back, so a kick exactly on `ms` still sounds.
    this.lastBeat = Math.ceil((ms - track.first_beat_ms) / this.beatMs(track)) - 1;
    if (this.clock.playing) this.start(ms);
  }

  advance(ms: number, dtMs: number): number {
    const track = this.track;
    if (!track || this.source === "loading") return ms;

    let next = ms + dtMs * this.speed;
    if (this.source === "file") {
      const audio = this.audio;
      if (!audio || !this.live) return ms;
      if (audio.ended) return this.stopAt(0);
      if (audio.paused) return this.stopAt(ms);
      if (!audio.seeking) next = this.followAudio(audio.currentTime * 1000, next, dtMs);
    } else {
      this.pulse(track, next);
    }

    const loop = this.loop;
    if (loop && ms < loop.endMs && next >= loop.endMs) {
      next = loop.startMs + ((next - loop.endMs) % Math.max(1, loop.endMs - loop.startMs));
      if (this.source === "file" && this.audio) this.audio.currentTime = next / 1000;
      return next;
    }
    return next >= this.clock.durationMs ? this.stopAt(0) : next;
  }

  /**
   * `currentTime` only updates every few frames, so following it directly
   * stutters. The clock runs ahead on frame time and leans towards it.
   */
  private followAudio(audioMs: number, predicted: number, dtMs: number): number {
    const drift = audioMs - predicted;
    if (Math.abs(drift) > DRIFT_SNAP_MS) return audioMs;
    return predicted + drift * (1 - Math.exp(-dtMs / DRIFT_EASE_MS));
  }

  private load(track: Track): void {
    const token = ++this.loadToken;
    this.grab();
    this.source = "loading";
    this.clock.durationMs = Math.max(1000, track.duration_secs * 1000);
    this.clock.seek(track.first_beat_ms);

    FerriteApi.loadTrackAudioDataUrl(track.id)
      .then((url) => {
        if (token !== this.loadToken) return;
        if (url) {
          this.audio ??= new Audio();
          this.audio.src = url;
          this.applySpeed();
          this.source = "file";
        } else {
          this.source = "none";
        }
        if (!this.clock.scrubbing) this.settle(this.clock.ms);
      })
      .catch((err: unknown) => {
        if (token !== this.loadToken) return;
        this.source = "none";
        this.onError?.(`Could not load audio for "${track.title}": ${String(err)}`);
      });
  }

  private start(ms: number): void {
    const audio = this.audio;
    if (this.source !== "file" || !audio) return;
    const token = ++this.startToken;
    this.live = false;
    audio.currentTime = ms / 1000;
    audio
      .play()
      .then(() => {
        if (token === this.startToken) this.live = true;
      })
      .catch((err: unknown) => {
        // A pause or a newer start interrupts `play()`; only a current failure counts.
        if (token !== this.startToken) return;
        this.source = "none";
        this.onError?.(`Could not play this file: ${String(err)}`);
      });
  }

  private stopAt(ms: number): number {
    this.pause();
    this.onStop?.();
    return ms;
  }

  private applySpeed(): void {
    if (!this.audio) return;
    this.audio.defaultPlaybackRate = this.speed;
    this.audio.playbackRate = this.speed;
  }

  private beatMs(track: Track): number {
    return 60000 / Math.max(60, track.bpm);
  }

  private pulse(track: Track, ms: number): void {
    const beat = Math.floor((ms - track.first_beat_ms) / this.beatMs(track));
    if (beat === this.lastBeat) return;
    this.lastBeat = beat;
    if (beat < 0) return;

    try {
      const ctx = (this.pulseCtx ??= new AudioContext());
      if (ctx.state === "suspended") void ctx.resume();
      const downbeat = beat % 4 === 0;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t0 = ctx.currentTime;
      osc.type = "sine";
      osc.frequency.setValueAtTime(downbeat ? 132 : 104, t0);
      osc.frequency.exponentialRampToValueAtTime(45, t0 + 0.11);
      gain.gain.setValueAtTime(downbeat ? 0.22 : 0.14, t0);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.15);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.16);
    } catch {
      // No audio device: the deck still runs silently.
    }
  }
}
