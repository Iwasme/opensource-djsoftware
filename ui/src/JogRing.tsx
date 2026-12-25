import React, { useEffect, useRef } from "react";

import type { PlaybackClock } from "./playbackClock";
import { bindScrub, prefersReducedMotion } from "./scrubGesture";
import type { Track } from "./types";
import { bandsAt } from "./waveformRenderer";

interface JogRingProps {
  track: Track | null;
  clock: PlaybackClock;
  isDark: boolean;
}

const TAU = Math.PI * 2;
/** One turn at 33⅓ RPM. */
const REVOLUTION_MS = 1800;
const BARS = 64;
const ATTACK_MS = 22;
const RELEASE_MS = 150;
/** The ring stays faintly alive at rest. */
const REST_GAIN = 0.4;

/** Where each band pushes the ring out: [centre angle, spread, gain]. */
const LOBES: [centre: number, spread: number, gain: number][][] = [
  [
    [0.2, 0.34, 1],
    [3.3, 0.46, 0.9],
  ],
  [
    [1.15, 0.3, 0.72],
    [4.5, 0.26, 0.6],
  ],
  [
    [2.25, 0.24, 0.62],
    [5.55, 0.3, 0.68],
  ],
];

const angleOf = (bar: number) => (bar / BARS) * TAU;

/** Per band, how strongly each bar responds. Uneven on purpose, so it reads as a spectrum. */
const WEIGHTS = LOBES.map((lobes) =>
  Array.from({ length: BARS }, (_, bar) => {
    const grain = 0.8 + 0.2 * Math.sin(bar * 12.9898);
    return lobes.reduce((sum, [centre, spread, gain]) => {
      const gap = Math.abs(((angleOf(bar) - centre + Math.PI * 3) % TAU) - Math.PI);
      return sum + gain * grain * Math.exp(-((gap / spread) ** 2));
    }, 0);
  })
);

function barPosition(track: Track, ms: number): string {
  const beat = Math.floor((ms - track.first_beat_ms) / (60000 / Math.max(20, track.bpm)));
  return beat < 0 ? "0.0" : `${Math.floor(beat / 4) + 1}.${(beat % 4) + 1}`;
}

