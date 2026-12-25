import React, { useEffect, useRef } from "react";

import type { LoopRange } from "./deckAudio";
import type { PlaybackClock } from "./playbackClock";
import { bindScrub } from "./scrubGesture";
import type { Track } from "./types";
import { WaveformRenderer } from "./waveformRenderer";

interface WaveformDeckProps {
  track: Track | null;
  clock: PlaybackClock;
  activeLoop: LoopRange | null;
}

const WHEEL_OCTAVES_PER_PX = 0.0025;
const WHEEL_LINE_PX = 16;
const KEY_STEP_MS = 5000;

/**
 * Zoomed waveform with a full-track overview beneath it. React only mounts the
 * canvases; the playback clock draws them.
 */
export const WebGpuWaveform: React.FC<WaveformDeckProps> = ({ track, clock, activeLoop }) => {
  const detailRef = useRef<HTMLCanvasElement>(null);
  const overviewRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<WaveformRenderer | null>(null);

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

    // The font arrives after the first frame; redraw the canvas labels with it.
    let mounted = true;
    void document.fonts.ready.then(() => {
      if (mounted) clock.invalidate();
    });

    const unbindDetail = bindScrub(detail, clock, (from, to) => (from.x - to.x) / renderer.pxPerMs);
    // Follows the pointer 1:1, and a press jumps straight to it.
    const seekTo = (e: PointerEvent) => {
      const rect = overview.getBoundingClientRect();
      clock.scrubTo(((e.clientX - rect.left) / rect.width) * clock.durationMs);
    };
    const onOverviewDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      overview.setPointerCapture(e.pointerId);
      clock.grab();
      seekTo(e);
    };
    const onOverviewMove = (e: PointerEvent) => {
      if (overview.hasPointerCapture(e.pointerId)) seekTo(e);
    };
    const onOverviewUp = () => clock.release(0);
    overview.addEventListener("pointerdown", onOverviewDown);
    overview.addEventListener("pointermove", onOverviewMove);
    overview.addEventListener("pointerup", onOverviewUp);
    overview.addEventListener("pointercancel", onOverviewUp);

    // React's wheel listener is passive and cannot stop the page from scrolling.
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
    rendererRef.current?.setLoop(activeLoop);
    clock.invalidate();
  }, [clock, activeLoop]);

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <div className="oled-grid min-h-0 flex-1">
        <canvas
          ref={detailRef}
          className="block size-full cursor-grab touch-none active:cursor-grabbing"
        />
      </div>
      <div className="h-6 shrink-0 border-t border-white/[0.07]">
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
            clock.grab();
            clock.scrubTo(clock.ms + step);
            clock.release(0);
          }}
          className="block size-full cursor-pointer touch-none outline-none focus-visible:bg-white/[0.06]"
        />
      </div>
    </div>
  );
};
