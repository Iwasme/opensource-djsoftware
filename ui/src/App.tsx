import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { toast } from "sonner";
import {
  Check,
  Disc3,
  Folder,
  HardDrive,
  ListMusic,
  Moon,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  Repeat,
  Search,
  SlidersHorizontal,
  Star,
  Sun,
  Upload,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

import { FerriteApi } from "./api";
import {
  CAMELOT_MAP,
  COLOR_HEX,
  COLOR_ID_MAP,
  isHarmonicCamelotMatch,
  type CuePoint,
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
  const centis = Math.floor((clamped % 1000) / 10);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(
    centis
  ).padStart(2, "0")}`;
}

function formatDurationShort(secs: number): string {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function SleeveArtwork({ track, size = 44 }: { track: Track | null; size?: number }) {
  const accent = track ? COLOR_HEX[track.color] : "#71717a";
  const hueShift = ((track?.id ?? 1) * 47) % 360;
  return (
    <div
      className="relative shrink-0 overflow-hidden rounded-xl outline -outline-offset-1 outline-black/10 dark:outline-white/10"
      style={{
        width: size,
        height: size,
        background: `radial-gradient(circle at 28% 24%, ${accent}44, transparent 62%), radial-gradient(circle at 78% 82%, hsl(${hueShift} 65% 48% / 0.28), transparent 58%), #121317`,
      }}
    >
      <div className="absolute inset-[18%] rounded-full border border-white/12" />
      <div className="absolute inset-[34%] rounded-full border border-white/18 bg-black/35" />
      <div
        className="absolute top-1/2 left-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full"
        style={{ backgroundColor: accent }}
      />
    </div>
  );
}

