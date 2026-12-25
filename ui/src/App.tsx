import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { motion, MotionConfig } from "motion/react";
import { toast } from "sonner";
import {
  ArrowUpDown,
  Check,
  ChevronRight,
  Disc3,
  Folder,
  GripVertical,
  HardDrive,
  Link2,
  ListMusic,
  Minus,
  Moon,
  MoreHorizontal,
  Music2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Star,
  Sun,
  Tag,
  Trash2,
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
import { SettingsView } from "./SettingsView";
import {
  CAMELOT_MAP,
  COLOR_ID_MAP,
  DEFAULT_STUDIO_SETTINGS,
  isHarmonicCamelotMatch,
  type PlaylistNode,
  type StudioSettings,
  type Track,
  type TrackColorName,
  type TrackMatch,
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

type SortColumn = "default" | "title" | "artist" | "bpm" | "key" | "duration";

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

function camelotWheelRank(keyId?: number | null): number {
  if (!keyId) return 999;
  const num = ((keyId - 1) % 12) + 1;
  const maj = keyId > 12 ? 1 : 0;
  return num * 2 + maj;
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
  count?: number;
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
      {(count !== undefined || isDropHover) && (
        <span className="relative z-10 text-xs font-medium text-muted-foreground tabular-nums">
          {isDropHover ? "+1" : count}
        </span>
      )}
    </button>
  );
}

function RowCheckbox({
  checked,
  indeterminate,
  ariaLabel,
  onClick,
}: {
  checked: boolean;
  indeterminate?: boolean;
  ariaLabel: string;
  onClick: (e: React.MouseEvent) => void;
}) {
  const active = checked || indeterminate;
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={indeterminate ? "mixed" : checked}
      aria-label={ariaLabel}
      onClick={onClick}
      className={cn(
        "grid size-4 shrink-0 place-items-center rounded-[4px] border transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        active
          ? "border-phosphor bg-phosphor text-white"
          : "border-border-strong bg-background/60 text-transparent hover:border-foreground/45"
      )}
    >
      {indeterminate ? (
        <Minus className="size-2.5 stroke-[3]" />
      ) : (
        <Check className="size-2.5 stroke-[3]" />
      )}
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
  const [studioSettings, setStudioSettings] = useState<StudioSettings>(DEFAULT_STUDIO_SETTINGS);
  const [activeView, setActiveView] = useState<"studio" | "settings">("studio");
  const [tracks, setTracks] = useState<Track[]>([]);
  const [playlists, setPlaylists] = useState<PlaylistNode[]>([]);
  const [trackMatches, setTrackMatches] = useState<TrackMatch[]>([]);
  const [usbVolumes, setUsbVolumes] = useState<UsbVolumeCandidate[]>([]);
  const [activeTrack, setActiveTrack] = useState<Track | null>(null);

  // Navigation & additive filters
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<number | null>(null);
  const [collapsedFolders, setCollapsedFolders] = useState<Record<number, boolean>>({});
  const [harmonicOnly, setHarmonicOnly] = useState(false);
  const [pairedOrRelatedOnly, setPairedOrRelatedOnly] = useState(false);
  const [includedFilterTags, setIncludedFilterTags] = useState<string[]>([]);
  const [excludedFilterTags, setExcludedFilterTags] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [sortCol, setSortCol] = useState<SortColumn>("default");
  const [sortAsc, setSortAsc] = useState(true);

  // Deck A (primary 120fps imperative playhead)
  const [deck] = useState(() => new DeckAudio());
  const [isPlaying, setIsPlaying] = useState(false);
  const [pitchPct, setPitchPct] = useState(0);
  const [quantizeSnap, setQuantizeSnap] = useState(true);
  const [activeLoop, setActiveLoop] = useState<LoopRange | null>(null);

  // Deck B (free controller-free 2-Deck Transition Tester — hidden until opened)
  const [deckB] = useState(() => new DeckAudio());
  const [showBlendDeck, setShowBlendDeck] = useState(false);
  const [blendTrack, setBlendTrack] = useState<Track | null>(null);
  const [isPlayingB, setIsPlayingB] = useState(false);
  const [pitchPctB, setPitchPctB] = useState(0);
  const [crossfader, setCrossfader] = useState(0.5); // 0 = Deck A, 0.5 = Both, 1 = Deck B

  // Dialogs & Popovers
  const [showUsbDialog, setShowUsbDialog] = useState(false);
  const [showImportDialog, setShowImportDialog] = useState(false);
  const [cratePopoverOpen, setCratePopoverOpen] = useState(false);
  const [newCrateMode, setNewCrateMode] = useState<"playlist" | "smart" | "folder">("playlist");
  const [newCrateName, setNewCrateName] = useState("");
  const [smartReqTags, setSmartReqTags] = useState<string[]>([]);
  const [smartBpmMin, setSmartBpmMin] = useState("");
  const [smartBpmMax, setSmartBpmMax] = useState("");
  const [smartMinRating, setSmartMinRating] = useState(0);

  const [customTagInput, setCustomTagInput] = useState("");
  const [batchNewTagInput, setBatchNewTagInput] = useState("");

  // USB export & health state
  const [usbTarget, setUsbTarget] = useState<UsbVolumeCandidate | null>(null);
  const [convertForOlderPlayers, setConvertForOlderPlayers] = useState(true);
  const [matchUsbLoudness, setMatchUsbLoudness] = useState(true);
  const [usbBusy, setUsbBusy] = useState(false);
  const [auditBusy, setAuditBusy] = useState(false);
  const [exportReport, setExportReport] = useState<UsbExportReport | null>(null);
  const [healthReport, setHealthReport] = useState<UsbHealthReport | null>(null);

  // Multi-song selection (Cmd/Ctrl+Click or Shift+Click — zero checkboxes at rest!) & Tap Tempo
  const [selectedTrackIds, setSelectedTrackIds] = useState<number[]>([]);
  const lastClickedTrackIdRef = useRef<number | null>(null);
  const tapTimesRef = useRef<number[]>([]);

  // Import & library maintenance state
  const [importAudioInput, setImportAudioInput] = useState("");
  const [importXmlInput, setImportXmlInput] = useState("");
  const [analyzingStatus, setAnalyzingStatus] = useState<string | null>(null);
  const [appleSyncBusy, setAppleSyncBusy] = useState(false);
  const [maintainBusy, setMaintainBusy] = useState(false);

  // Drag-and-drop state
  const [isExternalFileDrag, setIsExternalFileDrag] = useState(false);
  const [draggedTrack, setDraggedTrack] = useState<Track | null>(null);
  const [hoverDropPlaylistId, setHoverDropPlaylistId] = useState<number | null>(null);
  const [hoverDropPlaylistName, setHoverDropPlaylistName] = useState<string | null>(null);
  const [hoverDropDeck, setHoverDropDeck] = useState<"A" | "B" | null>(null);
  const dragChipRef = useRef<HTMLDivElement>(null);
  const suppressNextRowClickRef = useRef(false);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const audioFilePickerRef = useRef<HTMLInputElement>(null);
  const timecodeRef = useRef<HTMLSpanElement>(null);
  const remainingRef = useRef<HTMLSpanElement>(null);
  const nextCueBarsRef = useRef<HTMLSpanElement>(null);
  const nextCueNameRef = useRef<HTMLSpanElement>(null);
  const timecodeBRef = useRef<HTMLSpanElement>(null);
  const activeTrackRef = useRef<Track | null>(null);
  activeTrackRef.current = activeTrack;

  const deckRequestRef = useRef(0);
  const deckBRequestRef = useRef(0);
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
    if (fresh.settings) setStudioSettings(fresh.settings);
    setTracks(fresh.tracks);
    setPlaylists(fresh.playlists);
    setTrackMatches(fresh.track_matches ?? []);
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
        if (payload.settings) {
          setStudioSettings(payload.settings);
          setQuantizeSnap(payload.settings.quantize_snap_default);
          setConvertForOlderPlayers(payload.settings.usb_convert_for_older_cdjs);
          setMatchUsbLoudness(payload.settings.usb_match_loudness);
        }
        setTracks(payload.tracks);
        setPlaylists(payload.playlists);
        setTrackMatches(payload.track_matches ?? []);
        setUsbVolumes(payload.usb_volumes);
        if (payload.active_track) setActiveTrack(payload.active_track);
      })
      .catch((err) => toast.error(`Unable to open library: ${String(err)}`));
  }, []);

  useEffect(() => {
    deck.setHeadroomEnabled(studioSettings.preview_headroom_match);
    deckB.setHeadroomEnabled(studioSettings.preview_headroom_match);
  }, [deck, deckB, studioSettings.preview_headroom_match]);

  const handleUpdateStudioSettings = async (next: StudioSettings) => {
    const saved = await FerriteApi.saveStudioSettings(next);
    setStudioSettings(saved);
    setQuantizeSnap(saved.quantize_snap_default);
    setConvertForOlderPlayers(saved.usb_convert_for_older_cdjs);
    setMatchUsbLoudness(saved.usb_match_loudness);
  };

  const handleGlobalRenameOrDeleteTag = async (oldName: string, newName: string | null) => {
    const saved = await FerriteApi.renameOrDeleteTag(oldName, newName);
    setStudioSettings(saved);
    const fresh = await refreshLibraryState(false);
    if (activeTrack) {
      const refreshedActive = fresh.tracks.find((t) => t.id === activeTrack.id);
      if (refreshedActive) {
        setActiveTrack((prev) =>
          prev ? { ...refreshedActive, waveform: prev.waveform } : refreshedActive
        );
      }
    }
  };

  useEffect(() => {
    deck.onStop = () => setIsPlaying(false);
    deck.onAutoLoopLatch = (latched) => {
      setActiveLoop(latched);
      toast("Safe end loop engaged");
    };
    deck.onError = (message) => toast.error(message);

    deckB.onStop = () => setIsPlayingB(false);
    deckB.onError = (message) => toast.error(message);

    return () => {
      deck.dispose();
      deckB.dispose();
    };
  }, [deck, deckB]);

  useEffect(() => {
    if (activeTrack) deck.setTrack(activeTrack);
  }, [deck, activeTrack]);

  useEffect(() => {
    if (blendTrack) deckB.setTrack(blendTrack);
  }, [deckB, blendTrack]);

  useEffect(() => {
    deck.setPitch(pitchPct);
  }, [deck, pitchPct]);

  useEffect(() => {
    deckB.setPitch(pitchPctB);
  }, [deckB, pitchPctB]);

  useEffect(() => {
    deck.loop = activeLoop;
  }, [deck, activeLoop]);

  // Equal-power crossfader when 2-Deck Transition Tester is open; full gain on Deck A when closed.
  useEffect(() => {
    if (!showBlendDeck) {
      deck.setVolume(1);
      deckB.pause();
      setIsPlayingB(false);
      return;
    }
    const angle = crossfader * (Math.PI / 2);
    deck.setVolume(Math.cos(angle));
    deckB.setVolume(Math.sin(angle));
  }, [deck, deckB, showBlendDeck, crossfader]);

  // Imperative 120fps Timecode + CDJ Memory-Cue Bar Countdown (zero React state churn!)
  useEffect(() => {
    const { clock } = deck;
    let shownTime = "";
    let shownRemaining = "";
    let shownBars = "";
    let shownCueLabel = "";

    const renderReadout = (ms: number) => {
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

      const tr = activeTrackRef.current;
      if (tr && tr.cues.length > 0 && tr.bpm > 20) {
        // Prioritize CDJ Memory Cues (hot_cue === 0) ahead of playhead, fallback to any upcoming marker
        let nextMem: Track["cues"][number] | null = null;
        let nextAny: Track["cues"][number] | null = null;
        for (const c of tr.cues) {
          if (c.time_ms > ms + 120) {
            if (c.hot_cue === 0 && (!nextMem || c.time_ms < nextMem.time_ms)) {
              nextMem = c;
            }
            if (!nextAny || c.time_ms < nextAny.time_ms) {
              nextAny = c;
            }
          }
        }
        const target = nextMem ?? nextAny;
        if (target) {
          const barMs = (60000 / tr.bpm) * 4;
          const barsLeft = Math.max(0, (target.time_ms - ms) / barMs);
          const barsTxt =
            barsLeft >= 10 ? `${Math.round(barsLeft)} bars` : `${barsLeft.toFixed(1)} bars`;
          const labelTxt =
            target.comment ||
            (target.hot_cue > 0 ? `Point ${String.fromCharCode(64 + target.hot_cue)}` : "Bookmark");
          if (barsTxt !== shownBars && nextCueBarsRef.current) {
            shownBars = barsTxt;
            nextCueBarsRef.current.textContent = barsTxt;
          }
          if (labelTxt !== shownCueLabel && nextCueNameRef.current) {
            shownCueLabel = labelTxt;
            nextCueNameRef.current.textContent = labelTxt;
          }
          return;
        }
      }
      if (shownBars !== "—" && nextCueBarsRef.current) {
        shownBars = "—";
        nextCueBarsRef.current.textContent = "—";
      }
      if (shownCueLabel !== "Next marker" && nextCueNameRef.current) {
        shownCueLabel = "Next marker";
        nextCueNameRef.current.textContent = "Next marker";
      }
    };

    renderReadout(clock.ms);
    return clock.subscribe(renderReadout);
  }, [deck, activeView, activeTrack]);

  useEffect(() => {
    const { clock } = deckB;
    let shown = "";
    const renderTimeB = (ms: number) => {
      const time = formatTimecode(ms);
      if (time !== shown && timecodeBRef.current) {
        shown = time;
        timecodeBRef.current.textContent = time;
      }
    };
    renderTimeB(clock.ms);
    return clock.subscribe(renderTimeB);
  }, [deckB, activeView, showBlendDeck, blendTrack]);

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

  // Browser HTML5 file drag-and-drop listener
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
        if (latest) setActiveTrack(latest);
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

  const togglePlayB = () => {
    if (!blendTrack) return;
    if (deckB.clock.playing) deckB.pause();
    else deckB.play();
    setIsPlayingB(deckB.clock.playing);
  };

  const returnToStartB = () => {
    deckB.pause();
    setIsPlayingB(false);
    deckB.seek(blendTrack?.first_beat_ms ?? 0);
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

  const loadTrackOnBlendDeck = async (trackId: number, autoSyncTempo = true) => {
    const request = ++deckBRequestRef.current;
    setShowBlendDeck(true);
    try {
      const full = await FerriteApi.loadDeckTrack(trackId);
      if (request !== deckBRequestRef.current) return;
      setBlendTrack(full);
      if (autoSyncTempo && activeTrack && full.bpm > 20) {
        const targetBpm = activeTrack.bpm * (1 + pitchPct / 100);
        const neededPct = ((targetBpm / full.bpm) - 1) * 100;
        if (Math.abs(neededPct) <= 16) {
          setPitchPctB(Number(neededPct.toFixed(2)));
        } else {
          setPitchPctB(0);
        }
      }
    } catch (err) {
      toast.error(`Unable to load Deck B song: ${String(err)}`);
    }
  };

  const handleOpenBlendTester = () => {
    if (showBlendDeck) {
      setShowBlendDeck(false);
      return;
    }
    setShowBlendDeck(true);
    if (!blendTrack) {
      // Pick the first paired song or harmonically matching song so Deck B is immediately useful!
      const partnerId = trackMatches
        .map((m) =>
          m.track_a_id === activeTrack?.id
            ? m.track_b_id
            : m.track_b_id === activeTrack?.id
              ? m.track_a_id
              : null
        )
        .find((id): id is number => id !== null);
      const fallback =
        tracks.find((t) => t.id === partnerId) ??
        tracks.find(
          (t) =>
            t.id !== activeTrack?.id && isHarmonicCamelotMatch(t.key?.id, activeTrack?.key?.id)
        ) ??
        tracks.find((t) => t.id !== activeTrack?.id);
      if (fallback) {
        void loadTrackOnBlendDeck(fallback.id, true);
      }
    }
  };

  const handleSyncDeckBTempo = () => {
    if (!activeTrack || !blendTrack || blendTrack.bpm <= 20) return;
    const masterEffective = activeTrack.bpm * (1 + pitchPct / 100);
    const needed = ((masterEffective / blendTrack.bpm) - 1) * 100;
    const clamped = Math.max(-16, Math.min(16, Number(needed.toFixed(2))));
    setPitchPctB(clamped);
    toast(`Matched Deck B to ${masterEffective.toFixed(1)} BPM`);
  };

  const syncUpdatedTrack = async (updated: Track, refreshSmartLists = false) => {
    setActiveTrack((prev) =>
      prev?.id === updated.id ? { ...updated, waveform: prev.waveform ?? updated.waveform } : prev
    );
    setBlendTrack((prev) =>
      prev?.id === updated.id ? { ...updated, waveform: prev.waveform ?? updated.waveform } : prev
    );
    setTracks((prev) =>
      prev.map((t) => (t.id === updated.id ? { ...updated, waveform: t.waveform } : t))
    );
    if (refreshSmartLists) {
      const fresh = await FerriteApi.bootstrap();
      setPlaylists(fresh.playlists);
    }
  };

  // Pointer-driven 120fps Song Row Drag -> Playlist or Deck A / Deck B
  const beginRowPointerDrag = (e: React.PointerEvent<HTMLElement>, tr: Track) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button, [role='menuitem']")) return;

    const startX = e.clientX;
    const startY = e.clientY;
    let active = false;
    let targetPlId: number | null = null;
    let targetPlName: string | null = null;
    let targetDeck: "A" | "B" | null = null;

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
      const deckBEl = hit?.closest<HTMLElement>("[data-drop-deck='B']");
      const deckAEl = hit?.closest<HTMLElement>("[data-drop-deck='A']");

      const nextPlId = plEl ? Number(plEl.dataset.dropPlaylistId) : null;
      const nextPlName = plEl?.dataset.dropPlaylistName ?? null;
      const nextDeck: "A" | "B" | null =
        nextPlId !== null ? null : deckBEl ? "B" : deckAEl ? "A" : null;

      if (nextPlId !== targetPlId) {
        targetPlId = nextPlId;
        targetPlName = nextPlName;
        setHoverDropPlaylistId(nextPlId);
        setHoverDropPlaylistName(nextPlName);
      }
      if (nextDeck !== targetDeck) {
        targetDeck = nextDeck;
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
      const droppedDeck = targetDeck;

      setDraggedTrack(null);
      setHoverDropPlaylistId(null);
      setHoverDropPlaylistName(null);
      setHoverDropDeck(null);

      setTimeout(() => {
        suppressNextRowClickRef.current = false;
      }, 40);

      if (droppedPlId !== null) {
        const dragIds =
          selectedTrackIds.includes(tr.id) && selectedTrackIds.length > 1
            ? selectedTrackIds
            : [tr.id];
        let nextPls = playlists;
        for (const tid of dragIds) {
          nextPls = await FerriteApi.addTrackToCrate(droppedPlId, tid);
        }
        setPlaylists(nextPls);
        toast.success(
          dragIds.length > 1
            ? `Added ${dragIds.length} songs to ${droppedPlName ?? "playlist"}`
            : `Added “${tr.title}” to ${droppedPlName ?? "playlist"}`
        );
      } else if (droppedDeck === "B") {
        await loadTrackOnBlendDeck(tr.id, true);
      } else if (droppedDeck === "A") {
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
      await syncUpdatedTrack(await FerriteApi.deleteCuePoint(activeTrack.id, existing.id));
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
    await syncUpdatedTrack(updated);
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
      comment: asFourBeatLoop ? "4-beat" : "Marker",
      color_id: asFourBeatLoop ? COLOR_ID_MAP.Orange : COLOR_ID_MAP.Aqua,
      loop_beats: asFourBeatLoop ? 4 : 0,
    });
    await syncUpdatedTrack(updated);
    toast(
      asFourBeatLoop
        ? `Looping 4 beats from ${formatTimecode(startMs)}`
        : `Saved CDJ bookmark at ${formatTimecode(startMs)}`
    );
  };

  const hasSafeEndLoop = useMemo(
    () => Boolean(activeTrack?.cues.some((c) => c.is_loop && c.is_active_loop)),
    [activeTrack]
  );

  const handleToggleSafeEndLoop = async () => {
    if (!activeTrack) return;
    const existing = activeTrack.cues.find((c) => c.is_loop && c.is_active_loop);
    if (existing) {
      const updated = await FerriteApi.deleteCuePoint(activeTrack.id, existing.id);
      await syncUpdatedTrack(updated);
      toast("Removed safe end loop");
      return;
    }
    const beatMs = 60000 / Math.max(60, activeTrack.bpm);
    const totalMs = Math.max(4000, activeTrack.duration_secs * 1000);
    // If playhead is in the last 25% of track, place it at playhead; otherwise 16 beats before end
    const nearEnd = deck.clock.ms > totalMs * 0.72 && deck.clock.ms + beatMs * 4 < totalMs;
    const startMs = nearEnd
      ? snapToBeatGrid(deck.clock.ms)
      : snapToBeatGrid(Math.max(activeTrack.first_beat_ms, totalMs - beatMs * 16));
    const endMs = Math.round(startMs + beatMs * 4);

    const updated = await FerriteApi.setCuePoint({
      track_id: activeTrack.id,
      hot_cue: 0,
      time_ms: startMs,
      loop_end_ms: endMs,
      comment: "SAFE END LOOP",
      color_id: COLOR_ID_MAP.Red,
      loop_beats: 4,
      is_active_loop: true,
    });
    await syncUpdatedTrack(updated);
    toast(`Safe end loop set at ${formatTimecode(startMs)} — auto-loops on CDJs`);
  };

  const handleAutoPhraseMarkers = async () => {
    if (!activeTrack) return;
    const updated = await FerriteApi.autoPhraseCues(activeTrack.id, true);
    await syncUpdatedTrack(updated);
    toast.success("Placed phrase bookmarks and safe end loop");
  };

  const handleToggleTrackTag = async (tr: Track, tag: string) => {
    const exists = tr.tags.some((t) => t.toLowerCase() === tag.toLowerCase());
    const next = exists
      ? tr.tags.filter((t) => t.toLowerCase() !== tag.toLowerCase())
      : [...tr.tags, tag];
    const updated = await FerriteApi.setTrackTags(tr.id, next);
    await syncUpdatedTrack(updated, true);
  };

  const ensureTagSavedInSettings = async (tag: string) => {
    const clean = tag.trim();
    if (!clean) return;
    const exists = studioSettings.tag_categories.some((c) =>
      c.tags.some((t) => t.toLowerCase() === clean.toLowerCase())
    );
    if (exists) return;
    const nextCats =
      studioSettings.tag_categories.length > 0
        ? studioSettings.tag_categories.map((c, idx) =>
            idx === 0 ? { ...c, tags: [...c.tags, clean] } : c
          )
        : [{ id: "custom", name: "Custom", tags: [clean] }];
    const saved = await FerriteApi.saveStudioSettings({
      ...studioSettings,
      tag_categories: nextCats,
    });
    setStudioSettings(saved);
  };

  const handleAddCustomTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTrack || !customTagInput.trim()) return;
    const clean = customTagInput.trim();
    setCustomTagInput("");
    await ensureTagSavedInSettings(clean);
    if (activeTrack.tags.some((t) => t.toLowerCase() === clean.toLowerCase())) return;
    const updated = await FerriteApi.setTrackTags(activeTrack.id, [...activeTrack.tags, clean]);
    await syncUpdatedTrack(updated, true);
  };

  const handleToggleTrackPair = async (partnerTrack: Track) => {
    if (!activeTrack || activeTrack.id === partnerTrack.id) return;
    const lo = Math.min(activeTrack.id, partnerTrack.id);
    const hi = Math.max(activeTrack.id, partnerTrack.id);
    const wasPaired = trackMatches.some((m) => m.track_a_id === lo && m.track_b_id === hi);
    const nextMatches = await FerriteApi.toggleTrackMatch(activeTrack.id, partnerTrack.id);
    setTrackMatches(nextMatches);
    toast(
      wasPaired
        ? `Unpaired “${partnerTrack.title}”`
        : `Paired “${activeTrack.title}” ↔ “${partnerTrack.title}” for CDJ matching`
    );
  };

  const handleTapTempo = async () => {
    if (!activeTrack) return;
    const now = performance.now();
    const recent = tapTimesRef.current.filter((t) => now - t < 2400);
    recent.push(now);
    tapTimesRef.current = recent.slice(-8);
    if (tapTimesRef.current.length < 3) {
      toast("Keep tapping on the beat…");
      return;
    }
    const intervals: number[] = [];
    for (let i = 1; i < tapTimesRef.current.length; i++) {
      intervals.push(tapTimesRef.current[i] - tapTimesRef.current[i - 1]);
    }
    const avgMs = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    const tappedBpm = Number(Math.max(55, Math.min(210, 60000 / avgMs)).toFixed(1));
    const updated = await FerriteApi.updateTrackPrep({
      track_id: activeTrack.id,
      bpm: tappedBpm,
    });
    await syncUpdatedTrack(updated, true);
  };

  const handleBatchToggleTag = async (tag: string) => {
    if (selectedTrackIds.length === 0) return;
    const selectedSongs = tracks.filter((t) => selectedTrackIds.includes(t.id));
    const allHaveTag =
      selectedSongs.length > 0 &&
      selectedSongs.every((t) => t.tags.some((tg) => tg.toLowerCase() === tag.toLowerCase()));

    for (const tr of selectedSongs) {
      const nextTags = allHaveTag
        ? tr.tags.filter((tg) => tg.toLowerCase() !== tag.toLowerCase())
        : tr.tags.some((tg) => tg.toLowerCase() === tag.toLowerCase())
          ? tr.tags
          : [...tr.tags, tag];
      const updated = await FerriteApi.setTrackTags(tr.id, nextTags);
      if (activeTrack?.id === tr.id) setActiveTrack(updated);
    }
    await refreshLibraryState(false);
    toast.success(
      allHaveTag
        ? `Removed “${tag}” from ${selectedTrackIds.length} ${selectedTrackIds.length === 1 ? "song" : "songs"}`
        : `Tagged ${selectedTrackIds.length} ${selectedTrackIds.length === 1 ? "song" : "songs"} with “${tag}”`
    );
  };

  const handleBatchCreateAndApplyTag = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = batchNewTagInput.trim();
    if (!clean || selectedTrackIds.length === 0) return;
    setBatchNewTagInput("");
    await ensureTagSavedInSettings(clean);
    await handleBatchToggleTag(clean);
  };

  const handleBatchAddToPlaylist = async (playlist: PlaylistNode) => {
    if (selectedTrackIds.length === 0) return;
    let latest = playlists;
    for (const id of selectedTrackIds) {
      latest = await FerriteApi.addTrackToCrate(playlist.id, id);
    }
    setPlaylists(latest);
    toast.success(
      `Added ${selectedTrackIds.length} ${selectedTrackIds.length === 1 ? "song" : "songs"} to “${playlist.name}”`
    );
  };

  const handleBatchRemoveFromCurrentPlaylist = async () => {
    if (!selectedNode || selectedNode.is_folder || selectedNode.smart_rule) return;
    if (selectedTrackIds.length === 0) return;
    let latest = playlists;
    for (const id of selectedTrackIds) {
      latest = await FerriteApi.removeTrackFromCrate(selectedNode.id, id);
    }
    setPlaylists(latest);
    toast(`Removed ${selectedTrackIds.length} from “${selectedNode.name}”`);
    setSelectedTrackIds([]);
  };

  const handleBatchRate = async (rating: number) => {
    if (selectedTrackIds.length === 0) return;
    for (const id of selectedTrackIds) {
      const updated = await FerriteApi.updateTrackPrep({ track_id: id, rating });
      if (activeTrack?.id === id) setActiveTrack(updated);
    }
    await refreshLibraryState(false);
    toast(`Rated ${selectedTrackIds.length} ${selectedTrackIds.length === 1 ? "song" : "songs"}`);
  };

  const handleBatchDeleteTracks = async () => {
    if (selectedTrackIds.length === 0) return;
    const count = selectedTrackIds.length;
    await FerriteApi.deleteTracksBatch(selectedTrackIds);
    setSelectedTrackIds([]);
    await refreshLibraryState(activeTrack ? selectedTrackIds.includes(activeTrack.id) : false);
    toast(`Removed ${count} ${count === 1 ? "song" : "songs"} from library`);
  };

  const handleRowCheckboxClick = (trId: number, e: React.MouseEvent) => {
    e.stopPropagation();
    if (e.shiftKey && lastClickedTrackIdRef.current !== null) {
      const ids = visibleTracks.map((vt) => vt.id);
      const aIdx = ids.indexOf(lastClickedTrackIdRef.current);
      const bIdx = ids.indexOf(trId);
      if (aIdx !== -1 && bIdx !== -1) {
        const [lo, hi] = aIdx < bIdx ? [aIdx, bIdx] : [bIdx, aIdx];
        const rangeIds = ids.slice(lo, hi + 1);
        setSelectedTrackIds((prev) => Array.from(new Set([...prev, ...rangeIds])));
        lastClickedTrackIdRef.current = trId;
        return;
      }
    }
    setSelectedTrackIds((prev) =>
      prev.includes(trId) ? prev.filter((id) => id !== trId) : [...prev, trId]
    );
    lastClickedTrackIdRef.current = trId;
  };

  const handleRecoverFromCdjUsb = async (vol: UsbVolumeCandidate) => {
    setAnalyzingStatus(`Recovering playlists, cues & beatgrids from ${vol.name}…`);
    try {
      const [tc, pc] = await FerriteApi.importCdjUsb(vol.path);
      await refreshLibraryState(false);
      setShowImportDialog(false);
      toast.success(`Recovered ${tc} songs and ${pc} playlists from ${vol.name}`);
    } catch (err) {
      toast.error(`USB recovery failed: ${String(err)}`);
    } finally {
      setAnalyzingStatus(null);
    }
  };

  const handleExportFreeBackup = async () => {
    try {
      const path = await FerriteApi.exportPortableBackup();
      toast.success(`Saved free library backup to ${path}`);
    } catch (err) {
      toast.error(`Backup failed: ${String(err)}`);
    }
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
    await syncUpdatedTrack(updated, true);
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
      } else if (e.code === "KeyM") {
        void handleSetBookmarkOrLoop(false);
      } else if (/^Digit[1-8]$/.test(e.code)) {
        void handleHotCuePad(Number(e.code.slice(5)), e.shiftKey);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  // Set of track IDs explicitly paired with the loaded Deck A song
  const pairedPartnerIds = useMemo(() => {
    const ids = new Set<number>();
    if (!activeTrack) return ids;
    for (const m of trackMatches) {
      if (m.track_a_id === activeTrack.id) ids.add(m.track_b_id);
      else if (m.track_b_id === activeTrack.id) ids.add(m.track_a_id);
    }
    return ids;
  }, [trackMatches, activeTrack]);

  // Exact count of songs matching "Next up" (saved transition pairs + ±6% tempo & harmonic key)
  const nextUpCount = useMemo(() => {
    if (!activeTrack) return 0;
    const baseBpm = activeTrack.bpm * (1 + pitchPct / 100);
    return tracks.filter((t) => {
      if (t.id === activeTrack.id) return false;
      if (pairedPartnerIds.has(t.id)) return true;
      const tempoClose = Math.abs(t.bpm - baseBpm) / Math.max(60, baseBpm) <= 0.06;
      const keyOk = !activeTrack.key || isHarmonicCamelotMatch(t.key?.id, activeTrack.key.id);
      return tempoClose && keyOk;
    }).length;
  }, [tracks, activeTrack, pitchPct, pairedPartnerIds]);

  // Collect all unique tags from user-configured Settings categories + any custom tags on songs
  const allAvailableTags = useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const g of studioSettings.tag_categories) {
      for (const t of g.tags) {
        const clean = t.trim();
        if (clean && !seen.has(clean.toLowerCase())) {
          seen.add(clean.toLowerCase());
          out.push(clean);
        }
      }
    }
    for (const tr of tracks) {
      for (const t of tr.tags) {
        const low = t.trim().toLowerCase();
        if (low && !seen.has(low)) {
          seen.add(low);
          out.push(t.trim());
        }
      }
    }
    return out;
  }, [studioSettings.tag_categories, tracks]);

  // Compute aggregated song count for any folder (fixes Rekordbox's dead parent folders!)
  const folderTrackIdsMap = useMemo(() => {
    const map = new Map<number, number[]>();
    for (const folder of playlists.filter((p) => p.is_folder)) {
      const seen = new Set<number>();
      const ordered: number[] = [];
      for (const child of playlists.filter((p) => !p.is_folder && p.parent_id === folder.id)) {
        for (const tid of child.track_ids) {
          if (!seen.has(tid)) {
            seen.add(tid);
            ordered.push(tid);
          }
        }
      }
      map.set(folder.id, ordered);
    }
    return map;
  }, [playlists]);

  const selectedNode = useMemo(
    () => playlists.find((p) => p.id === selectedPlaylistId) ?? null,
    [playlists, selectedPlaylistId]
  );

  const visibleTracks = useMemo(() => {
    let list = tracks;

    if (selectedNode) {
      const ids = selectedNode.is_folder
        ? folderTrackIdsMap.get(selectedNode.id) ?? []
        : selectedNode.track_ids;
      const order = new Map(ids.map((id, idx) => [id, idx]));
      list = list
        .filter((t) => order.has(t.id))
        .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    }

    if (harmonicOnly && activeTrack?.key) {
      list = list.filter((t) => isHarmonicCamelotMatch(t.key?.id, activeTrack.key?.id));
    }

    if (pairedOrRelatedOnly && activeTrack) {
      const baseBpm = activeTrack.bpm * (1 + pitchPct / 100);
      list = list
        .filter((t) => {
          if (t.id === activeTrack.id) return false;
          if (pairedPartnerIds.has(t.id)) return true;
          const tempoClose = Math.abs(t.bpm - baseBpm) / Math.max(60, baseBpm) <= 0.06;
          const keyOk =
            !activeTrack.key || isHarmonicCamelotMatch(t.key?.id, activeTrack.key.id);
          return tempoClose && keyOk;
        })
        .sort((a, b) => {
          const ap = pairedPartnerIds.has(a.id) ? 0 : 1;
          const bp = pairedPartnerIds.has(b.id) ? 0 : 1;
          return ap - bp || Math.abs(a.bpm - baseBpm) - Math.abs(b.bpm - baseBpm);
        });
    }

    if (includedFilterTags.length > 0) {
      list = list.filter((t) =>
        includedFilterTags.every((req) =>
          t.tags.some((tg) => tg.toLowerCase() === req.toLowerCase())
        )
      );
    }

    if (excludedFilterTags.length > 0) {
      list = list.filter(
        (t) =>
          !excludedFilterTags.some((exc) =>
            t.tags.some((tg) => tg.toLowerCase() === exc.toLowerCase())
          )
      );
    }

    const q = searchQuery.trim().toLowerCase();
    if (q) {
      const tokens = q.split(/\s+/);
      list = list.filter((t) => {
        const keyEntry = t.key ? CAMELOT_MAP[t.key.id] : undefined;
        const keyTxt = keyEntry ? `${keyEntry.camelot} ${keyEntry.classic}` : "";
        const hay =
          `${t.title} ${t.artist} ${t.album} ${t.label} ${t.genre} ${keyTxt} ${t.tags.join(" ")}`.toLowerCase();
        return tokens.every((tok) => hay.includes(tok));
      });
    }

    if (sortCol !== "default") {
      const dir = sortAsc ? 1 : -1;
      list = [...list].sort((a, b) => {
        if (sortCol === "title") return a.title.localeCompare(b.title) * dir;
        if (sortCol === "artist") return a.artist.localeCompare(b.artist) * dir;
        if (sortCol === "bpm") return (a.bpm - b.bpm) * dir;
        if (sortCol === "key")
          return (camelotWheelRank(a.key?.id) - camelotWheelRank(b.key?.id) || a.bpm - b.bpm) * dir;
        if (sortCol === "duration") return (a.duration_secs - b.duration_secs) * dir;
        return 0;
      });
    }

    return list;
  }, [
    tracks,
    selectedNode,
    folderTrackIdsMap,
    harmonicOnly,
    pairedOrRelatedOnly,
    activeTrack,
    pitchPct,
    pairedPartnerIds,
    includedFilterTags,
    excludedFilterTags,
    searchQuery,
    sortCol,
    sortAsc,
  ]);

  const toggleColumnSort = (col: SortColumn) => {
    if (sortCol !== col) {
      setSortCol(col);
      setSortAsc(true);
    } else if (sortAsc) {
      setSortAsc(false);
    } else {
      setSortCol("default");
      setSortAsc(true);
    }
  };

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
        device_name: usbTarget.name || studioSettings.default_usb_name || "CLUB_USB",
        allow_flac: !convertForOlderPlayers,
        include_onelibrary: studioSettings.usb_include_onelibrary,
        selected_playlist_ids: null,
        match_usb_loudness: matchUsbLoudness,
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

    if (newCrateMode === "smart") {
      const bMin = smartBpmMin.trim() ? Number(smartBpmMin) : null;
      const bMax = smartBpmMax.trim() ? Number(smartBpmMax) : null;
      const created = await FerriteApi.createSmartCrate(name, 0, {
        required_tags: smartReqTags,
        excluded_tags: [],
        bpm_min: Number.isFinite(bMin) ? bMin : null,
        bpm_max: Number.isFinite(bMax) ? bMax : null,
        min_rating: smartMinRating > 0 ? smartMinRating : null,
        harmonic_key: null,
      });
      setPlaylists(created);
      setSmartReqTags([]);
      setSmartBpmMin("");
      setSmartBpmMax("");
      setSmartMinRating(0);
      toast(`Created smart list “${name}”`);
    } else {
      const isFolder = newCrateMode === "folder";
      const created = await FerriteApi.createCrate(name, 0, isFolder);
      setPlaylists(created);
      toast(`Created ${isFolder ? "folder" : "playlist"} “${name}”`);
    }
    setNewCrateName("");
    setCratePopoverOpen(false);
  };

  const handleSortPlaylistHarmonic = async () => {
    if (!selectedNode || selectedNode.is_folder || selectedNode.smart_rule) return;
    const updated = await FerriteApi.sortPlaylistByKeyBpm(selectedNode.id);
    setPlaylists(updated);
    setSortCol("default");
    toast.success(`Ordered “${selectedNode.name}” by Camelot key & tempo for CDJ flow`);
  };

  const handleMaintainLibrary = async (pickFolder: boolean) => {
    if (maintainBusy) return;
    setMaintainBusy(true);
    try {
      const rep = await FerriteApi.maintainLibrary(pickFolder);
      await refreshLibraryState(false);
      if (rep.relocated_tracks > 0 || rep.duplicates_merged > 0) {
        toast.success(
          `Relinked ${rep.relocated_tracks} moved songs · Merged ${rep.duplicates_merged} duplicates`
        );
      } else if (rep.missing_remaining > 0) {
        toast(`No matching audio hashes found yet (${rep.missing_remaining} still missing)`);
      } else {
        toast.success("All audio files verified — 0 broken links, 0 duplicates");
      }
    } catch (err) {
      toast.error(`Cleanup failed: ${String(err)}`);
    } finally {
      setMaintainBusy(false);
    }
  };

  const handleRate = async (trackId: number, rating: number) => {
    await syncUpdatedTrack(await FerriteApi.updateTrackPrep({ track_id: trackId, rating }), true);
  };

  const handleReanalyzeTrack = async (tr: Track, fluidBeatgrid = false) => {
    setAnalyzingStatus(
      fluidBeatgrid
        ? `Tracking fluid vinyl/live beatgrid for “${tr.title}”…`
        : `Analyzing key & BPM for “${tr.title}”…`
    );
    try {
      const analyzed = await FerriteApi.reanalyzeTrack(tr.id, fluidBeatgrid);
      setTracks((prev) => prev.map((t) => (t.id === analyzed.id ? analyzed : t)));
      if (activeTrack?.id === analyzed.id) setActiveTrack(analyzed);
      const keyLabel = analyzed.key ? CAMELOT_MAP[analyzed.key.id]?.camelot ?? "" : "";
      toast.success(
        fluidBeatgrid
          ? `Fluid beatgrid locked for “${analyzed.title}” (${analyzed.beat_grid.length || "dynamic"} beats)`
          : `Analyzed “${analyzed.title}” — ${analyzed.bpm.toFixed(1)} BPM · ${keyLabel}`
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
    const targetPl =
      selectedNode && !selectedNode.is_folder && !selectedNode.smart_rule
        ? selectedNode.id
        : null;
    if (isTauriRuntime()) {
      setAnalyzingStatus("Analyzing key, BPM & Rekordbox waveforms…");
      try {
        const [trackCount, playlistCount] = await FerriteApi.pickAndImportAudio(targetPl);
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
    const targetPl =
      selectedNode && !selectedNode.is_folder && !selectedNode.smart_rule
        ? selectedNode.id
        : null;
    setAnalyzingStatus("Analyzing key, BPM & Rekordbox waveforms…");
    try {
      let latest: Track | null = null;
      for (const file of files) {
        latest = await FerriteApi.importBrowserAudioFile(file, targetPl);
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
      if (selectedNode && !selectedNode.is_folder && !selectedNode.smart_rule) {
        await FerriteApi.addTrackToCrate(selectedNode.id, tr.id);
      }
      await refreshLibraryState(false);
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
  const effectiveBpmB = blendTrack ? blendTrack.bpm * (1 + pitchPctB / 100) : null;
  const activeKeyInfo = activeTrack?.key ? CAMELOT_MAP[activeTrack.key.id] : null;
  const blendKeyInfo = blendTrack?.key ? CAMELOT_MAP[blendTrack.key.id] : null;

  const manualPlaylists = useMemo(
    () => playlists.filter((p) => !p.is_folder && !p.smart_rule),
    [playlists]
  );
  const activeTagFilterCount = includedFilterTags.length + excludedFilterTags.length;
  const isFiltered =
    harmonicOnly ||
    pairedOrRelatedOnly ||
    activeTagFilterCount > 0 ||
    searchQuery.trim() !== "";

  const isDecksPaired = Boolean(
    activeTrack && blendTrack && pairedPartnerIds.has(blendTrack.id)
  );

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

        {/* Floating 120fps Drag Chip */}
        {draggedTrack && (
          <div
            ref={dragChipRef}
            className="pointer-events-none fixed top-0 left-0 z-[120] flex items-center gap-2 rounded-lg border border-border-strong bg-popover/95 px-3 py-1.5 shadow-xl backdrop-blur-md"
          >
            <span className="led size-1.5" />
            <span className="type-caption max-w-[200px] truncate font-semibold text-foreground">
              {selectedTrackIds.includes(draggedTrack.id) && selectedTrackIds.length > 1
                ? `${selectedTrackIds.length} songs`
                : draggedTrack.title}
            </span>
            {hoverDropPlaylistName && (
              <span className="type-caption font-medium text-phosphor-ink">
                → {hoverDropPlaylistName}
              </span>
            )}
            {hoverDropDeck === "A" && (
              <span className="type-caption font-medium text-phosphor-ink">→ Play on Deck A</span>
            )}
            {hoverDropDeck === "B" && (
              <span className="type-caption font-medium text-phosphor-ink">
                → Test blend on Deck B
              </span>
            )}
          </div>
        )}

        {/* Full-Window Finder / OS File Drag & Drop Overlay */}
        {isExternalFileDrag && (
          <div className="pointer-events-none fixed inset-3 z-[110] flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-phosphor bg-background/88 backdrop-blur-md">
            <Upload className="size-7 text-phosphor-ink" />
            <div className="type-title">
              {selectedNode && !selectedNode.is_folder && !selectedNode.smart_rule
                ? `Drop songs to analyze & add to “${selectedNode.name}”`
                : "Drop songs, folders, or XML libraries"}
            </div>
            <p className="type-caption text-muted-foreground">
              Automatically detects musical key, BPM, beatgrid, and Rekordbox CDJ waveforms
            </p>
          </div>
        )}

        {/* ZONE 1 — LEFT NAVIGATION & USB SIDEBAR */}
        <aside className="flex w-[224px] shrink-0 flex-col border-e border-border bg-sidebar lg:w-[248px]">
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
            {/* Segment A: Library, Apple Music & Settings */}
            <div className="flex flex-col gap-1">
              <div className="type-overline px-2 pb-1">Library</div>
              <NavItem
                icon={<Disc3 className="size-4" />}
                label="All songs"
                count={tracks.length}
                active={activeView === "studio" && selectedPlaylistId === null}
                onSelect={() => {
                  setActiveView("studio");
                  setSelectedPlaylistId(null);
                }}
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
              <NavItem
                icon={<Settings className="size-4" />}
                label="Settings"
                active={activeView === "settings"}
                onSelect={() => setActiveView("settings")}
              />
            </div>

            {/* Segment B: Playlists, Aggregated Folders & Smart Lists */}
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between px-2 pb-1">
                <span className="type-overline">Playlists</span>
                <Popover open={cratePopoverOpen} onOpenChange={setCratePopoverOpen}>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      className="inline-flex h-5 items-center gap-1 rounded-md px-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      aria-label="Create new playlist or smart list"
                    >
                      <Plus className="size-3" />
                      <span>New</span>
                    </button>
                  </PopoverTrigger>
                  <PopoverContent side="right" align="start" className="w-72 p-3.5">
                    <form onSubmit={handleCreatePlaylist} className="flex flex-col gap-3">
                      <div className="keywell w-full" role="group" aria-label="List type">
                        <Key
                          pressed={newCrateMode === "playlist"}
                          onClick={() => setNewCrateMode("playlist")}
                          className="flex-1"
                        >
                          Playlist
                        </Key>
                        <Key
                          pressed={newCrateMode === "smart"}
                          onClick={() => setNewCrateMode("smart")}
                          className="flex-1"
                        >
                          Smart list
                        </Key>
                        <Key
                          pressed={newCrateMode === "folder"}
                          onClick={() => setNewCrateMode("folder")}
                          className="flex-1"
                        >
                          Folder
                        </Key>
                      </div>

                      <Input
                        id="new-playlist"
                        autoFocus
                        placeholder={
                          newCrateMode === "smart"
                            ? "Peak Hypnotic 135+"
                            : newCrateMode === "folder"
                              ? "Summer Tour"
                              : "Warmup set"
                        }
                        value={newCrateName}
                        onChange={(e) => setNewCrateName(e.target.value)}
                        className="text-base sm:text-[0.875rem]"
                      />

                      {newCrateMode === "smart" && (
                        <div className="flex flex-col gap-2.5 border-t border-border pt-2.5">
                          <div className="flex flex-col gap-1.5">
                            <span className="type-overline">Auto-include songs tagged</span>
                            <div className="flex flex-wrap gap-1">
                              {allAvailableTags.slice(0, 10).map((tg) => {
                                const on = smartReqTags.includes(tg);
                                return (
                                  <button
                                    key={tg}
                                    type="button"
                                    aria-pressed={on}
                                    onClick={() =>
                                      setSmartReqTags((prev) =>
                                        on ? prev.filter((x) => x !== tg) : [...prev, tg]
                                      )
                                    }
                                    className={cn(
                                      "h-6 rounded-md border px-2 text-xs font-medium transition-colors",
                                      on
                                        ? "border-phosphor/45 bg-phosphor/12 text-phosphor-ink"
                                        : "border-border bg-card text-muted-foreground hover:text-foreground"
                                    )}
                                  >
                                    {tg}
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-2">
                            <div className="flex flex-col gap-1">
                              <span className="type-overline">Min BPM</span>
                              <Input
                                type="number"
                                placeholder="126"
                                value={smartBpmMin}
                                onChange={(e) => setSmartBpmMin(e.target.value)}
                                className="h-7 text-xs"
                              />
                            </div>
                            <div className="flex flex-col gap-1">
                              <span className="type-overline">Max BPM</span>
                              <Input
                                type="number"
                                placeholder="142"
                                value={smartBpmMax}
                                onChange={(e) => setSmartBpmMax(e.target.value)}
                                className="h-7 text-xs"
                              />
                            </div>
                          </div>

                          <div className="flex items-center justify-between">
                            <span className="type-overline">Minimum rating</span>
                            <div className="flex items-center gap-0.5">
                              {[1, 2, 3, 4, 5].map((s) => (
                                <button
                                  key={s}
                                  type="button"
                                  onClick={() =>
                                    setSmartMinRating((prev) => (prev === s ? 0 : s))
                                  }
                                  className="grid size-5 place-items-center rounded text-muted-foreground/40 hover:text-foreground"
                                >
                                  <Star
                                    className={cn(
                                      "size-3",
                                      s <= smartMinRating &&
                                        "fill-phosphor-ink text-phosphor-ink"
                                    )}
                                  />
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>
                      )}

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
                          Create
                        </Button>
                      </div>
                    </form>
                  </PopoverContent>
                </Popover>
              </div>

              {folders.map((folder) => {
                const isCollapsed = Boolean(collapsedFolders[folder.id]);
                const isFolderSelected = selectedPlaylistId === folder.id;
                const folderTotal = folderTrackIdsMap.get(folder.id)?.length ?? 0;
                const children = playlists.filter(
                  (p) => !p.is_folder && p.parent_id === folder.id
                );
                return (
                  <div key={folder.id} className="flex flex-col gap-0.5">
                    <div
                      className={cn(
                        "relative flex h-7 w-full items-center rounded-lg pe-2 transition-colors",
                        isFolderSelected
                          ? "bg-sidebar-accent font-semibold text-foreground"
                          : "text-muted-foreground hover:bg-sidebar-accent/45 hover:text-foreground"
                      )}
                    >
                      <button
                        type="button"
                        aria-label={isCollapsed ? `Expand ${folder.name}` : `Collapse ${folder.name}`}
                        aria-expanded={!isCollapsed}
                        onClick={() =>
                          setCollapsedFolders((prev) => ({
                            ...prev,
                            [folder.id]: !prev[folder.id],
                          }))
                        }
                        className="grid size-7 shrink-0 place-items-center rounded-s-lg"
                      >
                        <ChevronRight
                          className={cn(
                            "size-3.5 transition-transform duration-150",
                            !isCollapsed && "rotate-90"
                          )}
                        />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveView("studio");
                          setSelectedPlaylistId(folder.id);
                        }}
                        title={`Show all ${folderTotal} songs inside ${folder.name}`}
                        className="type-caption flex min-w-0 flex-1 items-center gap-1.5 py-1 text-start font-medium"
                      >
                        <Folder
                          className={cn(
                            "size-3.5 shrink-0",
                            activeView === "studio" && isFolderSelected && "text-phosphor-ink"
                          )}
                        />
                        <span className="flex-1 truncate">{folder.name}</span>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {folderTotal}
                        </span>
                      </button>
                    </div>

                    {!isCollapsed && children.length > 0 && (
                      <div className="ms-3.5 flex flex-col gap-0.5 border-s border-border ps-2">
                        {children.map((pl) => (
                          <NavItem
                            key={pl.id}
                            icon={
                              pl.smart_rule ? (
                                <Sparkles className="size-3.5" />
                              ) : (
                                <ListMusic className="size-3.5" />
                              )
                            }
                            label={pl.name}
                            count={pl.track_ids.length}
                            active={activeView === "studio" && selectedPlaylistId === pl.id}
                            dropPlaylistId={pl.smart_rule ? undefined : pl.id}
                            isDropHover={!pl.smart_rule && hoverDropPlaylistId === pl.id}
                            onSelect={() => {
                              setActiveView("studio");
                              setSelectedPlaylistId(pl.id);
                            }}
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
                  icon={
                    pl.smart_rule ? (
                      <Sparkles className="size-3.5" />
                    ) : (
                      <ListMusic className="size-3.5" />
                    )
                  }
                  label={pl.name}
                  count={pl.track_ids.length}
                  active={activeView === "studio" && selectedPlaylistId === pl.id}
                  dropPlaylistId={pl.smart_rule ? undefined : pl.id}
                  isDropHover={!pl.smart_rule && hoverDropPlaylistId === pl.id}
                  onSelect={() => {
                    setActiveView("studio");
                    setSelectedPlaylistId(pl.id);
                  }}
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

        {/* MAIN STUDIO WORKSPACE OR FULL SETTINGS PAGE */}
        {activeView === "settings" ? (
          <SettingsView
            settings={studioSettings}
            tracks={tracks}
            isDark={isDark}
            maintainBusy={maintainBusy}
            onSetTheme={setTheme}
            onUpdateSettings={handleUpdateStudioSettings}
            onRenameOrDeleteTag={handleGlobalRenameOrDeleteTag}
            onMaintainLibrary={() => handleMaintainLibrary(isTauriRuntime())}
            onExportBackup={handleExportFreeBackup}
            onExportRekordboxXml={handleExportRekordboxXml}
            onClose={() => setActiveView("studio")}
          />
        ) : (
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {/* ZONE 2 — PLAYER, WAVEFORM & PREP CONTROLS */}
          <section
            aria-label="Track player"
            data-drop-deck="A"
            className={cn(
              "flex shrink-0 flex-col gap-3 border-b border-border bg-card px-5 pt-3.5 pb-3 transition-shadow",
              hoverDropDeck === "A" && "ring-2 ring-inset ring-phosphor"
            )}
          >
            {/* Row 1: Song Identity & My Tag Quick-Trigger (Left) vs CDJ Countdown & Readouts (Right) */}
            <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
              <div className="min-w-0 flex-1">
                <h1 className="type-title truncate" title={activeTrack?.title}>
                  {activeTrack?.title ?? "Choose a song below"}
                </h1>
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <p className="type-caption truncate text-muted-foreground">
                    {activeTrack
                      ? [activeTrack.artist, activeTrack.label].filter(Boolean).join(" · ")
                      : "Click or drag any song here to play and set jump points"}
                  </p>

                  {activeTrack && (
                    <Popover>
                      <PopoverTrigger asChild>
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-well hover:text-foreground"
                          title="Set quick CDJ My Tags for this song"
                        >
                          <Tag className="size-3 text-phosphor-ink/85" />
                          <span>
                            {activeTrack.tags.length > 0
                              ? activeTrack.tags.join(" · ")
                              : "Add tags"}
                          </span>
                        </button>
                      </PopoverTrigger>
                      <PopoverContent align="start" className="w-72 p-3.5">
                        <div className="flex flex-col gap-3">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex flex-col gap-0.5">
                              <div className="type-body font-semibold">Tags</div>
                              <p className="type-caption text-muted-foreground">
                                Click to toggle tags on this song.
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => setActiveView("settings")}
                              className="text-xs font-medium text-phosphor-ink hover:underline"
                            >
                              Manage…
                            </button>
                          </div>

                          {studioSettings.tag_categories.map((grp) => (
                            <div key={grp.id} className="flex flex-col gap-1.5">
                              <span className="type-overline">{grp.name}</span>
                              <div className="flex flex-wrap gap-1">
                                {grp.tags.map((tg) => {
                                  const on = activeTrack.tags.some(
                                    (t) => t.toLowerCase() === tg.toLowerCase()
                                  );
                                  return (
                                    <button
                                      key={tg}
                                      type="button"
                                      aria-pressed={on}
                                      onClick={() => void handleToggleTrackTag(activeTrack, tg)}
                                      className={cn(
                                        "h-6 rounded-md border px-2 text-xs font-medium transition-colors",
                                        on
                                          ? "border-phosphor/50 bg-phosphor/12 text-phosphor-ink"
                                          : "border-border bg-card text-muted-foreground hover:text-foreground"
                                      )}
                                    >
                                      {tg}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          ))}

                          <form onSubmit={handleAddCustomTag} className="flex gap-1.5 pt-0.5">
                            <Input
                              placeholder="+ Create new tag…"
                              value={customTagInput}
                              onChange={(e) => setCustomTagInput(e.target.value)}
                              className="h-7 text-xs"
                            />
                            <Button
                              type="submit"
                              variant="outline"
                              flat
                              size="xs"
                              disabled={!customTagInput.trim()}
                            >
                              Add
                            </Button>
                          </form>
                        </div>
                      </PopoverContent>
                    </Popover>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 items-end gap-4 sm:gap-5 tabular-nums">
                {/* Live CDJ Bars-to-Next-Cue Countdown */}
                <div className="hidden flex-col items-end gap-0.5 md:flex">
                  <span ref={nextCueNameRef} className="type-overline max-w-[108px] truncate">
                    Next marker
                  </span>
                  <span
                    ref={nextCueBarsRef}
                    className="text-[0.9375rem] leading-none font-semibold text-muted-foreground"
                  >
                    —
                  </span>
                </div>

                <div className="hidden h-7 w-px bg-border md:block" aria-hidden />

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
                        {studioSettings.key_display === "musical"
                          ? activeKeyInfo.classic
                          : activeKeyInfo.camelot}
                        {studioSettings.key_display === "both" && (
                          <span className="ms-1.5 text-xs font-normal text-muted-foreground">
                            {activeKeyInfo.classic}
                          </span>
                        )}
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
            <div className={cn("oled flex", showBlendDeck ? "h-[144px]" : "h-[172px]")}>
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

              <div className="keywell" role="group" aria-label="Loop, cue, and transition tools">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Key
                      pressed={activeLoop !== null}
                      disabled={!activeTrack}
                      onClick={() => void handleSetBookmarkOrLoop(true)}
                      className="px-2.5"
                    >
                      {activeLoop ? "Exit loop" : "Loop"}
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
                  <TooltipContent>
                    Save a universal CDJ Memory Cue with bar countdown <Kbd size="sm">M</Kbd>
                  </TooltipContent>
                </Tooltip>

                <Popover>
                  <PopoverTrigger asChild>
                    <Key pressed={hasSafeEndLoop} disabled={!activeTrack} className="px-2.5">
                      Beat sync
                    </Key>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-72 p-4">
                    <div className="flex flex-col gap-3.5">
                      <div className="flex flex-col gap-0.5">
                        <div className="type-body font-semibold">Beat & phrase prep</div>
                        <p className="type-caption text-muted-foreground">
                          Align beat markers, auto-mark phrases, or set a safe outro loop.
                        </p>
                      </div>

                      <div className="flex flex-col gap-2.5 border-y border-border py-2.5">
                        <div className="flex items-center justify-between gap-3">
                          <span className="type-caption font-medium">Snap jump points to beat</span>
                          <Switch
                            aria-label="Snap jump points to beat"
                            checked={quantizeSnap}
                            onCheckedChange={setQuantizeSnap}
                            className="data-[on=true]:bg-phosphor"
                          />
                        </div>
                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="type-caption font-medium">Safe end loop</div>
                            <p className="text-[11px] text-muted-foreground">
                              Auto-loops outro on CDJs so song never runs out
                            </p>
                          </div>
                          <Switch
                            aria-label="Safe end loop"
                            checked={hasSafeEndLoop}
                            onCheckedChange={() => void handleToggleSafeEndLoop()}
                            className="shrink-0 data-[on=true]:bg-phosphor"
                          />
                        </div>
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
                            Half
                          </Key>
                          <Key
                            className="flex-1"
                            onClick={() => void handleBeatGridAdjust("double")}
                          >
                            Double
                          </Key>
                          <Key className="flex-1" onClick={() => void handleTapTempo()}>
                            Tap BPM
                          </Key>
                        </div>
                      </div>

                      <div className="flex flex-col gap-1.5 border-t border-border pt-2.5">
                        <span className="type-overline">Fast CDJ & vinyl prep</span>
                        <Button
                          variant="outline"
                          flat
                          size="xs"
                          onClick={() => void handleAutoPhraseMarkers()}
                          className="w-full justify-center"
                        >
                          Auto-mark phrases & safe end loop
                        </Button>
                        <Button
                          variant="outline"
                          flat
                          size="xs"
                          onClick={() => activeTrack && void handleReanalyzeTrack(activeTrack, true)}
                          className="w-full justify-center"
                        >
                          Fluid beatgrid (vinyl & live drums)
                        </Button>
                      </div>
                    </div>
                  </PopoverContent>
                </Popover>

                <Tooltip>
                  <TooltipTrigger asChild>
                    <Key
                      pressed={showBlendDeck}
                      disabled={!activeTrack}
                      onClick={handleOpenBlendTester}
                      className="px-2.5"
                    >
                      Test mix
                    </Key>
                  </TooltipTrigger>
                  <TooltipContent>
                    Test a 2-song transition on your laptop and save proven pairs (free — no
                    controller needed)
                  </TooltipContent>
                </Tooltip>
              </div>
            </div>

            {/* OPTIONAL DECK B — FREE 2-DECK TRANSITION TESTER & PAIR LINKER */}
            {showBlendDeck && (
              <div
                data-drop-deck="B"
                className={cn(
                  "mt-0.5 flex flex-col gap-2.5 rounded-xl border border-border bg-well p-3 transition-shadow",
                  hoverDropDeck === "B" && "ring-2 ring-phosphor"
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="type-overline rounded bg-card px-1.5 py-0.5 text-phosphor-ink">
                      Deck B
                    </span>
                    <span className="type-body truncate font-semibold">
                      {blendTrack ? blendTrack.title : "Drag any song here to test blend"}
                    </span>
                    {blendTrack && (
                      <span className="type-caption hidden truncate text-muted-foreground sm:inline">
                        {blendTrack.artist}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-3 tabular-nums">
                    {effectiveBpmB !== null && (
                      <span className="type-caption font-semibold">
                        {effectiveBpmB.toFixed(1)}{" "}
                        <span className="font-normal text-muted-foreground">BPM</span>
                      </span>
                    )}
                    {blendKeyInfo && (
                      <span className="type-caption font-semibold">
                        {blendKeyInfo.camelot}{" "}
                        <span className="font-normal text-muted-foreground">
                          {blendKeyInfo.classic}
                        </span>
                      </span>
                    )}
                    <span
                      ref={timecodeBRef}
                      className="font-mono text-sm font-medium text-foreground tabular-nums"
                    >
                      00:00.00
                    </span>
                  </div>
                </div>

                <div className="oled flex h-[84px]">
                  <WebGpuWaveform
                    track={blendTrack}
                    clock={deckB.clock}
                    activeLoop={null}
                    isDark={isDark}
                    onSeek={(ms) => deckB.seek(ms)}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <div className="keywell">
                      <Key
                        pressed={isPlayingB}
                        disabled={!blendTrack}
                        onClick={togglePlayB}
                        className="w-[70px] px-2"
                      >
                        {isPlayingB ? (
                          <Pause className="size-3 fill-current" />
                        ) : (
                          <Play className="size-3 fill-current" />
                        )}
                        <span>{isPlayingB ? "Pause" : "Play"}</span>
                      </Key>
                      <Key disabled={!blendTrack} onClick={returnToStartB} className="px-2">
                        <RotateCcw className="size-3" />
                        <span>Start</span>
                      </Key>
                      <Key
                        disabled={!blendTrack || !activeTrack}
                        onClick={handleSyncDeckBTempo}
                        className="px-2.5"
                      >
                        Match tempo
                      </Key>
                    </div>
                  </div>

                  {/* Clean Headroom-Matched Crossfader (No Rekordbox -10 LUFS Limiter Ducking!) */}
                  <div className="flex items-center gap-2.5">
                    <span className="type-overline">Deck A</span>
                    <input
                      type="range"
                      aria-label="Transition blend crossfader"
                      min={0}
                      max={1}
                      step={0.01}
                      value={crossfader}
                      onChange={(e) => setCrossfader(Number(e.target.value))}
                      onDoubleClick={() => setCrossfader(0.5)}
                      className="pitch w-28 sm:w-36"
                    />
                    <span className="type-overline">Deck B</span>
                  </div>

                  <div className="keywell">
                    <Key
                      pressed={isDecksPaired}
                      disabled={!activeTrack || !blendTrack || activeTrack.id === blendTrack.id}
                      onClick={() => blendTrack && void handleToggleTrackPair(blendTrack)}
                      className="px-2.5"
                    >
                      <Link2 className="size-3" />
                      <span>{isDecksPaired ? "Paired for CDJ" : "Save as pair"}</span>
                    </Key>
                    <Key
                      onClick={() => setShowBlendDeck(false)}
                      aria-label="Close Deck B"
                      className="px-2 text-muted-foreground"
                    >
                      <X className="size-3.5" />
                    </Key>
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* ZONE 3 — SONG COLLECTION & PLAYLIST TABLE */}
          <main className="flex min-h-0 flex-1 flex-col bg-background">
            {/* Wayfinding View Title + Filter Keywell + Playlist Sort + Actions */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3">
              <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                <div className="flex items-baseline gap-2 pe-1">
                  <h2 className="type-title truncate">
                    {selectedNode ? selectedNode.name : "All songs"}
                  </h2>
                  <span className="type-caption text-muted-foreground tabular-nums">
                    {visibleTracks.length} {visibleTracks.length === 1 ? "song" : "songs"}
                  </span>
                </div>

                <div className="relative w-44 lg:w-52">
                  <Search className="pointer-events-none absolute top-1/2 start-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    ref={searchInputRef}
                    type="search"
                    aria-label="Search songs"
                    placeholder="Search songs…"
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

                {/* Unified DJ Discovery & Tag Filter Keywell */}
                <div className="keywell" role="group" aria-label="Mix filters">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Key
                        pressed={harmonicOnly}
                        disabled={!activeKeyInfo}
                        onClick={() => setHarmonicOnly((v) => !v)}
                        className="px-2.5"
                      >
                        {harmonicOnly && activeKeyInfo ? `In key · ${activeKeyInfo.camelot}` : "In key"}
                      </Key>
                    </TooltipTrigger>
                    <TooltipContent>
                      Show songs that blend harmonically with the loaded song
                    </TooltipContent>
                  </Tooltip>

                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Key
                        pressed={pairedOrRelatedOnly}
                        disabled={!activeTrack}
                        onClick={() => setPairedOrRelatedOnly((v) => !v)}
                        className="px-2.5"
                      >
                        <Link2 className="size-3" />
                        <span>{nextUpCount > 0 ? `Next up · ${nextUpCount}` : "Next up"}</span>
                      </Key>
                    </TooltipTrigger>
                    <TooltipContent>
                      Show your saved transition pairs first, plus songs within ±6% tempo & key
                    </TooltipContent>
                  </Tooltip>

                  <Popover>
                    <PopoverTrigger asChild>
                      <Key pressed={activeTagFilterCount > 0} className="px-2.5">
                        <SlidersHorizontal className="size-3" />
                        <span>
                          {activeTagFilterCount > 0 ? `Tags · ${activeTagFilterCount}` : "Tags"}
                        </span>
                      </Key>
                    </PopoverTrigger>
                    <PopoverContent align="start" className="w-72 p-3.5">
                      <div className="flex flex-col gap-3">
                        <div className="flex items-center justify-between">
                          <span className="type-body font-semibold">Filter by tag</span>
                          <div className="flex items-center gap-2.5">
                            {activeTagFilterCount > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  setIncludedFilterTags([]);
                                  setExcludedFilterTags([]);
                                }}
                                className="text-xs font-medium text-muted-foreground hover:text-foreground"
                              >
                                Reset
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setActiveView("settings")}
                              className="text-xs font-medium text-phosphor-ink hover:underline"
                            >
                              Manage tags…
                            </button>
                          </div>
                        </div>
                        <p className="type-caption text-muted-foreground">
                          Click once to require a tag, twice to hide songs with it.
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {allAvailableTags.map((tg) => {
                            const inc = includedFilterTags.includes(tg);
                            const exc = excludedFilterTags.includes(tg);
                            return (
                              <button
                                key={tg}
                                type="button"
                                onClick={() => {
                                  if (!inc && !exc) {
                                    setIncludedFilterTags((p) => [...p, tg]);
                                  } else if (inc) {
                                    setIncludedFilterTags((p) => p.filter((x) => x !== tg));
                                    setExcludedFilterTags((p) => [...p, tg]);
                                  } else {
                                    setExcludedFilterTags((p) => p.filter((x) => x !== tg));
                                  }
                                }}
                                className={cn(
                                  "h-6 rounded-md border px-2 text-xs font-medium transition-colors",
                                  inc
                                    ? "border-phosphor/50 bg-phosphor/12 text-phosphor-ink"
                                    : exc
                                      ? "border-destructive/45 bg-destructive/10 text-destructive line-through"
                                      : "border-border bg-card text-muted-foreground hover:text-foreground"
                                )}
                              >
                                {tg}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </PopoverContent>
                  </Popover>
                </div>

                {selectedNode &&
                  !selectedNode.is_folder &&
                  !selectedNode.smart_rule &&
                  visibleTracks.length > 1 && (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          onClick={() => void handleSortPlaylistHarmonic()}
                          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-well hover:text-foreground"
                        >
                          <ArrowUpDown className="size-3" />
                          <span>Order by key & tempo</span>
                        </button>
                      </TooltipTrigger>
                      <TooltipContent>
                        Saves playlist order in smooth Camelot key + BPM progression for CDJ export
                      </TooltipContent>
                    </Tooltip>
                  )}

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

            {/* Prominent Multi-Select Action Bar — appears right above the table as soon as 1+ row is checked */}
            {selectedTrackIds.length >= 1 && (
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-phosphor/25 bg-phosphor/[0.06] px-5 py-2">
                <div className="flex items-center gap-3">
                  <span className="type-caption font-semibold text-foreground tabular-nums">
                    {selectedTrackIds.length}{" "}
                    {selectedTrackIds.length === 1 ? "song selected" : "songs selected"}
                  </span>
                  {selectedTrackIds.length < visibleTracks.length && (
                    <button
                      type="button"
                      onClick={() => setSelectedTrackIds(visibleTracks.map((t) => t.id))}
                      className="text-xs font-medium text-phosphor-ink hover:underline"
                    >
                      Select all ({visibleTracks.length})
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelectedTrackIds([])}
                    className="text-xs font-medium text-muted-foreground hover:text-foreground"
                  >
                    Clear
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {/* Grouped, Customizable Tag Popover (replaces hardcoded flat dropdown!) */}
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button variant="outline" flat size="xs" className="bg-card">
                        <Tag className="size-3" />
                        <span>Tag songs</span>
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent align="end" className="w-76 p-3.5">
                      <div className="flex flex-col gap-3">
                        <div className="flex items-center justify-between">
                          <span className="type-body font-semibold">
                            Tag {selectedTrackIds.length}{" "}
                            {selectedTrackIds.length === 1 ? "song" : "songs"}
                          </span>
                          <button
                            type="button"
                            onClick={() => setActiveView("settings")}
                            className="text-xs font-medium text-phosphor-ink hover:underline"
                          >
                            Edit tag groups…
                          </button>
                        </div>

                        {studioSettings.tag_categories.map((cat) => (
                          <div key={cat.id} className="flex flex-col gap-1.5">
                            <span className="type-overline">{cat.name}</span>
                            <div className="flex flex-wrap gap-1">
                              {cat.tags.map((tg) => {
                                const selectedSongs = tracks.filter((t) =>
                                  selectedTrackIds.includes(t.id)
                                );
                                const allHave =
                                  selectedSongs.length > 0 &&
                                  selectedSongs.every((t) =>
                                    t.tags.some((x) => x.toLowerCase() === tg.toLowerCase())
                                  );
                                const someHave =
                                  !allHave &&
                                  selectedSongs.some((t) =>
                                    t.tags.some((x) => x.toLowerCase() === tg.toLowerCase())
                                  );
                                return (
                                  <button
                                    key={tg}
                                    type="button"
                                    aria-pressed={allHave}
                                    onClick={() => void handleBatchToggleTag(tg)}
                                    className={cn(
                                      "inline-flex h-6 items-center gap-1 rounded-md border px-2 text-xs font-medium transition-colors",
                                      allHave
                                        ? "border-phosphor/50 bg-phosphor/15 text-phosphor-ink"
                                        : someHave
                                          ? "border-phosphor/35 bg-card text-foreground"
                                          : "border-border bg-card text-muted-foreground hover:text-foreground"
                                    )}
                                  >
                                    {allHave && <Check className="size-3" />}
                                    <span>{tg}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        ))}

                        <form
                          onSubmit={handleBatchCreateAndApplyTag}
                          className="flex gap-1.5 border-t border-border pt-2.5"
                        >
                          <Input
                            placeholder="+ Create & apply new tag…"
                            value={batchNewTagInput}
                            onChange={(e) => setBatchNewTagInput(e.target.value)}
                            className="h-7 text-xs"
                          />
                          <Button
                            type="submit"
                            variant="outline"
                            flat
                            size="xs"
                            disabled={!batchNewTagInput.trim()}
                          >
                            Apply
                          </Button>
                        </form>
                      </div>
                    </PopoverContent>
                  </Popover>

                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="outline" flat size="xs" className="bg-card">
                        <ListMusic className="size-3" />
                        <span>Add to playlist</span>
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {manualPlaylists.map((pl) => (
                        <DropdownMenuItem
                          key={pl.id}
                          onClick={() => void handleBatchAddToPlaylist(pl)}
                        >
                          {pl.name}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>

                  {selectedNode && !selectedNode.is_folder && !selectedNode.smart_rule && (
                    <Button
                      variant="outline"
                      flat
                      size="xs"
                      className="bg-card"
                      onClick={() => void handleBatchRemoveFromCurrentPlaylist()}
                    >
                      Remove from playlist
                    </Button>
                  )}

                  <div
                    className="flex h-7 items-center gap-0.5 rounded-md border border-border bg-card px-1.5"
                    aria-label="Rate selected songs"
                  >
                    {[1, 2, 3, 4, 5].map((s) => (
                      <button
                        key={s}
                        type="button"
                        title={`Set rating to ${s} stars`}
                        onClick={() => void handleBatchRate(s)}
                        className="grid size-5 place-items-center rounded text-muted-foreground/55 hover:text-phosphor-ink"
                      >
                        <Star className="size-3" />
                      </button>
                    ))}
                  </div>

                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => void handleBatchDeleteTracks()}
                    className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  >
                    <Trash2 className="size-3" />
                    <span>Delete</span>
                  </Button>
                </div>
              </div>
            )}

            {/* Song Table */}
            <div className="min-h-0 flex-1 overflow-y-auto scroll-pt-9 overscroll-contain">
              {visibleTracks.length === 0 ? (
                <div className="flex h-56 flex-col items-center justify-center gap-2.5 px-6 text-center">
                  <p className="type-body font-semibold text-foreground">
                    {isFiltered
                      ? "No songs match your active filters"
                      : selectedNode
                        ? `“${selectedNode.name}” has no songs yet`
                        : "Your library is empty"}
                  </p>
                  <p className="type-caption max-w-md text-muted-foreground">
                    {isFiltered
                      ? "Clear search or reset your key, pair, and tag filters to see all songs."
                      : selectedNode?.smart_rule
                        ? "Tag songs with matching Quick Tags and this smart list will fill itself automatically."
                        : selectedNode
                          ? "Drag songs onto this playlist from All songs, or drop audio files here from Finder."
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
                        setPairedOrRelatedOnly(false);
                        setIncludedFilterTags([]);
                        setExcludedFilterTags([]);
                      }}
                    >
                      Reset filters
                    </Button>
                  ) : (
                    <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                      {selectedNode && (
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
                    </div>
                  )}
                </div>
              ) : (
                <table className="w-full table-fixed border-collapse">
                  <thead className="sticky top-0 z-10 border-b border-border bg-background/95 backdrop-blur-xs">
                    <tr className="h-9">
                      <th className="w-10 ps-4 pe-1 text-start">
                        <div className="flex items-center">
                          <RowCheckbox
                            checked={
                              visibleTracks.length > 0 &&
                              visibleTracks.every((t) => selectedTrackIds.includes(t.id))
                            }
                            indeterminate={
                              selectedTrackIds.length > 0 &&
                              visibleTracks.some((t) => selectedTrackIds.includes(t.id)) &&
                              !visibleTracks.every((t) => selectedTrackIds.includes(t.id))
                            }
                            ariaLabel="Select all songs in view"
                            onClick={(e) => {
                              e.stopPropagation();
                              const allChecked =
                                visibleTracks.length > 0 &&
                                visibleTracks.every((t) => selectedTrackIds.includes(t.id));
                              setSelectedTrackIds(
                                allChecked ? [] : visibleTracks.map((t) => t.id)
                              );
                            }}
                          />
                        </div>
                      </th>
                      <th className="type-overline w-12 px-1.5 text-start">#</th>
                      <th className="type-overline px-2.5 text-start">
                        <button
                          type="button"
                          onClick={() => toggleColumnSort("title")}
                          className="inline-flex items-center gap-1 uppercase hover:text-foreground"
                        >
                          <span>Song</span>
                          {sortCol === "title" && <span>{sortAsc ? "↑" : "↓"}</span>}
                        </button>
                      </th>
                      <th className="type-overline hidden w-[25%] px-2.5 text-start md:table-cell">
                        <button
                          type="button"
                          onClick={() => toggleColumnSort("artist")}
                          className="inline-flex items-center gap-1 uppercase hover:text-foreground"
                        >
                          <span>Artist</span>
                          {sortCol === "artist" && <span>{sortAsc ? "↑" : "↓"}</span>}
                        </button>
                      </th>
                      <th className="type-overline w-20 px-2.5 text-end">
                        <button
                          type="button"
                          onClick={() => toggleColumnSort("bpm")}
                          className="inline-flex items-center justify-end gap-1 uppercase hover:text-foreground"
                        >
                          <span>Tempo</span>
                          {sortCol === "bpm" && <span>{sortAsc ? "↑" : "↓"}</span>}
                        </button>
                      </th>
                      <th className="type-overline w-24 ps-4 pe-2.5 text-start">
                        <button
                          type="button"
                          onClick={() => toggleColumnSort("key")}
                          className="inline-flex items-center gap-1 uppercase hover:text-foreground"
                        >
                          <span>Key</span>
                          {sortCol === "key" && <span>{sortAsc ? "↑" : "↓"}</span>}
                        </button>
                      </th>
                      <th className="type-overline hidden w-16 px-2.5 text-end sm:table-cell">
                        <button
                          type="button"
                          onClick={() => toggleColumnSort("duration")}
                          className="inline-flex items-center justify-end gap-1 uppercase hover:text-foreground"
                        >
                          <span>Length</span>
                          {sortCol === "duration" && <span>{sortAsc ? "↑" : "↓"}</span>}
                        </button>
                      </th>
                      <th className="type-overline w-14 ps-2 pe-5 text-end">Menu</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {visibleTracks.map((tr, idx) => {
                      const isLoaded = activeTrack?.id === tr.id;
                      const isLoadedB = showBlendDeck && blendTrack?.id === tr.id;
                      const isBatchSelected = selectedTrackIds.includes(tr.id);
                      const isPaired = !isLoaded && pairedPartnerIds.has(tr.id);
                      const isBeingDragged = draggedTrack?.id === tr.id;
                      const keyEntry = tr.key ? CAMELOT_MAP[tr.key.id] : undefined;
                      const isHarmonic =
                        !isLoaded && isHarmonicCamelotMatch(tr.key?.id, activeTrack?.key?.id);

                      return (
                        <tr
                          key={tr.id}
                          onPointerDown={(e) => beginRowPointerDrag(e, tr)}
                          onClick={(e) => {
                            if (suppressNextRowClickRef.current) return;
                            if (e.metaKey || e.ctrlKey || e.shiftKey) {
                              handleRowCheckboxClick(tr.id, e);
                              return;
                            }
                            lastClickedTrackIdRef.current = tr.id;
                            if (e.altKey) {
                              void loadTrackOnBlendDeck(tr.id, true);
                            } else {
                              void selectTrackForDeck(tr.id);
                            }
                          }}
                          className={cn(
                            "group/row h-11 cursor-pointer transition-colors duration-100 select-none",
                            isBatchSelected
                              ? "bg-phosphor/[0.11]"
                              : isLoaded
                                ? "bg-foreground/[0.05]"
                                : isLoadedB
                                  ? "bg-phosphor/[0.06]"
                                  : "hover:bg-foreground/[0.025]",
                            isBeingDragged && "opacity-45"
                          )}
                        >
                          <td
                            className="ps-4 pe-1"
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => handleRowCheckboxClick(tr.id, e)}
                          >
                            <div className="flex items-center">
                              <RowCheckbox
                                checked={isBatchSelected}
                                ariaLabel={`Select ${tr.title}`}
                                onClick={(e) => handleRowCheckboxClick(tr.id, e)}
                              />
                            </div>
                          </td>

                          <td className="px-1.5 text-xs text-muted-foreground tabular-nums">
                            <div className="flex items-center gap-1">
                              <GripVertical
                                className="size-3.5 shrink-0 text-muted-foreground/30 opacity-0 transition-opacity group-hover/row:opacity-100"
                                aria-hidden
                              />
                              {isLoaded ? (
                                <span
                                  className="led block size-[6px]"
                                  aria-label="Loaded on Deck A"
                                />
                              ) : isLoadedB ? (
                                <span className="font-semibold text-phosphor-ink">B</span>
                              ) : (
                                <span>{idx + 1}</span>
                              )}
                            </div>
                          </td>

                          <td className="px-2.5" title={`${tr.title} — drag onto any playlist`}>
                            <div className="flex items-center gap-1.5">
                              <span className="type-body truncate font-medium text-foreground">
                                {tr.title}
                              </span>
                              {isPaired && (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <span
                                      className="inline-flex shrink-0 text-phosphor-ink"
                                      aria-label="Saved transition pair with current song"
                                    >
                                      <Link2 className="size-3.5" />
                                    </span>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    Saved transition pair with “{activeTrack?.title}”
                                  </TooltipContent>
                                </Tooltip>
                              )}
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
                                    ? `${keyEntry.camelot} (${keyEntry.classic}) — blends smoothly in key`
                                    : `${keyEntry.camelot} (${keyEntry.classic})`
                                }
                                className={cn(
                                  "inline-flex items-center gap-1.5",
                                  isLoaded || isHarmonic
                                    ? "font-medium text-foreground"
                                    : "text-muted-foreground"
                                )}
                              >
                                <span>
                                  {studioSettings.key_display === "musical"
                                    ? keyEntry.classic
                                    : keyEntry.camelot}
                                </span>
                                {studioSettings.key_display === "both" && (
                                  <span className="text-xs text-muted-foreground/80">
                                    {keyEntry.classic}
                                  </span>
                                )}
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
                              <DropdownMenuContent align="end" className="w-64">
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

                                {!isLoaded && (
                                  <DropdownMenuItem
                                    onClick={() => void loadTrackOnBlendDeck(tr.id, true)}
                                  >
                                    <Disc3 className="size-3.5" />
                                    <span>Test transition on Deck B</span>
                                  </DropdownMenuItem>
                                )}

                                {activeTrack && !isLoaded && (
                                  <DropdownMenuItem
                                    onClick={() => void handleToggleTrackPair(tr)}
                                  >
                                    <Link2 className="size-3.5" />
                                    <span>
                                      {isPaired
                                        ? "Unpair from current song"
                                        : "Pair with current song"}
                                    </span>
                                  </DropdownMenuItem>
                                )}

                                <DropdownMenuItem
                                  onClick={() => void handleReanalyzeTrack(tr, false)}
                                >
                                  <Sparkles className="size-3.5" />
                                  <span>Re-analyze key & BPM</span>
                                </DropdownMenuItem>

                                <DropdownMenuItem
                                  onClick={() => void handleReanalyzeTrack(tr, true)}
                                >
                                  <RefreshCw className="size-3.5" />
                                  <span>Fluid beatgrid (vinyl / live drums)</span>
                                </DropdownMenuItem>

                                <DropdownMenuSeparator />

                                <div className="flex items-center justify-between px-2 pb-0.5">
                                  <DropdownMenuLabel className="p-0">Tags</DropdownMenuLabel>
                                  <button
                                    type="button"
                                    onClick={() => setActiveView("settings")}
                                    className="text-[11px] font-medium text-phosphor-ink hover:underline"
                                  >
                                    Manage…
                                  </button>
                                </div>
                                <div className="flex flex-wrap gap-1 px-2.5 py-1">
                                  {allAvailableTags.slice(0, 8).map((tg) => {
                                    const has = tr.tags.some(
                                      (t) => t.toLowerCase() === tg.toLowerCase()
                                    );
                                    return (
                                      <button
                                        key={tg}
                                        type="button"
                                        onClick={() => void handleToggleTrackTag(tr, tg)}
                                        className={cn(
                                          "h-5.5 rounded border px-1.5 text-[11px] font-medium transition-colors",
                                          has
                                            ? "border-phosphor/50 bg-phosphor/12 text-phosphor-ink"
                                            : "border-border text-muted-foreground hover:text-foreground"
                                        )}
                                      >
                                        {tg}
                                      </button>
                                    );
                                  })}
                                </div>

                                <DropdownMenuSeparator />

                                <DropdownMenuLabel>Playlists</DropdownMenuLabel>
                                {manualPlaylists.map((playlist) => {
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
        )}

        {/* EXPORT TO USB & REKORDBOX DIALOG */}
        <Dialog open={showUsbDialog} onOpenChange={setShowUsbDialog}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Export to USB</DialogTitle>
              <DialogDescription>
                Writes playlists, keys, beatgrids, jump points, tags, and matched song pairs for
                both older CDJs and modern OneLibrary players — verifying every audio file on disk.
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
              <span className="type-overline">Player compatibility & audio</span>
              <div className="flex flex-col divide-y divide-border overflow-hidden rounded-xl border border-border bg-card/60">
                <div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
                  <div className="min-w-0">
                    <div className="type-body font-medium">Support older club players</div>
                    <p className="type-caption text-muted-foreground">
                      Converts Bandcamp/DAW WAVs, hi-res files, and FLACs so older CDJs never
                      refuse a song.
                    </p>
                  </div>
                  <Switch
                    aria-label="Support older club players"
                    checked={convertForOlderPlayers}
                    onCheckedChange={setConvertForOlderPlayers}
                    className="shrink-0 data-[on=true]:bg-phosphor"
                  />
                </div>
                <div className="flex items-center justify-between gap-4 px-3.5 py-2.5">
                  <div className="min-w-0">
                    <div className="type-body font-medium">Match song loudness on USB</div>
                    <p className="type-caption text-muted-foreground">
                      Brings up quiet vinyl rips cleanly without clipping or volume pumping.
                    </p>
                  </div>
                  <Switch
                    aria-label="Match song loudness on USB"
                    checked={matchUsbLoudness}
                    onCheckedChange={setMatchUsbLoudness}
                    className="shrink-0 data-[on=true]:bg-phosphor"
                  />
                </div>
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
                        ? "USB drive is healthy — all audio & databases verified"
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

        {/* ADD MUSIC / APPLE MUSIC / RELOCATE & CLEANUP DIALOG */}
        <Dialog open={showImportDialog} onOpenChange={setShowImportDialog}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Add & organize music</DialogTitle>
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
                className="flex flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-border-strong bg-well px-4 py-3.5 text-center transition-colors hover:bg-foreground/[0.04]"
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

            {/* 3. BLAKE3 Relocate, CDJ USB Recovery & Zero-Subscription Backup */}
            <div className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="type-body font-medium">Fix moved files & free backup</div>
                  <p className="type-caption text-muted-foreground">
                    Relink renamed songs by audio hash, merge duplicates, or save an open backup.
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    variant="outline"
                    flat
                    size="sm"
                    loading={maintainBusy}
                    onClick={() => void handleMaintainLibrary(isTauriRuntime())}
                    className="px-2.5 text-[0.8125rem]"
                  >
                    Relocate & clean
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleExportFreeBackup()}
                    className="px-2.5 text-[0.8125rem]"
                  >
                    Backup
                  </Button>
                </div>
              </div>

              {usbVolumes.some((v) => v.has_pioneer_folder) && (
                <div className="flex items-center justify-between gap-4 rounded-xl bg-well px-3 py-2">
                  <div className="min-w-0">
                    <div className="type-caption font-medium text-foreground">
                      Recover from existing CDJ USB
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Pull songs, playlists, hot cues, and beatgrids back off a Rekordbox USB stick.
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    flat
                    size="xs"
                    onClick={() => {
                      const stick = usbVolumes.find((v) => v.has_pioneer_folder) ?? usbVolumes[0];
                      if (stick) void handleRecoverFromCdjUsb(stick);
                    }}
                    className="shrink-0"
                  >
                    Recover USB
                  </Button>
                </div>
              )}
            </div>

            <div className="h-px bg-border" />

            {/* 4. Rekordbox or iTunes XML */}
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
