import type { LoopRange } from "./deckAudio";
import type { Track } from "./types";

type Bands = [low: number, mid: number, high: number];

/** The playhead sits this far across the detail view, leaving room to look ahead. */
export const NEEDLE_RATIO = 0.24;

const THEME_DARK = {
  phosphor: "#ff5a26",
  hotCue: "#fb923c",
  curveCore: "#ff7a42",
  highTransient: "rgba(242,242,240,0.88)",
  bodyStops: ["#9c6e49", "#594e47", "#3f3b38"] as const,
  memory: "#c4c4c0",
  played: "rgba(8,8,8,0.56)",
  axis: "rgba(255,255,255,0.065)",
  downbeat: "rgba(255,255,255,0.085)",
  beat: "rgba(255,255,255,0.03)",
  rulerRgb: "255,255,255",
  rulerAlpha: 0.38,
  overviewRest: "rgba(255,255,255,0.18)",
  overviewPlayed: "rgba(242,242,240,0.74)",
};

const THEME_WHITE = {
  phosphor: "#e44816",
  hotCue: "#d43f10",
  curveCore: "#e44816",
  highTransient: "rgba(23,23,23,0.82)",
  bodyStops: ["#575755", "#8c8c89", "#c7c7c4"] as const,
  memory: "#525252",
  played: "rgba(248,248,247,0.58)",
  axis: "rgba(23,23,23,0.075)",
  downbeat: "rgba(23,23,23,0.1)",
  beat: "rgba(23,23,23,0.038)",
  rulerRgb: "23,23,23",
  rulerAlpha: 0.42,
  overviewRest: "rgba(23,23,23,0.16)",
  overviewPlayed: "rgba(23,23,23,0.72)",
};

const phosphor = (alpha: number, dark = true) =>
  dark ? `rgba(255,90,38,${alpha})` : `rgba(228,72,22,${alpha})`;

const FONT = `"Switzer", "InterVariable", -apple-system, BlinkMacSystemFont, system-ui, sans-serif`;

// Layout, in CSS pixels.
const RULER_H = 20;
const BAR_STEP = 4;
const BAR_W = 2;
const OVERVIEW_STEP = 3;
const OVERVIEW_W = 1.5;
/** Track scale at zoom 1. Independent of the panel width, so resizing never re-bakes. */
const PX_PER_MS = 0.064;

const BARS_PER_TILE = 192;
/** One curve point per this many bars; divides BARS_PER_TILE. */
const CURVE_BARS = 3;
/** Spare pixels around a tile so sub-pixel sampling never reads past its edge. */
const GUTTER = 4;
const MAX_TILES = 16;

/** Zoom rests on quarter octaves, where tiles map 1:1 to the screen. */
const ZOOM_STEPS_PER_OCTAVE = 4;
const ZOOM_MAX_OCTAVES = 3.5;
const ZOOM_DEFAULT_OCTAVES = 1.25;
/** Per frame at 120 Hz; scaled to the real frame time. */
const ZOOM_EASE = 0.22;
const FRAME_120_MS = 1000 / 120;

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D is not available");
  return ctx;
}

/**
 * Level (0..1) of one band over frames [from, to). Windows wider than a frame
 * keep the peak, so transients survive; narrower ones interpolate.
 */
function sampleBand(frames: readonly Bands[], band: number, from: number, to: number): number {
  const last = frames.length - 1;
  if (last < 0) return 0;
  if (to - from < 1) {
    const centre = Math.max(0, Math.min(last, (from + to) / 2 - 0.5));
    const i = Math.floor(centre);
    const a = frames[i][band];
    const b = frames[Math.min(last, i + 1)][band];
    return (a + (b - a) * (centre - i)) / 255;
  }
  let peak = 0;
  const end = Math.min(last, Math.ceil(to) - 1);
  for (let k = Math.max(0, Math.floor(from)); k <= end; k++) {
    if (frames[k][band] > peak) peak = frames[k][band];
  }
  return peak / 255;
}

