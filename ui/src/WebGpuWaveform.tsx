import React, { useEffect, useRef } from "react";
import { COLOR_HEX, type Track } from "./types";

interface WaveformDeckProps {
  track: Track | null;
  playheadMs: number;
  zoom: number;
  isDark: boolean;
  onSeekMs: (ms: number) => void;
  onZoomChange: (nextZoom: number) => void;
}

/**
 * High-DPI Discrete Spectral Bar Waveform + Overview Scrubber.
 * Modeled after Kobra's LiveWaveform (`barWidth=2`, `barGap=1`, rounded caps, edge vignette)
 * and modern precision DAWs / CDJ-3000 3-band spectral layering.
 */
export const WebGpuWaveform: React.FC<WaveformDeckProps> = ({
  track,
  playheadMs,
  zoom,
  isDark,
  onSeekMs,
  onZoomChange,
}) => {
  const detailCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const detailWrapRef = useRef<HTMLDivElement | null>(null);
  const overviewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overviewWrapRef = useRef<HTMLDivElement | null>(null);
  const dragStartRef = useRef<{ x: number; startMs: number } | null>(null);

  const durationMs = Math.max(1000, (track?.duration_secs ?? 24) * 1000);
  const visibleWindowMs = Math.max(1400, 14000 / zoom);

  // Render Main Zoomed Discrete 3-Band Spectral Waveform
  useEffect(() => {
    const canvas = detailCanvasRef.current;
    const wrap = detailWrapRef.current;
    if (!canvas || !wrap) return;

    const rect = wrap.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const cssW = Math.max(320, rect.width);
    const cssH = Math.max(112, rect.height);
    const pxW = Math.floor(cssW * dpr);
    const pxH = Math.floor(cssH * dpr);

    if (canvas.width !== pxW || canvas.height !== pxH) {
      canvas.width = pxW;
      canvas.height = pxH;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssW, cssH);

    const rulerH = 20;
    const waveTop = rulerH;
    const waveH = cssH - rulerH;
    const midY = waveTop + waveH * 0.52;

    // Subtle ruler band separator
    ctx.fillStyle = isDark ? "rgba(255,255,255,0.022)" : "rgba(0,0,0,0.022)";
    ctx.fillRect(0, 0, cssW, rulerH);
    ctx.fillStyle = isDark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.06)";
    ctx.fillRect(0, rulerH - 0.5, cssW, 0.5);

    const playheadRatio = 0.22;
    const startMs = playheadMs - visibleWindowMs * playheadRatio;
    const endMs = startMs + visibleWindowMs;

    // 1. BeatGrid lines & minimal bar numbers in Manrope tabular
    if (track && track.bpm > 20) {
      const beatMs = 60000 / track.bpm;
      const firstBeat = Math.floor((startMs - track.first_beat_ms) / beatMs) - 1;
      const lastBeat = Math.ceil((endMs - track.first_beat_ms) / beatMs) + 1;

      ctx.font = `500 10px "Manrope", system-ui, sans-serif`;
      ctx.textBaseline = "middle";

      for (let b = firstBeat; b <= lastBeat; b++) {
        const tMs = track.first_beat_ms + b * beatMs;
        if (tMs < 0 || tMs > durationMs) continue;
        const x = ((tMs - startMs) / visibleWindowMs) * cssW;
        const isDownbeat = ((b % 4) + 4) % 4 === 0;

        if (isDownbeat) {
          ctx.fillStyle = isDark ? "rgba(255,255,255,0.11)" : "rgba(0,0,0,0.10)";
          ctx.fillRect(Math.round(x), rulerH, 1, waveH);

          // Tiny crisp downbeat tick in ruler
          ctx.fillStyle = isDark ? "rgba(248,113,113,0.85)" : "rgba(220,38,38,0.8)";
          ctx.fillRect(Math.round(x), rulerH - 5, 1.5, 5);

          const barNum = Math.floor(b / 4) + 1;
          if (barNum > 0) {
            ctx.fillStyle = isDark ? "rgba(255,255,255,0.46)" : "rgba(0,0,0,0.48)";
            ctx.fillText(`${barNum}.1`, x + 5, 10);
          }
        } else {
          ctx.fillStyle = isDark ? "rgba(255,255,255,0.04)" : "rgba(0,0,0,0.04)";
          ctx.fillRect(Math.round(x), rulerH - 3, 1, 3);
        }
      }
    }

    // 2. Discrete Micro-Bar 3-Band Spectral Waveform (2px bar + 1px gap)
    const frames = track?.waveform?.scroll_3band ?? [];
    if (frames.length > 0) {
      const barStep = 3; // 2px bar + 1px crisp air gap
      const barW = 2;
      const numBars = Math.ceil(cssW / barStep);
      const maxUp = waveH * 0.45;
      const maxDown = waveH * 0.36; // asymmetric subtle reflection

      const lowColor = isDark ? "#3b82f6" : "#2563eb";
      const lowRefl = isDark ? "rgba(59,130,246,0.42)" : "rgba(37,99,235,0.34)";
      const midColor = isDark ? "#f59e0b" : "#ea580c";
      const midRefl = isDark ? "rgba(245,158,11,0.45)" : "rgba(234,88,12,0.34)";
      const highColor = isDark ? "#bae6fd" : "#0284c7";
      const highRefl = isDark ? "rgba(186,230,253,0.52)" : "rgba(2,132,199,0.38)";

      for (let b = 0; b < numBars; b++) {
        const x = b * barStep;
        const barTimeMs = startMs + ((x + barW * 0.5) / cssW) * visibleWindowMs;
        if (barTimeMs < 0 || barTimeMs > durationMs) continue;

        const normStart = barTimeMs / durationMs;
        const normSpan = (barStep / cssW) * (visibleWindowMs / durationMs);
        const idx0 = Math.max(0, Math.min(frames.length - 1, Math.floor(normStart * frames.length)));
        const idx1 = Math.max(
          idx0 + 1,
          Math.min(frames.length, Math.ceil((normStart + normSpan) * frames.length))
        );

        // Peak pooling across frame window preserves sharp drum transients at every zoom level!
        let low = 0;
        let mid = 0;
        let high = 0;
        for (let k = idx0; k < idx1; k++) {
          if (frames[k][0] > low) low = frames[k][0];
          if (frames[k][1] > mid) mid = frames[k][1];
          if (frames[k][2] > high) high = frames[k][2];
        }

        const lFrac = Math.pow(low / 255, 0.92);
        const mFrac = Math.pow(mid / 255, 0.95) * 0.76;
        const hFrac = Math.pow(high / 255, 0.95) * 0.48;

        const isPlayed = barTimeMs < playheadMs;
        const playedDim = isPlayed ? 0.82 : 1.0;

        // Upper primary transient bars
        const lUp = Math.max(1.5, lFrac * maxUp * playedDim);
        const mUp = Math.max(1, mFrac * maxUp * playedDim);
        const hUp = Math.max(0.8, hFrac * maxUp * playedDim);

        ctx.fillStyle = lowColor;
        ctx.fillRect(x, midY - lUp, barW, lUp);
        ctx.fillStyle = midColor;
        ctx.fillRect(x, midY - mUp, barW, mUp);
        ctx.fillStyle = highColor;
        ctx.fillRect(x, midY - hUp, barW, hUp);

        // Lower mirrored reflection bars
        const lDn = Math.max(1, lFrac * maxDown * playedDim);
        const mDn = Math.max(0.8, mFrac * maxDown * playedDim);
        const hDn = Math.max(0.5, hFrac * maxDown * playedDim);

        ctx.fillStyle = lowRefl;
        ctx.fillRect(x, midY + 1, barW, lDn);
        ctx.fillStyle = midRefl;
        ctx.fillRect(x, midY + 1, barW, mDn);
        ctx.fillStyle = highRefl;
        ctx.fillRect(x, midY + 1, barW, hDn);
      }
    }

    // Center hairline zero-crossing axis
    ctx.fillStyle = isDark ? "rgba(255,255,255,0.10)" : "rgba(0,0,0,0.09)";
    ctx.fillRect(0, Math.round(midY), cssW, 1);

    // 3. Hot Cue A..H & Quantized Loop Overlays
    if (track) {
      ctx.font = `600 10.5px "Manrope", system-ui, sans-serif`;
      for (const cue of track.cues) {
        const cx = ((cue.time_ms - startMs) / visibleWindowMs) * cssW;
        const hex = COLOR_HEX[cue.color] || "#22c55e";

        if (cue.is_loop && cue.loop_end_ms) {
          const ex = ((cue.loop_end_ms - startMs) / visibleWindowMs) * cssW;
          if (ex >= 0 && cx <= cssW) {
            ctx.fillStyle = `${hex}1F`;
            ctx.fillRect(cx, rulerH, Math.max(2, ex - cx), waveH);
            ctx.fillStyle = hex;
            ctx.fillRect(cx, rulerH, Math.max(2, ex - cx), 2);
          }
        }

        if (cx >= -80 && cx <= cssW + 40) {
          ctx.fillStyle = hex;
          ctx.fillRect(Math.round(cx), rulerH, 1.5, waveH);

          const badgeText =
            cue.hot_cue >= 1
              ? `${String.fromCharCode(64 + cue.hot_cue)}${cue.comment ? ` · ${cue.comment}` : ""}`
              : `M${cue.comment ? ` · ${cue.comment}` : ""}`;

          const textW = ctx.measureText(badgeText).width;
          const pillW = textW + 10;
          const pillH = 17;
          const pillY = cue.hot_cue >= 1 ? rulerH + 6 : cssH - pillH - 6;
          const flipLeft = cx + 1.5 + pillW > cssW - 12;
          const pillX = flipLeft ? cx - pillW - 1.5 : cx + 1.5;

          if (pillX + pillW >= 4 && pillX <= cssW - 4) {
            ctx.beginPath();
            ctx.roundRect(pillX, pillY, pillW, pillH, 4);
            ctx.fillStyle = isDark ? "rgba(18, 19, 23, 0.90)" : "rgba(255, 255, 255, 0.94)";
            ctx.fill();
            ctx.lineWidth = 1;
            ctx.strokeStyle = `${hex}88`;
            ctx.stroke();

            ctx.fillStyle = hex;
            ctx.fillText(badgeText, pillX + 5, pillY + pillH * 0.5 + 0.5);
          }
        }
      }
    }

    // 4. Precision Lookahead Playhead Needle (22% from left, CDJ-3000 style)
    const centerX = Math.round(cssW * playheadRatio);
    ctx.fillStyle = isDark ? "#ffffff" : "#09090b";
    ctx.fillRect(centerX - 0.75, 0, 1.5, cssH);

    // Top playhead cap
    ctx.beginPath();
    ctx.moveTo(centerX - 4.5, 0);
    ctx.lineTo(centerX + 4.5, 0);
    ctx.lineTo(centerX, 5.5);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }, [track, playheadMs, zoom, isDark, durationMs, visibleWindowMs]);

  // Render Compact Full-Track Overview Scrubber
  useEffect(() => {
    const canvas = overviewCanvasRef.current;
    const wrap = overviewWrapRef.current;
    if (!canvas || !wrap) return;

    const rect = wrap.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const cssW = Math.max(240, rect.width);
    const cssH = Math.max(28, rect.height);
    const pxW = Math.floor(cssW * dpr);
    const pxH = Math.floor(cssH * dpr);

    if (canvas.width !== pxW || canvas.height !== pxH) {
      canvas.width = pxW;
      canvas.height = pxH;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssW, cssH);

    const preview = track?.waveform?.preview_3band ?? [];
    if (preview.length > 0) {
      const barStep = 3;
      const barW = 1.8;
      const numBars = Math.floor(cssW / barStep);
      const playRatio = playheadMs / durationMs;

      for (let i = 0; i < numBars; i++) {
        const ratio = i / numBars;
        const pIdx = Math.min(preview.length - 1, Math.floor(ratio * preview.length));
        const [l, m, h] = preview[pIdx];
        const peak = Math.max(l, m * 0.85, h * 0.7) / 255;
        const barH = Math.max(2, Math.pow(peak, 0.9) * (cssH - 8));
        const x = i * barStep;
        const y = (cssH - barH) * 0.5;

        if (ratio <= playRatio) {
          ctx.fillStyle = isDark ? "rgba(255,255,255,0.82)" : "rgba(9,9,11,0.82)";
        } else {
          ctx.fillStyle = isDark ? "rgba(255,255,255,0.26)" : "rgba(9,9,11,0.28)";
        }
        ctx.fillRect(x, y, barW, barH);
      }
    }

    // Cue markers on overview
    if (track) {
      for (const cue of track.cues) {
        const cx = (cue.time_ms / durationMs) * cssW;
        ctx.fillStyle = COLOR_HEX[cue.color] || "#22c55e";
        ctx.beginPath();
        ctx.arc(cx, 4, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Active viewport lens & playhead line
    const playX = (playheadMs / durationMs) * cssW;
    const lensW = Math.max(14, (visibleWindowMs / durationMs) * cssW);
    const lensX = Math.max(0, Math.min(cssW - lensW, playX - lensW * 0.22));

    ctx.beginPath();
    ctx.roundRect(lensX, 1, lensW, cssH - 2, 4);
    ctx.fillStyle = isDark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.05)";
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = isDark ? "rgba(255,255,255,0.24)" : "rgba(0,0,0,0.22)";
    ctx.stroke();

    ctx.fillStyle = isDark ? "#ffffff" : "#09090b";
    ctx.fillRect(Math.round(playX) - 0.75, 0, 1.5, cssH);

    ctx.restore();
  }, [track, playheadMs, isDark, durationMs, visibleWindowMs]);

  const seekOverview = (clientX: number) => {
    const wrap = overviewWrapRef.current;
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    onSeekMs(Math.round(ratio * durationMs));
  };

  return (
    <div className="flex flex-col gap-1.5">
      {/* Main Zoomed Waveform Stage (inner concentric radius = rounded-xl inside rounded-2xl housing) */}
      <div
        ref={detailWrapRef}
        className="relative h-[126px] w-full overflow-hidden rounded-xl border border-border/80 bg-background/80 select-none cursor-grab active:cursor-grabbing"
        style={{
          maskImage:
            "linear-gradient(90deg, rgba(0,0,0,0.35) 0px, black 20px, black calc(100% - 20px), rgba(0,0,0,0.35) 100%)",
        }}
        onWheel={(e) => {
          e.preventDefault();
          const factor = e.deltaY < 0 ? 1.2 : 0.84;
          onZoomChange(Math.max(1, Math.min(12, Number((zoom * factor).toFixed(2)))));
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          dragStartRef.current = { x: e.clientX, startMs: playheadMs };
        }}
        onPointerMove={(e) => {
          if (!dragStartRef.current) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const dx = e.clientX - dragStartRef.current.x;
          // Dragging waveform right pulls earlier audio under the needle (natural vinyl slip feel)
          const deltaMs = -(dx / rect.width) * visibleWindowMs;
          onSeekMs(
            Math.round(Math.max(0, Math.min(durationMs, dragStartRef.current.startMs + deltaMs)))
          );
        }}
        onPointerUp={() => {
          dragStartRef.current = null;
        }}
      >
        <canvas ref={detailCanvasRef} className="block size-full" />
      </div>

      {/* Overview Needle-Search Scrubber */}
      <div
        ref={overviewWrapRef}
        className="relative h-7 w-full overflow-hidden rounded-lg border border-border/60 bg-muted/35 cursor-pointer"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          seekOverview(e.clientX);
        }}
        onPointerMove={(e) => {
          if (e.buttons === 1) seekOverview(e.clientX);
        }}
      >
        <canvas ref={overviewCanvasRef} className="block size-full" />
      </div>
    </div>
  );
};
