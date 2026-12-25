import React, { useEffect, useRef, useState } from "react";
import { COLOR_HEX, type CuePoint, type Track } from "./types";

interface WaveformDeckProps {
  track: Track | null;
  playheadMs: number;
  zoom: number; // 1 .. 16
  onSeekMs: (ms: number) => void;
  onZoomChange: (nextZoom: number) => void;
}

const WGSL_3BAND_SHADER = /* wgsl */ `
struct Uniforms {
  centerNorm: f32,
  windowNorm: f32,
  totalFrames: f32,
  canvasWidth: f32,
};

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> bands: array<u32>;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) lowMidHigh: vec3<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  var quad = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 1.0, -1.0),
    vec2<f32>(-1.0,  1.0),
    vec2<f32>(-1.0,  1.0),
    vec2<f32>( 1.0, -1.0),
    vec2<f32>( 1.0,  1.0)
  );
  var out: VsOut;
  let p = quad[vid];
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.uv = vec2<f32>((p.x + 1.0) * 0.5, (1.0 - p.y) * 0.5);
  out.lowMidHigh = vec3<f32>(0.0);
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let normT = u.centerNorm + (in.uv.x - 0.5) * u.windowNorm;
  let distY = abs(in.uv.y - 0.5) * 2.0;

  // Subtle horizontal center baseline
  if (distY < 0.008) {
    return vec4<f32>(0.16, 0.19, 0.24, 1.0);
  }

  if (normT < 0.0 || normT > 1.0 || u.totalFrames < 1.0) {
    return vec4<f32>(0.028, 0.032, 0.042, 1.0);
  }

  let frameIdx = u32(clamp(normT * u.totalFrames, 0.0, u.totalFrames - 1.0));
  let packed = bands[frameIdx];
  let low = f32(packed & 255u) / 255.0;
  let mid = f32((packed >> 8u) & 255u) / 255.0;
  let high = f32((packed >> 16u) & 255u) / 255.0;

  // CDJ-3000 layered 3-band spectral composite:
  // Outer envelope = Low (deep sapphire blue), Inner = Mid (amber orange), Core = High (ice cyan-white)
  let lowH = low * 0.90;
  let midH = mid * 0.66;
  let highH = high * 0.42;

  var col = vec3<f32>(0.028, 0.032, 0.042);

  if (distY <= lowH) {
    let edge = 1.0 - (distY / max(lowH, 0.001)) * 0.35;
    col = vec3<f32>(0.11, 0.42, 0.94) * edge;
  }
  if (distY <= midH) {
    let edge = 1.0 - (distY / max(midH, 0.001)) * 0.25;
    col = mix(col, vec3<f32>(0.98, 0.56, 0.12) * edge, 0.88);
  }
  if (distY <= highH) {
    col = mix(col, vec3<f32>(0.86, 0.97, 1.0), 0.90);
  }

  return vec4<f32>(col, 1.0);
}
`;