/** The three band levels at one instant of the track. */
export function bandsAt(track: Track | null, ms: number): Bands {
  const frames = track?.waveform?.scroll_3band;
  if (!track || !frames?.length) return [0, 0, 0];
  const at = (ms / Math.max(1000, track.duration_secs * 1000)) * frames.length;
  return [
    sampleBand(frames, 0, at, at),
    sampleBand(frames, 1, at, at),
    sampleBand(frames, 2, at, at),
  ];
}

/**
 * The waveform at one zoom level, baked in fixed-width tiles the first time
 * each comes into view. A whole track zoomed in is hundreds of thousands of
 * pixels wide, far past the browser's canvas limit, so only a window is kept.
 */
class WaveTiles {
  private readonly tiles = new Map<number, HTMLCanvasElement>();
  private readonly spare: HTMLCanvasElement[] = [];
  private frames: readonly Bands[] = [];
  private durationMs = 1;
  private pxPerMs = 1;
  private height = 0;
  private dpr = 1;
  private isDark = true;
  /** Bar pitch in device pixels, whole so every bar lands on the pixel grid. */
  step = BAR_STEP;

  setDark(isDark: boolean): void {
    if (this.isDark === isDark) return;
    this.isDark = isDark;
    this.clear();
  }

  get width(): number {
    return this.step * BARS_PER_TILE;
  }

  get lastIndex(): number {
    return Math.floor((this.durationMs * this.pxPerMs) / this.width);
  }

  setSource(frames: readonly Bands[], durationMs: number): void {
    this.frames = frames;
    this.durationMs = durationMs;
    this.clear();
  }

  setSize(height: number, dpr: number): void {
    this.height = height;
    this.dpr = dpr;
    this.step = Math.max(2, Math.round(BAR_STEP * dpr));
    this.clear();
  }

  setScale(pxPerMs: number): void {
    if (pxPerMs === this.pxPerMs) return;
    this.pxPerMs = pxPerMs;
    this.clear();
  }

  has(index: number): boolean {
    return this.tiles.has(index);
  }

  get(index: number): HTMLCanvasElement {
    const cached = this.tiles.get(index);
    if (cached) {
      // Re-insert: the map's first key is always the least recently used tile.
      this.tiles.delete(index);
      this.tiles.set(index, cached);
      return cached;
    }
    if (this.tiles.size >= MAX_TILES) {
      const [oldest, canvas] = this.tiles.entries().next().value!;
      this.tiles.delete(oldest);
      this.spare.push(canvas);
    }
    const canvas = this.spare.pop() ?? document.createElement("canvas");
    this.bake(canvas, index);
    this.tiles.set(index, canvas);
    return canvas;
  }

  private clear(): void {
    this.spare.push(...this.tiles.values());
    this.tiles.clear();
  }

  private bake(canvas: HTMLCanvasElement, index: number): void {
    // Setting the size also wipes a reused canvas.
    canvas.width = this.width + GUTTER * 2;
    canvas.height = this.height;
    const ctx = context2d(canvas);
    ctx.translate(GUTTER, 0);
    if (this.frames.length === 0) return;

    this.bakeBars(ctx, index);
    this.bakeCurve(ctx, index);
  }

  private bakeBars(ctx: CanvasRenderingContext2D, index: number): void {
    const { frames, step, height } = this;
    const mid = height / 2;
    const reach = height * 0.44;
    const barW = Math.max(1, Math.round(BAR_W * this.dpr));
    const inset = Math.floor((step - barW) / 2);
    const framesPerPx = frames.length / (this.durationMs * this.pxPerMs);

    const body = new Path2D();
    const highs = new Path2D();
    for (let b = 0; b < BARS_PER_TILE; b++) {
      const worldX = (index * BARS_PER_TILE + b) * step;
      const from = worldX * framesPerPx;
      if (from >= frames.length) break;
      const to = from + step * framesPerPx;
      const low = sampleBand(frames, 0, from, to);
      const middle = sampleBand(frames, 1, from, to);
      const high = sampleBand(frames, 2, from, to);

      const x = b * step + inset;
      const bodyH = Math.max(barW / 2, Math.max(middle * 0.86, low * 0.7, high * 0.6) * reach);
      body.roundRect(x, mid - bodyH, barW, bodyH * 2, barW / 2);
      // Squared, so only real transients light up.
      const highH = high * high * 0.72 * reach;
      if (highH > barW) highs.roundRect(x, mid - highH, barW, highH * 2, barW / 2);
    }

    const palette = this.isDark ? THEME_DARK : THEME_WHITE;
    const [edgeStop, midStop, coreStop] = palette.bodyStops;
    const tone = ctx.createLinearGradient(0, mid - reach, 0, mid + reach);
    tone.addColorStop(0, edgeStop);
    tone.addColorStop(0.3, midStop);
    tone.addColorStop(0.5, coreStop);
    tone.addColorStop(0.7, midStop);
    tone.addColorStop(1, edgeStop);
    ctx.fillStyle = tone;
    ctx.fill(body);
    ctx.fillStyle = palette.highTransient;
    ctx.fill(highs);
  }

