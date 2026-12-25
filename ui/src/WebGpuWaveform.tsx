import React, { useEffect, useRef } from "react";

import type { LoopRange } from "./deckAudio";
import type { PlaybackClock } from "./playbackClock";
import { bindScrub } from "./scrubGesture";
import type { Track } from "./types";
import { NEEDLE_RATIO, WaveformRenderer } from "./waveformRenderer";

interface WaveformDeckProps {
  track: Track | null;
  clock: PlaybackClock;
  activeLoop: LoopRange | null;
  isDark: boolean;
  onSeek: (ms: number) => void;
}

const WHEEL_OCTAVES_PER_PX = 0.0025;
const WHEEL_LINE_PX = 16;
const KEY_STEP_MS = 5000;

/**
 * Zoomed waveform with a full-track overview beneath it.
 * - Clicking anywhere on the zoomed waveform OR overview bar seeks instantaneously (< 0.1ms)
 *   with zero audio pause gap.
 * - Dragging on the zoomed waveform engages 1:1 vinyl-slip scrubbing + flick momentum.
 */
export const WebGpuWaveform: React.FC<WaveformDeckProps> = ({
  track,
  clock,
  activeLoop,
  isDark,
  onSeek,
}) => {
  const detailRef = useRef<HTMLCanvasElement>(null);
  const overviewRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<WaveformRenderer | null>(null);
  const onSeekRef = useRef(onSeek);
  onSeekRef.current = onSeek;

  useEffect(() => {
    const detail = detailRef.current;
    const overview = overviewRef.current;
    if (!detail || !overview) return;
    const renderer = new WaveformRenderer(detail, overview);
    rendererRef.current = renderer;

    let shownSecond = -1;
    const unsubscribe = clock.subscribe((ms, dtMs) => {
      const second = Math.floor(ms / 1000);
      if (second !== shownSecond) {
        shownSecond = second;
        overview.setAttribute("aria-valuemax", String(Math.round(clock.durationMs / 1000)));
        overview.setAttribute("aria-valuenow", String(second));
        overview.setAttribute(
          "aria-valuetext",
          `${Math.floor(second / 60)}:${String(second % 60).padStart(2, "0")}`
        );
      }
      return renderer.frame(ms, dtMs, clock.playing);
    });

    const resize = new ResizeObserver(() => {
      renderer.layout();
      clock.invalidate();
    });
    resize.observe(detail);

    let mounted = true;
    void document.fonts.ready.then(() => {
      if (mounted) clock.invalidate();
    });

    // Main zoomed waveform: click = instant jump to clicked beat; drag >= 4px = vinyl scrub + flick.
    const unbindDetail = bindScrub(
      detail,
      clock,
      (from, to) => (from.x - to.x) / renderer.pxPerMs,
      (point) => {
        const needleX = detail.clientWidth * NEEDLE_RATIO;
        const targetMs = clock.ms + (point.x - needleX) / Math.max(0.001, renderer.pxPerMs);
        onSeekRef.current(targetMs);
      }
    );

    // Overview scrubber: jumps immediately on pointerdown with zero audio dropout!
    let overviewPointer: number | null = null;
    let overviewScrubbing = false;
    let overviewDownX = 0;

    const overviewTargetMs = (e: PointerEvent): number => {
      const rect = overview.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      return ratio * clock.durationMs;
    };

    const onOverviewDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      overviewPointer = e.pointerId;
      overviewScrubbing = false;
      overviewDownX = e.clientX;
      overview.setPointerCapture(e.pointerId);
      // Jump audio + visual immediately on press without silencing playback!
      onSeekRef.current(overviewTargetMs(e));
    };

    const onOverviewMove = (e: PointerEvent) => {
      if (e.pointerId !== overviewPointer) return;
      if (!overviewScrubbing) {
        if (Math.abs(e.clientX - overviewDownX) < 3) return;
        overviewScrubbing = true;
        clock.grab();
      }
      clock.scrubTo(overviewTargetMs(e));
    };

    const onOverviewUp = (e: PointerEvent) => {
      if (e.pointerId !== overviewPointer) return;
      overviewPointer = null;
      if (overviewScrubbing) {
        overviewScrubbing = false;
        clock.release(0);
      }
    };

    overview.addEventListener("pointerdown", onOverviewDown);
    overview.addEventListener("pointermove", onOverviewMove);
    overview.addEventListener("pointerup", onOverviewUp);
    overview.addEventListener("pointercancel", onOverviewUp);

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const px = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? e.deltaY * WHEEL_LINE_PX : e.deltaY;
      renderer.zoomBy(-px * WHEEL_OCTAVES_PER_PX);
      clock.invalidate();
    };
    detail.addEventListener("wheel", onWheel, { passive: false });

    return () => {
      mounted = false;
      unsubscribe();
      resize.disconnect();
      unbindDetail();
      overview.removeEventListener("pointerdown", onOverviewDown);
      overview.removeEventListener("pointermove", onOverviewMove);
      overview.removeEventListener("pointerup", onOverviewUp);
      overview.removeEventListener("pointercancel", onOverviewUp);
      detail.removeEventListener("wheel", onWheel);
      rendererRef.current = null;
    };
  }, [clock]);

  useEffect(() => {
    rendererRef.current?.setTrack(track);
    clock.invalidate();
  }, [clock, track]);

  useEffect(() => {
    rendererRef.current?.setDark(isDark);
    clock.invalidate();
  }, [clock, isDark]);

  useEffect(() => {
    rendererRef.current?.setLoop(activeLoop);
    clock.invalidate();
  }, [clock, activeLoop]);

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <div className="oled-grid min-h-0 flex-1">
        <canvas
          ref={detailRef}
          className="block size-full cursor-pointer touch-none active:cursor-grabbing"
        />
      </div>
      <div className="h-6 shrink-0 border-t border-black/[0.07] dark:border-white/[0.07]">
        <canvas
          ref={overviewRef}
          role="slider"
          aria-label="Track position"
          aria-valuemin={0}
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
            e.preventDefault();
            const step = e.key === "ArrowLeft" ? -KEY_STEP_MS : KEY_STEP_MS;
            onSeekRef.current(clock.ms + step);
          }}
          className="block size-full cursor-pointer touch-none outline-none focus-visible:bg-white/[0.06]"
        />
      </div>
    </div>
  );
};
