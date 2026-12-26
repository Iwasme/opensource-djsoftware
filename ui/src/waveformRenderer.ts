import type { LoopRange } from "./deckAudio";
import {
  CDJ_CUE_HEX,
  type Track,
  type TrackColorName,
  type WaveformColorMode,
} from "./types";

type Bands = [low: number, mid: number, high: number];

/** The playhead sits 24% across the detail view, giving DJs 76% lookahead into upcoming drops & cues. */
export const NEEDLE_RATIO = 0.24;

const FONT = `"Switzer", "InterVariable", -apple-system, BlinkMacSystemFont, system-ui, sans-serif`;

const HOT_CUE_FALLBACK: TrackColorName[] = [
  "None",
  "Green",
  "Red",
  "Orange",
  "Aqua",
  "Purple",
  "Pink",
  "Blue",
  "Yellow",
];

// Layout, in CSS pixels.
const RULER_H = 20;
const COL_CSS_PX = 1;
const COLS_PER_TILE = 512;
const GUTTER = 4;
const MAX_TILES = 20;

/** Track scale at zoom 1. Independent of panel width so resizing never re-bakes unnecessarily. */
const PX_PER_MS = 0.068;

/** Zoom rests on quarter octaves, where tiles map 1:1 to the screen. */
const ZOOM_STEPS_PER_OCTAVE = 4;
const ZOOM_MAX_OCTAVES = 3.5;
const ZOOM_DEFAULT_OCTAVES = 1.25;
const ZOOM_EASE = 0.22;
const FRAME_120_MS = 1000 / 120;

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D is not available");
  return ctx;
}

function cueColorHex(hotCue: number, color: TrackColorName): string {
  if (hotCue === 0) return "#ef4444"; // Pioneer standard red memory cue marker
  if (color && color !== "None") return CDJ_CUE_HEX[color] ?? "#22c55e";
  const fallback = HOT_CUE_FALLBACK[hotCue] ?? "Green";
  return CDJ_CUE_HEX[fallback];
}

/**
 * Samples `(low, mid, high)` in `[0..1]` over frames `[from, to)` while preserving
 * both sharp peak envelope transients AND accurate RMS spectral color balance (preventing
 * multi-frame buckets from saturating R+G+B to white).
 */
function sampleColumnBands(frames: readonly Bands[], from: number, to: number): Bands {
  const last = frames.length - 1;
  if (last < 0) return [0, 0, 0];
  if (to - from <= 1.05) {
    const centre = Math.max(0, Math.min(last, (from + to) * 0.5 - 0.5));
    const i = Math.floor(centre);
    const j = Math.min(last, i + 1);
    const t = centre - i;
    return [
      (frames[i][0] + (frames[j][0] - frames[i][0]) * t) / 255,
      (frames[i][1] + (frames[j][1] - frames[i][1]) * t) / 255,
      (frames[i][2] + (frames[j][2] - frames[i][2]) * t) / 255,
    ];
  }

  let sumSqL = 0;
  let sumSqM = 0;
  let sumSqH = 0;
  let maxEnv = 0;
  let count = 0;
  const start = Math.max(0, Math.floor(from));
  const end = Math.min(last, Math.ceil(to) - 1);
  for (let k = start; k <= end; k++) {
    const l = frames[k][0] / 255;
    const m = frames[k][1] / 255;
    const h = frames[k][2] / 255;
    sumSqL += l * l;
    sumSqM += m * m;
    sumSqH += h * h;
    const env = Math.max(l, m * 0.94, h * 0.88);
    if (env > maxEnv) maxEnv = env;
    count++;
  }
  if (count === 0 || maxEnv <= 0.0001) return [0, 0, 0];

  const rmsL = Math.sqrt(sumSqL / count);
  const rmsM = Math.sqrt(sumSqM / count);
  const rmsH = Math.sqrt(sumSqH / count);
  const maxRms = Math.max(0.0001, rmsL, rmsM * 0.94, rmsH * 0.88);
  const scale = maxEnv / maxRms;
  return [
    Math.min(1, rmsL * scale),
    Math.min(1, rmsM * scale),
    Math.min(1, rmsH * scale),
  ];
}