  /** Low-end energy as one smooth line that rises above the axis on each kick. */
  private bakeCurve(ctx: CanvasRenderingContext2D, index: number): void {
    const { frames, height } = this;
    const pitch = this.step * CURVE_BARS;
    const framesPerPoint = (pitch * frames.length) / (this.durationMs * this.pxPerMs);
    const lastPoint = Math.floor(frames.length / framesPerPoint);
    const pointsPerTile = BARS_PER_TILE / CURVE_BARS;

    const level = (k: number) =>
      sampleBand(frames, 0, (k - 0.5) * framesPerPoint, (k + 0.5) * framesPerPoint);
    const y = (k: number) => {
      const p = Math.max(0, Math.min(lastPoint, k));
      const smooth = level(p - 1) * 0.2 + level(p) * 0.6 + level(p + 1) * 0.2;
      return height / 2 - (smooth * 2 - 1) * height * 0.27;
    };

    // Two points of overlap on each side give neighbouring tiles identical curves.
    const first = Math.max(0, index * pointsPerTile - 2);
    const end = Math.min(lastPoint, (index + 1) * pointsPerTile + 2);
    if (end <= first) return;
    const x = (k: number) => (k - index * pointsPerTile) * pitch;

    const line = new Path2D();
    let [y0, y1, y2] = [y(first - 1), y(first), y(first + 1)];
    line.moveTo(x(first), y1);
    for (let k = first; k < end; k++) {
      const y3 = y(k + 2);
      // Catmull-Rom segment as a cubic Bézier.
      line.bezierCurveTo(
        x(k) + pitch / 3,
        y1 + (y2 - y0) / 6,
        x(k + 1) - pitch / 3,
        y2 - (y3 - y1) / 6,
        x(k + 1),
        y2
      );
      [y0, y1, y2] = [y1, y2, y3];
    }

    const palette = this.isDark ? THEME_DARK : THEME_WHITE;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    const strokes: [width: number, color: string][] = [
      [13, phosphor(this.isDark ? 0.05 : 0.06, this.isDark)],
      [8, phosphor(this.isDark ? 0.09 : 0.11, this.isDark)],
      [4.5, phosphor(this.isDark ? 0.2 : 0.22, this.isDark)],
      [1.75, palette.curveCore],
    ];
    for (const [width, color] of strokes) {
      ctx.lineWidth = width * this.dpr;
      ctx.strokeStyle = color;
      ctx.stroke(line);
    }
  }
}

/** Draws the detail and overview canvases, one call per animation frame. */
export class WaveformRenderer {
  private readonly detail: CanvasRenderingContext2D;
  private readonly overview: CanvasRenderingContext2D;
  private readonly tiles = new WaveTiles();
  private readonly overviewRest = document.createElement("canvas");
  private readonly overviewPlayed = document.createElement("canvas");
  private overviewStale = true;

  private track: Track | null = null;
  private durationMs = 1000;
  private loop: LoopRange | null = null;
  private dpr = 1;
  private isDark = true;

  setDark(isDark: boolean): void {
    if (this.isDark === isDark) return;
    this.isDark = isDark;
    this.tiles.setDark(isDark);
    this.overviewStale = true;
  }

  private octaves = ZOOM_DEFAULT_OCTAVES;
  private zoom = 2 ** ZOOM_DEFAULT_OCTAVES;
  private targetZoom = this.zoom;
  private layerZoom = this.zoom;
  private glow = 0;

