import React, { useEffect, useRef } from "react";

import { cn } from "@/lib/utils";

/**
 * Bencho WakeSlider (kits/bencho/r/wake-slider.json), adapted as a controlled
 * bipolar DJ Pitch / Crossfader strip:
 * - No bulky range thumb: a row of ultra-crisp vertical bars.
 * - Drag slowly for precise 0.1% adjustments; sweep fast and every bar crossed
 *   takes kinetic energy from pointer speed and settles back smoothly in a wake.
 * - Double-click resets straight to `defaultValue` (0.0% pitch or 50% crossfader).
 */
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

interface PitchWakeSliderProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  defaultValue?: number;
  bars?: number;
  bipolar?: boolean;
  ariaLabel: string;
  onChange: (next: number) => void;
  className?: string;
}

export const PitchWakeSlider: React.FC<PitchWakeSliderProps> = ({
  value,
  min,
  max,
  step = 0.1,
  defaultValue = 0,
  bars = 21,
  bipolar = true,
  ariaLabel,
  onChange,
  className,
}) => {
  const n = Math.round(clamp(bars, 11, 41));
  const trackRef = useRef<HTMLDivElement | null>(null);
  const barEls = useRef<(HTMLSpanElement | null)[]>([]);
  const norm = clamp((value - min) / Math.max(0.0001, max - min), 0, 1);

  const st = useRef({
    energy: new Float32Array(n),
    down: false,
    lastX: 0,
    lastT: 0,
    speed: 0,
    raf: 0,
    at: norm,
  });
  st.current.at = norm;

  useEffect(() => {
    st.current.energy = new Float32Array(n);
  }, [n]);

  const startLoop = () => {
    const s = st.current;
    if (s.raf) return;
    let prev = performance.now();
    const run = (now: number) => {
      const dt = Math.min(0.05, (now - prev) / 1000);
      prev = now;
      let live = false;
      const fall = Math.exp(-dt * 7.2);
      for (let i = 0; i < s.energy.length; i++) {
        s.energy[i] *= fall;
        if (s.energy[i] < 0.002) s.energy[i] = 0;
        else live = true;
        const el = barEls.current[i];
        if (el) el.style.transform = `scaleY(${(1 + s.energy[i] * 1.45).toFixed(3)})`;
      }
      s.raf = live || s.down ? requestAnimationFrame(run) : 0;
    };
    s.raf = requestAnimationFrame(run);
  };

  useEffect(() => () => cancelAnimationFrame(st.current.raf), []);

  const commitFraction = (rawFrac: number, speed: number) => {
    const s = st.current;
    const f = clamp(rawFrac, 0, 1);
    const from = s.at;
    s.at = f;
    const a = Math.round(from * (n - 1));
    const b = Math.round(f * (n - 1));
    const push = 1 - Math.exp(-speed / 820);
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    for (let i = lo; i <= hi; i++) {
      s.energy[i] = Math.max(s.energy[i], push);
    }
    const rawVal = min + f * (max - min);
    const quantized = Number((Math.round(rawVal / step) * step).toFixed(3));
    onChange(clamp(quantized, min, max));
    startLoop();
  };

  const pointerFraction = (clientX: number) => {
    const r = trackRef.current!.getBoundingClientRect();
    return (clientX - r.left) / Math.max(1, r.width);
  };

  const activeIdx = Math.round(norm * (n - 1));
  const midIdx = Math.floor((n - 1) / 2);

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={0}
      aria-label={ariaLabel}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      onDoubleClick={() => {
        const defFrac = (defaultValue - min) / Math.max(0.0001, max - min);
        commitFraction(defFrac, 550);
      }}
      onPointerDown={(e) => {
        const s = st.current;
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          /* synthetic pointer */
        }
        s.down = true;
        s.lastX = e.clientX;
        s.lastT = performance.now();
        s.speed = 0;
        commitFraction(pointerFraction(e.clientX), 260);
      }}
      onPointerMove={(e) => {
        const s = st.current;
        if (!s.down) return;
        const now = performance.now();
        const dt = Math.max(0.008, (now - s.lastT) / 1000);
        const v = Math.abs(e.clientX - s.lastX) / dt;
        s.speed = s.speed * 0.5 + v * 0.5;
        s.lastX = e.clientX;
        s.lastT = now;
        commitFraction(pointerFraction(e.clientX), s.speed);
      }}
      onPointerUp={(e) => {
        st.current.down = false;
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
          /* never captured */
        }
      }}
      onPointerCancel={() => {
        st.current.down = false;
      }}
      onKeyDown={(e) => {
        const mult = e.shiftKey ? 5 : 1;
        let next: number | null = null;
        if (e.key === "ArrowRight" || e.key === "ArrowUp") next = value + step * mult;
        if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = value - step * mult;
        if (e.key === "Home") next = defaultValue;
        if (next === null) return;
        e.preventDefault();
        const nextFrac = (clamp(next, min, max) - min) / Math.max(0.0001, max - min);
        commitFraction(nextFrac, 500);
      }}
      className={cn(
        "inline-flex h-6 cursor-pointer touch-none items-center gap-[2.5px] rounded-md px-1 select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        className
      )}
    >
      {Array.from({ length: n }, (_, i) => {
        const isCenter = bipolar && i === midIdx;
        const isLit = bipolar
          ? (i >= Math.min(midIdx, activeIdx) && i <= Math.max(midIdx, activeIdx))
          : i <= activeIdx;
        const isCursor = i === activeIdx;
        return (
          <span
            key={i}
            ref={(el) => {
              barEls.current[i] = el;
            }}
            className={cn(
              "w-[2px] shrink-0 origin-center rounded-full transition-colors duration-150",
              isCursor
                ? value !== defaultValue && bipolar
                  ? "bg-phosphor"
                  : "bg-foreground"
                : isLit && (!bipolar || value !== defaultValue)
                  ? bipolar
                    ? "bg-phosphor/70"
                    : "bg-foreground/75"
                  : isCenter
                    ? "bg-foreground/40"
                    : "bg-foreground/16"
            )}
            style={{ height: isCenter ? 12 : isCursor ? 11 : 8 }}
          />
        );
      })}
    </div>
  );
};