/** The three band levels at one instant of the track (used by JogRing spectrum). */
export function bandsAt(track: Track | null, ms: number): Bands {
  const frames = track?.waveform?.scroll_3band;
  if (!track || !frames?.length) return [0, 0, 0];
  const at = (ms / Math.max(1000, track.duration_secs * 1000)) * frames.length;
  return sampleColumnBands(frames, at, at);
}

/**
 * Computes Rekordbox / Serato standard RGB color from instantaneous (low, mid, high) energy:
 * - Low (Bass / Kick): Deep Saturated Crimson-Red
 * - Low + Mid (Kick + Snare / Bass + Synth): Warm Flame-Orange / Amber
 * - Mid (Vocals / Synths / Breakdowns): Vivid Emerald-Green
 * - High (Hi-Hats / Cymbals / Air): Electric Sapphire / Cyan-Blue
 */
function computeRekordboxRgb(low: number, mid: number, high: number): [number, number, number] {
  const wL = Math.pow(low, 2.35);
  const wM = Math.pow(mid * 0.96, 2.35);
  const wH = Math.pow(high * 0.98, 2.35);
  const dom = Math.max(0.00001, wL, wM, wH);
  const nL = wL / dom;
  const nM = wM / dom;
  const nH = wH / dom;

  // High-chroma basis prevents white/pastel washout even when multiple bands overlap
  let r = nL * 250 + nM * 22 + nH * 20;
  let g = nL * 32 + nM * 216 + nH * 142;
  let b = nL * 26 + nM * 76 + nH * 255;

  // Prevent simultaneous nL + nM + nH from desaturating toward grey/white:
  const minCh = Math.min(r, g, b);
  if (minCh > 44) {
    const pull = (minCh - 44) * 0.72;
    r -= pull;
    g -= pull;
    b -= pull;
  }

  const maxCh = Math.max(1, r, g, b);
  const gain = 248 / maxCh;
  return [
    Math.min(255, Math.max(0, Math.round(r * gain))),
    Math.min(255, Math.max(0, Math.round(g * gain))),
    Math.min(255, Math.max(0, Math.round(b * gain))),
  ];
}

/**
 * Writes one symmetric vertical waveform column [xStart .. xStart + colW) into `ImageData`
 * using the chosen DJ industry standard (`"rgb"`, `"3band"`, or `"blue"`) with sub-pixel
 * anti-aliased envelope tips.
 */