  constructor(
    private readonly detailCanvas: HTMLCanvasElement,
    private readonly overviewCanvas: HTMLCanvasElement
  ) {
    this.detail = context2d(detailCanvas);
    this.overview = context2d(overviewCanvas);
    this.layout();
  }

  /** Current detail scale in CSS pixels per millisecond of track. */
  get pxPerMs(): number {
    return this.scale(this.zoom) / this.dpr;
  }

  setTrack(track: Track | null): void {
    const sameAudio =
      this.track?.waveform === track?.waveform && this.track?.duration_secs === track?.duration_secs;
    this.track = track;
    this.durationMs = Math.max(1000, (track?.duration_secs ?? 0) * 1000);
    if (sameAudio) return;
    this.tiles.setSource(track?.waveform?.scroll_3band ?? [], this.durationMs);
    this.overviewStale = true;
  }

  setLoop(loop: LoopRange | null): void {
    this.loop = loop;
  }

  zoomBy(octaves: number): void {
    this.octaves = Math.max(0, Math.min(ZOOM_MAX_OCTAVES, this.octaves + octaves));
    this.targetZoom =
      2 ** (Math.round(this.octaves * ZOOM_STEPS_PER_OCTAVE) / ZOOM_STEPS_PER_OCTAVE);
  }

  /** Match the canvases to their CSS size and the display's pixel ratio. */
  layout(): void {
    this.dpr = window.devicePixelRatio || 1;
    for (const canvas of [this.detailCanvas, this.overviewCanvas]) {
      canvas.width = Math.round(canvas.clientWidth * this.dpr);
      canvas.height = Math.round(canvas.clientHeight * this.dpr);
    }
    const waveH = this.detailCanvas.height - Math.round(RULER_H * this.dpr);
    this.tiles.setSize(Math.max(1, waveH), this.dpr);
    this.tiles.setScale(this.scale(this.layerZoom));
    this.overviewStale = true;
  }

  /** Returns true while something other than the playhead is still moving. */
  frame(ms: number, dtMs: number, playing: boolean): boolean {
    if (window.devicePixelRatio !== this.dpr) this.layout();
    if (this.detailCanvas.width === 0 || this.detailCanvas.height === 0) return false;

    const zooming = this.easeZoom(dtMs);
    const glowTarget = playing ? 1 : 0;
    this.glow += (glowTarget - this.glow) * (1 - Math.exp(-dtMs / 120));
    if (Math.abs(glowTarget - this.glow) < 0.01) this.glow = glowTarget;

    this.drawDetail(ms, zooming);
    this.drawOverview(ms);
    return zooming || this.glow !== glowTarget;
  }

  /** Device pixels per millisecond at a zoom level. */
  private scale(zoom: number): number {
    return (this.tiles.step / BAR_STEP) * PX_PER_MS * zoom;
  }

  private easeZoom(dtMs: number): boolean {
    this.zoom += (this.targetZoom - this.zoom) * (1 - (1 - ZOOM_EASE) ** (dtMs / FRAME_120_MS));
    const settled = Math.abs(this.zoom / this.targetZoom - 1) < 0.002;
    if (settled) this.zoom = this.targetZoom;

    // In motion, stretch the tiles we have; re-bake at rest or when the stretch gets coarse.
    const stretch = this.zoom / this.layerZoom;
    if (settled || stretch > 2 || stretch < 0.5) {
      this.layerZoom = this.zoom;
      this.tiles.setScale(this.scale(this.layerZoom));
    }
    return !settled;
  }

  private drawDetail(ms: number, zooming: boolean): void {
    const ctx = this.detail;
    const { width, height } = this.detailCanvas;
    const u = this.dpr;
    const top = Math.round(RULER_H * u);
    const needle = Math.round(width * NEEDLE_RATIO);
    const scale = this.scale(this.zoom);
    const left = ms * scale - needle;
    const x = (t: number) => t * scale - left;

    const palette = this.isDark ? THEME_DARK : THEME_WHITE;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = palette.axis;
    ctx.fillRect(0, Math.round(top + (height - top) / 2), width, 1);
    if (this.track) {
      this.drawGrid(ctx, this.track, x, top);
      this.drawLoops(ctx, this.track, x, top);
    }

    this.blitTiles(ctx, left, top, zooming);

    ctx.fillStyle = palette.played;
    ctx.fillRect(0, top, needle, height - top);

    if (this.track) this.drawCues(ctx, this.track, x, top);

    if (this.glow > 0) {
      const halo = 16 * u;
      const light = ctx.createLinearGradient(needle - halo, 0, needle + halo, 0);
      light.addColorStop(0, phosphor(0, this.isDark));
      light.addColorStop(0.5, phosphor(0.24 * this.glow, this.isDark));
      light.addColorStop(1, phosphor(0, this.isDark));
      ctx.fillStyle = light;
      ctx.fillRect(needle - halo, 0, halo * 2, height);
    }
    ctx.fillStyle = palette.phosphor;
    ctx.fillRect(needle - 0.75 * u, 0, 1.5 * u, height);
  }

