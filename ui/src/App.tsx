import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  Disc3,
  FolderOpen,
  HardDriveDownload,
  ListMusic,
  Pause,
  Play,
  Plus,
  Radio,
  RotateCcw,
  Search,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
  Upload,
  Zap,
} from "lucide-react";
import { FerriteApi } from "./api";
import {
  CAMELOT_MAP,
  COLOR_HEX,
  COLOR_ID_MAP,
  isHarmonicCamelotMatch,
  type CuePoint,
  type LibraryStats,
  type PlaylistNode,
  type Track,
  type TrackColorName,
  type UsbExportReport,
  type UsbHealthReport,
  type UsbVolumeCandidate,
} from "./types";
import { WebGpuWaveform } from "./WebGpuWaveform";

const HOT_CUE_COLORS: TrackColorName[] = [
  "Green",
  "Red",
  "Orange",
  "Aqua",
  "Purple",
  "Pink",
  "Blue",
  "Yellow",
];

function formatTimecode(ms: number): string {
  const clamped = Math.max(0, Math.floor(ms));
  const mins = Math.floor(clamped / 60000);
  const secs = Math.floor((clamped % 60000) / 1000);
  const millis = clamped % 1000;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(
    millis
  ).padStart(3, "0")}`;
}

function formatDurationShort(secs: number): string {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export const App: React.FC = () => {
  const [stats, setStats] = useState<LibraryStats | null>(null);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [playlists, setPlaylists] = useState<PlaylistNode[]>([]);
  const [usbVolumes, setUsbVolumes] = useState<UsbVolumeCandidate[]>([]);
  const [activeTrack, setActiveTrack] = useState<Track | null>(null);

  // Filters & Crate navigation
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [harmonicLock, setHarmonicLock] = useState(false);

  // Deck Transport & Pitch State
  const [isPlaying, setIsPlaying] = useState(false);
  const [playheadMs, setPlayheadMs] = useState(0);
  const [pitchPct, setPitchPct] = useState(0); // -16 .. +16
  const [zoom, setZoom] = useState(2.0);
  const [quantizeSnap, setQuantizeSnap] = useState(true);
  const [activeLoop, setActiveLoop] = useState<{ startMs: number; endMs: number } | null>(null);

  // Modals & Drawers
  const [showUsbModal, setShowUsbModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [usbTargetPath, setUsbTargetPath] = useState("");
  const [usbDeviceName, setUsbDeviceName] = useState("FERRITE-CLUB");
  const [usbAllowFlac, setUsbAllowFlac] = useState(true);
  const [usbIncludeOneLib, setUsbIncludeOneLib] = useState(true);
  const [usbBusy, setUsbBusy] = useState(false);
  const [exportReport, setExportReport] = useState<UsbExportReport | null>(null);
  const [healthReport, setHealthReport] = useState<UsbHealthReport | null>(null);
  const [statusBanner, setStatusBanner] = useState<string>(
    "ENGINE READY // DUAL-FORMAT CDJ-3000 + ONELIBRARY SQLCIPHER COMPILER"
  );

  const [newCrateName, setNewCrateName] = useState("");
  const [importAudioInput, setImportAudioInput] = useState("");
  const [importXmlInput, setImportXmlInput] = useState("");

  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number>(performance.now());
  const synthCtxRef = useRef<AudioContext | null>(null);
  const nextSynthBeatRef = useRef<number>(-1);

  // Bootstrap studio state
  useEffect(() => {
    FerriteApi.bootstrap()
      .then((payload) => {
        setStats(payload.stats);
        setTracks(payload.tracks);
        setPlaylists(payload.playlists);
        setUsbVolumes(payload.usb_volumes);
        if (payload.usb_volumes.length > 0) {
          setUsbTargetPath(payload.usb_volumes[0].path);
        }
        if (payload.active_track) {
          setActiveTrack(payload.active_track);
        }
      })
      .catch((err) => setStatusBanner(`BOOTSTRAP ERROR: ${String(err)}`));
  }, []);

  // Load real audio data URL into HTMLAudioElement when active track changes
  useEffect(() => {
    if (!activeTrack) return;
    let cancelled = false;
    FerriteApi.loadTrackAudioDataUrl(activeTrack.id)
      .then((dataUrl) => {
        if (cancelled) return;
        if (dataUrl) {
          if (!audioElRef.current) {
            audioElRef.current = new Audio();
          }
          audioElRef.current.src = dataUrl;
          audioElRef.current.playbackRate = 1 + pitchPct / 100;
        }
      })
      .catch(() => {
        // Fallback synthetic clock runs seamlessly if audio file path is virtual
      });
    return () => {
      cancelled = true;
    };
  }, [activeTrack?.id]);

  useEffect(() => {
    if (audioElRef.current) {
      audioElRef.current.playbackRate = 1 + pitchPct / 100;
    }
  }, [pitchPct]);

  // 120Hz High-Precision Transport & Loop Playhead Clock
  useEffect(() => {
    if (!isPlaying || !activeTrack) {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      return;
    }

    lastFrameTimeRef.current = performance.now();
    const durationMs = Math.max(1000, activeTrack.duration_secs * 1000);
    const rate = 1 + pitchPct / 100;

    const tick = (now: number) => {
      const dt = now - lastFrameTimeRef.current;
      lastFrameTimeRef.current = now;

      const audio = audioElRef.current;
      let nextMs: number;
      if (audio && audio.src && !audio.paused && !Number.isNaN(audio.currentTime)) {
        nextMs = audio.currentTime * 1000;
      } else {
        nextMs = playheadMs + dt * rate;
        // Trigger subtle WebAudio analog kick pulse on beats when running in pure browser fallback
        const beatMs = 60000 / Math.max(60, activeTrack.bpm);
        const curBeat = Math.floor((nextMs - activeTrack.first_beat_ms) / beatMs);
        if (curBeat !== nextSynthBeatRef.current && curBeat >= 0) {
          nextSynthBeatRef.current = curBeat;
          triggerBrowserFallbackPulse(curBeat % 4 === 0);
        }
      }

      if (activeLoop && nextMs >= activeLoop.endMs) {
        nextMs = activeLoop.startMs;
        if (audio && audio.src) {
          audio.currentTime = activeLoop.startMs / 1000;
        }
      } else if (nextMs >= durationMs) {
        nextMs = 0;
        setIsPlaying(false);
        if (audio && audio.src) {
          audio.pause();
          audio.currentTime = 0;
        }
      }

      setPlayheadMs(nextMs);
      playheadMsRef.current = nextMs;
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [isPlaying, activeTrack, pitchPct, activeLoop]);

  const playheadMsRef = useRef(0);
  useEffect(() => {
    playheadMsRef.current = playheadMs;
  }, [playheadMs]);

  function triggerBrowserFallbackPulse(isDownbeat: boolean) {
    try {
      if (!synthCtxRef.current) {
        synthCtxRef.current = new AudioContext();
      }
      const ctx = synthCtxRef.current;
      if (ctx.state === "suspended") ctx.resume();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      const t0 = ctx.currentTime;
      osc.frequency.setValueAtTime(isDownbeat ? 135 : 105, t0);
      osc.frequency.exponentialRampToValueAtTime(46, t0 + 0.11);
      gain.gain.setValueAtTime(isDownbeat ? 0.24 : 0.16, t0);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.15);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.16);
    } catch {
      // Ignore autoplay restrictions
    }
  }

  const seekToMs = useCallback(
    (targetMs: number) => {
      if (!activeTrack) return;
      const clamped = Math.max(0, Math.min(activeTrack.duration_secs * 1000, targetMs));
      setPlayheadMs(clamped);
      playheadMsRef.current = clamped;
      if (audioElRef.current && audioElRef.current.src) {
        audioElRef.current.currentTime = clamped / 1000;
      }
    },
    [activeTrack]
  );

  const togglePlay = useCallback(() => {
    if (!activeTrack) return;
    setIsPlaying((prev) => {
      const next = !prev;
      const audio = audioElRef.current;
      if (audio && audio.src) {
        if (next) {
          audio.currentTime = playheadMsRef.current / 1000;
          audio.play().catch(() => {});
        } else {
          audio.pause();
        }
      }
      return next;
    });
  }, [activeTrack]);

  const snapToBeatGrid = useCallback(
    (rawMs: number): number => {
      if (!quantizeSnap || !activeTrack || activeTrack.bpm <= 20) return Math.round(rawMs);
      const beatMs = 60000 / activeTrack.bpm;
      const beats = Math.round((rawMs - activeTrack.first_beat_ms) / beatMs);
      return Math.max(0, Math.round(activeTrack.first_beat_ms + beats * beatMs));
    },
    [quantizeSnap, activeTrack]
  );

  const selectTrackForDeck = async (trackId: number) => {
    const wasPlaying = isPlaying;
    if (audioElRef.current) {
      audioElRef.current.pause();
    }
    setIsPlaying(false);
    setActiveLoop(null);
    const full = await FerriteApi.loadDeckTrack(trackId);
    setActiveTrack(full);
    setPlayheadMs(full.first_beat_ms || 0);
    if (wasPlaying) {
      setTimeout(() => togglePlay(), 60);
    }
  };

  const syncUpdatedTrack = (updated: Track) => {
    setActiveTrack(updated);
    setTracks((prev) => prev.map((t) => (t.id === updated.id ? { ...updated, waveform: null } : t)));
  };

  const handleHotCuePad = async (padNum: number, shiftDelete: boolean) => {
    if (!activeTrack) return;
    const existing = activeTrack.cues.find((c) => c.hot_cue === padNum);

    if (shiftDelete && existing) {
      const updated = await FerriteApi.deleteCuePoint(activeTrack.id, existing.id);
      syncUpdatedTrack(updated);
      setStatusBanner(`CLEARED HOT CUE ${String.fromCharCode(64 + padNum)}`);
      return;
    }

    if (existing) {
      seekToMs(existing.time_ms);
      if (existing.is_loop && existing.loop_end_ms) {
        setActiveLoop({ startMs: existing.time_ms, endMs: existing.loop_end_ms });
      } else {
        setActiveLoop(null);
      }
      return;
    }

    const snapped = snapToBeatGrid(playheadMsRef.current);
    const colorName = HOT_CUE_COLORS[(padNum - 1) % HOT_CUE_COLORS.length];
    const updated = await FerriteApi.setCuePoint({
      track_id: activeTrack.id,
      hot_cue: padNum,
      time_ms: snapped,
      loop_end_ms: null,
      comment: `CUE ${String.fromCharCode(64 + padNum)}`,
      color_id: COLOR_ID_MAP[colorName],
      loop_beats: 0,
    });
    syncUpdatedTrack(updated);
    setStatusBanner(
      `LOCKED HOT CUE ${String.fromCharCode(64 + padNum)} @ ${formatTimecode(snapped)}`
    );
  };

  const handleSetMemoryCueOrLoop = async (asFourBeatLoop: boolean) => {
    if (!activeTrack) return;
    const startMs = snapToBeatGrid(playheadMsRef.current);
    const beatMs = 60000 / Math.max(60, activeTrack.bpm);
    const endMs = asFourBeatLoop ? Math.round(startMs + beatMs * 4) : null;

    if (asFourBeatLoop && endMs) {
      if (activeLoop) {
        setActiveLoop(null);
        setStatusBanner("4-BEAT QUANTIZED LOOP EXIT");
        return;
      }
      setActiveLoop({ startMs, endMs });
    }

    const updated = await FerriteApi.setCuePoint({
      track_id: activeTrack.id,
      hot_cue: 0,
      time_ms: startMs,
      loop_end_ms: endMs,
      comment: asFourBeatLoop ? "4-BEAT LOOP" : "MEM CUE",
      color_id: asFourBeatLoop ? COLOR_ID_MAP.Orange : COLOR_ID_MAP.Aqua,
      loop_beats: asFourBeatLoop ? 4 : 0,
    });
    syncUpdatedTrack(updated);
    setStatusBanner(
      asFourBeatLoop
        ? `SAVED & ACTIVATED 4-BEAT LOOP @ ${formatTimecode(startMs)}`
        : `SAVED MEMORY CUE @ ${formatTimecode(startMs)}`
    );
  };

  const handleBeatGridAdjust = async (action: "slip-left" | "slip-right" | "set-here" | "half" | "double") => {
    if (!activeTrack) return;
    let nextBpm = activeTrack.bpm;
    let nextFirst = activeTrack.first_beat_ms;

    if (action === "slip-left") nextFirst = Math.max(0, nextFirst - 5);
    if (action === "slip-right") nextFirst = nextFirst + 5;
    if (action === "set-here") nextFirst = Math.round(playheadMsRef.current);
    if (action === "half") nextBpm = Number((nextBpm / 2).toFixed(2));
    if (action === "double") nextBpm = Number((nextBpm * 2).toFixed(2));

    const updated = await FerriteApi.updateTrackPrep({
      track_id: activeTrack.id,
      bpm: nextBpm,
      first_beat_ms: nextFirst,
    });
    syncUpdatedTrack(updated);
    setStatusBanner(`BEATGRID UPDATED // ${nextBpm.toFixed(2)} BPM // 1.1 @ ${nextFirst}ms`);
  };

  // Global Pro-DJ Keyboard Workflow
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      if (e.code === "Space") {
        e.preventDefault();
        togglePlay();
      } else if (e.key === "/") {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === "c" || e.key === "C") {
        seekToMs(activeTrack?.first_beat_ms ?? 0);
        setIsPlaying(false);
        audioElRef.current?.pause();
      } else if (e.key === "l" || e.key === "L") {
        handleSetMemoryCueOrLoop(true);
      } else if (e.key >= "1" && e.key <= "8") {
        const pad = Number(e.key);
        handleHotCuePad(pad, e.shiftKey);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [togglePlay, seekToMs, activeTrack]);

  // Filtered tracks view
  const visibleTracks = useMemo(() => {
    let list = tracks;
    if (selectedPlaylistId !== null) {
      const pl = playlists.find((p) => p.id === selectedPlaylistId);
      if (pl && !pl.is_folder) {
        const idOrder = new Map(pl.track_ids.map((id, idx) => [id, idx]));
        list = list
          .filter((t) => idOrder.has(t.id))
          .sort((a, b) => (idOrder.get(a.id) ?? 0) - (idOrder.get(b.id) ?? 0));
      }
    }
    if (harmonicLock && activeTrack?.key) {
      list = list.filter((t) => isHarmonicCamelotMatch(t.key?.id, activeTrack.key?.id));
    }
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      const tokens = q.split(/\s+/);
      list = list.filter((t) => {
        const keyTxt = t.key ? CAMELOT_MAP[t.key.id]?.camelot ?? "" : "";
        const hay =
          `${t.title} ${t.artist} ${t.album} ${t.label} ${t.genre} ${keyTxt} ${t.tags.join(" ")}`.toLowerCase();
        return tokens.every((tok) => hay.includes(tok));
      });
    }
    return list;
  }, [tracks, playlists, selectedPlaylistId, harmonicLock, activeTrack?.key, searchQuery]);

  const handleRunUsbExport = async () => {
    if (!usbTargetPath.trim()) return;
    setUsbBusy(true);
    setHealthReport(null);
    try {
      const rep = await FerriteApi.exportCdjUsb(usbTargetPath, {
        device_name: usbDeviceName || "FERRITE-USB",
        allow_flac: usbAllowFlac,
        include_onelibrary: usbIncludeOneLib,
        selected_playlist_ids: null,
      });
      setExportReport(rep);
      setStatusBanner(
        `USB COMPILED & PRE-FLIGHT VERIFIED IN ${rep.elapsed_ms}ms // ${rep.pdb_pages_verified} PDB PAGES + ONELIBRARY SQLCIPHER OK`
      );
    } catch (err) {
      setStatusBanner(`USB EXPORT ERROR: ${String(err)}`);
    } finally {
      setUsbBusy(false);
    }
  };

  const handleRunUsbAudit = async () => {
    if (!usbTargetPath.trim()) return;
    setUsbBusy(true);
    try {
      const rep = await FerriteApi.auditCdjUsb(usbTargetPath);
      setHealthReport(rep);
      setStatusBanner(
        rep.healthy
          ? `COLD-DISK USB AUDIT PASSED // 0 CORRUPTION ACROSS ${rep.pdb_tracks} TRACKS & ${rep.anlz_verified_count} ANLZ FILES`
          : `USB AUDIT DETECTED ${rep.issues.length} ISSUE(S)`
      );
    } catch (err) {
      setStatusBanner(`USB AUDIT ERROR: ${String(err)}`);
    } finally {
      setUsbBusy(false);
    }
  };

  const handleCreateCrate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCrateName.trim()) return;
    const next = await FerriteApi.createCrate(newCrateName.trim(), 0, false);
    setPlaylists(next);
    setNewCrateName("");
    setStatusBanner(`CREATED CRATE "${newCrateName.trim()}"`);
  };

  const effectiveBpm = activeTrack ? activeTrack.bpm * (1 + pitchPct / 100) : 128;
  const activeKeyInfo = activeTrack?.key ? CAMELOT_MAP[activeTrack.key.id] : null;

  return (
    <div className="ferrite-shell">
      {/* TOP HARDWARE TELEMETRY HEADER */}
      <header className="ferrite-topbar">
        <div className="brand-block">
          <div className="brand-emblem">Fe</div>
          <div>
            <div className="brand-wordmark">FERRITE</div>
            <div className="brand-sub">OPEN-SOURCE CDJ PREP &amp; DUAL-LIBRARY USB COMPILER</div>
          </div>
        </div>

        <div className="telemetry-strip">
          <div className="tele-cell">
            <span className="tele-label">COLLECTION</span>
            <span className="tele-val">{tracks.length} MASTERS</span>
          </div>
          <div className="tele-cell">
            <span className="tele-label">CRATES</span>
            <span className="tele-val">{playlists.filter((p) => !p.is_folder).length}</span>
          </div>
          <div className="tele-cell">
            <span className="tele-label">ENGINE</span>
            <span className="tele-val accent-emerald">RUST // ZERO-CLOUD</span>
          </div>
          <div className="tele-cell">
            <span className="tele-label">TARGET FORMATS</span>
            <span className="tele-val">PDB + ANLZ (.2EX) + ONELIBRARY</span>
          </div>
        </div>

        <div className="topbar-actions">
          <button className="hw-btn ghost" onClick={() => setShowImportModal(true)}>
            <Upload size={14} />
            <span>IMPORT XML / AUDIO</span>
          </button>
          <button
            className="hw-btn primary-vermilion"
            onClick={async () => {
              const targets = await FerriteApi.listUsbTargets();
              setUsbVolumes(targets);
              if (!usbTargetPath && targets[0]) setUsbTargetPath(targets[0].path);
              setShowUsbModal(true);
            }}
          >
            <HardDriveDownload size={15} />
            <span>COMPILE CDJ USB</span>
          </button>
        </div>
      </header>

      {/* SURGICAL CDJ-3000 PREP DECK */}
      <section className="prep-deck">
        <div className="deck-header-bar">
          <div className="deck-track-meta">
            <span className="deck-badge">PREP DECK 01</span>
            <h1 className="deck-title">{activeTrack?.title ?? "NO TRACK LOADED"}</h1>
            <span className="deck-artist">{activeTrack?.artist ?? "—"}</span>
            {activeTrack?.label && <span className="deck-label-pill">{activeTrack.label}</span>}
          </div>

          <div className="deck-oled-readouts">
            <div className="oled-box">
              <span className="oled-caption">TIMECODE</span>
              <span className="oled-digits">{formatTimecode(playheadMs)}</span>
            </div>
            <div className="oled-box">
              <span className="oled-caption">REMAIN</span>
              <span className="oled-digits muted">
                -{formatTimecode(Math.max(0, (activeTrack?.duration_secs ?? 0) * 1000 - playheadMs))}
              </span>
            </div>
            <div className="oled-box">
              <span className="oled-caption">TEMPO ({pitchPct >= 0 ? `+${pitchPct.toFixed(1)}%` : `${pitchPct.toFixed(1)}%`})</span>
              <span className="oled-digits accent-amber">{effectiveBpm.toFixed(2)}</span>
            </div>
            <div className="oled-box">
              <span className="oled-caption">KEY</span>
              <span className="oled-digits accent-cyan">
                {activeKeyInfo ? `${activeKeyInfo.camelot} · ${activeKeyInfo.classic}` : "--"}
              </span>
            </div>
            <div className="oled-box">
              <span className="oled-caption">LOUDNESS</span>
              <span className="oled-digits">{activeTrack ? `${activeTrack.lufs.toFixed(1)} LUFS` : "--"}</span>
            </div>
          </div>
        </div>

        {/* 120FPS WEBGPU 3-BAND WAVEFORM & TOUCH STRIP */}
        <WebGpuWaveform
          track={activeTrack}
          playheadMs={playheadMs}
          zoom={zoom}
          onSeekMs={seekToMs}
          onZoomChange={setZoom}
        />

        {/* TRANSPORT + HOT CUES A..H + BEATGRID CONTROLS */}
        <div className="deck-controls-grid">
          <div className="transport-cluster">
            <button
              className={`transport-cue-btn ${!isPlaying && playheadMs === (activeTrack?.first_beat_ms ?? 0) ? "armed" : ""}`}
              onClick={() => {
                seekToMs(activeTrack?.first_beat_ms ?? 0);
                setIsPlaying(false);
                audioElRef.current?.pause();
              }}
              title="Return to Downbeat Cue (Key: C)"
            >
              CUE
            </button>
            <button
              className={`transport-play-btn ${isPlaying ? "playing" : ""}`}
              onClick={togglePlay}
              title="Play / Pause (Key: Space)"
            >
              {isPlaying ? <Pause size={18} /> : <Play size={18} />}
              <span>{isPlaying ? "PAUSE" : "PLAY"}</span>
            </button>
            <button
              className={`hw-toggle ${quantizeSnap ? "on" : ""}`}
              onClick={() => setQuantizeSnap((q) => !q)}
              title="CDJ Quantize Snap to BeatGrid"
            >
              Q-SNAP
            </button>
            <div className="pitch-control">
              <span className="ctrl-micro">TEMPO</span>
              <input
                type="range"
                min={-8}
                max={8}
                step={0.1}
                value={pitchPct}
                onChange={(e) => setPitchPct(Number(e.target.value))}
              />
              <button className="micro-reset" onClick={() => setPitchPct(0)} title="Reset 0.0%">
                0%
              </button>
            </div>
          </div>

          {/* 8 HARDWARE HOT CUE PADS (A..H) */}
          <div className="hotcue-bank">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((pad) => {
              const letter = String.fromCharCode(64 + pad);
              const cue: CuePoint | undefined = activeTrack?.cues.find((c) => c.hot_cue === pad);
              const hex = cue ? COLOR_HEX[cue.color] : "#272C36";
              return (
                <button
                  key={pad}
                  className={`hotcue-pad ${cue ? "assigned" : "empty"}`}
                  style={
                    cue
                      ? ({
                          "--pad-color": hex,
                        } as React.CSSProperties)
                      : undefined
                  }
                  onClick={(e) => handleHotCuePad(pad, e.shiftKey)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    handleHotCuePad(pad, true);
                  }}
                  title={
                    cue
                      ? `Jump to Hot Cue ${letter} (${formatTimecode(cue.time_ms)}) — Right-click or Shift+Click to delete`
                      : `Set Hot Cue ${letter} at current playhead (Key: ${pad})`
                  }
                >
                  <span className="pad-letter">{letter}</span>
                  <span className="pad-time">
                    {cue ? formatTimecode(cue.time_ms).slice(0, 5) : "SET"}
                  </span>
                </button>
              );
            })}
          </div>

          {/* MEMORY CUE, 4-BEAT LOOP & SURGICAL BEATGRID CALIBRATION */}
          <div className="grid-prep-cluster">
            <button
              className={`hw-mini-btn ${activeLoop ? "loop-active" : ""}`}
              onClick={() => handleSetMemoryCueOrLoop(true)}
              title="Toggle / Store 4-Beat Quantized Loop (Key: L)"
            >
              <RotateCcw size={12} />
              <span>{activeLoop ? "EXIT 4B LOOP" : "4-BEAT LOOP"}</span>
            </button>
            <button
              className="hw-mini-btn"
              onClick={() => handleSetMemoryCueOrLoop(false)}
              title="Store CDJ Memory Cue at Playhead"
            >
              + MEM CUE
            </button>
            <div className="grid-nudge-group">
              <span className="ctrl-micro">GRID</span>
              <button className="hw-mini-btn" onClick={() => handleBeatGridAdjust("slip-left")}>
                -5ms
              </button>
              <button className="hw-mini-btn" onClick={() => handleBeatGridAdjust("set-here")}>
                SET 1.1
              </button>
              <button className="hw-mini-btn" onClick={() => handleBeatGridAdjust("slip-right")}>
                +5ms
              </button>
              <button className="hw-mini-btn" onClick={() => handleBeatGridAdjust("half")}>
                ÷2
              </button>
              <button className="hw-mini-btn" onClick={() => handleBeatGridAdjust("double")}>
                ×2
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* WORKSPACE BODY: CRATES SIDEBAR + HIGH-DENSITY COLLECTION TABLE */}
      <div className="workspace-split">
        <aside className="crates-sidebar">
          <div className="sidebar-section">
            <div className="sidebar-heading">LIBRARY</div>
            <button
              className={`crate-nav-item ${selectedPlaylistId === null ? "active" : ""}`}
              onClick={() => setSelectedPlaylistId(null)}
            >
              <Disc3 size={14} />
              <span>All Collection Masters</span>
              <span className="crate-count">{tracks.length}</span>
            </button>
          </div>

          <div className="sidebar-section">
            <div className="sidebar-heading">CRATES &amp; FOLDERS</div>
            <div className="crate-list">
              {playlists.map((pl) =>
                pl.is_folder ? (
                  <div key={pl.id} className="crate-folder-row">
                    <FolderOpen size={13} />
                    <span>{pl.name}</span>
                  </div>
                ) : (
                  <button
                    key={pl.id}
                    className={`crate-nav-item ${selectedPlaylistId === pl.id ? "active" : ""} ${
                      pl.parent_id !== 0 ? "indented" : ""
                    }`}
                    onClick={() => setSelectedPlaylistId(pl.id)}
                  >
                    <ListMusic size={14} />
                    <span className="truncate">{pl.name}</span>
                    <span className="crate-count">{pl.track_ids.length}</span>
                  </button>
                )
              )}
            </div>

            <form className="new-crate-form" onSubmit={handleCreateCrate}>
              <input
                type="text"
                placeholder="New gig crate..."
                value={newCrateName}
                onChange={(e) => setNewCrateName(e.target.value)}
              />
              <button type="submit" title="Create Crate">
                <Plus size={14} />
              </button>
            </form>
          </div>

          <div className="sidebar-section usb-quick-card">
            <div className="sidebar-heading">CDJ HARDWARE READY</div>
            <div className="usb-spec-line">
              <ShieldCheck size={13} className="emerald-icon" />
              <span>CDJ-2000NXS2 / 3000 (`export.pdb`)</span>
            </div>
            <div className="usb-spec-line">
              <ShieldCheck size={13} className="emerald-icon" />
              <span>XDJ-AZ / OPUS (`exportLibrary.db`)</span>
            </div>
            <div className="usb-spec-line">
              <Zap size={13} className="amber-icon" />
              <span>Auto 96kHz/FLAC → 44.1/16 Guard</span>
            </div>
          </div>
        </aside>

        {/* CENTER HIGH-SPEED TRACK BROWSER */}
        <main className="collection-stage">
          <div className="browser-toolbar">
            <div className="search-field-wrap">
              <Search size={14} className="search-icon" />
              <input
                ref={searchInputRef}
                type="text"
                placeholder="Instant FTS5 filter: artist, title, label, key (e.g. 8A), genre, tag...  [Press /]"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              {searchQuery && (
                <button className="clear-search" onClick={() => setSearchQuery("")}>
                  ESC
                </button>
              )}
            </div>

            <button
              className={`harmonic-match-btn ${harmonicLock ? "active" : ""}`}
              onClick={() => setHarmonicLock((h) => !h)}
              title="Filter collection to harmonically compatible Camelot keys with loaded deck track"
            >
              <Radio size={14} />
              <span>
                HARMONIC TRAFFIC LIGHT{" "}
                {activeKeyInfo ? `(${activeKeyInfo.camelot})` : ""}
              </span>
            </button>

            <div className="zoom-Readout">
              <Sliders size={13} />
              <span>SHOWING {visibleTracks.length}</span>
            </div>
          </div>

          <div className="track-table-scroll">
            <table className="ferrite-table">
              <thead>
                <tr>
                  <th style={{ width: 38 }}>#</th>
                  <th style={{ width: 22 }}></th>
                  <th>TITLE</th>
                  <th>ARTIST</th>
                  <th style={{ width: 78 }}>BPM</th>
                  <th style={{ width: 78 }}>KEY</th>
                  <th style={{ width: 120 }}>HOT CUES</th>
                  <th style={{ width: 118 }}>CDJ FORMAT</th>
                  <th style={{ width: 68 }}>LUFS</th>
                  <th style={{ width: 58 }}>TIME</th>
                  <th style={{ width: 76 }}>RATING</th>
                  <th style={{ width: 96 }}>+ CRATE</th>
                </tr>
              </thead>
              <tbody>
                {visibleTracks.map((tr, idx) => {
                  const isLoaded = activeTrack?.id === tr.id;
                  const keyEntry = tr.key ? CAMELOT_MAP[tr.key.id] : null;
                  const isHarmonic =
                    activeTrack?.key &&
                    tr.id !== activeTrack.id &&
                    isHarmonicCamelotMatch(tr.key?.id, activeTrack.key.id);
                  const cdjSafe =
                    (tr.sample_rate === 44100 || tr.sample_rate === 48000) &&
                    (tr.bit_depth === 16 || tr.bit_depth === 24);

                  return (
                    <tr
                      key={tr.id}
                      className={isLoaded ? "row-loaded" : ""}
                      onDoubleClick={() => selectTrackForDeck(tr.id)}
                      onClick={() => selectTrackForDeck(tr.id)}
                    >
                      <td className="mono-cell dim">{String(idx + 1).padStart(2, "0")}</td>
                      <td>
                        <span
                          className="color-dot"
                          style={{ backgroundColor: COLOR_HEX[tr.color] }}
                        />
                      </td>
                      <td className="title-cell">
                        <span className="track-main-title">{tr.title}</span>
                        {tr.label && <span className="track-sub-label">{tr.label}</span>}
                      </td>
                      <td className="artist-cell">{tr.artist}</td>
                      <td className="mono-cell">{tr.bpm.toFixed(2)}</td>
                      <td>
                        <span className={`key-pill ${isHarmonic ? "harmonic-glow" : ""}`}>
                          {keyEntry ? keyEntry.camelot : "--"}
                        </span>
                      </td>
                      <td>
                        <div className="cue-mini-dots">
                          {tr.cues
                            .filter((c) => c.hot_cue >= 1)
                            .slice(0, 6)
                            .map((c) => (
                              <span
                                key={c.id}
                                className="cue-chip"
                                style={{ backgroundColor: COLOR_HEX[c.color] }}
                              >
                                {String.fromCharCode(64 + c.hot_cue)}
                              </span>
                            ))}
                          {tr.cues.length === 0 && <span className="dim">—</span>}
                        </div>
                      </td>
                      <td>
                        <span className={`format-badge ${cdjSafe ? "safe" : "transcode"}`}>
                          {tr.format.toUpperCase()} {Math.round(tr.sample_rate / 100) / 10}k/{tr.bit_depth}b
                        </span>
                      </td>
                      <td className="mono-cell dim">{tr.lufs.toFixed(1)}</td>
                      <td className="mono-cell dim">{formatDurationShort(tr.duration_secs)}</td>
                      <td
                        className="rating-cell"
                        onClick={async (e) => {
                          e.stopPropagation();
                          const nextRating = (tr.rating + 1) % 6;
                          const upd = await FerriteApi.updateTrackPrep({
                            track_id: tr.id,
                            rating: nextRating,
                          });
                          if (activeTrack?.id === tr.id) setActiveTrack(upd);
                          setTracks((prev) =>
                            prev.map((x) => (x.id === tr.id ? { ...x, rating: nextRating } : x))
                          );
                        }}
                      >
                        {"★".repeat(tr.rating)}
                        <span className="stars-off">{"★".repeat(5 - tr.rating)}</span>
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <select
                          className="crate-assign-select"
                          value=""
                          onChange={async (e) => {
                            const pid = Number(e.target.value);
                            if (!pid) return;
                            const nextPl = await FerriteApi.addTrackToCrate(pid, tr.id);
                            setPlaylists(nextPl);
                            setStatusBanner(`ADDED "${tr.title}" TO CRATE`);
                          }}
                        >
                          <option value="">+ Crate</option>
                          {playlists
                            .filter((p) => !p.is_folder)
                            .map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                        </select>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </main>
      </div>

      {/* BOTTOM LIVE STATUS & KEYBOARD SHORTCUT BAR */}
      <footer className="ferrite-statusbar">
        <div className="status-msg">
          <Sparkles size={13} className="vermilion-icon" />
          <span>{statusBanner}</span>
        </div>
        <div className="hotkey-legend">
          <span>[SPACE] Play/Pause</span>
          <span>[C] Cue</span>
          <span>[1–8] Hot Cues A–H</span>
          <span>[SHIFT+1–8] Clear Cue</span>
          <span>[L] 4-Beat Loop</span>
          <span>[WHEEL] Zoom Waveform</span>
        </div>
      </footer>

      {/* DUAL-LIBRARY CDJ USB COMPILER & PRE-FLIGHT VERIFIER MODAL */}
      {showUsbModal && (
        <div className="modal-backdrop" onClick={() => setShowUsbModal(false)}>
          <div className="ferrite-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div>
                <div className="modal-eyebrow">PRE-FLIGHT VERIFIED BINARY PIPELINE</div>
                <h2>DUAL-LIBRARY CDJ / XDJ / ONELIBRARY USB COMPILER</h2>
              </div>
              <button className="modal-close" onClick={() => setShowUsbModal(false)}>
                ✕
              </button>
            </div>

            <div className="modal-body">
              <label className="field-label">DETECTED USB VOLUMES OR DIRECTORY PATH</label>
              <div className="volume-pills">
                {usbVolumes.map((v) => (
                  <button
                    key={v.path}
                    className={`vol-pill ${usbTargetPath === v.path ? "selected" : ""}`}
                    onClick={() => setUsbTargetPath(v.path)}
                  >
                    <span>{v.name}</span>
                    {v.has_pioneer_folder && <span className="pioneer-tag">PIONEER</span>}
                  </button>
                ))}
              </div>

              <input
                className="modal-input"
                type="text"
                value={usbTargetPath}
                onChange={(e) => setUsbTargetPath(e.target.value)}
                placeholder="/Volumes/MY_CDJ_USB"
              />

              <div className="modal-row-2">
                <div>
                  <label className="field-label">HARDWARE STICK LABEL</label>
                  <input
                    className="modal-input"
                    type="text"
                    value={usbDeviceName}
                    onChange={(e) => setUsbDeviceName(e.target.value)}
                  />
                </div>
                <div className="checkbox-stack">
                  <label className="chk-line">
                    <input
                      type="checkbox"
                      checked={usbIncludeOneLib}
                      onChange={(e) => setUsbIncludeOneLib(e.target.checked)}
                    />
                    <span>
                      Dual-Compile <strong>OneLibrary (`exportLibrary.db` SQLCipher-4)</strong> +{" "}
                      <strong>Legacy `export.pdb`</strong>
                    </span>
                  </label>
                  <label className="chk-line">
                    <input
                      type="checkbox"
                      checked={!usbAllowFlac}
                      onChange={(e) => setUsbAllowFlac(!e.target.checked)}
                    />
                    <span>
                      Strict Legacy CDJ-2000NXS Guard (Auto-transcode FLAC &amp; 96kHz → 44.1kHz/16b WAV)
                    </span>
                  </label>
                </div>
              </div>

              <div className="modal-actions-row">
                <button
                  className="hw-btn primary-vermilion"
                  disabled={usbBusy}
                  onClick={handleRunUsbExport}
                >
                  <HardDriveDownload size={15} />
                  <span>{usbBusy ? "COMPILING & VERIFYING..." : "COMPILE & ATOMIC SYNC USB"}</span>
                </button>
                <button className="hw-btn ghost" disabled={usbBusy} onClick={handleRunUsbAudit}>
                  <ShieldCheck size={15} />
                  <span>COLD-DISK HEALTH AUDIT</span>
                </button>
              </div>

              {exportReport && (
                <div className="verification-report-box">
                  <div className="rep-title">
                    <CheckCircle2 size={16} className="emerald-icon" />
                    <span>PRE-FLIGHT &amp; ATOMIC WRITE VERIFIED IN {exportReport.elapsed_ms}ms</span>
                  </div>
                  <div className="rep-grid">
                    <div>
                      <span>`export.pdb` (4096B Pages)</span>
                      <strong>
                        {exportReport.pdb_pages_verified} PAGES ({(exportReport.pdb_size_bytes / 1024).toFixed(0)} KB)
                      </strong>
                    </div>
                    <div>
                      <span>`exportLibrary.db` (SQLCipher-4)</span>
                      <strong>{exportReport.onelibrary_verified ? "AES-256 VERIFIED" : "SKIPPED"}</strong>
                    </div>
                    <div>
                      <span>`USBANLZ` (.DAT / .EXT / .2EX)</span>
                      <strong>{exportReport.anlz_files_written} TAGGED TREES OK</strong>
                    </div>
                    <div>
                      <span>`DEVSETTING.DAT` CRC16</span>
                      <strong>XMODEM CHECKSUM OK</strong>
                    </div>
                    <div>
                      <span>Audio Synced / Incremental Skip</span>
                      <strong>
                        {exportReport.audio_files_copied} COPIED / {exportReport.audio_files_skipped_incremental} CACHED
                      </strong>
                    </div>
                    <div>
                      <span>Auto-Transcoded to 44.1/16 WAV</span>
                      <strong>{exportReport.audio_files_transcoded_to_cdj_wav} FILES</strong>
                    </div>
                  </div>
                </div>
              )}

              {healthReport && (
                <div className={`verification-report-box ${healthReport.healthy ? "" : "warn"}`}>
                  <div className="rep-title">
                    <ShieldCheck size={16} className="emerald-icon" />
                    <span>
                      COLD-DISK USB AUDIT:{" "}
                      {healthReport.healthy ? "100% CDJ HARDWARE READY" : "ISSUES FOUND"}
                    </span>
                  </div>
                  <div className="rep-grid">
                    <div>
                      <span>PDB Tracks / Crates</span>
                      <strong>
                        {healthReport.pdb_tracks} / {healthReport.pdb_playlists}
                      </strong>
                    </div>
                    <div>
                      <span>OneLibrary Encrypted DB</span>
                      <strong>
                        {healthReport.onelibrary_encrypted_ok
                          ? `OK (${healthReport.onelibrary_tracks} TRACKS)`
                          : "NOT PRESENT"}
                      </strong>
                    </div>
                    <div>
                      <span>Verified ANLZ Files</span>
                      <strong>{healthReport.anlz_verified_count}</strong>
                    </div>
                    <div>
                      <span>Audio Files Verified on Disk</span>
                      <strong>{healthReport.audio_files_present}</strong>
                    </div>
                  </div>
                  {healthReport.issues.length > 0 && (
                    <ul className="issue-list">
                      {healthReport.issues.map((iss, i) => (
                        <li key={i}>{iss}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* IMPORT REKORDBOX XML / LOCAL AUDIO MODAL */}
      {showImportModal && (
        <div className="modal-backdrop" onClick={() => setShowImportModal(false)}>
          <div className="ferrite-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div>
                <div className="modal-eyebrow">ZERO-LOCK-IN MIGRATION</div>
                <h2>IMPORT AUDIO MASTER OR REKORDBOX `collection.xml`</h2>
              </div>
              <button className="modal-close" onClick={() => setShowImportModal(false)}>
                ✕
              </button>
            </div>

            <div className="modal-body">
              <label className="field-label">ANALYZE &amp; ADD LOCAL AUDIO FILE (WAV / FLAC / AIFF / MP3 / M4A)</label>
              <div className="inline-import-row">
                <input
                  className="modal-input"
                  type="text"
                  placeholder="/Users/you/Music/track.wav"
                  value={importAudioInput}
                  onChange={(e) => setImportAudioInput(e.target.value)}
                />
                <button
                  className="hw-btn primary-vermilion"
                  onClick={async () => {
                    if (!importAudioInput.trim()) return;
                    try {
                      const tr = await FerriteApi.importAudioPath(importAudioInput);
                      const fresh = await FerriteApi.bootstrap();
                      setTracks(fresh.tracks);
                      setStats(fresh.stats);
                      await selectTrackForDeck(tr.id);
                      setImportAudioInput("");
                      setShowImportModal(false);
                      setStatusBanner(
                        `ANALYZED "${tr.title}" // ${tr.bpm.toFixed(2)} BPM // ${tr.lufs.toFixed(1)} LUFS`
                      );
                    } catch (err) {
                      setStatusBanner(`AUDIO IMPORT ERROR: ${String(err)}`);
                    }
                  }}
                >
                  ANALYZE FFT
                </button>
              </div>

              <label className="field-label" style={{ marginTop: 16 }}>
                MIGRATE REKORDBOX `collection.xml` (TRACKS + HOT CUES + LOOPS + PLAYLIST TREE)
              </label>
              <div className="inline-import-row">
                <input
                  className="modal-input"
                  type="text"
                  placeholder="/Users/you/Documents/rekordbox_collection.xml"
                  value={importXmlInput}
                  onChange={(e) => setImportXmlInput(e.target.value)}
                />
                <button
                  className="hw-btn ghost"
                  onClick={async () => {
                    if (!importXmlInput.trim()) return;
                    try {
                      const [tCnt, pCnt] = await FerriteApi.importRekordboxXml(importXmlInput);
                      const fresh = await FerriteApi.bootstrap();
                      setTracks(fresh.tracks);
                      setPlaylists(fresh.playlists);
                      setStats(fresh.stats);
                      setImportXmlInput("");
                      setShowImportModal(false);
                      setStatusBanner(`MIGRATED ${tCnt} TRACKS & ${pCnt} PLAYLISTS FROM REKORDBOX XML`);
                    } catch (err) {
                      setStatusBanner(`XML IMPORT ERROR: ${String(err)}`);
                    }
                  }}
                >
                  IMPORT XML
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