function paintSymmetricWaveformColumn(
  data: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  xStart: number,
  colW: number,
  midY: number,
  reach: number,
  low: number,
  mid: number,
  high: number,
  mode: WaveformColorMode,
  brightness = 1
): void {
  const xEnd = Math.min(imgW, xStart + colW);
  if (xStart >= xEnd) return;

  const setMirrorRows = (dy: number, r: number, g: number, b: number, a: number) => {
    const yTop = midY - dy;
    const yBot = midY + dy;
    const rb = Math.round(r * brightness);
    const gb = Math.round(g * brightness);
    const bb = Math.round(b * brightness);
    const ab = Math.round(a);
    if (yTop >= 0 && yTop < imgH) {
      let idx = (yTop * imgW + xStart) * 4;
      for (let x = xStart; x < xEnd; x++) {
        data[idx] = rb;
        data[idx + 1] = gb;
        data[idx + 2] = bb;
        data[idx + 3] = ab;
        idx += 4;
      }
    }
    if (yBot !== yTop && yBot >= 0 && yBot < imgH) {
      let idx = (yBot * imgW + xStart) * 4;
      for (let x = xStart; x < xEnd; x++) {
        data[idx] = rb;
        data[idx + 1] = gb;
        data[idx + 2] = bb;
        data[idx + 3] = ab;
        idx += 4;
      }
    }
  };

  if (mode === "3band") {
    // Pioneer CDJ-3000 PWV7 3-Band Stacked Standard:
    // Base = Cobalt Blue (Low), Middle = Rich Amber (Mid), Top = Crisp White (High)
    const lowH = Math.pow(low, 0.78) * reach * 0.98;
    const midH = Math.pow(mid, 0.84) * reach * 0.72;
    const highH = Math.pow(high, 0.92) * reach * 0.44;
    const maxH = Math.ceil(Math.max(1, lowH, midH, highH));

    for (let dy = 0; dy <= maxH; dy++) {
      const covL = Math.max(0, Math.min(1, lowH - dy + 0.5));
      const covM = Math.max(0, Math.min(1, midH - dy + 0.5));
      const covH = Math.max(0, Math.min(1, highH - dy + 0.5));
      const cov = Math.max(covL, covM, covH);
      if (cov <= 0.01) continue;

      // Start from Low (CDJ-3000 Cobalt Blue: #1f68f4)
      let r = 31;
      let g = 104;
      let b = 244;
      let baseWeight = covL;

      // Blend Mid (CDJ-3000 Amber-Gold: #f59e0b) over Low
      if (covM > 0) {
        const mMix = baseWeight > 0 ? covM * 0.9 : 1;
        r = r * (1 - mMix) + 246 * mMix;
        g = g * (1 - mMix) + 158 * mMix;
        b = b * (1 - mMix) + 14 * mMix;
        baseWeight = Math.max(baseWeight, covM);
      }

      // Blend High (CDJ-3000 Pure White: #f8fafc) on top
      if (covH > 0) {
        const hMix = baseWeight > 0 ? covH * 0.92 : 1;
        r = r * (1 - hMix) + 248 * hMix;
        g = g * (1 - hMix) + 250 * hMix;
        b = b * (1 - hMix) + 252 * hMix;
      }

      setMirrorRows(dy, r, g, b, Math.min(255, cov * 250));
    }
    return;
  }

  if (mode === "blue") {
    // Pioneer CDJ-2000NXS Classic 3-Tone Monochrome Blue Standard
    const amp = Math.min(1, Math.max(low, mid * 0.92, high * 0.85));
    const peakH = Math.pow(amp, 0.78) * reach * 0.97;
    const midCoreH = peakH * 0.62;
    const hiCoreH = peakH * (0.22 + 0.26 * high);
    const maxH = Math.ceil(Math.max(1, peakH));

    for (let dy = 0; dy <= maxH; dy++) {
      const cov = Math.max(0, Math.min(1, peakH - dy + 0.5));
      if (cov <= 0.01) continue;
      const mMix = Math.max(0, Math.min(1, midCoreH - dy + 0.5));
      const hMix = Math.max(0, Math.min(1, hiCoreH - dy + 0.5));

      // Outer Cobalt (#1d58e8) -> Mid Azure (#3b9eff) -> Inner Ice (#cbeeff)
      let r = 29 * (1 - mMix) + 59 * mMix;
      let g = 88 * (1 - mMix) + 158 * mMix;
      let b = 232 * (1 - mMix) + 255 * mMix;
      if (hMix > 0) {
        r = r * (1 - hMix) + 206 * hMix;
        g = g * (1 - hMix) + 238 * hMix;
        b = b * (1 - hMix) + 255 * hMix;
      }
      setMirrorRows(dy, r, g, b, Math.min(255, cov * 248));
    }
    return;
  }

  // Default: Rekordbox / Serato RGB Full-Spectrum Standard (rich saturated chroma, zero pastel washout)
  const amp = Math.min(1, Math.max(low, mid * 0.92, high * 0.84));
  const peakH = Math.pow(amp, 0.76) * reach * 0.97;
  const bodyH = peakH * 0.58;
  const spineH = peakH * 0.16;
  const maxH = Math.ceil(Math.max(1, peakH));
  const [cr, cg, cb] = computeRekordboxRgb(low, mid, high);

  const outR = cr * 0.82;
  const outG = cg * 0.82;
  const outB = cb * 0.82;
  const spR = cr + (255 - cr) * 0.15;
  const spG = cg + (255 - cg) * 0.15;
  const spB = cb + (255 - cb) * 0.15;

  for (let dy = 0; dy <= maxH; dy++) {
    const cov = Math.max(0, Math.min(1, peakH - dy + 0.5));
    if (cov <= 0.01) continue;
    const bodyMix = Math.max(0, Math.min(1, bodyH - dy + 0.5));
    const spineMix = Math.max(0, Math.min(1, spineH - dy + 0.5));
    let r = outR * (1 - bodyMix) + cr * bodyMix;
    let g = outG * (1 - bodyMix) + cg * bodyMix;
    let b = outB * (1 - bodyMix) + cb * bodyMix;
    if (spineMix > 0) {
      r = r * (1 - spineMix) + spR * spineMix;
      g = g * (1 - spineMix) + spG * spineMix;
      b = b * (1 - spineMix) + spB * spineMix;
    }
    setMirrorRows(dy, r, g, b, Math.min(255, cov * 250));
  }
}