/** Turntable platter: turns with the track, breathes with it, and scrubs it when dragged. */
export const JogRing: React.FC<JogRingProps> = ({ track, clock, isDark }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const positionRef = useRef<HTMLSpanElement>(null);
  const levelsRef = useRef([0, 0, 0]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const levels = levelsRef.current;
    const still = prefersReducedMotion();

    const draw = (ms: number) => {
      const u = window.devicePixelRatio || 1;
      const width = Math.round(canvas.clientWidth * u);
      const height = Math.round(canvas.clientHeight * u);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      const radius = Math.min(width, height) / 2 - 12 * u;
      if (radius <= 0) return;

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.translate(width / 2, height / 2);

      ctx.lineWidth = u;
      ctx.strokeStyle = isDark ? "rgba(255,255,255,0.34)" : "rgba(15,23,42,0.28)";
      ctx.beginPath();
      ctx.arc(0, 0, radius * 0.2, 0, TAU);
      ctx.stroke();
      ctx.strokeStyle = isDark ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.08)";
      ctx.beginPath();
      ctx.arc(0, 0, radius * 0.28, 0, TAU);
      ctx.stroke();

      const size = radius * 0.1;
      const halo = ctx.createRadialGradient(0, 0, 0, 0, 0, radius * 0.27);
      halo.addColorStop(0, `rgba(232,74,24,${(isDark ? 0.22 : 0.16) + levels[0] * 0.45})`);
      halo.addColorStop(1, "rgba(232,74,24,0)");
      ctx.fillStyle = halo;
      ctx.fillRect(-radius * 0.27, -radius * 0.27, radius * 0.54, radius * 0.54);
      ctx.fillStyle = isDark ? "#ff5a3c" : "#e84a18";
      ctx.beginPath();
      ctx.roundRect(-size / 2, -size / 2, size, size, size * 0.18);
      ctx.fill();

      // Everything from here on is on the platter.
      ctx.rotate((still ? 0 : (ms / REVOLUTION_MS) * TAU) - Math.PI / 2);

      ctx.strokeStyle = isDark ? "rgba(255,255,255,0.4)" : "rgba(15,23,42,0.32)";
      ctx.setLineDash([1.5 * u, 3 * u]);
      ctx.beginPath();
      ctx.arc(0, 0, radius * 0.58, 0, TAU);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = isDark ? "#fb923c" : "#e84a18";
      ctx.beginPath();
      ctx.arc(radius * 0.58, 0, 2.25 * u, 0, TAU);
      ctx.fill();

      const inner = radius * 0.7;
      const reach = radius - inner;
      ctx.lineWidth = 1.75 * u;
      ctx.lineCap = "round";
      ctx.strokeStyle = isDark ? "rgba(232,230,225,0.86)" : "rgba(15,23,42,0.78)";
      ctx.beginPath();
      for (let bar = 0; bar < BARS; bar++) {
        const level =
          levels[0] * WEIGHTS[0][bar] + levels[1] * WEIGHTS[1][bar] + levels[2] * WEIGHTS[2][bar];
        const outer = inner + reach * Math.min(1, 0.06 + level);
        const cos = Math.cos(angleOf(bar));
        const sin = Math.sin(angleOf(bar));
        ctx.moveTo(cos * inner, sin * inner);
        ctx.lineTo(cos * outer, sin * outer);
      }
      ctx.stroke();
    };

    let shown = "";
    const unsubscribe = clock.subscribe((ms, dtMs) => {
      const gain = clock.playing || clock.scrubbing ? 1 : REST_GAIN;
      const bands = bandsAt(track, ms);
      let moving = false;
      for (let i = 0; i < 3; i++) {
        const gap = bands[i] * gain - levels[i];
        levels[i] += gap * (1 - Math.exp(-dtMs / (gap > 0 ? ATTACK_MS : RELEASE_MS)));
        if (Math.abs(gap) > 0.004) moving = true;
      }
      draw(ms);

      const position = track ? barPosition(track, ms) : "–";
      if (position !== shown && positionRef.current) {
        shown = position;
        positionRef.current.textContent = position;
      }
      return moving;
    });

    const resize = new ResizeObserver(() => clock.invalidate());
    resize.observe(canvas);

    const unbind = bindScrub(canvas, clock, (from, to) => {
      const cx = canvas.clientWidth / 2;
      const cy = canvas.clientHeight / 2;
      const turn = Math.atan2(to.y - cy, to.x - cx) - Math.atan2(from.y - cy, from.x - cx);
      // Shortest way round, so crossing ±180° does not spin the platter back.
      return (Math.atan2(Math.sin(turn), Math.cos(turn)) / TAU) * REVOLUTION_MS;
    });

    return () => {
      unsubscribe();
      resize.disconnect();
      unbind();
    };
  }, [clock, track, isDark]);

  return (
    <div className="telemetry relative hidden h-full w-[168px] shrink-0 border-s border-black/[0.07] text-slate-500 min-[900px]:block dark:border-white/[0.07] dark:text-white/45">
      <canvas
        ref={canvasRef}
        className="block size-full cursor-grab touch-none active:cursor-grabbing"
      />
      <span className="pointer-events-none absolute top-2 start-2.5">Platter</span>
      <span className="pointer-events-none absolute top-2 end-2.5">
        {track && track.format !== "Unknown" ? track.format.toUpperCase() : ""}
      </span>
      <span className="pointer-events-none absolute start-2.5 bottom-2">
        Bar <span ref={positionRef} className="text-phosphor-ink" />
      </span>
      <span className="pointer-events-none absolute end-2.5 bottom-2">
        {track ? `${(track.sample_rate / 1000).toFixed(1)} kHz` : ""}
      </span>
    </div>
  );
};
