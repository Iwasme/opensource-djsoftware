import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { motion, MotionConfig } from "motion/react";
import { toast } from "sonner";
import {
  ChevronRight,
  Disc3,
  Folder,
  GripVertical,
  HardDrive,
  ListMusic,
  Moon,
  MoreHorizontal,
  Music2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Star,
  Sun,
  Upload,
  X,
} from "lucide-react";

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
  DropdownMenuCheckboxItem,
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

import { FerriteApi, isTauriRuntime } from "./api";
import { DeckAudio, type LoopRange } from "./deckAudio";
import { JogRing } from "./JogRing";
import {
  CAMELOT_MAP,
  COLOR_ID_MAP,
  isHarmonicCamelotMatch,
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
const HOT_CUE_PADS = [1, 2, 3, 4, 5, 6, 7, 8];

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
  const s = Math.floor(secs % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function needsCdjConversion(track: Track): boolean {
  return track.sample_rate > 48000 || (track.bit_depth !== 16 && track.bit_depth !== 24);
}

/** Flush hardware key inside a `.keywell`. `pressed` latches it down and illuminates it. */
function Key({
  pressed,
  className,
  ...props
}: React.ComponentProps<"button"> & { pressed?: boolean }) {
  return <button type="button" aria-pressed={pressed} className={cn("key", className)} {...props} />;
}

function NavItem({
  icon,
  label,
  count,
  active,
  dropPlaylistId,
  isDropHover,
  onSelect,
}: {
  icon: React.ReactNode;
  label: string;
  count: number;
  active: boolean;
  dropPlaylistId?: number;
  isDropHover?: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      data-drop-playlist-id={dropPlaylistId}
      data-drop-playlist-name={dropPlaylistId ? label : undefined}
      aria-current={active ? "page" : undefined}
      title={label}
      className={cn(
        "type-body relative flex h-8 w-full items-center gap-2 rounded-lg px-2 transition-colors duration-150",
        active
          ? "font-semibold text-foreground"
          : "font-normal text-sidebar-foreground hover:bg-sidebar-accent/55 hover:text-foreground",
        isDropHover && "bg-phosphor/15 text-foreground ring-1 ring-phosphor"
      )}
    >
      {active && !isDropHover && (
        <motion.span
          layoutId="sidebar-active-pill"
          transition={{ type: "spring", duration: 0.24, bounce: 0 }}
          className="absolute inset-0 rounded-lg bg-sidebar-accent"
        />
      )}
      <span
        className={cn(
          "relative z-10 shrink-0",
          active || isDropHover ? "text-phosphor-ink" : "text-muted-foreground"
        )}
      >
        {icon}
      </span>
      <span className="relative z-10 flex-1 truncate text-start">{label}</span>
      <span className="relative z-10 text-xs font-medium text-muted-foreground tabular-nums">
        {isDropHover ? "+1" : count}
      </span>
    </button>
  );
}

function StatusReadout({
  ok,
  title,
  detail,
}: {
  ok: boolean;
  title: string;
  detail: string;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 3 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.15, ease: [0.23, 1, 0.32, 1] }}
      className="flex items-center justify-between gap-3 rounded-xl bg-well px-3.5 py-2.5 shadow-(--well-shadow)"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span
          className={cn("size-2 shrink-0 rounded-full", ok ? "bg-success" : "bg-destructive")}
        />
        <span className="type-caption truncate font-medium text-foreground">{title}</span>
      </div>
      <span className="type-caption shrink-0 text-muted-foreground tabular-nums">{detail}</span>
    </motion.div>
  );
}