function IconSwap({
  stateKey,
  children,
}: {
  stateKey: string;
  children: React.ReactNode;
}) {
  const reduceMotion = useReducedMotion();
  return (
    <span className="relative inline-grid place-items-center">
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={stateKey}
          initial={
            reduceMotion
              ? { opacity: 0 }
              : { opacity: 0, scale: 0.5, filter: "blur(4px)" }
          }
          animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
          exit={
            reduceMotion
              ? { opacity: 0 }
              : { opacity: 0, scale: 0.5, filter: "blur(4px)" }
          }
          transition={{ type: "spring", duration: 0.26, bounce: 0 }}
          className="inline-flex items-center justify-center"
        >
          {children}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

export const App: React.FC = () => {
  const reduceMotion = useReducedMotion();

  const [isDark, setIsDark] = useState(true);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [playlists, setPlaylists] = useState<PlaylistNode[]>([]);
  const [usbVolumes, setUsbVolumes] = useState<UsbVolumeCandidate[]>([]);
  const [activeTrack, setActiveTrack] = useState<Track | null>(null);

  const [selectedPlaylistId, setSelectedPlaylistId] = useState<number | null>(null);
  const [harmonicOnly, setHarmonicOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  const [isPlaying, setIsPlaying] = useState(false);
  const [playheadMs, setPlayheadMs] = useState(0);
  const [pitchPct, setPitchPct] = useState(0);
  const [zoom, setZoom] = useState(2.2);
  const [quantizeSnap, setQuantizeSnap] = useState(true);
  const [activeLoop, setActiveLoop] = useState<{ startMs: number; endMs: number } | null>(null);

  const [showUsbDialog, setShowUsbDialog] = useState(false);
  const [showImportDialog, setShowImportDialog] = useState(false);
  const [cratePopoverOpen, setCratePopoverOpen] = useState(false);
  const [newCrateName, setNewCrateName] = useState("");

  const [usbTargetPath, setUsbTargetPath] = useState("");
  const [usbDeviceName, setUsbDeviceName] = useState("CLUB_MAIN_A");
  const [usbAllowFlac, setUsbAllowFlac] = useState(true);
  const [usbIncludeOneLib, setUsbIncludeOneLib] = useState(true);
  const [usbBusy, setUsbBusy] = useState(false);
  const [auditBusy, setAuditBusy] = useState(false);
  const [exportReport, setExportReport] = useState<UsbExportReport | null>(null);
  const [healthReport, setHealthReport] = useState<UsbHealthReport | null>(null);

  const [importAudioInput, setImportAudioInput] = useState("");
  const [importXmlInput, setImportXmlInput] = useState("");

  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number>(performance.now());
  const playheadMsRef = useRef(0);
  const synthCtxRef = useRef<AudioContext | null>(null);
  const nextSynthBeatRef = useRef<number>(-1);

  const toggleTheme = () => {
    const root = document.documentElement;
    root.classList.add("theme-switching");
    const nextDark = !isDark;
    root.classList.toggle("dark", nextDark);
    setIsDark(nextDark);
    void root.offsetHeight;
    requestAnimationFrame(() => {
      root.classList.remove("theme-switching");
    });
  };

  useEffect(() => {
    FerriteApi.bootstrap()
      .then((payload) => {
        setTracks(payload.tracks);
        setPlaylists(payload.playlists);
        setUsbVolumes(payload.usb_volumes);
        if (payload.usb_volumes[0]) {
          setUsbTargetPath(payload.usb_volumes[0].path);
          setUsbDeviceName(payload.usb_volumes[0].name);
        }
        if (payload.active_track) {
          setActiveTrack(payload.active_track);
        }
      })
      .catch((err) => toast.error(`Unable to open library: ${String(err)}`));
  }, []);

  useEffect(() => {
    if (!activeTrack) return;
    let cancelled = false;
    FerriteApi.loadTrackAudioDataUrl(activeTrack.id)
      .then((dataUrl) => {
        if (cancelled || !dataUrl) return;
        if (!audioElRef.current) {
          audioElRef.current = new Audio();
        }
        audioElRef.current.src = dataUrl;
        audioElRef.current.playbackRate = 1 + pitchPct / 100;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeTrack?.id]);

  useEffect(() => {
    if (audioElRef.current) {
      audioElRef.current.playbackRate = 1 + pitchPct / 100;
    }
  }, [pitchPct]);

  useEffect(() => {
    playheadMsRef.current = playheadMs;
  }, [playheadMs]);

  function triggerAnalogPulse(isDownbeat: boolean) {
    try {
      if (!synthCtxRef.current) {
        synthCtxRef.current = new AudioContext();
      }
      const ctx = synthCtxRef.current;
      if (ctx.state === "suspended") void ctx.resume();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      const t0 = ctx.currentTime;
      osc.frequency.setValueAtTime(isDownbeat ? 132 : 104, t0);
      osc.frequency.exponentialRampToValueAtTime(45, t0 + 0.11);
      gain.gain.setValueAtTime(isDownbeat ? 0.22 : 0.14, t0);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.15);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.16);
    } catch {
      // Ignore autoplay guard
    }
  }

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
        nextMs = playheadMsRef.current + dt * rate;
        const beatMs = 60000 / Math.max(60, activeTrack.bpm);
        const curBeat = Math.floor((nextMs - activeTrack.first_beat_ms) / beatMs);
        if (curBeat !== nextSynthBeatRef.current && curBeat >= 0) {
          nextSynthBeatRef.current = curBeat;
          triggerAnalogPulse(curBeat % 4 === 0);
        }
      }

      if (activeLoop && nextMs >= activeLoop.endMs) {
        nextMs = activeLoop.startMs;
        if (audio && audio.src) audio.currentTime = activeLoop.startMs / 1000;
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
    if (activeTrack?.id === trackId) return;
    const wasPlaying = isPlaying;
    audioElRef.current?.pause();
    setIsPlaying(false);
    setActiveLoop(null);
    const full = await FerriteApi.loadDeckTrack(trackId);
    setActiveTrack(full);
    setPlayheadMs(full.first_beat_ms || 0);
    playheadMsRef.current = full.first_beat_ms || 0;
    if (wasPlaying) {
      setTimeout(() => togglePlay(), 50);
    }
  };

  const syncUpdatedTrack = (updated: Track) => {
    setActiveTrack(updated);
    setTracks((prev) =>
      prev.map((t) => (t.id === updated.id ? { ...updated, waveform: t.waveform } : t))
    );
  };

  const handleHotCuePad = async (padNum: number, shiftDelete: boolean) => {
    if (!activeTrack) return;
    const letter = String.fromCharCode(64 + padNum);
    const existing = activeTrack.cues.find((c) => c.hot_cue === padNum);

    if (shiftDelete && existing) {
      const updated = await FerriteApi.deleteCuePoint(activeTrack.id, existing.id);
      syncUpdatedTrack(updated);
      toast(`Cleared cue ${letter}`);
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
      comment: "",
      color_id: COLOR_ID_MAP[colorName],
      loop_beats: 0,
    });
    syncUpdatedTrack(updated);
    toast(`Cue ${letter} set at ${formatTimecode(snapped)}`);
  };

  const handleSetMemoryOrLoop = async (asFourBeatLoop: boolean) => {
    if (!activeTrack) return;
    if (asFourBeatLoop && activeLoop) {
      setActiveLoop(null);
      return;
    }
    const startMs = snapToBeatGrid(playheadMsRef.current);
    const beatMs = 60000 / Math.max(60, activeTrack.bpm);
    const endMs = asFourBeatLoop ? Math.round(startMs + beatMs * 4) : null;
    if (asFourBeatLoop && endMs) {
      setActiveLoop({ startMs, endMs });
    }
    const updated = await FerriteApi.setCuePoint({
      track_id: activeTrack.id,
      hot_cue: 0,
      time_ms: startMs,
      loop_end_ms: endMs,
      comment: asFourBeatLoop ? "4B" : "",
      color_id: asFourBeatLoop ? COLOR_ID_MAP.Orange : COLOR_ID_MAP.Aqua,
      loop_beats: asFourBeatLoop ? 4 : 0,
    });
    syncUpdatedTrack(updated);
    toast(
      asFourBeatLoop
        ? `4-beat loop set at ${formatTimecode(startMs)}`
        : `Memory cue saved at ${formatTimecode(startMs)}`
    );
  };

  const handleBeatGridAdjust = async (
    action: "slip-left" | "slip-right" | "set-here" | "half" | "double"
  ) => {
    if (!activeTrack) return;
    let nextBpm = activeTrack.bpm;
    let nextFirst = activeTrack.first_beat_ms;

    if (action === "slip-left") nextFirst = Math.max(0, nextFirst - 5);
    if (action === "slip-right") nextFirst += 5;
    if (action === "set-here") nextFirst = Math.round(playheadMsRef.current);
    if (action === "half") nextBpm = Number((nextBpm / 2).toFixed(2));
    if (action === "double") nextBpm = Number((nextBpm * 2).toFixed(2));

    const updated = await FerriteApi.updateTrackPrep({
      track_id: activeTrack.id,
      bpm: nextBpm,
      first_beat_ms: nextFirst,
    });
    syncUpdatedTrack(updated);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") {
        if (e.key === "Escape") (e.target as HTMLElement).blur();
        return;
      }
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
        void handleSetMemoryOrLoop(true);
      } else if (e.key >= "1" && e.key <= "8") {
        void handleHotCuePad(Number(e.key), e.shiftKey);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [togglePlay, seekToMs, activeTrack]);

  const visibleTracks = useMemo(() => {
    let list = tracks;
    if (selectedPlaylistId !== null) {
      const pl = playlists.find((p) => p.id === selectedPlaylistId);
      if (pl && !pl.is_folder) {
        const order = new Map(pl.track_ids.map((id, idx) => [id, idx]));
        list = list
          .filter((t) => order.has(t.id))
          .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
      }
    }

    if (harmonicOnly && activeTrack?.key) {
      list = list.filter((t) => isHarmonicCamelotMatch(t.key?.id, activeTrack.key?.id));
    }

    const q = searchQuery.trim().toLowerCase();
    if (q) {
      const tokens = q.split(/\s+/);
      list = list.filter((t) => {
        const keyTxt = t.key ? CAMELOT_MAP[t.key.id]?.camelot ?? "" : "";
        const hay =
          `${t.title} ${t.artist} ${t.album} ${t.label} ${t.genre} ${keyTxt}`.toLowerCase();
        return tokens.every((tok) => hay.includes(tok));
      });
    }
    return list;
  }, [tracks, playlists, selectedPlaylistId, harmonicOnly, activeTrack?.key, searchQuery]);

  const openUsbSyncForVolume = async (vol?: UsbVolumeCandidate) => {
    const targets = await FerriteApi.listUsbTargets();
    setUsbVolumes(targets);
    const chosen = vol ?? targets[0];
    if (chosen) {
      setUsbTargetPath(chosen.path);
      setUsbDeviceName(chosen.name);
    }
    setShowUsbDialog(true);
  };

  const handleRunUsbExport = async () => {
    if (!usbTargetPath.trim() || usbBusy) return;
    setUsbBusy(true);
    setHealthReport(null);
    try {
      const rep = await FerriteApi.exportCdjUsb(usbTargetPath, {
        device_name: usbDeviceName || "CLUB_USB",
        allow_flac: usbAllowFlac,
        include_onelibrary: usbIncludeOneLib,
        selected_playlist_ids: null,
      });
      setExportReport(rep);
      toast.success(`Synced ${rep.tracks_exported} tracks to ${usbDeviceName}`);
    } catch (err) {
      toast.error(`Sync failed: ${String(err)}`);
    } finally {
      setUsbBusy(false);
    }
  };

  const handleRunUsbAudit = async () => {
    if (!usbTargetPath.trim() || auditBusy) return;
    setAuditBusy(true);
    try {
      const rep = await FerriteApi.auditCdjUsb(usbTargetPath);
      setHealthReport(rep);
      if (rep.healthy) {
        toast.success(`${usbDeviceName} passed integrity check`);
      } else {
        toast.warning(`${rep.issues.length} issue(s) found on drive`);
      }
    } catch (err) {
      toast.error(`Check failed: ${String(err)}`);
    } finally {
      setAuditBusy(false);
    }
  };

  const handleCreateCrate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCrateName.trim()) return;
    const name = newCrateName.trim();
    const next = await FerriteApi.createCrate(name, 0, false);
    setPlaylists(next);
    setNewCrateName("");
    setCratePopoverOpen(false);
    toast(`Created "${name}"`);
  };

  const effectiveBpm = activeTrack ? activeTrack.bpm * (1 + pitchPct / 100) : 128;
  const activeKeyInfo = activeTrack?.key ? CAMELOT_MAP[activeTrack.key.id] : null;
  const selectedCrate = playlists.find((p) => p.id === selectedPlaylistId);

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-background text-foreground">
      {/* LEFT SIDEBAR: COLLECTION, CRATES, AND PLUGGED-IN DRIVES */}
      <aside className="flex w-[224px] shrink-0 flex-col justify-between border-r border-sidebar-border bg-sidebar px-2.5 py-3 select-none">
        <div className="flex flex-col gap-5">
          {/* App Title & Theme Switch */}
          <div className="flex items-center justify-between px-2">
            <div className="flex items-center gap-2">
              <div className="grid size-6 place-items-center rounded-md bg-foreground text-[11px] font-bold tracking-tight text-background">
                Fe
              </div>
              <span className="text-sm font-semibold tracking-tight text-foreground">Ferrite</span>
            </div>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  onClick={toggleTheme}
                  aria-label="Switch theme"
                >
                  <IconSwap stateKey={isDark ? "dark" : "light"}>
                    {isDark ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
                  </IconSwap>
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">Switch theme</TooltipContent>
            </Tooltip>
          </div>

          {/* Collection */}
          <div className="flex flex-col gap-0.5">
            <button
              type="button"
              onClick={() => setSelectedPlaylistId(null)}
              className={cn(
                "relative flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium transition-colors duration-150",
                selectedPlaylistId === null
                  ? "text-foreground"
                  : "text-sidebar-foreground hover:bg-sidebar-accent/60 hover:text-foreground"
              )}
            >
              {selectedPlaylistId === null && (
                <motion.span
                  layoutId="sidebar-pill"
                  transition={{ type: "spring", duration: 0.25, bounce: 0 }}
                  className="absolute inset-0 -z-0 rounded-lg bg-sidebar-accent"
                />
              )}
              <Disc3 className="relative z-10 size-3.5 shrink-0" />
              <span className="relative z-10 flex-1 truncate text-start">Collection</span>
              <span className="relative z-10 text-xs text-muted-foreground tabular-nums">
                {tracks.length}
              </span>
            </button>
          </div>

          {/* Crates */}
          <div className="flex flex-col gap-0.5">
            <div className="flex items-center justify-between px-2.5 pb-1">
              <span className="text-xs font-medium text-muted-foreground">Crates</span>
              <Popover open={cratePopoverOpen} onOpenChange={setCratePopoverOpen}>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className="inline-flex size-5 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
                    aria-label="Create crate"
                  >
                    <Plus className="size-3.5" />
                  </button>
                </PopoverTrigger>
                <PopoverContent side="right" align="start" className="w-56 p-3">
                  <form onSubmit={handleCreateCrate} className="flex flex-col gap-2.5">
                    <div className="text-xs font-medium text-foreground">New crate</div>
                    <Input
                      autoFocus
                      placeholder="Closing set"
                      value={newCrateName}
                      onChange={(e) => setNewCrateName(e.target.value)}
                    />
                    <div className="flex justify-end gap-1.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => setCratePopoverOpen(false)}
                      >
                        Cancel
                      </Button>
                      <Button type="submit" size="xs">
                        Create
                      </Button>
                    </div>
                  </form>
                </PopoverContent>
              </Popover>
            </div>

            {playlists.map((pl) =>
              pl.is_folder ? (
                <div
                  key={pl.id}
                  className="mt-1 flex items-center gap-2 px-2.5 py-1 text-xs font-medium text-muted-foreground"
                >
                  <Folder className="size-3.5 shrink-0" />
                  <span className="truncate">{pl.name}</span>
                </div>
              ) : (
                <button
                  key={pl.id}
                  type="button"
                  onClick={() => setSelectedPlaylistId(pl.id)}
                  className={cn(
                    "relative flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-[13px] font-medium transition-colors duration-150",
                    pl.parent_id !== 0 && "ps-5",
                    selectedPlaylistId === pl.id
                      ? "text-foreground"
                      : "text-sidebar-foreground hover:bg-sidebar-accent/60 hover:text-foreground"
                  )}
                >
                  {selectedPlaylistId === pl.id && (
                    <motion.span
                      layoutId="sidebar-pill"
                      transition={{ type: "spring", duration: 0.25, bounce: 0 }}
                      className="absolute inset-0 -z-0 rounded-lg bg-sidebar-accent"
                    />
                  )}
                  <ListMusic className="relative z-10 size-3.5 shrink-0" />
                  <span className="relative z-10 flex-1 truncate text-start">{pl.name}</span>
                  <span className="relative z-10 text-xs text-muted-foreground tabular-nums">
                    {pl.track_ids.length}
                  </span>
                </button>
              )
            )}
          </div>
        </div>

        {/* Mounted USB Drives */}
        <div className="flex flex-col gap-1 border-t border-sidebar-border pt-3">
          <div className="px-2.5 pb-0.5 text-xs font-medium text-muted-foreground">Devices</div>
          {usbVolumes.map((vol) => (
            <button
              key={vol.path}
              type="button"
              onClick={() => void openUsbSyncForVolume(vol)}
              className="group flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium text-sidebar-foreground transition-colors hover:bg-sidebar-accent/70 hover:text-foreground"
            >
              <HardDrive className="size-3.5 shrink-0 text-muted-foreground group-hover:text-foreground" />
              <span className="flex-1 truncate text-start">{vol.name}</span>
              <span className="text-[11px] text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100">
                Sync
              </span>
            </button>
          ))}
        </div>
      </aside>

      {/* MAIN COLUMN */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* PREP DECK */}
        <section className="flex flex-col gap-3 border-b border-border bg-card/40 px-6 pt-4 pb-3.5">
          {/* Track Identity & Self-Evident Readouts */}
          <div className="flex items-center justify-between gap-6">
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.div
                key={activeTrack?.id ?? "empty"}
                initial={
                  reduceMotion
                    ? { opacity: 0 }
                    : { opacity: 0, y: 3, filter: "blur(3px)" }
                }
                animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                exit={reduceMotion ? { opacity: 0 } : { opacity: 0, filter: "blur(2px)" }}
                transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
                className="flex min-w-0 items-center gap-3"
              >
                <SleeveArtwork track={activeTrack} size={42} />
                <div className="flex min-w-0 flex-col">
                  <h1 className="truncate text-[15px] font-semibold tracking-tight text-foreground">
                    {activeTrack?.title ?? "Select a track"}
                  </h1>
                  <span className="truncate text-[13px] text-muted-foreground">
                    {activeTrack
                      ? [activeTrack.artist, activeTrack.label].filter(Boolean).join(" · ")
                      : "—"}
                  </span>
                </div>
              </motion.div>
            </AnimatePresence>

            {/* Clean Numeric Readouts: Timecode · BPM · Key */}
            <div className="flex shrink-0 items-center gap-4 tabular-nums">
              <div className="flex items-baseline gap-1.5">
                <span className="text-lg font-semibold tracking-tight text-foreground">
                  {formatTimecode(playheadMs)}
                </span>
                <span className="text-xs text-muted-foreground">
                  −{formatDurationShort(
                    Math.max(0, Math.round((activeTrack?.duration_secs ?? 0) - playheadMs / 1000))
                  )}
                </span>
              </div>

              <div className="h-4 w-px bg-border" />

              <div className="flex items-baseline gap-1">
                <span className="text-lg font-semibold tracking-tight text-foreground">
                  {effectiveBpm.toFixed(2)}
                </span>
                <span className="text-xs text-muted-foreground">BPM</span>
              </div>

              {activeKeyInfo && (
                <>
                  <div className="h-4 w-px bg-border" />
                  <Badge variant="secondary" className="h-6 px-2 text-xs font-semibold">
                    {activeKeyInfo.camelot}
                  </Badge>
                </>
              )}
            </div>
          </div>

          {/* Concentric Waveform Frame */}
          <div className="rounded-2xl border border-border bg-card p-2 card-ring">
            <WebGpuWaveform
              track={activeTrack}
              playheadMs={playheadMs}
              zoom={zoom}
              isDark={isDark}
              onSeekMs={seekToMs}
              onZoomChange={setZoom}
            />
          </div>

          {/* Transport, Tactile Hot Cue Pads A–H, Loop & Beatgrid */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 pt-0.5">
            <div className="flex items-center gap-1.5">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="default" className="w-[80px]" onClick={togglePlay}>
                    <IconSwap stateKey={isPlaying ? "pause" : "play"}>
                      {isPlaying ? (
                        <Pause className="size-3.5 fill-current" />
                      ) : (
                        <Play className="ml-px size-3.5 fill-current" />
                      )}
                    </IconSwap>
                    <span>{isPlaying ? "Pause" : "Play"}</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  Play or pause <Kbd size="sm">Space</Kbd>
                </TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="outline"
                    onClick={() => {
                      seekToMs(activeTrack?.first_beat_ms ?? 0);
                      setIsPlaying(false);
                      audioElRef.current?.pause();
                    }}
                  >
                    Cue
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  Return to cue <Kbd size="sm">C</Kbd>
                </TooltipContent>
              </Tooltip>

              <div className="flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-2">
                <input
                  type="range"
                  aria-label="Pitch bend"
                  min={-8}
                  max={8}
                  step={0.1}
                  value={pitchPct}
                  onChange={(e) => setPitchPct(Number(e.target.value))}
                  onDoubleClick={() => setPitchPct(0)}
                  className="h-1 w-16 cursor-pointer appearance-none rounded-full bg-muted accent-foreground"
                />
                <button
                  type="button"
                  onClick={() => setPitchPct(0)}
                  className="w-10 text-end text-xs font-medium text-muted-foreground tabular-nums transition-colors hover:text-foreground"
                >
                  {pitchPct > 0 ? `+${pitchPct.toFixed(1)}%` : `${pitchPct.toFixed(1)}%`}
                </button>
              </div>
            </div>

            {/* 8 Tactile Kobra `.t-push` Hot Cue Pads */}
            <div className="flex items-center gap-1">
              {[1, 2, 3, 4, 5, 6, 7, 8].map((pad) => {
                const letter = String.fromCharCode(64 + pad);
                const cue: CuePoint | undefined = activeTrack?.cues.find((c) => c.hot_cue === pad);
                const dotColor = cue ? COLOR_HEX[cue.color] : undefined;

                return (
                  <Tooltip key={pad}>
                    <TooltipTrigger asChild>
                      <Button
                        variant="push"
                        size="sm"
                        onClick={(e) => void handleHotCuePad(pad, e.shiftKey)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          void handleHotCuePad(pad, true);
                        }}
                        className={cn(
                          "h-7 min-w-[40px] gap-1.5 px-1.5 text-xs tabular-nums",
                          !cue && "text-muted-foreground"
                        )}
                      >
                        <span
                          className="size-1.5 shrink-0 rounded-full"
                          style={{
                            backgroundColor: dotColor ?? "hsl(var(--border-strong))",
                          }}
                        />
                        <span className="font-semibold text-foreground">{letter}</span>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>
                      {cue
                        ? `Cue ${letter} (${formatTimecode(cue.time_ms)}) · Shift+click to clear`
                        : `Set cue ${letter}`}{" "}
                      <Kbd size="sm">{pad}</Kbd>
                    </TooltipContent>
                  </Tooltip>
                );
              })}
            </div>

            <div className="flex items-center gap-1.5">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant={activeLoop ? "default" : "outline"}
                    size="sm"
                    onClick={() => void handleSetMemoryOrLoop(true)}
                  >
                    <Repeat data-icon="inline-start" />
                    {activeLoop ? "Exit loop" : "4-beat"}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  4-beat loop <Kbd size="sm">L</Kbd>
                </TooltipContent>
              </Tooltip>

              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleSetMemoryOrLoop(false)}
              >
                Memory
              </Button>

              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm">
                    <SlidersHorizontal data-icon="inline-start" />
                    Grid
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-60 p-3">
                  <div className="flex flex-col gap-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-foreground">Quantize snap</span>
                      <Switch checked={quantizeSnap} onCheckedChange={setQuantizeSnap} />
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={() => void handleBeatGridAdjust("slip-left")}
                      >
                        −5 ms
                      </Button>
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={() => void handleBeatGridAdjust("set-here")}
                      >
                        Set 1.1
                      </Button>
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={() => void handleBeatGridAdjust("slip-right")}
                      >
                        +5 ms
                      </Button>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => void handleBeatGridAdjust("half")}
                      >
                        ÷2 BPM
                      </Button>
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => void handleBeatGridAdjust("double")}
                      >
                        ×2 BPM
                      </Button>
                    </div>
                  </div>
                </PopoverContent>
              </Popover>
            </div>
          </div>
        </section>

        {/* TRACK COLLECTION TABLE */}
        <main className="flex min-h-0 flex-1 flex-col bg-background">
          {/* Clean Browser Toolbar */}
          <div className="flex items-center justify-between gap-3 border-b border-border px-6 py-2.5">
            <div className="flex flex-1 items-center gap-2.5">
              <div className="relative w-full max-w-xs">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  ref={searchInputRef}
                  type="search"
                  placeholder={selectedCrate ? `Search ${selectedCrate.name}` : "Search tracks"}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="ps-8 pe-8"
                />
                {!searchQuery && (
                  <Kbd
                    size="sm"
                    className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground"
                  >
                    /
                  </Kbd>
                )}
              </div>

              {activeKeyInfo && (
                <Button
                  variant={harmonicOnly ? "default" : "outline"}
                  size="sm"
                  flat
                  onClick={() => setHarmonicOnly((v) => !v)}
                >
                  Compatible keys ({activeKeyInfo.camelot})
                </Button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => setShowImportDialog(true)}>
                <Upload data-icon="inline-start" />
                Add tracks
              </Button>
              <Button size="sm" onClick={() => void openUsbSyncForVolume()}>
                <HardDrive data-icon="inline-start" />
                Sync USB
              </Button>
            </div>
          </div>

          {/* High-Clarity Track Table (Zero badge spam) */}
          <div className="flex-1 overflow-y-auto overscroll-contain">
            {visibleTracks.length === 0 ? (
              <div className="flex h-48 flex-col items-center justify-center gap-2 text-center">
                <p className="text-sm font-medium text-foreground">
                  No tracks match “{searchQuery || "current filter"}”
                </p>
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => {
                    setSearchQuery("");
                    setHarmonicOnly(false);
                  }}
                >
                  Clear filters
                </Button>
              </div>
            ) : (
              <table className="w-full border-collapse text-start text-[13px]">
                <thead className="sticky top-0 z-10 border-b border-border bg-background/95 backdrop-blur-xs">
                  <tr className="h-9 text-xs font-medium text-muted-foreground">
                    <th className="w-11 ps-6 pe-2 text-start font-medium">#</th>
                    <th className="px-2.5 text-start font-medium">Title</th>
                    <th className="w-[24%] px-2.5 text-start font-medium">Artist</th>
                    <th className="w-20 px-2.5 text-end font-medium">BPM</th>
                    <th className="w-16 px-2.5 text-start font-medium">Key</th>
                    <th className="w-24 px-2.5 text-start font-medium">Cues</th>
                    <th className="w-16 px-2.5 text-end font-medium">Time</th>
                    <th className="w-24 px-2.5 text-start font-medium">Rating</th>
                    <th className="w-10 ps-1 pe-5 text-end font-medium"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {visibleTracks.map((tr, idx) => {
                    const isLoaded = activeTrack?.id === tr.id;
                    const keyEntry = tr.key ? CAMELOT_MAP[tr.key.id] : null;
                    const isHarmonic =
                      activeTrack?.key &&
                      tr.id !== activeTrack.id &&
                      isHarmonicCamelotMatch(tr.key?.id, activeTrack.key.id);
                    const needsConversion =
                      tr.sample_rate > 48000 || (tr.bit_depth !== 16 && tr.bit_depth !== 24);
                    const hotCues = tr.cues.filter((c) => c.hot_cue >= 1);

                    return (
                      <tr
                        key={tr.id}
                        onClick={() => void selectTrackForDeck(tr.id)}
                        className={cn(
                          "group/row h-10 transition-colors duration-100",
                          isLoaded ? "bg-accent/70 text-foreground" : "hover:bg-muted/45"
                        )}
                      >
                        <td className="ps-6 pe-2 text-xs text-muted-foreground tabular-nums">
                          {isLoaded ? (
                            <span className="inline-flex items-end gap-0.5 text-foreground">
                              <span
                                className={cn(
                                  "inline-block w-0.5 rounded-full bg-current",
                                  isPlaying ? "h-3 animate-pulse" : "h-2"
                                )}
                              />
                              <span
                                className={cn(
                                  "inline-block w-0.5 rounded-full bg-current",
                                  isPlaying ? "h-2 animate-pulse" : "h-3"
                                )}
                              />
                              <span
                                className={cn(
                                  "inline-block w-0.5 rounded-full bg-current",
                                  isPlaying ? "h-3.5 animate-pulse" : "h-1.5"
                                )}
                              />
                            </span>
                          ) : (
                            idx + 1
                          )}
                        </td>

                        <td className="max-w-0 px-2.5">
                          <div className="flex items-center gap-2">
                            <span className="truncate font-medium text-foreground" title={tr.title}>
                              {tr.title}
                            </span>
                            {needsConversion && (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <span>
                                    <Badge variant="amber" className="h-[18px] px-1.5 text-[10px]">
                                      {(tr.sample_rate / 1000).toFixed(1)} kHz
                                    </Badge>
                                  </span>
                                </TooltipTrigger>
                                <TooltipContent>
                                  Converts automatically to 44.1 kHz / 16-bit WAV on USB sync
                                </TooltipContent>
                              </Tooltip>
                            )}
                          </div>
                        </td>

                        <td
                          className="max-w-0 truncate px-2.5 text-muted-foreground"
                          title={tr.artist}
                        >
                          {tr.artist}
                        </td>

                        <td className="px-2.5 text-end font-medium text-foreground tabular-nums">
                          {tr.bpm.toFixed(1)}
                        </td>

                        <td className="px-2.5">
                          {keyEntry ? (
                            isLoaded ? (
                              <Badge variant="secondary" className="tabular-nums">
                                {keyEntry.camelot}
                              </Badge>
                            ) : isHarmonic ? (
                              <Badge variant="green" className="tabular-nums">
                                {keyEntry.camelot}
                              </Badge>
                            ) : (
                              <span className="text-xs font-medium text-muted-foreground tabular-nums">
                                {keyEntry.camelot}
                              </span>
                            )
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>

                        <td className="px-2.5">
                          {hotCues.length > 0 ? (
                            <div className="flex items-center gap-1">
                              {hotCues.slice(0, 6).map((c) => (
                                <span
                                  key={c.id}
                                  className="size-2 rounded-full"
                                  style={{ backgroundColor: COLOR_HEX[c.color] }}
                                  title={`Cue ${String.fromCharCode(64 + c.hot_cue)}`}
                                />
                              ))}
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground/50">—</span>
                          )}
                        </td>

                        <td className="px-2.5 text-end text-xs text-muted-foreground tabular-nums">
                          {formatDurationShort(tr.duration_secs)}
                        </td>

                        <td className="px-2.5" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center gap-0.5">
                            {[1, 2, 3, 4, 5].map((star) => (
                              <button
                                key={star}
                                type="button"
                                aria-label={`Rate ${star} stars`}
                                onClick={async () => {
                                  const nextRating = tr.rating === star ? 0 : star;
                                  const upd = await FerriteApi.updateTrackPrep({
                                    track_id: tr.id,
                                    rating: nextRating,
                                  });
                                  if (activeTrack?.id === tr.id) setActiveTrack(upd);
                                  setTracks((prev) =>
                                    prev.map((x) =>
                                      x.id === tr.id ? { ...x, rating: nextRating } : x
                                    )
                                  );
                                }}
                                className="p-0.5 text-muted-foreground/25 transition-colors hover:text-foreground"
                              >
                                <Star
                                  className={cn(
                                    "size-3",
                                    star <= tr.rating &&
                                      "fill-foreground/80 text-foreground/80"
                                  )}
                                />
                              </button>
                            ))}
                          </div>
                        </td>

                        <td className="ps-1 pe-5 text-end" onClick={(e) => e.stopPropagation()}>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                className="text-muted-foreground/55 transition-colors group-hover/row:text-foreground aria-expanded:text-foreground"
                                aria-label="Track actions"
                              >
                                <MoreHorizontal className="size-3.5" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-48">
                              <DropdownMenuItem onClick={() => void selectTrackForDeck(tr.id)}>
                                Load to deck
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuLabel>Add to crate</DropdownMenuLabel>
                              {playlists
                                .filter((p) => !p.is_folder)
                                .map((p) => {
                                  const alreadyIn = p.track_ids.includes(tr.id);
                                  return (
                                    <DropdownMenuItem
                                      key={p.id}
                                      onClick={async () => {
                                        const nextPl = await FerriteApi.addTrackToCrate(
                                          p.id,
                                          tr.id
                                        );
                                        setPlaylists(nextPl);
                                        toast(`Added to ${p.name}`);
                                      }}
                                    >
                                      <span className="flex-1 truncate">{p.name}</span>
                                      {alreadyIn && (
                                        <Check className="size-3.5 text-muted-foreground" />
                                      )}
                                    </DropdownMenuItem>
                                  );
                                })}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </main>
      </div>

      {/* USB SYNC DIALOG */}
      <Dialog open={showUsbDialog} onOpenChange={setShowUsbDialog}>
        <DialogContent size="md">
          <DialogHeader>
            <DialogTitle>Sync USB drive</DialogTitle>
            <DialogDescription>
              Export crates, cues, and waveforms for CDJ, XDJ, and Opus-Quad players.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-4 py-1">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {usbVolumes.map((v) => {
                const selected = usbTargetPath === v.path;
                return (
                  <button
                    key={v.path}
                    type="button"
                    onClick={() => {
                      setUsbTargetPath(v.path);
                      setUsbDeviceName(v.name);
                    }}
                    className={cn(
                      "flex items-center gap-3 rounded-xl border p-3 text-start transition-colors duration-150",
                      selected
                        ? "border-foreground bg-accent/60"
                        : "border-border bg-card hover:bg-muted/50"
                    )}
                  >
                    <HardDrive className="size-4 shrink-0 text-foreground" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-semibold text-foreground">{v.name}</div>
                      <div className="truncate font-mono text-[11px] text-muted-foreground">
                        {v.path}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-col gap-2.5 rounded-2xl border border-border bg-muted/25 p-3.5">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-foreground">
                  Include OneLibrary (Opus-Quad, XDJ-AZ, CDJ-3000X)
                </span>
                <Switch checked={usbIncludeOneLib} onCheckedChange={setUsbIncludeOneLib} />
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-foreground">
                  Convert FLAC and 96 kHz files to 44.1 kHz WAV for older CDJs
                </span>
                <Switch
                  checked={!usbAllowFlac}
                  onCheckedChange={(checked) => setUsbAllowFlac(!checked)}
                />
              </div>
            </div>

            {exportReport && (
              <motion.div
                initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
                className="flex items-center justify-between rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs card-ring"
              >
                <div className="flex items-center gap-2 font-medium text-foreground">
                  <Check className="size-3.5 text-tone-green-solid" />
                  <span>
                    Synced {exportReport.tracks_exported} tracks and{" "}
                    {exportReport.playlists_exported} crates
                  </span>
                </div>
                <span className="text-muted-foreground tabular-nums">
                  {exportReport.elapsed_ms} ms
                </span>
              </motion.div>
            )}

            {healthReport && (
              <motion.div
                initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
                className="flex items-center justify-between rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs card-ring"
              >
                <span className="font-medium text-foreground">
                  {healthReport.healthy
                    ? "Drive verified — no missing files or corrupt pages"
                    : `${healthReport.issues.length} issue(s) detected`}
                </span>
                <Badge variant={healthReport.healthy ? "green" : "amber"}>
                  {healthReport.pdb_tracks} tracks
                </Badge>
              </motion.div>
            )}
          </div>

          <DialogFooter className="gap-2 sm:justify-between">
            <Button variant="outline" loading={auditBusy} onClick={handleRunUsbAudit}>
              Check drive
            </Button>
            <Button loading={usbBusy} onClick={handleRunUsbExport}>
              Sync USB
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ADD TRACKS / IMPORT XML DIALOG */}
      <Dialog open={showImportDialog} onOpenChange={setShowImportDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add tracks</DialogTitle>
            <DialogDescription>
              Import audio files from disk or migrate a Rekordbox XML library.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-4 py-1">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-foreground">Audio file path</label>
              <div className="flex gap-2">
                <Input
                  placeholder="/Users/you/Music/track.wav"
                  value={importAudioInput}
                  onChange={(e) => setImportAudioInput(e.target.value)}
                />
                <Button
                  onClick={async () => {
                    if (!importAudioInput.trim()) return;
                    try {
                      const tr = await FerriteApi.importAudioPath(importAudioInput);
                      const fresh = await FerriteApi.bootstrap();
                      setTracks(fresh.tracks);
                      await selectTrackForDeck(tr.id);
                      setImportAudioInput("");
                      setShowImportDialog(false);
                      toast.success(`Added "${tr.title}"`);
                    } catch (err) {
                      toast.error(String(err));
                    }
                  }}
                >
                  Add
                </Button>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-foreground">
                Rekordbox <code className="text-xs">collection.xml</code>
              </label>
              <div className="flex gap-2">
                <Input
                  placeholder="/Users/you/Documents/rekordbox.xml"
                  value={importXmlInput}
                  onChange={(e) => setImportXmlInput(e.target.value)}
                />
                <Button
                  variant="secondary"
                  onClick={async () => {
                    if (!importXmlInput.trim()) return;
                    try {
                      const [tCnt, pCnt] = await FerriteApi.importRekordboxXml(importXmlInput);
                      const fresh = await FerriteApi.bootstrap();
                      setTracks(fresh.tracks);
                      setPlaylists(fresh.playlists);
                      setImportXmlInput("");
                      setShowImportDialog(false);
                      toast.success(`Imported ${tCnt} tracks and ${pCnt} crates`);
                    } catch (err) {
                      toast.error(String(err));
                    }
                  }}
                >
                  Import
                </Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
};