/**
 * High-density offscreen tile cache so a 6-minute track zoomed in to 150,000+ pixels
 * scrolls at a locked 120 FPS via GPU `drawImage` blits with zero per-frame re-baking.
 */
class WaveTiles {
  private readonly tiles = new Map<number, HTMLCanvasElement>();
  private readonly spare: HTMLCanvasElement[] = [];
  private frames: readonly Bands[] = [];
  private durationMs = 1;
  private pxPerMs = 1;
  private height = 0;
  private dpr = 1;
  private colorMode: WaveformColorMode = "rgb";
  /** Column pitch in device pixels (1 CSS pixel = crisp continuous DJ waveform). */
  step = 1;

  setColorMode(mode: WaveformColorMode): void {
    if (this.colorMode === mode) return;
    this.colorMode = mode;
    this.clear();
  }

  get width(): number {
    return this.step * COLS_PER_TILE;
  }

  get lastIndex(): number {
    return Math.floor((this.durationMs * this.pxPerMs) / Math.max(1, this.width));
  }

  setSource(frames: readonly Bands[], durationMs: number): void {
    this.frames = frames;
    this.durationMs = durationMs;
    this.clear();
  }

  setSize(height: number, dpr: number): void {
    this.height = height;
    this.dpr = dpr;
    this.step = Math.max(1, Math.round(COL_CSS_PX * dpr));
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
    const imgW = this.width + GUTTER * 2;
    const imgH = Math.max(2, this.height);
    canvas.width = imgW;
    canvas.height = imgH;
    const ctx = context2d(canvas);
    if (this.frames.length === 0) return;

    const img = ctx.createImageData(imgW, imgH);
    const { data } = img;
    const { frames, step } = this;
    const midY = Math.floor(imgH / 2);
    const reach = imgH * 0.46;
    const framesPerPx = frames.length / Math.max(1, this.durationMs * this.pxPerMs);

    // Paint 2 spare columns in left/right gutter so tile edges never seam during sub-pixel scroll
    for (let c = -1; c <= COLS_PER_TILE; c++) {
      const globalCol = index * COLS_PER_TILE + c;
      if (globalCol < 0) continue;
      const worldX = globalCol * step;
      const from = worldX * framesPerPx;
      if (from >= frames.length) break;
      const to = from + step * framesPerPx;

      const [low, mid, high] = sampleColumnBands(frames, from, to);

      const xStart = Math.max(0, GUTTER + c * step);
      const colW = Math.min(step, imgW - xStart);
      if (colW <= 0) continue;

      paintSymmetricWaveformColumn(
        data,
        imgW,
        imgH,
        xStart,
        colW,
        midY,
        reach,
        low,
        mid,
        high,
        this.colorMode,
        1
      );
    }

    ctx.putImageData(img, 0, 0);
  }
}

