import React from "react";

import { cn } from "@/lib/utils";

/**
 * Minimal symmetrical Ferrite studio mark (sized 18px per avoid-24.png:
 * smaller 18–22px marks feel dramatically more refined than oversized logos).
 */
export const FerriteMark: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    viewBox="0 0 20 20"
    fill="none"
    aria-hidden="true"
    className={cn("size-[18px] shrink-0", className)}
  >
    <rect x="2" y="2" width="16" height="16" rx="5" fill="currentColor" fillOpacity="0.1" />
    <circle
      cx="10"
      cy="10"
      r="5.25"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeOpacity="0.88"
    />
    <circle cx="10" cy="10" r="1.85" fill="var(--phosphor)" />
  </svg>
);

/**
 * Custom rounded-corner collapsible sidebar icon (Rule 4.2a & avoid-21.png):
 * "When using a collapsed sidebar icon, avoid the generic Phosphor collapsed-sidebar
 * icon's sharp corners. Use the same recognizable shape with slightly more rounded corners."
 */
export const SidebarToggleIcon: React.FC<{
  collapsed?: boolean;
  className?: string;
}> = ({ collapsed = false, className }) => (
  <svg
    viewBox="0 0 18 18"
    fill="none"
    aria-hidden="true"
    className={cn("size-4 shrink-0", className)}
  >
    <rect
      x="2.25"
      y="3.25"
      width="13.5"
      height="11.5"
      rx="3.75"
      stroke="currentColor"
      strokeWidth="1.35"
    />
    <line
      x1={collapsed ? "6.25" : "7.25"}
      y1="5.75"
      x2={collapsed ? "6.25" : "7.25"}
      y2="12.25"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
    />
  </svg>
);

/**
 * Procedural Bayer 4x4 dither-pattern squircle avatar (Rule 5.1 & reference-library/avatar/dither-avatar.png):
 * Never uses generic initials avatars — renders a crisp warm-ember pixel-dithered squircle.
 */
const BAYER_4X4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

const DITHER_RAMP = ["#b92b1d", "#e44816", "#f97316", "#fbbf24", "#fde68a"];

export const DitherAvatar: React.FC<{ className?: string }> = ({ className }) => {
  const cells: React.ReactElement[] = [];
  const N = 12;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      // Smooth diagonal + radial luminance gradient quantized through 4x4 Bayer threshold
      const gx = x / (N - 1);
      const gy = (N - 1 - y) / (N - 1);
      const wave = 0.68 * gx + 0.32 * gy + 0.12 * Math.sin(y * 0.7);
      const threshold = (BAYER_4X4[y % 4][x % 4] / 16 - 0.5) * 0.28;
      const idx = Math.max(
        0,
        Math.min(DITHER_RAMP.length - 1, Math.floor((wave + threshold) * DITHER_RAMP.length))
      );
      cells.push(<rect key={`${x}-${y}`} x={x} y={y} width={1.04} height={1.04} fill={DITHER_RAMP[idx]} />);
    }
  }
  return (
    <svg
      viewBox="0 0 12 12"
      shapeRendering="crispEdges"
      aria-hidden="true"
      className={cn("size-5 shrink-0 overflow-hidden rounded-[6px]", className)}
    >
      {cells}
    </svg>
  );
};