  /**
   * Tile edges land on whole pixels and the sub-pixel offset goes into the
   * source rectangle. The waveform glides without seams between tiles.
   */
  private blitTiles(
    ctx: CanvasRenderingContext2D,
    left: number,
    top: number,
    zooming: boolean
  ): void {
    const { width, height } = this.detailCanvas;
    const stretch = this.zoom / this.layerZoom;
    const tileW = this.tiles.width * stretch;
    const lastTile = this.tiles.lastIndex;
    const first = Math.max(0, Math.floor(left / tileW));
    const last = Math.min(lastTile, Math.floor((left + width) / tileW));

    let baked = false;
    for (let i = first; i <= last; i++) {
      const start = i * tileW - left;
      const from = Math.max(0, Math.round(start));
      const to = Math.min(width, Math.round(start + tileW));
      if (to <= from) continue;
      if (!this.tiles.has(i)) baked = true;
      ctx.drawImage(
        this.tiles.get(i),
        GUTTER + (from - start) / stretch,
        0,
        (to - from) / stretch,
        height - top,
        from,
        top,
        to - from,
        height - top
      );
    }
    // Bake the next tile in a quiet frame, seconds before it scrolls in.
    if (!baked && !zooming && last < lastTile && !this.tiles.has(last + 1)) this.tiles.get(last + 1);
  }

  private drawGrid(
    ctx: CanvasRenderingContext2D,
    track: Track,
    x: (ms: number) => number,
    top: number
  ): void {
    if (track.bpm <= 20) return;
    const { width, height } = this.detailCanvas;
    const u = this.dpr;
    const beatMs = 60000 / track.bpm;
    const beatPx = x(beatMs) - x(0);
    const lead = -x(track.first_beat_ms) / beatPx;
    const first = Math.max(Math.ceil(-track.first_beat_ms / beatMs), Math.floor(lead) - 4);
    const last = Math.min(
      Math.floor((this.durationMs - track.first_beat_ms) / beatMs),
      Math.ceil(lead + width / beatPx)
    );

    const palette = this.isDark ? THEME_DARK : THEME_WHITE;
    const needle = Math.round(width * NEEDLE_RATIO);
    ctx.font = `500 ${9.5 * u}px ${FONT}`;
    ctx.textBaseline = "middle";
    for (let b = first; b <= last; b++) {
      const bx = x(track.first_beat_ms + b * beatMs);
      const downbeat = ((b % 4) + 4) % 4 === 0;
      ctx.fillStyle = downbeat ? palette.downbeat : palette.beat;
      ctx.fillRect(bx, downbeat ? top - 6 * u : top, u, height);
      if (downbeat && b >= 0) {
        const beamClear = Math.min(1, Math.max(0, (Math.abs(bx + 12 * u - needle) - 8 * u) / (16 * u)));
        if (beamClear > 0.02) {
          ctx.fillStyle = `rgba(${palette.rulerRgb},${(palette.rulerAlpha * beamClear).toFixed(3)})`;
          ctx.fillText(`${b / 4 + 1}`, bx + 5 * u, top / 2 + u);
        }
      }
    }
  }