/** Draws the zoomed detail waveform and full-track colored overview bar at 120 Hz. */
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
  private colorMode: WaveformColorMode = "rgb";

  private octaves = ZOOM_DEFAULT_OCTAVES;
  private zoom = 2 ** ZOOM_DEFAULT_OCTAVES;
  private targetZoom = this.zoom;
  private layerZoom = this.zoom;

  constructor(
    private readonly detailCanvas: HTMLCanvasElement,
    private readonly overviewCanvas: HTMLCanvasElement
  ) {
    this.detail = context2d(detailCanvas);
    this.overview = context2d(overviewCanvas);
    this.layout();
  }

  setDark(_isDark: boolean): void {
    // Waveform display uses an authentic high-contrast dark CDJ OLED screen in both themes.
  }

  setColorMode(mode: WaveformColorMode): void {
    if (this.colorMode === mode) return;
    this.colorMode = mode;
    this.tiles.setColorMode(mode);
    this.overviewStale = true;
  }

  /** Current detail scale in CSS pixels per millisecond of track. */
  get pxPerMs(): number {
    return this.scale(this.zoom) / this.dpr;
  }

  setTrack(track: Track | null): void {
    const sameAudio =
      this.track?.waveform === track?.waveform &&
      this.track?.duration_secs === track?.duration_secs;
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
    this.tiles.setSize(Math.max(2, waveH), this.dpr);
    this.tiles.setScale(this.scale(this.layerZoom));
    this.overviewStale = true;
  }

  /** Returns true while zoom easing is still settling. */
  frame(ms: number, dtMs: number, _playing: boolean): boolean {
    if (window.devicePixelRatio !== this.dpr) this.layout();
    if (this.detailCanvas.width === 0 || this.detailCanvas.height === 0) return false;

    const zooming = this.easeZoom(dtMs);
    this.drawDetail(ms, zooming);
    this.drawOverview(ms);
    return zooming;
  }

  private scale(zoom: number): number {
    return (this.tiles.step / COL_CSS_PX) * PX_PER_MS * zoom;
  }

  private easeZoom(dtMs: number): boolean {
    this.zoom += (this.targetZoom - this.zoom) * (1 - (1 - ZOOM_EASE) ** (dtMs / FRAME_120_MS));
    const settled = Math.abs(this.zoom / this.targetZoom - 1) < 0.002;
    if (settled) this.zoom = this.targetZoom;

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

    ctx.clearRect(0, 0, width, height);

    // Subtle top beatgrid ruler strip & center zero-crossing hairline
    ctx.fillStyle = "rgba(255,255,255,0.025)";
    ctx.fillRect(0, 0, width, top);
    ctx.fillStyle = "rgba(255,255,255,0.065)";
    ctx.fillRect(0, top, width, 1);
    ctx.fillStyle = "rgba(255,255,255,0.09)";
    ctx.fillRect(0, Math.round(top + (height - top) / 2), width, 1);

    if (this.track) {
      this.drawLoops(ctx, this.track, x, top);
      this.drawGrid(ctx, this.track, x, top, true);
    }

    this.blitTiles(ctx, left, top, zooming);

    // Subtle beat lines overlaid cleanly across waveform + dim veil over already-played audio
    if (this.track) {
      this.drawGrid(ctx, this.track, x, top, false);
    }
    ctx.fillStyle = "rgba(6,7,9,0.44)";
    ctx.fillRect(0, top + 1, needle, height - top - 1);

    if (this.track) this.drawCues(ctx, this.track, x, top);

    // Standard CDJ High-Contrast White Playhead Needle + Red Cap Markers
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(needle - 1.75 * u, 0, 3.5 * u, height);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(needle - 0.85 * u, 0, 1.7 * u, height);
    ctx.fillStyle = "#ef4444";
    ctx.fillRect(needle - 2.5 * u, 0, 5 * u, 3 * u);
    ctx.fillRect(needle - 2.5 * u, height - 3 * u, 5 * u, 3 * u);
  }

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
    if (!baked && !zooming && last < lastTile && !this.tiles.has(last + 1)) {
      this.tiles.get(last + 1);
    }
  }

  private drawGrid(
    ctx: CanvasRenderingContext2D,
    track: Track,
    x: (ms: number) => number,
    top: number,
    backgroundPass: boolean
  ): void {
    if (track.bpm <= 20) return;
    const { width, height } = this.detailCanvas;
    const u = this.dpr;
    const beatMs = 60000 / track.bpm;
    const beatPx = x(beatMs) - x(0);
    if (beatPx <= 2) return;

    const lead = -x(track.first_beat_ms) / beatPx;
    const first = Math.max(Math.ceil(-track.first_beat_ms / beatMs), Math.floor(lead) - 4);
    const last = Math.min(
      Math.floor((this.durationMs - track.first_beat_ms) / beatMs),
      Math.ceil(lead + width / beatPx)
    );

    const needle = Math.round(width * NEEDLE_RATIO);
    if (!backgroundPass) {
      ctx.font = `500 ${10 * u}px ${FONT}`;
      ctx.textBaseline = "middle";
    }

    for (let b = first; b <= last; b++) {
      const bx = Math.round(x(track.first_beat_ms + b * beatMs));
      const downbeat = ((b % 4) + 4) % 4 === 0;

      if (backgroundPass) {
        ctx.fillStyle = downbeat ? "rgba(255,255,255,0.13)" : "rgba(255,255,255,0.042)";
        ctx.fillRect(bx, top, u, height - top);
      } else {
        // Pioneer CDJ standard: crisp Red tick on Bar Downbeat (Beat 1), subtle White tick on Beats 2-4
        if (downbeat) {
          ctx.fillStyle = "#ef4444";
          ctx.fillRect(bx - 0.5 * u, top - 6 * u, 2 * u, 6 * u);
          ctx.fillStyle = "rgba(255,255,255,0.16)";
          ctx.fillRect(bx, top, u, height - top);
          if (b >= 0) {
            const beamClear = Math.min(
              1,
              Math.max(0, (Math.abs(bx + 12 * u - needle) - 8 * u) / (16 * u))
            );
            if (beamClear > 0.02) {
              ctx.fillStyle = `rgba(255,255,255,${(0.54 * beamClear).toFixed(3)})`;
              ctx.fillText(`${b / 4 + 1}`, bx + 5 * u, top / 2);
            }
          }
        } else if (beatPx >= 14 * u) {
          ctx.fillStyle = "rgba(255,255,255,0.24)";
          ctx.fillRect(bx, top - 3.5 * u, u, 3.5 * u);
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
    const region = (startMs: number, endMs: number, active: boolean) => {
      const from = x(startMs);
      const to = x(endMs);
      if (to < 0 || from > width) return;
      // Pioneer CDJ standard warm amber/orange loop highlight
      ctx.fillStyle = active ? "rgba(249,115,22,0.18)" : "rgba(249,115,22,0.08)";
      ctx.fillRect(from, top, to - from, height - top);
      ctx.fillStyle = active ? "#fb923c" : "rgba(251,146,60,0.55)";
      ctx.fillRect(from, top, to - from, 1.5 * this.dpr);
    };
    for (const cue of track.cues) {
      if (cue.is_loop && cue.loop_end_ms !== null) region(cue.time_ms, cue.loop_end_ms, false);
    }
    if (this.loop) region(this.loop.startMs, this.loop.endMs, true);
  }

  private drawCues(
    ctx: CanvasRenderingContext2D,
    track: Track,
    x: (ms: number) => number,
    top: number
  ): void {
    const { width, height } = this.detailCanvas;
    const u = this.dpr;
    ctx.font = `600 ${9.5 * u}px ${FONT}`;
    ctx.textBaseline = "middle";

    for (const cue of track.cues) {
      const cx = Math.round(x(cue.time_ms));
      if (cx < -180 * u || cx > width + 20 * u) continue;
      const hot = cue.hot_cue >= 1;
      const hex = cueColorHex(cue.hot_cue, cue.color);

      // Crisp colored cue line
      ctx.fillStyle = hex;
      ctx.fillRect(cx, top, 1.5 * u, height - top);

      if (hot) {
        const letter = String.fromCharCode(64 + cue.hot_cue);
        const text = cue.comment ? `${letter}  ${cue.comment}` : letter;
        const padX = 5 * u;
        const badgeH = 14 * u;
        const badgeW = ctx.measureText(text).width + padX * 2;
        const flip = cx + badgeW + 8 * u > width;
        const bx = flip ? cx - badgeW - 2 * u : cx + 1.5 * u;
        const by = top + 4 * u;

        ctx.fillStyle = "rgba(10,11,14,0.82)";
        ctx.beginPath();
        ctx.roundRect(bx, by, badgeW, badgeH, 3 * u);
        ctx.fill();

        ctx.strokeStyle = hex;
        ctx.lineWidth = u;
        ctx.stroke();

        ctx.fillStyle = hex;
        ctx.fillText(text, bx + padX, by + badgeH / 2 + 0.5 * u);
      } else {
        // Pioneer CDJ Memory Cue: red inverted triangle on the top rail + quiet bottom label
        ctx.fillStyle = "#ef4444";
        ctx.beginPath();
        ctx.moveTo(cx - 4 * u, top);
        ctx.lineTo(cx + 5 * u, top);
        ctx.lineTo(cx + 0.5 * u, top + 5.5 * u);
        ctx.closePath();
        ctx.fill();

        if (cue.comment) {
          const textW = ctx.measureText(cue.comment).width;
          const flip = cx + textW + 10 * u > width;
          ctx.fillStyle = "rgba(240,240,240,0.78)";
          ctx.fillText(
            cue.comment,
            flip ? cx - textW - 4 * u : cx + 5 * u,
            height - 9 * u
          );
        }
      }
    }
  }

  private drawOverview(ms: number): void {
    const { width, height } = this.overviewCanvas;
    if (width === 0 || height === 0) return;
    if (this.overviewStale) this.bakeOverview();

    const ctx = this.overview;
    const u = this.dpr;
    const x = (t: number) => (t / this.durationMs) * width;
    const playX = Math.max(0, Math.min(width, Math.round(x(ms))));

    ctx.clearRect(0, 0, width, height);
    // Dimmed already-played left half + full-luminance upcoming right half (Rekordbox / CDJ standard)
    if (playX > 0) {
      ctx.drawImage(this.overviewPlayed, 0, 0, playX, height, 0, 0, playX, height);
    }
    if (playX < width) {
      ctx.drawImage(
        this.overviewRest,
        playX,
        0,
        width - playX,
        height,
        playX,
        0,
        width - playX,
        height
      );
    }

    if (!this.track) return;

    // Subtle 1-minute structural ticks along bottom edge of overview
    const totalSecs = this.durationMs / 1000;
    ctx.fillStyle = "rgba(255,255,255,0.22)";
    for (let m = 60; m < totalSecs; m += 60) {
      const mx = Math.round(x(m * 1000));
      ctx.fillRect(mx, height - 3 * u, u, 3 * u);
    }

    // Colored CDJ Hot Cue & Memory Cue markers along top edge of overview
    for (const cue of this.track.cues) {
      ctx.fillStyle = cueColorHex(cue.hot_cue, cue.color);
      const cx = Math.min(width - 2 * u, Math.max(0, Math.round(x(cue.time_ms))));
      ctx.fillRect(cx, 0, 2 * u, 4.5 * u);
    }

    // Crisp white overview playhead cursor
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(Math.max(0, Math.min(width - 2 * u, playX - u)), 0, 2 * u, height);
  }

  private bakeOverview(): void {
    this.overviewStale = false;
    const { width, height } = this.overviewCanvas;
    if (width <= 0 || height <= 0) return;

    const u = this.dpr;
    const frames =
      this.track?.waveform?.scroll_3band?.length
        ? this.track.waveform.scroll_3band
        : (this.track?.waveform?.preview_3band ?? []);

    const colStep = Math.max(1, Math.round(1 * u));
    const midY = Math.floor(height / 2);
    const reach = (height - 3 * u) * 0.48;

    const paintCanvas = (canvas: HTMLCanvasElement, brightness: number) => {
      canvas.width = width;
      canvas.height = height;
      const ctx = context2d(canvas);
      if (frames.length === 0) return;

      const img = ctx.createImageData(width, height);
      const { data } = img;
      const framesPerPx = frames.length / width;

      for (let px = 0; px < width; px += colStep) {
        const from = px * framesPerPx;
        const to = (px + colStep) * framesPerPx;
        const [low, mid, high] = sampleColumnBands(frames, from, to);

        paintSymmetricWaveformColumn(
          data,
          width,
          height,
          px,
          Math.min(colStep, width - px),
          midY,
          reach,
          low,
          mid,
          high,
          this.colorMode,
          brightness
        );
      }
      ctx.putImageData(img, 0, 0);
    };

    paintCanvas(this.overviewRest, 1.0);
    paintCanvas(this.overviewPlayed, 0.45);
  }
}