export const App: React.FC = () => {
  const [isDark, setIsDark] = useState(true);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [playlists, setPlaylists] = useState<PlaylistNode[]>([]);
  const [usbVolumes, setUsbVolumes] = useState<UsbVolumeCandidate[]>([]);
  const [activeTrack, setActiveTrack] = useState<Track | null>(null);

  const [selectedPlaylistId, setSelectedPlaylistId] = useState<number | null>(null);
  const [collapsedFolders, setCollapsedFolders] = useState<Record<number, boolean>>({});
  const [harmonicOnly, setHarmonicOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  // Live playhead stays outside React state so playback runs at 120fps with zero re-renders.
  const [deck] = useState(() => new DeckAudio());
  const [isPlaying, setIsPlaying] = useState(false);
  const [pitchPct, setPitchPct] = useState(0);
  const [quantizeSnap, setQuantizeSnap] = useState(true);
  const [activeLoop, setActiveLoop] = useState<LoopRange | null>(null);

  const [showUsbDialog, setShowUsbDialog] = useState(false);
  const [showImportDialog, setShowImportDialog] = useState(false);
  const [cratePopoverOpen, setCratePopoverOpen] = useState(false);
  const [newCrateName, setNewCrateName] = useState("");

  const [usbTarget, setUsbTarget] = useState<UsbVolumeCandidate | null>(null);
  const [convertForOlderPlayers, setConvertForOlderPlayers] = useState(true);
  const [usbBusy, setUsbBusy] = useState(false);
  const [auditBusy, setAuditBusy] = useState(false);
  const [exportReport, setExportReport] = useState<UsbExportReport | null>(null);
  const [healthReport, setHealthReport] = useState<UsbHealthReport | null>(null);

  const [importAudioInput, setImportAudioInput] = useState("");
  const [importXmlInput, setImportXmlInput] = useState("");
  const [analyzingStatus, setAnalyzingStatus] = useState<string | null>(null);
  const [appleSyncBusy, setAppleSyncBusy] = useState(false);

  // External Finder / OS file drag-and-drop state
  const [isExternalFileDrag, setIsExternalFileDrag] = useState(false);

  // Internal 120fps pointer-driven Song -> Playlist / Deck drag-and-drop state
  const [draggedTrack, setDraggedTrack] = useState<Track | null>(null);
  const [hoverDropPlaylistId, setHoverDropPlaylistId] = useState<number | null>(null);
  const [hoverDropPlaylistName, setHoverDropPlaylistName] = useState<string | null>(null);
  const [hoverDropDeck, setHoverDropDeck] = useState(false);
  const dragChipRef = useRef<HTMLDivElement>(null);
  const suppressNextRowClickRef = useRef(false);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const audioFilePickerRef = useRef<HTMLInputElement>(null);
  const timecodeRef = useRef<HTMLSpanElement>(null);
  const remainingRef = useRef<HTMLSpanElement>(null);
  const deckRequestRef = useRef(0);
  const selectedPlaylistIdRef = useRef<number | null>(null);
  selectedPlaylistIdRef.current = selectedPlaylistId;

  const setTheme = (nextDark: boolean) => {
    if (nextDark === isDark) return;
    const root = document.documentElement;
    root.classList.add("theme-switching");
    root.classList.toggle("dark", nextDark);
    setIsDark(nextDark);
    void root.offsetHeight;
    requestAnimationFrame(() => {
      root.classList.remove("theme-switching");
    });
  };

  const refreshLibraryState = useCallback(async (loadFirstTrack = false) => {
    const fresh = await FerriteApi.bootstrap();
    setTracks(fresh.tracks);
    setPlaylists(fresh.playlists);
    setUsbVolumes(fresh.usb_volumes);
    if (loadFirstTrack && fresh.tracks[0]) {
      const full = await FerriteApi.loadDeckTrack(fresh.tracks[0].id);
      setActiveTrack(full);
    }
    return fresh;
  }, []);

  useEffect(() => {
    FerriteApi.bootstrap()
      .then((payload) => {
        setTracks(payload.tracks);
        setPlaylists(payload.playlists);
        setUsbVolumes(payload.usb_volumes);
        if (payload.active_track) setActiveTrack(payload.active_track);
      })
      .catch((err) => toast.error(`Unable to open library: ${String(err)}`));
  }, []);

  useEffect(() => {
    deck.onStop = () => setIsPlaying(false);
    deck.onError = (message) => toast.error(message);
    return () => deck.dispose();
  }, [deck]);

  useEffect(() => {
    if (activeTrack) deck.setTrack(activeTrack);
  }, [deck, activeTrack]);

  useEffect(() => {
    deck.setPitch(pitchPct);
  }, [deck, pitchPct]);

  useEffect(() => {
    deck.loop = activeLoop;
  }, [deck, activeLoop]);

  useEffect(() => {
    const { clock } = deck;
    let shownTime = "";
    let shownRemaining = "";
    return clock.subscribe((ms) => {
      const time = formatTimecode(ms);
      if (time !== shownTime && timecodeRef.current) {
        shownTime = time;
        timecodeRef.current.textContent = time;
      }
      const remaining = `−${formatDurationShort(Math.max(0, (clock.durationMs - ms) / 1000))}`;
      if (remaining !== shownRemaining && remainingRef.current) {
        shownRemaining = remaining;
        remainingRef.current.textContent = remaining;
      }
    });
  }, [deck]);

  // Native macOS Tauri Webview file/folder drag-and-drop listener
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | null = null;
    getCurrentWebview()
      .onDragDropEvent(async (event) => {
        const { payload } = event;
        if (payload.type === "enter") {
          setIsExternalFileDrag(true);
        } else if (payload.type === "leave") {
          setIsExternalFileDrag(false);
        } else if (payload.type === "drop") {
          setIsExternalFileDrag(false);
          if (!payload.paths || payload.paths.length === 0) return;
          setAnalyzingStatus("Analyzing key, BPM & Rekordbox waveforms…");
          try {
            const [trackCount, playlistCount] = await FerriteApi.importPathsBatch(
              payload.paths,
              selectedPlaylistIdRef.current
            );
            await refreshLibraryState(trackCount > 0);
            if (trackCount > 0) {
              toast.success(
                playlistCount > 0
                  ? `Analyzed ${trackCount} songs and ${playlistCount} playlists`
                  : `Analyzed ${trackCount} ${trackCount === 1 ? "song" : "songs"} (key, BPM & Rekordbox waveform ready)`
              );
            } else {
              toast.error("No supported audio or XML files found in dropped items");
            }
          } catch (err) {
            toast.error(`Import failed: ${String(err)}`);
          } finally {
            setAnalyzingStatus(null);
          }
        }
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    return () => {
      unlisten?.();
    };
  }, [refreshLibraryState]);

  // Browser HTML5 file drag-and-drop listener (for web preview & dropped File blobs)
  useEffect(() => {
    let dragDepth = 0;
    const hasFiles = (e: DragEvent) =>
      Array.from(e.dataTransfer?.types ?? []).includes("Files");

    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth++;
      setIsExternalFileDrag(true);
    };
    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    };
    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) setIsExternalFileDrag(false);
    };
    const onDrop = async (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth = 0;
      setIsExternalFileDrag(false);
      // In Tauri runtime, getCurrentWebview().onDragDropEvent handles real filesystem paths directly.
      if (isTauriRuntime()) return;

      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      setAnalyzingStatus("Analyzing key, BPM & Rekordbox waveforms…");
      try {
        let latest: Track | null = null;
        for (const file of files) {
          latest = await FerriteApi.importBrowserAudioFile(file, selectedPlaylistIdRef.current);
        }
        const fresh = await FerriteApi.bootstrap();
        setTracks(fresh.tracks);
        setPlaylists(fresh.playlists);
        if (latest) {
          setActiveTrack(latest);
        }
        toast.success(
          `Analyzed ${files.length} ${files.length === 1 ? "song" : "songs"} (key, BPM & waveform ready)`
        );
      } catch (err) {
        toast.error(String(err));
      } finally {
        setAnalyzingStatus(null);
      }
    };

    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, []);

  const togglePlay = () => {
    if (!activeTrack) return;
    if (deck.clock.playing) deck.pause();
    else deck.play();
    setIsPlaying(deck.clock.playing);
  };

  const returnToStart = () => {
    deck.pause();
    setIsPlaying(false);
    deck.seek(activeTrack?.first_beat_ms ?? 0);
  };

  const snapToBeatGrid = (rawMs: number): number => {
    if (!quantizeSnap || !activeTrack || activeTrack.bpm <= 20) return Math.round(rawMs);
    const beatMs = 60000 / activeTrack.bpm;
    const beats = Math.round((rawMs - activeTrack.first_beat_ms) / beatMs);
    return Math.max(0, Math.round(activeTrack.first_beat_ms + beats * beatMs));
  };

  const selectTrackForDeck = async (trackId: number, playImmediately = false) => {
    const request = ++deckRequestRef.current;
    if (activeTrack?.id === trackId) {
      if (playImmediately && !deck.clock.playing) {
        deck.play();
        setIsPlaying(true);
      }
      return;
    }
    try {
      const full = await FerriteApi.loadDeckTrack(trackId);
      if (request !== deckRequestRef.current) return;
      setActiveLoop(null);
      setActiveTrack(full);
      if (playImmediately) {
        requestAnimationFrame(() => {
          deck.play();
          setIsPlaying(true);
        });
      }
    } catch (err) {
      toast.error(`Unable to load song: ${String(err)}`);
    }
  };

  const syncUpdatedTrack = (updated: Track) => {
    setActiveTrack((prev) =>
      prev?.id === updated.id ? { ...updated, waveform: prev.waveform ?? updated.waveform } : prev
    );
    setTracks((prev) =>
      prev.map((t) => (t.id === updated.id ? { ...updated, waveform: t.waveform } : t))
    );
  };

  // Pointer-driven 120fps Song Row Drag -> Playlist or Deck
  const beginRowPointerDrag = (e: React.PointerEvent<HTMLElement>, tr: Track) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button, [role='menuitem']")) return;

    const startX = e.clientX;
    const startY = e.clientY;
    let active = false;
    let targetPlId: number | null = null;
    let targetPlName: string | null = null;
    let overDeck = false;

    const positionChip = (cx: number, cy: number) => {
      if (dragChipRef.current) {
        dragChipRef.current.style.transform = `translate3d(${cx + 14}px, ${cy - 14}px, 0)`;
      }
    };

    const onMove = (ev: PointerEvent) => {
      if (!active) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
        active = true;
        suppressNextRowClickRef.current = true;
        setDraggedTrack(tr);
        requestAnimationFrame(() => positionChip(ev.clientX, ev.clientY));
      } else {
        positionChip(ev.clientX, ev.clientY);
      }

      const hit = document.elementFromPoint(ev.clientX, ev.clientY);
      const plEl = hit?.closest<HTMLElement>("[data-drop-playlist-id]");
      const deckEl = hit?.closest<HTMLElement>("[data-drop-deck='true']");

      const nextPlId = plEl ? Number(plEl.dataset.dropPlaylistId) : null;
      const nextPlName = plEl?.dataset.dropPlaylistName ?? null;
      const nextDeck = Boolean(deckEl) && nextPlId === null;

      if (nextPlId !== targetPlId) {
        targetPlId = nextPlId;
        targetPlName = nextPlName;
        setHoverDropPlaylistId(nextPlId);
        setHoverDropPlaylistName(nextPlName);
      }
      if (nextDeck !== overDeck) {
        overDeck = nextDeck;
        setHoverDropDeck(nextDeck);
      }
    };

    const finish = async () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);

      if (!active) return;

      const droppedPlId = targetPlId;
      const droppedPlName = targetPlName;
      const droppedDeck = overDeck;

      setDraggedTrack(null);
      setHoverDropPlaylistId(null);
      setHoverDropPlaylistName(null);
      setHoverDropDeck(false);

      setTimeout(() => {
        suppressNextRowClickRef.current = false;
      }, 40);

      if (droppedPlId !== null) {
        const nextPls = await FerriteApi.addTrackToCrate(droppedPlId, tr.id);
        setPlaylists(nextPls);
        toast.success(`Added “${tr.title}” to ${droppedPlName ?? "playlist"}`);
      } else if (droppedDeck) {
        await selectTrackForDeck(tr.id, true);
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };

  const handleHotCuePad = async (padNum: number, clear: boolean) => {
    if (!activeTrack) return;
    const letter = String.fromCharCode(64 + padNum);
    const existing = activeTrack.cues.find((c) => c.hot_cue === padNum);

    if (clear) {
      if (!existing) return;
      syncUpdatedTrack(await FerriteApi.deleteCuePoint(activeTrack.id, existing.id));
      toast(`Removed jump point ${letter}`);
      return;
    }

    if (existing) {
      deck.seek(existing.time_ms);
      setActiveLoop(
        existing.is_loop && existing.loop_end_ms
          ? { startMs: existing.time_ms, endMs: existing.loop_end_ms }
          : null
      );
      return;
    }

    const snapped = snapToBeatGrid(deck.clock.ms);
    const updated = await FerriteApi.setCuePoint({
      track_id: activeTrack.id,
      hot_cue: padNum,
      time_ms: snapped,
      loop_end_ms: null,
      comment: "",
      color_id: COLOR_ID_MAP[HOT_CUE_COLORS[padNum - 1]],
      loop_beats: 0,
    });
    syncUpdatedTrack(updated);
    toast(`Saved jump point ${letter} at ${formatTimecode(snapped)}`);
  };

  const handleSetBookmarkOrLoop = async (asFourBeatLoop: boolean) => {
    if (!activeTrack) return;
    if (asFourBeatLoop && activeLoop) {
      setActiveLoop(null);
      return;
    }
    const startMs = snapToBeatGrid(deck.clock.ms);
    const beatMs = 60000 / Math.max(60, activeTrack.bpm);
    const endMs = asFourBeatLoop ? Math.round(startMs + beatMs * 4) : null;
    if (endMs !== null) setActiveLoop({ startMs, endMs });
    const updated = await FerriteApi.setCuePoint({
      track_id: activeTrack.id,
      hot_cue: 0,
      time_ms: startMs,
      loop_end_ms: endMs,
      comment: asFourBeatLoop ? "4-beat" : "",
      color_id: asFourBeatLoop ? COLOR_ID_MAP.Orange : COLOR_ID_MAP.Aqua,
      loop_beats: asFourBeatLoop ? 4 : 0,
    });
    syncUpdatedTrack(updated);
    toast(
      asFourBeatLoop
        ? `Looping 4 beats from ${formatTimecode(startMs)}`
        : `Saved bookmark at ${formatTimecode(startMs)}`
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
    if (action === "set-here") nextFirst = Math.round(deck.clock.ms);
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
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement;
      if (target.closest("[role='dialog'], [role='menu']")) return;
      const typing = target.matches("input:not([type='range']), textarea");
      if (typing) {
        if (e.key === "Escape") target.blur();
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        if (!e.repeat) togglePlay();
      } else if (e.key === "/") {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.repeat) {
        return;
      } else if (e.code === "KeyC") {
        returnToStart();
      } else if (e.code === "KeyL") {
        void handleSetBookmarkOrLoop(true);
      } else if (/^Digit[1-8]$/.test(e.code)) {
        void handleHotCuePad(Number(e.code.slice(5)), e.shiftKey);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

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
        const keyEntry = t.key ? CAMELOT_MAP[t.key.id] : undefined;
        const keyTxt = keyEntry ? `${keyEntry.camelot} ${keyEntry.classic}` : "";
        const hay =
          `${t.title} ${t.artist} ${t.album} ${t.label} ${t.genre} ${keyTxt}`.toLowerCase();
        return tokens.every((tok) => hay.includes(tok));
      });
    }
    return list;
  }, [tracks, playlists, selectedPlaylistId, harmonicOnly, activeTrack?.key, searchQuery]);

  const chooseUsbTarget = (volume: UsbVolumeCandidate | null) => {
    setUsbTarget(volume);
    setExportReport(null);
    setHealthReport(null);
  };

  const openUsbSyncForVolume = async (vol?: UsbVolumeCandidate) => {
    try {
      const targets = await FerriteApi.listUsbTargets();
      setUsbVolumes(targets);
      chooseUsbTarget(targets.find((t) => t.path === vol?.path) ?? targets[0] ?? null);
      setShowUsbDialog(true);
    } catch (err) {
      toast.error(`Unable to read USB drives: ${String(err)}`);
    }
  };

  const handleRunUsbExport = async () => {
    if (!usbTarget || usbBusy) return;
    setUsbBusy(true);
    setHealthReport(null);
    try {
      const rep = await FerriteApi.exportCdjUsb(usbTarget.path, {
        device_name: usbTarget.name || "CLUB_USB",
        allow_flac: !convertForOlderPlayers,
        include_onelibrary: true,
        selected_playlist_ids: null,
      });
      setExportReport(rep);
      toast.success(`USB drive ${usbTarget.name} is ready to play`);
    } catch (err) {
      toast.error(`USB export failed: ${String(err)}`);
    } finally {
      setUsbBusy(false);
    }
  };

  const handleRunUsbAudit = async () => {
    if (!usbTarget || auditBusy) return;
    setAuditBusy(true);
    try {
      setHealthReport(await FerriteApi.auditCdjUsb(usbTarget.path));
    } catch (err) {
      toast.error(`USB check failed: ${String(err)}`);
    } finally {
      setAuditBusy(false);
    }
  };

  const handleExportRekordboxXml = async () => {
    try {
      const savedPath = await FerriteApi.exportRekordboxXml();
      toast.success(`Saved Rekordbox XML to ${savedPath}`);
    } catch (err) {
      toast.error(`XML export failed: ${String(err)}`);
    }
  };

  const handleCreatePlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newCrateName.trim();
    if (!name) return;
    const created = await FerriteApi.createCrate(name, 0, false);
    setPlaylists(created);
    setNewCrateName("");
    setCratePopoverOpen(false);
    toast(`Created playlist “${name}”`);
  };

  const handleRate = async (trackId: number, rating: number) => {
    syncUpdatedTrack(await FerriteApi.updateTrackPrep({ track_id: trackId, rating }));
  };

  const handleReanalyzeTrack = async (tr: Track) => {
    setAnalyzingStatus(`Analyzing key & BPM for “${tr.title}”…`);
    try {
      const analyzed = await FerriteApi.reanalyzeTrack(tr.id);
      setTracks((prev) => prev.map((t) => (t.id === analyzed.id ? analyzed : t)));
      if (activeTrack?.id === analyzed.id) {
        setActiveTrack(analyzed);
      }
      const keyLabel = analyzed.key ? CAMELOT_MAP[analyzed.key.id]?.camelot ?? "" : "";
      toast.success(
        `Analyzed “${analyzed.title}” — ${analyzed.bpm.toFixed(1)} BPM · ${keyLabel}`
      );
    } catch (err) {
      toast.error(`Analysis failed: ${String(err)}`);
    } finally {
      setAnalyzingStatus(null);
    }
  };

  const handleTogglePlaylistTrack = async (
    playlist: PlaylistNode,
    trackId: number,
    shouldInclude: boolean
  ) => {
    if (shouldInclude) {
      setPlaylists(await FerriteApi.addTrackToCrate(playlist.id, trackId));
      toast(`Added to ${playlist.name}`);
    } else {
      setPlaylists(await FerriteApi.removeTrackFromCrate(playlist.id, trackId));
      toast(`Removed from ${playlist.name}`);
    }
  };

  const triggerBrowseFiles = async () => {
    if (isTauriRuntime()) {
      setAnalyzingStatus("Analyzing key, BPM & Rekordbox waveforms…");
      try {
        const [trackCount, playlistCount] = await FerriteApi.pickAndImportAudio(
          selectedPlaylistId
        );
        if (trackCount > 0 || playlistCount > 0) {
          await refreshLibraryState(trackCount > 0);
          setShowImportDialog(false);
          toast.success(
            `Analyzed ${trackCount} ${trackCount === 1 ? "song" : "songs"} (key, BPM & Rekordbox waveform ready)`
          );
        }
      } catch (err) {
        toast.error(String(err));
      } finally {
        setAnalyzingStatus(null);
      }
    } else {
      audioFilePickerRef.current?.click();
    }
  };

  const handlePickLocalAudioFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (files.length === 0) return;
    setAnalyzingStatus("Analyzing key, BPM & Rekordbox waveforms…");
    try {
      let latest: Track | null = null;
      for (const file of files) {
        latest = await FerriteApi.importBrowserAudioFile(file, selectedPlaylistId);
      }
      const fresh = await FerriteApi.bootstrap();
      setTracks(fresh.tracks);
      setPlaylists(fresh.playlists);
      if (latest) setActiveTrack(latest);
      setShowImportDialog(false);
      const keyTxt = latest?.key ? CAMELOT_MAP[latest.key.id]?.camelot ?? "" : "";
      toast.success(
        files.length === 1 && latest
          ? `Analyzed “${latest.title}” — ${latest.bpm.toFixed(1)} BPM · ${keyTxt}`
          : `Analyzed ${files.length} songs`
      );
    } catch (err) {
      toast.error(String(err));
    } finally {
      setAnalyzingStatus(null);
    }
  };

  const handleSyncAppleMusic = async () => {
    if (appleSyncBusy) return;
    setAppleSyncBusy(true);
    setAnalyzingStatus("Syncing Apple Music / iTunes & analyzing keys…");
    try {
      const [trackCount, playlistCount] = await FerriteApi.syncAppleMusic();
      await refreshLibraryState(false);
      if (trackCount > 0 || playlistCount > 0) {
        setShowImportDialog(false);
        toast.success(
          `Synced ${trackCount} songs and ${playlistCount} ${playlistCount === 1 ? "playlist" : "playlists"} from Apple Music`
        );
      }
    } catch (err) {
      toast.error(`Apple Music sync failed: ${String(err)}`);
    } finally {
      setAppleSyncBusy(false);
      setAnalyzingStatus(null);
    }
  };

  const handleImportAudio = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importAudioInput.trim()) return;
    setAnalyzingStatus("Analyzing key, BPM & Rekordbox waveform…");
    try {
      const tr = await FerriteApi.importAudioPath(importAudioInput);
      if (selectedPlaylistId !== null) {
        await FerriteApi.addTrackToCrate(selectedPlaylistId, tr.id);
      }
      const fresh = await FerriteApi.bootstrap();
      setTracks(fresh.tracks);
      setPlaylists(fresh.playlists);
      await selectTrackForDeck(tr.id);
      setImportAudioInput("");
      setShowImportDialog(false);
      const keyTxt = tr.key ? CAMELOT_MAP[tr.key.id]?.camelot ?? "" : "";
      toast.success(`Analyzed “${tr.title}” — ${tr.bpm.toFixed(1)} BPM · ${keyTxt}`);
    } catch (err) {
      toast.error(String(err));
    } finally {
      setAnalyzingStatus(null);
    }
  };

  const handleImportXml = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importXmlInput.trim()) return;
    setAnalyzingStatus("Importing library & analyzing tracks…");
    try {
      const [trackCount, playlistCount] = await FerriteApi.importRekordboxXml(importXmlInput);
      await refreshLibraryState(false);
      setImportXmlInput("");
      setShowImportDialog(false);
      toast.success(`Imported ${trackCount} songs and ${playlistCount} playlists`);
    } catch (err) {
      toast.error(String(err));
    } finally {
      setAnalyzingStatus(null);
    }
  };

  const effectiveBpm = activeTrack ? activeTrack.bpm * (1 + pitchPct / 100) : null;
  const activeKeyInfo = activeTrack?.key ? CAMELOT_MAP[activeTrack.key.id] : null;
  const userPlaylists = playlists.filter((p) => !p.is_folder);
  const selectedPlaylist = userPlaylists.find((p) => p.id === selectedPlaylistId);
  const isFiltered = harmonicOnly || searchQuery.trim() !== "";

  const folders = useMemo(() => playlists.filter((p) => p.is_folder), [playlists]);
  const rootPlaylists = useMemo(
    () => playlists.filter((p) => !p.is_folder && p.parent_id === 0),
    [playlists]
  );

  return (
    <MotionConfig reducedMotion="user">
      <div className="relative flex h-dvh w-full overflow-hidden bg-background text-foreground">
        {/* Hidden Browser Audio File Input */}
        <input
          ref={audioFilePickerRef}
          type="file"
          multiple
          accept="audio/*,.wav,.flac,.aiff,.aif,.mp3,.m4a"
          className="sr-only"
          onChange={(e) => void handlePickLocalAudioFiles(e)}
        />

        {/* Floating 120fps Drag Chip when dragging a song onto Playlists or Player */}
        {draggedTrack && (
          <div
            ref={dragChipRef}
            className="pointer-events-none fixed top-0 left-0 z-[120] flex items-center gap-2 rounded-lg border border-border-strong bg-popover/95 px-3 py-1.5 shadow-xl backdrop-blur-md"
          >
            <span className="led size-1.5" />
            <span className="type-caption max-w-[200px] truncate font-semibold text-foreground">
              {draggedTrack.title}
            </span>
            {hoverDropPlaylistName && (
              <span className="type-caption font-medium text-phosphor-ink">
                → {hoverDropPlaylistName}
              </span>
            )}
            {hoverDropDeck && (
              <span className="type-caption font-medium text-phosphor-ink">→ Play on deck</span>
            )}
          </div>
        )}

        {/* Full-Window Finder / OS File Drag & Drop Overlay */}
        {isExternalFileDrag && (
          <div className="pointer-events-none fixed inset-3 z-[110] flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-phosphor bg-background/88 backdrop-blur-md">
            <Upload className="size-7 text-phosphor-ink" />
            <div className="type-title">
              {selectedPlaylist
                ? `Drop songs to analyze & add to “${selectedPlaylist.name}”`
                : "Drop songs, folders, or XML libraries"}
            </div>
            <p className="type-caption text-muted-foreground">
              Automatically detects musical key, BPM, beatgrid, and Rekordbox CDJ waveforms
            </p>
          </div>
        )}

        {/* ZONE 1 — LEFT NAVIGATION & USB SIDEBAR */}
        <aside className="flex w-[220px] shrink-0 flex-col border-e border-border bg-sidebar lg:w-[248px]">
          {/* App Brand & Explicit Dark / White Theme Switch */}
          <div className="flex h-12 shrink-0 items-center justify-between px-3.5">
            <div className="flex items-center gap-2 ps-0.5">
              <span className="text-[0.9375rem] leading-none font-semibold tracking-[-0.02em]">
                Ferrite
              </span>
              <span className="led size-1.5" aria-hidden />
            </div>

            <div className="keywell" role="group" aria-label="Appearance">
              <Key
                pressed={isDark}
                onClick={() => setTheme(true)}
                aria-label="Dark theme"
                className="h-6 gap-1 px-2 text-[0.6875rem]"
              >
                <Moon className="size-3" />
                <span>Dark</span>
              </Key>
              <Key
                pressed={!isDark}
                onClick={() => setTheme(false)}
                aria-label="White theme"
                className="h-6 gap-1 px-2 text-[0.6875rem]"
              >
                <Sun className="size-3" />
                <span>White</span>
              </Key>
            </div>
          </div>

          <nav
            aria-label="Music library"
            className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-2.5 pt-2 pb-5"
          >
            {/* Segment A: Library & Apple Music / iTunes Bridge */}
            <div className="flex flex-col gap-1">
              <div className="type-overline px-2 pb-1">Library</div>
              <NavItem
                icon={<Disc3 className="size-4" />}
                label="All songs"
                count={tracks.length}
                active={selectedPlaylistId === null}
                onSelect={() => setSelectedPlaylistId(null)}
              />
              <button
                type="button"
                disabled={appleSyncBusy}
                onClick={() => void handleSyncAppleMusic()}
                className="type-caption group flex h-8 w-full items-center gap-2 rounded-lg px-2 font-medium text-sidebar-foreground transition-colors hover:bg-sidebar-accent/55 hover:text-foreground"
              >
                <Music2 className="size-3.5 shrink-0 text-muted-foreground group-hover:text-phosphor-ink" />
                <span className="flex-1 truncate text-start">Apple Music / iTunes</span>
                <span className="text-xs text-muted-foreground group-hover:text-foreground">
                  {appleSyncBusy ? "Syncing…" : "Sync"}
                </span>
              </button>
            </div>

            {/* Segment B: Playlists & Folders (Drop targets for dragged songs!) */}
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between px-2 pb-1">
                <span className="type-overline">Playlists</span>
                <Popover open={cratePopoverOpen} onOpenChange={setCratePopoverOpen}>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      className="inline-flex h-5 items-center gap-1 rounded-md px-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      aria-label="Create new playlist"
                    >
                      <Plus className="size-3" />
                      <span>New</span>
                    </button>
                  </PopoverTrigger>
                  <PopoverContent side="right" align="start" className="w-60 p-3.5">
                    <form onSubmit={handleCreatePlaylist} className="flex flex-col gap-3">
                      <label htmlFor="new-playlist" className="type-body font-semibold">
                        New playlist
                      </label>
                      <Input
                        id="new-playlist"
                        autoFocus
                        placeholder="Warmup set"
                        value={newCrateName}
                        onChange={(e) => setNewCrateName(e.target.value)}
                        className="text-base sm:text-[0.875rem]"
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
                        <Button type="submit" flat size="xs">
                          Create playlist
                        </Button>
                      </div>
                    </form>
                  </PopoverContent>
                </Popover>
              </div>

              {folders.map((folder) => {
                const isCollapsed = Boolean(collapsedFolders[folder.id]);
                const children = playlists.filter(
                  (p) => !p.is_folder && p.parent_id === folder.id
                );
                return (
                  <div key={folder.id} className="flex flex-col gap-0.5">
                    <button
                      type="button"
                      aria-expanded={!isCollapsed}
                      onClick={() =>
                        setCollapsedFolders((prev) => ({
                          ...prev,
                          [folder.id]: !prev[folder.id],
                        }))
                      }
                      className="type-caption flex h-7 w-full items-center gap-1.5 rounded-lg px-2 font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent/45 hover:text-foreground"
                    >
                      <ChevronRight
                        className={cn(
                          "size-3.5 shrink-0 transition-transform duration-150",
                          !isCollapsed && "rotate-90"
                        )}
                      />
                      <Folder className="size-3.5 shrink-0" />
                      <span className="truncate text-start" title={folder.name}>
                        {folder.name}
                      </span>
                    </button>

                    {!isCollapsed && children.length > 0 && (
                      <div className="ms-3.5 flex flex-col gap-0.5 border-s border-border ps-2">
                        {children.map((pl) => (
                          <NavItem
                            key={pl.id}
                            icon={<ListMusic className="size-3.5" />}
                            label={pl.name}
                            count={pl.track_ids.length}
                            active={selectedPlaylistId === pl.id}
                            dropPlaylistId={pl.id}
                            isDropHover={hoverDropPlaylistId === pl.id}
                            onSelect={() => setSelectedPlaylistId(pl.id)}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}

              {rootPlaylists.map((pl) => (
                <NavItem
                  key={pl.id}
                  icon={<ListMusic className="size-3.5" />}
                  label={pl.name}
                  count={pl.track_ids.length}
                  active={selectedPlaylistId === pl.id}
                  dropPlaylistId={pl.id}
                  isDropHover={hoverDropPlaylistId === pl.id}
                  onSelect={() => setSelectedPlaylistId(pl.id)}
                />
              ))}
            </div>
          </nav>

          {/* Segment C: Connected USB Drives Dock */}
          <div className="shrink-0 border-t border-border bg-card/55 px-2.5 py-3">
            <div className="type-overline px-2 pb-1.5">USB drives</div>
            {usbVolumes.length === 0 ? (
              <p className="type-caption px-2 py-1.5 text-muted-foreground">
                Plug in a USB drive to export
              </p>
            ) : (
              <div className="flex flex-col gap-1">
                {usbVolumes.map((vol) => (
                  <button
                    key={vol.path}
                    type="button"
                    onClick={() => void openUsbSyncForVolume(vol)}
                    className="type-caption group flex h-8 w-full items-center gap-2 rounded-lg px-2 font-medium text-foreground transition-colors hover:bg-sidebar-accent"
                  >
                    <HardDrive className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
                    <span className="size-1.5 shrink-0 rounded-full bg-success" aria-hidden />
                    <span className="flex-1 truncate text-start" title={vol.name}>
                      {vol.name}
                    </span>
                    <span className="text-xs font-medium text-muted-foreground transition-colors group-hover:text-foreground">
                      Export
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </aside>

        {/* MAIN STUDIO WORKSPACE */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {/* ZONE 2 — PLAYER, WAVEFORM & PREP CONTROLS */}
          <section
            aria-label="Track player"
            data-drop-deck="true"
            className={cn(
              "flex shrink-0 flex-col gap-3.5 border-b border-border bg-card px-5 pt-4 pb-3.5 transition-shadow",
              hoverDropDeck && "ring-2 ring-inset ring-phosphor"
            )}
          >
            {/* Row 1: Song Identity (Left) vs Segmented Labeled Readouts (Right) */}
            <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
              <div className="min-w-0 flex-1">
                <h1 className="type-title truncate" title={activeTrack?.title}>
                  {activeTrack?.title ?? "Choose a song below"}
                </h1>
                <p className="type-caption truncate text-muted-foreground">
                  {activeTrack
                    ? [activeTrack.artist, activeTrack.label].filter(Boolean).join(" · ")
                    : "Click or drag any song here to play and set jump points"}
                </p>
              </div>

              <div className="flex shrink-0 items-end gap-5 tabular-nums">
                <div className="flex flex-col items-end gap-0.5">
                  <span className="type-overline">Tempo</span>
                  <span className="text-[0.9375rem] leading-none font-semibold">
                    {effectiveBpm === null ? "–" : effectiveBpm.toFixed(1)}
                    <span className="ms-1 text-xs font-normal text-muted-foreground">BPM</span>
                  </span>
                </div>

                {activeKeyInfo && (
                  <>
                    <div className="h-7 w-px bg-border" aria-hidden />
                    <div className="flex flex-col items-end gap-0.5">
                      <span className="type-overline">Key</span>
                      <span className="text-[0.9375rem] leading-none font-semibold">
                        {activeKeyInfo.camelot}
                        <span className="ms-1.5 text-xs font-normal text-muted-foreground">
                          {activeKeyInfo.classic}
                        </span>
                      </span>
                    </div>
                  </>
                )}

                <div className="h-7 w-px bg-border" aria-hidden />

                <div className="flex flex-col items-end gap-0.5">
                  <div className="flex items-center gap-2">
                    <span className="type-overline">Time</span>
                    <span
                      ref={remainingRef}
                      className="text-[0.75rem] leading-none text-muted-foreground"
                    />
                  </div>
                  <span ref={timecodeRef} className="type-timecode" />
                </div>
              </div>
            </div>

            {/* Row 2: Instant-Seek Waveform & Platter Display */}
            <div className="oled flex h-[172px]">
              <WebGpuWaveform
                track={activeTrack}
                clock={deck.clock}
                activeLoop={activeLoop}
                isDark={isDark}
                onSeek={(ms) => deck.seek(ms)}
              />
              <JogRing track={activeTrack} clock={deck.clock} isDark={isDark} />
            </div>

            {/* Row 3: Plain-English Segmented Controls */}
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
              <div className="flex items-center gap-3">
                <div className="keywell" role="group" aria-label="Playback">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Key
                        pressed={isPlaying}
                        disabled={!activeTrack}
                        onClick={togglePlay}
                        className="w-[74px] px-2.5"
                      >
                        {isPlaying ? (
                          <Pause className="size-3 fill-current" />
                        ) : (
                          <Play className="size-3 fill-current" />
                        )}
                        <span>{isPlaying ? "Pause" : "Play"}</span>
                      </Key>
                    </TooltipTrigger>
                    <TooltipContent>
                      Play or pause <Kbd size="sm">Space</Kbd>
                    </TooltipContent>
                  </Tooltip>

                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Key disabled={!activeTrack} onClick={returnToStart} className="px-2.5">
                        <RotateCcw className="size-3" />
                        <span>Start</span>
                      </Key>
                    </TooltipTrigger>
                    <TooltipContent>
                      Jump back to first beat <Kbd size="sm">C</Kbd>
                    </TooltipContent>
                  </Tooltip>
                </div>

                <div className="hidden items-center gap-2 sm:flex">
                  <span className="type-overline">Speed</span>
                  <input
                    type="range"
                    aria-label="Playback speed"
                    min={-8}
                    max={8}
                    step={0.1}
                    value={pitchPct}
                    onChange={(e) => setPitchPct(Number(e.target.value))}
                    onDoubleClick={() => setPitchPct(0)}
                    className="pitch w-16"
                  />
                  <button
                    type="button"
                    onClick={() => setPitchPct(0)}
                    title="Reset speed to 0%"
                    className={cn(
                      "w-11 text-end text-xs font-medium tabular-nums transition-colors hover:text-foreground",
                      pitchPct === 0 ? "text-muted-foreground" : "text-phosphor-ink"
                    )}
                  >
                    {pitchPct > 0 ? "+" : ""}
                    {pitchPct.toFixed(1)}%
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="type-overline hidden 2xl:inline">Jump points</span>
                <div className="keywell" role="group" aria-label="Saved jump points">
                  {HOT_CUE_PADS.map((pad) => {
                    const letter = String.fromCharCode(64 + pad);
                    const cue = activeTrack?.cues.find((c) => c.hot_cue === pad);
                    return (
                      <Tooltip key={pad}>
                        <TooltipTrigger asChild>
                          <Key
                            disabled={!activeTrack}
                            aria-label={
                              cue ? `Jump to point ${letter}` : `Save jump point ${letter}`
                            }
                            onClick={(e) => void handleHotCuePad(pad, e.shiftKey)}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              void handleHotCuePad(pad, true);
                            }}
                            className={cn(
                              "w-[27px] xl:w-8",
                              cue ? "text-phosphor-ink" : "text-key-idle"
                            )}
                          >
                            {letter}
                            {cue && (
                              <span className="led absolute top-[3px] left-1/2 size-[3px] -translate-x-1/2" />
                            )}
                          </Key>
                        </TooltipTrigger>
                        <TooltipContent>
                          {cue
                            ? `Jump to ${cue.comment || `point ${letter}`} (${formatTimecode(cue.time_ms)}) · Right-click to clear`
                            : `Save jump point ${letter} here`}{" "}
                          <Kbd size="sm">{pad}</Kbd>
                        </TooltipContent>
                      </Tooltip>
                    );
                  })}
                </div>
              </div>

              <div className="keywell" role="group" aria-label="Loop and beat tools">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Key
                      pressed={activeLoop !== null}
                      disabled={!activeTrack}
                      onClick={() => void handleSetBookmarkOrLoop(true)}
                      className="px-2.5"
                    >
                      {activeLoop ? "Exit loop" : "Loop 4 beats"}
                    </Key>
                  </TooltipTrigger>
                  <TooltipContent>
                    Repeat a 4-beat section <Kbd size="sm">L</Kbd>
                  </TooltipContent>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger asChild>
                    <Key
                      disabled={!activeTrack}
                      onClick={() => void handleSetBookmarkOrLoop(false)}
                      className="px-2.5"
                    >
                      Bookmark
                    </Key>
                  </TooltipTrigger>
                  <TooltipContent>Save a visual marker on the timeline</TooltipContent>
                </Tooltip>

                <Popover>
                  <PopoverTrigger asChild>
                    <Key disabled={!activeTrack} className="px-2.5">
                      Beat sync
                    </Key>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-64 p-4">
                    <div className="flex flex-col gap-3.5">
                      <div className="flex flex-col gap-0.5">
                        <div className="type-body font-semibold">Beat alignment</div>
                        <p className="type-caption text-muted-foreground">
                          Line up the beat markers if a song’s intro drifts.
                        </p>
                      </div>

                      <div className="flex items-center justify-between gap-3 border-y border-border py-2.5">
                        <span className="type-caption font-medium">Snap jump points to beat</span>
                        <Switch
                          aria-label="Snap jump points to beat"
                          checked={quantizeSnap}
                          onCheckedChange={setQuantizeSnap}
                          className="data-[on=true]:bg-phosphor"
                        />
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <span className="type-overline">Shift beat markers</span>
                        <div className="keywell w-full">
                          <Key
                            className="flex-1"
                            onClick={() => void handleBeatGridAdjust("slip-left")}
                          >
                            ← Earlier
                          </Key>
                          <Key
                            className="flex-1"
                            onClick={() => void handleBeatGridAdjust("set-here")}
                          >
                            Beat 1 here
                          </Key>
                          <Key
                            className="flex-1"
                            onClick={() => void handleBeatGridAdjust("slip-right")}
                          >
                            Later →
                          </Key>
                        </div>
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <span className="type-overline">Fix detected tempo</span>
                        <div className="keywell w-full">
                          <Key
                            className="flex-1"
                            onClick={() => void handleBeatGridAdjust("half")}
                          >
                            Half speed
                          </Key>
                          <Key
                            className="flex-1"
                            onClick={() => void handleBeatGridAdjust("double")}
                          >
                            Double speed
                          </Key>
                        </div>
                      </div>
                    </div>
                  </PopoverContent>
                </Popover>
              </div>
            </div>
          </section>

          {/* ZONE 3 — SONG COLLECTION & PLAYLIST TABLE */}
          <main className="flex min-h-0 flex-1 flex-col bg-background">
            {/* Wayfinding View Title + Live Auto-Analysis Status + Filter & Export Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3">
              <div className="flex min-w-0 flex-wrap items-center gap-3">
                <div className="flex items-baseline gap-2 pe-1">
                  <h2 className="type-title truncate">
                    {selectedPlaylist ? selectedPlaylist.name : "All songs"}
                  </h2>
                  <span className="type-caption text-muted-foreground tabular-nums">
                    {visibleTracks.length} {visibleTracks.length === 1 ? "song" : "songs"}
                  </span>
                </div>

                <div className="relative w-52 sm:w-64">
                  <Search className="pointer-events-none absolute top-1/2 start-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    ref={searchInputRef}
                    type="search"
                    aria-label="Search songs"
                    placeholder="Search title, artist, or key…"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="h-8 border-transparent bg-well ps-8 pe-7 text-base sm:text-[0.875rem] dark:bg-well"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      aria-label="Clear search"
                      onClick={() => setSearchQuery("")}
                      className="absolute top-1/2 end-2 grid size-4 -translate-y-1/2 place-items-center rounded text-muted-foreground hover:text-foreground"
                    >
                      <X className="size-3" />
                    </button>
                  )}
                </div>

                <div className="keywell">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Key
                        pressed={harmonicOnly}
                        disabled={!activeKeyInfo}
                        onClick={() => setHarmonicOnly((v) => !v)}
                        className="px-3"
                      >
                        {harmonicOnly && activeKeyInfo
                          ? `Matching keys · ${activeKeyInfo.camelot}`
                          : "Matching keys"}
                      </Key>
                    </TooltipTrigger>
                    <TooltipContent>
                      {activeKeyInfo
                        ? `Only show songs that blend smoothly in key with ${activeKeyInfo.camelot} (${activeKeyInfo.classic})`
                        : "Select a song first to filter by matching musical key"}
                    </TooltipContent>
                  </Tooltip>
                </div>

                {analyzingStatus && (
                  <span className="type-caption inline-flex items-center gap-1.5 font-medium text-phosphor-ink">
                    <RefreshCw className="size-3.5 animate-spin" />
                    <span>{analyzingStatus}</span>
                  </span>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <Button
                  variant="outline"
                  flat
                  size="sm"
                  className="h-8 px-3 text-[0.8125rem]"
                  onClick={() => setShowImportDialog(true)}
                >
                  Add music
                </Button>
                <Button
                  flat
                  size="sm"
                  className="h-8 px-3.5 text-[0.8125rem]"
                  onClick={() => void openUsbSyncForVolume()}
                >
                  Export to USB
                </Button>
              </div>
            </div>

            {/* Song Table */}
            <div className="min-h-0 flex-1 overflow-y-auto scroll-pt-9 overscroll-contain">
              {visibleTracks.length === 0 ? (
                <div className="flex h-56 flex-col items-center justify-center gap-2.5 px-6 text-center">
                  <p className="type-body font-semibold text-foreground">
                    {isFiltered
                      ? `No songs match “${searchQuery.trim() || "matching keys"}”`
                      : selectedPlaylist
                        ? `“${selectedPlaylist.name}” has no songs yet`
                        : "Your library is empty"}
                  </p>
                  <p className="type-caption max-w-md text-muted-foreground">
                    {isFiltered
                      ? "Clear your search or turn off the key filter to see all songs."
                      : selectedPlaylist
                        ? "Drag songs onto this playlist from All songs, or drop audio files here from Finder — key, BPM, and Rekordbox waveforms are analyzed automatically."
                        : "Drop audio files anywhere in this window, browse your Mac, or sync Apple Music / iTunes."}
                  </p>
                  {isFiltered ? (
                    <Button
                      variant="outline"
                      flat
                      size="xs"
                      className="mt-1"
                      onClick={() => {
                        setSearchQuery("");
                        setHarmonicOnly(false);
                      }}
                    >
                      Show all songs
                    </Button>
                  ) : (
                    <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                      {selectedPlaylist && (
                        <Button
                          variant="outline"
                          flat
                          size="xs"
                          onClick={() => setSelectedPlaylistId(null)}
                        >
                          Browse all songs
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        flat
                        size="xs"
                        onClick={() => void triggerBrowseFiles()}
                      >
                        Choose audio files…
                      </Button>
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => void handleSyncAppleMusic()}
                      >
                        Sync Apple Music / iTunes
                      </Button>
                    </div>
                  )}
                </div>
              ) : (
                <table className="w-full table-fixed border-collapse">
                  <thead className="sticky top-0 z-10 border-b border-border bg-background/95 backdrop-blur-xs">
                    <tr className="h-9">
                      <th className="type-overline w-14 ps-4 pe-2 text-start">#</th>
                      <th className="type-overline px-2.5 text-start">Song</th>
                      <th className="type-overline hidden w-[26%] px-2.5 text-start md:table-cell">
                        Artist
                      </th>
                      <th className="type-overline w-20 px-2.5 text-end">Tempo</th>
                      <th className="type-overline w-24 ps-4 pe-2.5 text-start">Key</th>
                      <th className="type-overline hidden w-16 px-2.5 text-end sm:table-cell">
                        Length
                      </th>
                      <th className="type-overline w-14 ps-2 pe-5 text-end">Menu</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {visibleTracks.map((tr, idx) => {
                      const isLoaded = activeTrack?.id === tr.id;
                      const isBeingDragged = draggedTrack?.id === tr.id;
                      const keyEntry = tr.key ? CAMELOT_MAP[tr.key.id] : undefined;
                      const isHarmonic =
                        !isLoaded && isHarmonicCamelotMatch(tr.key?.id, activeTrack?.key?.id);

                      return (
                        <tr
                          key={tr.id}
                          onPointerDown={(e) => beginRowPointerDrag(e, tr)}
                          onClick={() => {
                            if (suppressNextRowClickRef.current) return;
                            void selectTrackForDeck(tr.id);
                          }}
                          className={cn(
                            "group/row h-11 cursor-pointer transition-colors duration-100 select-none",
                            isLoaded ? "bg-foreground/[0.05]" : "hover:bg-foreground/[0.025]",
                            isBeingDragged && "opacity-45"
                          )}
                        >
                          <td className="ps-4 pe-2 text-xs text-muted-foreground tabular-nums">
                            <div className="flex items-center gap-1.5">
                              <GripVertical
                                className="size-3.5 shrink-0 text-muted-foreground/30 opacity-0 transition-opacity group-hover/row:opacity-100"
                                aria-hidden
                              />
                              {isLoaded ? (
                                <span
                                  className="led block size-[6px]"
                                  aria-label="Loaded on player"
                                />
                              ) : (
                                <span>{idx + 1}</span>
                              )}
                            </div>
                          </td>

                          <td className="px-2.5" title={`${tr.title} — drag onto any playlist`}>
                            <div className="type-body truncate font-medium text-foreground">
                              {tr.title}
                            </div>
                            <div className="truncate text-xs text-muted-foreground md:hidden">
                              {tr.artist}
                            </div>
                          </td>

                          <td
                            className="hidden truncate px-2.5 md:table-cell"
                            title={tr.artist}
                          >
                            <span className="type-caption text-muted-foreground">{tr.artist}</span>
                          </td>

                          <td className="type-body px-2.5 text-end font-medium tabular-nums">
                            {tr.bpm.toFixed(1)}
                          </td>

                          <td className="type-caption ps-4 pe-2.5 tabular-nums">
                            {keyEntry ? (
                              <span
                                title={
                                  isHarmonic
                                    ? `${keyEntry.camelot} (${keyEntry.classic}) — auto-detected key, blends smoothly`
                                    : `${keyEntry.camelot} (${keyEntry.classic}) — auto-detected key`
                                }
                                className={cn(
                                  "inline-flex items-center gap-1.5",
                                  isLoaded || isHarmonic
                                    ? "font-medium text-foreground"
                                    : "text-muted-foreground"
                                )}
                              >
                                <span>{keyEntry.camelot}</span>
                                <span className="text-xs text-muted-foreground/80">
                                  {keyEntry.classic}
                                </span>
                                {isHarmonic && (
                                  <span
                                    className="size-1.5 shrink-0 rounded-full bg-success"
                                    aria-label="Matches current song key"
                                  />
                                )}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">–</span>
                            )}
                          </td>

                          <td className="type-caption hidden px-2.5 text-end text-muted-foreground tabular-nums sm:table-cell">
                            {formatDurationShort(tr.duration_secs)}
                          </td>

                          <td className="ps-2 pe-5 text-end" onClick={(e) => e.stopPropagation()}>
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <button
                                  type="button"
                                  aria-label={`Options for ${tr.title}`}
                                  className="inline-grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.07] hover:text-foreground aria-expanded:bg-foreground/[0.08] aria-expanded:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                                >
                                  <MoreHorizontal className="size-4" />
                                </button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" className="w-60">
                                <div className="px-2.5 pt-1.5 pb-1">
                                  <div className="type-caption truncate font-semibold text-foreground">
                                    {tr.title}
                                  </div>
                                  <div className="truncate text-xs text-muted-foreground">
                                    {tr.artist}
                                  </div>
                                </div>

                                <DropdownMenuSeparator />

                                <DropdownMenuItem
                                  onClick={() => void selectTrackForDeck(tr.id, true)}
                                >
                                  <Play className="size-3.5" />
                                  <span>Play song</span>
                                </DropdownMenuItem>

                                <DropdownMenuItem
                                  onClick={() => void handleReanalyzeTrack(tr)}
                                >
                                  <Sparkles className="size-3.5" />
                                  <span>Re-analyze key & BPM</span>
                                </DropdownMenuItem>

                                <DropdownMenuSeparator />

                                <DropdownMenuLabel>Playlists</DropdownMenuLabel>
                                {userPlaylists.map((playlist) => {
                                  const included = playlist.track_ids.includes(tr.id);
                                  return (
                                    <DropdownMenuCheckboxItem
                                      key={playlist.id}
                                      checked={included}
                                      onCheckedChange={(next) =>
                                        void handleTogglePlaylistTrack(
                                          playlist,
                                          tr.id,
                                          Boolean(next)
                                        )
                                      }
                                    >
                                      <span className="truncate">{playlist.name}</span>
                                    </DropdownMenuCheckboxItem>
                                  );
                                })}

                                <DropdownMenuSeparator />

                                <DropdownMenuLabel>Rating</DropdownMenuLabel>
                                <div className="flex items-center justify-between px-2.5 py-1.5">
                                  <div className="flex items-center gap-1">
                                    {[1, 2, 3, 4, 5].map((star) => (
                                      <button
                                        key={star}
                                        type="button"
                                        aria-label={`Rate ${star} out of 5`}
                                        onClick={() =>
                                          void handleRate(tr.id, tr.rating === star ? 0 : star)
                                        }
                                        className="grid size-6 place-items-center rounded text-muted-foreground/40 transition-colors hover:bg-muted hover:text-foreground"
                                      >
                                        <Star
                                          className={cn(
                                            "size-3.5",
                                            star <= tr.rating &&
                                              "fill-phosphor-ink text-phosphor-ink"
                                          )}
                                        />
                                      </button>
                                    ))}
                                  </div>
                                  {tr.rating > 0 && (
                                    <button
                                      type="button"
                                      onClick={() => void handleRate(tr.id, 0)}
                                      className="text-xs text-muted-foreground hover:text-foreground"
                                    >
                                      Clear
                                    </button>
                                  )}
                                </div>

                                {needsCdjConversion(tr) && (
                                  <>
                                    <DropdownMenuSeparator />
                                    <p className="px-2.5 py-1.5 text-xs leading-[1.45] text-pretty text-muted-foreground">
                                      High-resolution studio file — automatically converted for
                                      older club players when you export to USB.
                                    </p>
                                  </>
                                )}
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

        {/* EXPORT TO USB & REKORDBOX DIALOG */}
        <Dialog open={showUsbDialog} onOpenChange={setShowUsbDialog}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Export to USB</DialogTitle>
              <DialogDescription>
                Writes Rekordbox-ready playlists, auto-detected keys, beatgrids, jump points, and
                3-band waveforms for any CDJ, XDJ, or Opus-Quad player.
              </DialogDescription>
            </DialogHeader>

            <div className="flex flex-col gap-2">
              <span className="type-overline">Choose USB drive</span>
              {usbVolumes.length === 0 ? (
                <p className="type-caption rounded-xl bg-well px-3.5 py-4 text-center text-muted-foreground">
                  No USB drives detected. Plug in a drive and reopen this window.
                </p>
              ) : (
                <div
                  role="radiogroup"
                  aria-label="Choose USB drive"
                  className="overflow-hidden rounded-xl bg-well shadow-(--well-shadow)"
                >
                  {usbVolumes.map((v) => {
                    const selected = usbTarget?.path === v.path;
                    return (
                      <button
                        key={v.path}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        disabled={usbBusy || auditBusy}
                        onClick={() => chooseUsbTarget(v)}
                        className="flex h-11 w-full items-center gap-3 border-t border-border px-3.5 text-start transition-colors outline-none first:border-t-0 hover:bg-foreground/[0.03] focus-visible:bg-foreground/[0.05]"
                      >
                        <span
                          className={cn(
                            "size-2 shrink-0 rounded-full",
                            selected ? "led" : "bg-foreground/15"
                          )}
                        />
                        <HardDrive
                          className={cn(
                            "size-4 shrink-0",
                            selected ? "text-foreground" : "text-muted-foreground"
                          )}
                        />
                        <span
                          className={cn(
                            "type-body flex-1 truncate",
                            selected ? "font-semibold text-foreground" : "text-muted-foreground"
                          )}
                        >
                          {v.name}
                        </span>
                        <span
                          className={cn(
                            "type-caption shrink-0",
                            selected ? "font-medium text-phosphor-ink" : "text-muted-foreground"
                          )}
                        >
                          {selected ? "Selected" : "Ready"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex flex-col gap-2">
              <span className="type-overline">Player compatibility</span>
              <div className="flex items-center justify-between gap-4 rounded-xl border border-border bg-card/60 px-3.5 py-3">
                <div className="min-w-0">
                  <div className="type-body font-medium">Support older club players</div>
                  <p className="type-caption text-muted-foreground">
                    Automatically converts hi-res songs so every track plays on older CDJs too.
                  </p>
                </div>
                <Switch
                  aria-label="Support older club players"
                  checked={convertForOlderPlayers}
                  onCheckedChange={setConvertForOlderPlayers}
                  className="shrink-0 data-[on=true]:bg-phosphor"
                />
              </div>
            </div>

            {(exportReport || healthReport) && (
              <div className="flex flex-col gap-2" aria-live="polite">
                {exportReport && (
                  <StatusReadout
                    ok
                    title={`Ready to play — ${exportReport.tracks_exported} songs and ${exportReport.playlists_exported} playlists`}
                    detail={`${exportReport.elapsed_ms} ms`}
                  />
                )}
                {healthReport && (
                  <StatusReadout
                    ok={healthReport.healthy}
                    title={
                      healthReport.healthy
                        ? "USB drive is healthy — all songs verified"
                        : `${healthReport.issues.length} problem(s) found on drive`
                    }
                    detail={`${healthReport.pdb_tracks} songs`}
                  />
                )}
                {healthReport?.issues.slice(0, 4).map((issue) => (
                  <p key={issue} className="type-caption ps-3 text-muted-foreground">
                    {issue}
                  </p>
                ))}
              </div>
            )}

            <DialogFooter className="mt-1 flex-row flex-wrap items-center justify-between gap-2 sm:justify-between">
              <div className="flex items-center gap-1.5">
                <Button
                  variant="outline"
                  flat
                  size="sm"
                  className="h-8 px-3 text-[0.8125rem]"
                  loading={auditBusy}
                  disabled={!usbTarget || usbBusy}
                  onClick={handleRunUsbAudit}
                >
                  Check USB
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 px-2.5 text-[0.8125rem]"
                  onClick={() => void handleExportRekordboxXml()}
                >
                  Save Rekordbox XML
                </Button>
              </div>
              <Button
                flat
                size="sm"
                className="h-8 px-4 text-[0.8125rem]"
                loading={usbBusy}
                disabled={!usbTarget || auditBusy}
                onClick={handleRunUsbExport}
              >
                Export to USB
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* ADD MUSIC / APPLE MUSIC / REKORDBOX IMPORT DIALOG */}
        <Dialog open={showImportDialog} onOpenChange={setShowImportDialog}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Add music</DialogTitle>
              <DialogDescription>
                Every imported song is automatically analyzed for musical key, BPM, beatgrid, and
                Rekordbox CDJ waveforms.
              </DialogDescription>
            </DialogHeader>

            {/* 1. Drag & Drop or Native File Picker */}
            <div className="flex flex-col gap-2">
              <span className="type-overline">Audio files & folders</span>
              <button
                type="button"
                onClick={() => void triggerBrowseFiles()}
                className="flex flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-border-strong bg-well px-4 py-4 text-center transition-colors hover:bg-foreground/[0.04]"
              >
                <span className="type-body font-medium text-foreground">
                  Browse songs on your Mac…
                </span>
                <span className="type-caption text-muted-foreground">
                  Or drag & drop WAV, AIFF, FLAC, MP3, or M4A anywhere into Ferrite
                </span>
              </button>

              <form onSubmit={handleImportAudio} className="flex gap-2">
                <Input
                  id="import-audio"
                  aria-label="Or paste file location"
                  placeholder="Or paste a file location…"
                  value={importAudioInput}
                  onChange={(e) => setImportAudioInput(e.target.value)}
                  className="text-base sm:text-[0.875rem]"
                />
                <Button
                  type="submit"
                  variant="outline"
                  flat
                  disabled={!importAudioInput.trim()}
                  className="shrink-0 px-3.5 text-[0.8125rem]"
                >
                  Add
                </Button>
              </form>
            </div>

            <div className="h-px bg-border" />

            {/* 2. Connect Apple Music / iTunes */}
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="type-body font-medium">Apple Music / iTunes</div>
                <p className="type-caption text-muted-foreground">
                  Import your local songs and playlists and auto-detect their keys & BPM.
                </p>
              </div>
              <Button
                variant="outline"
                flat
                size="sm"
                loading={appleSyncBusy}
                onClick={() => void handleSyncAppleMusic()}
                className="shrink-0 px-3 text-[0.8125rem]"
              >
                Sync library
              </Button>
            </div>

            <div className="h-px bg-border" />

            {/* 3. Rekordbox or iTunes XML */}
            <form onSubmit={handleImportXml} className="flex flex-col gap-2">
              <label htmlFor="import-xml" className="type-overline">
                Rekordbox or iTunes XML
              </label>
              <div className="flex gap-2">
                <Input
                  id="import-xml"
                  placeholder="/Users/alex/Documents/rekordbox.xml"
                  value={importXmlInput}
                  onChange={(e) => setImportXmlInput(e.target.value)}
                  className="text-base sm:text-[0.875rem]"
                />
                <Button
                  type="submit"
                  variant="outline"
                  flat
                  disabled={!importXmlInput.trim()}
                  className="shrink-0 px-3.5 text-[0.8125rem]"
                >
                  Import
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      </div>
    </MotionConfig>
  );
};