  private drawLoops(
    ctx: CanvasRenderingContext2D,
    track: Track,
    x: (ms: number) => number,
    top: number
  ): void {
    const { width, height } = this.detailCanvas;
    const region = (startMs: number, endMs: number, alpha: number) => {
      const from = x(startMs);
      const to = x(endMs);
      if (to < 0 || from > width) return;
      ctx.fillStyle = phosphor(alpha, this.isDark);
      ctx.fillRect(from, top, to - from, height - top);
      ctx.fillStyle = phosphor(alpha * 5, this.isDark);
      ctx.fillRect(from, top, to - from, this.dpr);
    };
    for (const cue of track.cues) {
      if (cue.is_loop && cue.loop_end_ms !== null) region(cue.time_ms, cue.loop_end_ms, 0.05);
    }
    if (this.loop) region(this.loop.startMs, this.loop.endMs, 0.13);
  }

  private drawCues(
    ctx: CanvasRenderingContext2D,
    track: Track,
    x: (ms: number) => number,
    top: number
  ): void {
    const { width, height } = this.detailCanvas;
    const u = this.dpr;
    const palette = this.isDark ? THEME_DARK : THEME_WHITE;
    ctx.font = `500 ${10 * u}px ${FONT}`;
    ctx.textBaseline = "middle";
    for (const cue of track.cues) {
      const cx = x(cue.time_ms);
      if (cx < -160 * u || cx > width) continue;
      const hot = cue.hot_cue >= 1;
      const name = hot ? String.fromCharCode(64 + cue.hot_cue) : "M";
      const label = cue.comment ? `${name}  ${cue.comment}` : name;
      ctx.fillStyle = hot ? palette.hotCue : palette.memory;
      ctx.fillRect(cx, top, u, height - top);

      // Hot cues label at the top, memory cues at the bottom, so they never collide.
      const textW = ctx.measureText(label).width;
      const flip = cx + textW + 12 * u > width;
      ctx.fillText(
        label,
        flip ? cx - textW - 5 * u : cx + 6 * u,
        hot ? top + 9 * u : height - 9 * u
      );
    }
  }

  private drawOverview(ms: number): void {
    const { width, height } = this.overviewCanvas;
    if (width === 0 || height === 0) return;
    if (this.overviewStale) this.bakeOverview();

    const ctx = this.overview;
    const u = this.dpr;
    const x = (t: number) => (t / this.durationMs) * width;
    const playX = x(ms);

    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(this.overviewRest, 0, 0);
    if (playX > 0) ctx.drawImage(this.overviewPlayed, 0, 0, playX, height, 0, 0, playX, height);

    const palette = this.isDark ? THEME_DARK : THEME_WHITE;
    if (!this.track) return;
    for (const cue of this.track.cues) {
      ctx.fillStyle = cue.hot_cue >= 1 ? palette.hotCue : palette.memory;
      ctx.fillRect(Math.min(width - 1.5 * u, x(cue.time_ms)), 0, 1.5 * u, 4 * u);
    }
    ctx.fillStyle = palette.phosphor;
    ctx.fillRect(Math.max(0, Math.min(width - 1.5 * u, playX - 0.75 * u)), 0, 1.5 * u, height);
  }

  private bakeOverview(): void {
    this.overviewStale = false;
    const { width, height } = this.overviewCanvas;
    const u = this.dpr;
    const frames = this.track?.waveform?.preview_3band ?? [];
    const count = Math.max(1, Math.floor(width / (OVERVIEW_STEP * u)));
    const bars = new Path2D();
    for (let i = 0; i < count && frames.length > 0; i++) {
      const from = (i / count) * frames.length;
      const to = ((i + 1) / count) * frames.length;
      const peak = Math.max(
        sampleBand(frames, 0, from, to),
        sampleBand(frames, 1, from, to) * 0.85,
        sampleBand(frames, 2, from, to) * 0.7
      );
      const h = Math.max(1.5 * u, peak * (height - 8 * u));
      bars.roundRect((i / count) * width, (height - h) / 2, OVERVIEW_W * u, h, 0.75 * u);
    }
    const paint = (canvas: HTMLCanvasElement, color: string) => {
      canvas.width = width;
      canvas.height = height;
      const ctx = context2d(canvas);
      ctx.fillStyle = color;
      ctx.fill(bars);
    };
    const palette = this.isDark ? THEME_DARK : THEME_WHITE;
    paint(this.overviewRest, palette.overviewRest);
    paint(this.overviewPlayed, palette.overviewPlayed);
  }
}