export const WebGpuWaveform: React.FC<WaveformDeckProps> = ({
  track,
  playheadMs,
  zoom,
  onSeekMs,
  onZoomChange,
}) => {
  const gpuCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overviewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [rendererMode, setRendererMode] = useState<"WEBGPU // 120HZ" | "METAL 2D // 120HZ">(
    "METAL 2D // 120HZ"
  );
  const isDraggingRef = useRef(false);

  const gpuStateRef = useRef<{
    device: any;
    context: any;
    pipeline: any;
    uniformBuf: any;
    bandBuf: any;
    bindGroup: any;
    trackId: number;
    frameCount: number;
  } | null>(null);

  const durationMs = Math.max(1000, (track?.duration_secs ?? 24) * 1000);
  // Visible time window in ms at zoom=1 is 16 seconds; at zoom=16 is 1 second
  const visibleWindowMs = Math.max(1200, 18000 / zoom);

  // Initialize WebGPU pipeline if supported by OS webview / browser
  useEffect(() => {
    let cancelled = false;
    async function initWebGpu() {
      const nav = navigator as any;
      if (!nav.gpu || !gpuCanvasRef.current) return;
      try {
        const adapter = await nav.gpu.requestAdapter({ powerPreference: "high-performance" });
        if (!adapter || cancelled) return;
        const device = await adapter.requestDevice();
        if (cancelled) return;
        const context = gpuCanvasRef.current.getContext("webgpu") as any;
        if (!context) return;

        const format = nav.gpu.getPreferredCanvasFormat();
        context.configure({ device, format, alphaMode: "opaque" });

        const module = device.createShaderModule({ code: WGSL_3BAND_SHADER });
        const pipeline = device.createRenderPipeline({
          layout: "auto",
          vertex: { module, entryPoint: "vs_main" },
          fragment: { module, entryPoint: "fs_main", targets: [{ format }] },
          primitive: { topology: "triangle-list" },
        });

        const uniformBuf = device.createBuffer({
          size: 16,
          usage: 0x0040 | 0x0008, // UNIFORM | COPY_DST
        });

        const initialData = new Uint32Array([0]);
        const bandBuf = device.createBuffer({
          size: 4096 * 4,
          usage: 0x0080 | 0x0008, // STORAGE | COPY_DST
        });
        device.queue.writeBuffer(bandBuf, 0, initialData);

        const bindGroup = device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: uniformBuf } },
            { binding: 1, resource: { buffer: bandBuf } },
          ],
        });

        gpuStateRef.current = {
          device,
          context,
          pipeline,
          uniformBuf,
          bandBuf,
          bindGroup,
          trackId: -1,
          frameCount: 1,
        };
        setRendererMode("WEBGPU // 120HZ");
      } catch {
        gpuStateRef.current = null;
        setRendererMode("METAL 2D // 120HZ");
      }
    }
    initWebGpu();
    return () => {
      cancelled = true;
    };
  }, []);

  // Upload active track 3-band buffer to GPU storage buffer when track changes
  useEffect(() => {
    const st = gpuStateRef.current;
    if (!st || !track?.waveform) return;
    const frames = track.waveform.scroll_3band;
    if (frames.length === 0) return;

    const packed = new Uint32Array(frames.length);
    for (let i = 0; i < frames.length; i++) {
      const [l, m, h] = frames[i];
      packed[i] = (l & 0xff) | ((m & 0xff) << 8) | ((h & 0xff) << 16);
    }

    const byteSize = Math.max(64, packed.byteLength);
    const bandBuf = st.device.createBuffer({
      size: byteSize,
      usage: 0x0080 | 0x0008, // STORAGE | COPY_DST
    });
    st.device.queue.writeBuffer(bandBuf, 0, packed);

    st.bandBuf = bandBuf;
    st.bindGroup = st.device.createBindGroup({
      layout: st.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: st.uniformBuf } },
        { binding: 1, resource: { buffer: bandBuf } },
      ],
    });
    st.trackId = track.id;
    st.frameCount = frames.length;
  }, [track, rendererMode]);

  // Draw Zoomed Scrolling Waveform (WebGPU or 2D Metal fallback) + BeatGrid & Hot Cue Overlay
  useEffect(() => {
    const overlay = overlayCanvasRef.current;
    const gpuCanvas = gpuCanvasRef.current;
    if (!overlay || !gpuCanvas) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = overlay.getBoundingClientRect();
    const w = Math.max(320, Math.floor(rect.width * dpr));
    const h = Math.max(120, Math.floor(rect.height * dpr));

    if (overlay.width !== w || overlay.height !== h) {
      overlay.width = w;
      overlay.height = h;
    }
    if (gpuCanvas.width !== w || gpuCanvas.height !== h) {
      gpuCanvas.width = w;
      gpuCanvas.height = h;
    }

    const ctx = overlay.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);

    const centerNorm = playheadMs / durationMs;
    const windowNorm = visibleWindowMs / durationMs;

    // 1. Render 3-Band Spectral Waveform
    const st = gpuStateRef.current;
    if (st && track?.waveform && st.trackId === track.id) {
      const uniforms = new Float32Array([centerNorm, windowNorm, st.frameCount, w]);
      st.device.queue.writeBuffer(st.uniformBuf, 0, uniforms);

      const encoder = st.device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: st.context.getCurrentTexture().createView(),
            loadOp: "clear",
            clearValue: { r: 0.028, g: 0.032, b: 0.042, a: 1 },
            storeOp: "store",
          },
        ],
      });
      pass.setPipeline(st.pipeline);
      pass.setBindGroup(0, st.bindGroup);
      pass.draw(6);
      pass.end();
      st.device.queue.submit([encoder.finish()]);
    } else if (track?.waveform) {
      // High-DPI 2D fallback renderer on overlay canvas background
      ctx.fillStyle = "#07080B";
      ctx.fillRect(0, 0, w, h);
      const frames = track.waveform.scroll_3band;
      const midY = h * 0.5;
      const cols = Math.min(w, 720);
      const colW = w / cols;

      for (let c = 0; c < cols; c++) {
        const u = c / cols;
        const normT = centerNorm + (u - 0.5) * windowNorm;
        if (normT < 0 || normT > 1) continue;
        const idx = Math.min(frames.length - 1, Math.max(0, Math.floor(normT * frames.length)));
        const [low, mid, high] = frames[idx];

        const lowH = (low / 255) * midY * 0.9;
        const midH = (mid / 255) * midY * 0.66;
        const highH = (high / 255) * midY * 0.42;
        const x = c * colW;

        ctx.fillStyle = "#1D6BF2";
        ctx.fillRect(x, midY - lowH, colW + 0.6, lowH * 2);
        ctx.fillStyle = "#FA8F1E";
        ctx.fillRect(x, midY - midH, colW + 0.6, midH * 2);
        ctx.fillStyle = "#DCF8FF";
        ctx.fillRect(x, midY - highH, colW + 0.6, highH * 2);
      }
    }

    // 2. Render Quantized BeatGrid ticks & Red Bar Downbeats (1.1, 2.1, ...)
    if (track && track.bpm > 20) {
      const beatMs = 60000 / track.bpm;
      const startMs = playheadMs - visibleWindowMs * 0.5;
      const endMs = playheadMs + visibleWindowMs * 0.5;
      const firstBeatIdx = Math.floor((startMs - track.first_beat_ms) / beatMs) - 1;
      const lastBeatIdx = Math.ceil((endMs - track.first_beat_ms) / beatMs) + 1;

      ctx.font = `600 ${Math.round(10 * dpr)}px "IBM Plex Mono", monospace`;

      for (let b = firstBeatIdx; b <= lastBeatIdx; b++) {
        const tMs = track.first_beat_ms + b * beatMs;
        if (tMs < 0 || tMs > durationMs) continue;
        const x = ((tMs - startMs) / visibleWindowMs) * w;
        const isDownbeat = ((b % 4) + 4) % 4 === 0;

        if (isDownbeat) {
          ctx.strokeStyle = "rgba(255, 62, 62, 0.72)";
          ctx.lineWidth = Math.max(1.5, 1.5 * dpr);
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x, h);
          ctx.stroke();

          // Red downbeat triangle marker at top
          ctx.fillStyle = "#FF3E3E";
          ctx.beginPath();
          ctx.moveTo(x - 5 * dpr, 0);
          ctx.lineTo(x + 5 * dpr, 0);
          ctx.lineTo(x, 8 * dpr);
          ctx.closePath();
          ctx.fill();

          const barNum = Math.floor(b / 4) + 1;
          if (barNum > 0) {
            ctx.fillStyle = "rgba(255,255,255,0.65)";
            ctx.fillText(`${barNum}.1`, x + 4 * dpr, 15 * dpr);
          }
        } else {
          ctx.strokeStyle = "rgba(255, 255, 255, 0.17)";
          ctx.lineWidth = 1 * dpr;
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x, 12 * dpr);
          ctx.moveTo(x, h - 12 * dpr);
          ctx.lineTo(x, h);
          ctx.stroke();
        }
      }

      // 3. Render Hot Cue A..H Flags & Active Loop Regions
      for (const cue of track.cues) {
        const cueX = ((cue.time_ms - startMs) / visibleWindowMs) * w;
        const hex = COLOR_HEX[cue.color] || "#22D37A";

        if (cue.is_loop && cue.loop_end_ms) {
          const endX = ((cue.loop_end_ms - startMs) / visibleWindowMs) * w;
          if (endX >= 0 && cueX <= w) {
            ctx.fillStyle = `${hex}28`;
            ctx.fillRect(cueX, 0, Math.max(2, endX - cueX), h);
            ctx.strokeStyle = hex;
            ctx.lineWidth = 1.5 * dpr;
            ctx.strokeRect(cueX, 1 * dpr, Math.max(2, endX - cueX), h - 2 * dpr);
          }
        }

        if (cueX >= -40 * dpr && cueX <= w + 40 * dpr) {
          ctx.strokeStyle = hex;
          ctx.lineWidth = 2 * dpr;
          ctx.beginPath();
          ctx.moveTo(cueX, 0);
          ctx.lineTo(cueX, h);
          ctx.stroke();

          const label =
            cue.hot_cue >= 1
              ? `${String.fromCharCode(64 + cue.hot_cue)}${cue.comment ? " " + cue.comment : ""}`
              : `M${cue.comment ? " " + cue.comment : ""}`;
          const padW = Math.min(110 * dpr, (label.length * 6.4 + 12) * dpr);
          const pillY = cue.hot_cue >= 1 ? h - 24 * dpr : 20 * dpr;
          ctx.fillStyle = hex;
          ctx.fillRect(cueX, pillY, padW, 18 * dpr);
          ctx.fillStyle = "#060709";
          ctx.font = `700 ${Math.round(10 * dpr)}px "IBM Plex Mono", monospace`;
          ctx.fillText(label.slice(0, 14), cueX + 5 * dpr, pillY + 13 * dpr);
        }
      }
    }

    // 4. Center Fixed CDJ Playhead Needle
    const centerX = w * 0.5;
    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = 2.2 * dpr;
    ctx.beginPath();
    ctx.moveTo(centerX, 0);
    ctx.lineTo(centerX, h);
    ctx.stroke();

    ctx.fillStyle = "#FF4D1C";
    ctx.fillRect(centerX - 5 * dpr, 0, 10 * dpr, 5 * dpr);
    ctx.fillRect(centerX - 5 * dpr, h - 5 * dpr, 10 * dpr, 5 * dpr);
  }, [track, playheadMs, zoom, durationMs, visibleWindowMs, rendererMode]);

  // Draw 400-Column CDJ-3000 Touch-Strip Full Track Overview
  useEffect(() => {
    const canvas = overviewCanvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width * dpr));
    const h = Math.max(36, Math.floor(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.fillStyle = "#080A0E";
    ctx.fillRect(0, 0, w, h);

    const preview = track?.waveform?.preview_3band ?? [];
    if (preview.length > 0) {
      const barW = w / preview.length;
      for (let i = 0; i < preview.length; i++) {
        const [l, m, hi] = preview[i];
        const x = i * barW;
        const lH = (l / 255) * (h - 6 * dpr);
        const mH = (m / 255) * (h - 6 * dpr) * 0.72;
        const hH = (hi / 255) * (h - 6 * dpr) * 0.45;

        ctx.fillStyle = "#1D6BF2";
        ctx.fillRect(x, h - lH, Math.max(1, barW - 0.4), lH);
        ctx.fillStyle = "#FA8F1E";
        ctx.fillRect(x, h - mH, Math.max(1, barW - 0.4), mH);
        ctx.fillStyle = "#DCF8FF";
        ctx.fillRect(x, h - hH, Math.max(1, barW - 0.4), hH);
      }
    }

    // Minute markers + cue pins
    if (track) {
      for (const cue of track.cues) {
        const cx = (cue.time_ms / durationMs) * w;
        ctx.fillStyle = COLOR_HEX[cue.color] || "#22D37A";
        ctx.beginPath();
        ctx.moveTo(cx - 4 * dpr, 0);
        ctx.lineTo(cx + 4 * dpr, 0);
        ctx.lineTo(cx, 8 * dpr);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Viewport window highlight box + playhead cursor
    const playX = (playheadMs / durationMs) * w;
    const winW = Math.max(6 * dpr, (visibleWindowMs / durationMs) * w);
    ctx.fillStyle = "rgba(255, 255, 255, 0.09)";
    ctx.fillRect(playX - winW * 0.5, 0, winW, h);
    ctx.strokeStyle = "rgba(255, 77, 28, 0.85)";
    ctx.lineWidth = 1.5 * dpr;
    ctx.strokeRect(playX - winW * 0.5, 0.75 * dpr, winW, h - 1.5 * dpr);

    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = 2 * dpr;
    ctx.beginPath();
    ctx.moveTo(playX, 0);
    ctx.lineTo(playX, h);
    ctx.stroke();
  }, [track, playheadMs, durationMs, visibleWindowMs]);

  const handleOverviewPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeekMs(Math.round(ratio * durationMs));
  };

  return (
    <div className="waveform-unit">
      <div
        className="waveform-scroll-stage"
        onWheel={(e) => {
          e.preventDefault();
          const factor = e.deltaY < 0 ? 1.25 : 0.8;
          onZoomChange(Math.max(1, Math.min(16, Number((zoom * factor).toFixed(2)))));
        }}
        onPointerDown={(e) => {
          isDraggingRef.current = true;
          const rect = e.currentTarget.getBoundingClientRect();
          const offsetRatio = (e.clientX - rect.left) / rect.width - 0.5;
          const target = Math.max(
            0,
            Math.min(durationMs, playheadMs + offsetRatio * visibleWindowMs)
          );
          onSeekMs(Math.round(target));
        }}
      >
        <canvas ref={gpuCanvasRef} className="waveform-gpu-layer" />
        <canvas ref={overlayCanvasRef} className="waveform-overlay-layer" />
        <div className="waveform-telemetry-pill">
          <span className="dot-live" />
          <span>{rendererMode}</span>
          <span className="sep">//</span>
          <span>3-BAND SPECTRAL</span>
          <span className="sep">//</span>
          <span>{zoom.toFixed(1)}X ZOOM</span>
        </div>
      </div>

      <div className="waveform-touchstrip-wrap">
        <span className="strip-tag">NEEDLE SEARCH</span>
        <canvas
          ref={overviewCanvasRef}
          className="waveform-overview-canvas"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            handleOverviewPointer(e);
          }}
          onPointerMove={(e) => {
            if (e.buttons === 1) handleOverviewPointer(e);
          }}
        />
      </div>
    </div>
  );
};
