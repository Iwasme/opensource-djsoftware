import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowCounterClockwise,
  ArrowsClockwise,
  ArrowsDownUp,
  CaretRight,
  Check,
  DotsThree,
  FolderSimple,
  GearSix,
  HardDrive,
  Lightning,
  LinkSimple,
  ListBullets,
  MagnifyingGlass,
  Moon,
  MusicNotesSimple,
  Pause,
  Play,
  Plus,
  SlidersHorizontal,
  Star,
  Sun,
  Tag,
  Trash,
  UploadSimple,
  VinylRecord,
  Waveform,
  X,
} from "@phosphor-icons/react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { motion, MotionConfig } from "motion/react";
import { toast } from "sonner";

import { PitchWakeSlider } from "@/components/bencho/PitchWakeSlider";
import { CossBadge } from "@/components/coss/badge";
import { CossCheckbox } from "@/components/coss/checkbox";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/coss/segmented-control";
import { CossSwitch } from "@/components/coss/switch";
import {
  DitherAvatar,
  FerriteMark,
  SidebarToggleIcon,
} from "@/components/StudioMarks";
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
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

import { FerriteApi, isTauriRuntime } from "./api";
import { DeckAudio, type LoopRange } from "./deckAudio";
import { JogRing } from "./JogRing";
import { SettingsView } from "./SettingsView";
import {
  CAMELOT_MAP,
  CDJ_CUE_HEX,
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

function StudioChip({
  pressed,
  className,
  ...props
}: React.ComponentProps<"button"> & { pressed?: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      className={cn("studio-chip", className)}
      {...props}
    />
  );
}

function NavItem({
  icon,
  label,
  count,
  active,
  collapsed,
  dropPlaylistId,
  isDropHover,
  onSelect,
}: {
  icon: React.ReactNode;
  label: string;
  count?: number;
  active: boolean;
  collapsed?: boolean;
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
        "relative flex h-7.5 w-full items-center gap-2 rounded-md text-[0.8125rem] transition-colors duration-120",
        collapsed ? "justify-center px-0" : "px-2",
        active
          ? "font-medium text-foreground"
          : "font-normal text-sidebar-foreground hover:bg-sidebar-accent hover:text-foreground",
        isDropHover && "bg-phosphor/15 text-foreground ring-1 ring-phosphor"
      )}
    >
      {active && !isDropHover && (
        <motion.span
          layoutId="sidebar-active-pill"
          transition={{ type: "spring", duration: 0.22, bounce: 0 }}
          className="absolute inset-0 rounded-md bg-sidebar-accent"
        />
      )}
      <span
        className={cn(
          "relative z-10 shrink-0",
          active || isDropHover ? "text-foreground" : "text-muted-foreground"
        )}
      >
        {icon}
      </span>
      {!collapsed && <span className="relative z-10 flex-1 truncate text-start">{label}</span>}
      {!collapsed && (count !== undefined || isDropHover) && (
        <span className="relative z-10 text-xs text-muted-foreground tabular-nums">
          {isDropHover ? "+1" : count}
        </span>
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
      className="flex items-center justify-between gap-3 rounded-lg bg-foreground/[0.035] px-3 py-2"
    >
      <div className="flex min-w-0 items-center gap-2">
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
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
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

  // Deck B (controller-free 2-Deck Transition Tester)
  const [deckB] = useState(() => new DeckAudio());
  const [showBlendDeck, setShowBlendDeck] = useState(false);
  const [blendTrack, setBlendTrack] = useState<Track | null>(null);
  const [isPlayingB, setIsPlayingB] = useState(false);
  const [pitchPctB, setPitchPctB] = useState(0);
  const [crossfader, setCrossfader] = useState(0.5);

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

  // Multi-song selection & Tap Tempo
  const [selectedTrackIds, setSelectedTrackIds] = useState<number[]>([]);
  const lastClickedTrackIdRef = useRef<number | null>(null);
  const rowCheckboxShiftRef = useRef(false);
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
        setUsbTarget(payload.usb_volumes[0] ?? null);
        const first = payload.tracks[0];
        if (first) return FerriteApi.loadDeckTrack(first.id).then(setActiveTrack);
      })
      .catch((err) => {
        toast.error(`Unable to open library: ${String(err)}`);
      });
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

  // Imperative 120fps Timecode + CDJ Memory-Cue Bar Countdown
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
          // Sentence-case cue label (never shouty ALL CAPS — Rule 2.2)
          const rawLabel =
            target.comment ||
            (target.hot_cue > 0 ? `Cue ${String.fromCharCode(64 + target.hot_cue)}` : "Next cue");
          const labelTxt =
            rawLabel === rawLabel.toUpperCase() && rawLabel.length > 2
              ? rawLabel.charAt(0) + rawLabel.slice(1).toLowerCase()
              : rawLabel;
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
      if (shownCueLabel !== "Next cue" && nextCueNameRef.current) {
        shownCueLabel = "Next cue";
        nextCueNameRef.current.textContent = "Next cue";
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
          setAnalyzingStatus("Analyzing key, BPM & waveforms…");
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
                  : `Analyzed ${trackCount} ${trackCount === 1 ? "song" : "songs"}`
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
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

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
      setAnalyzingStatus("Analyzing key, BPM & waveforms…");
      try {
        let latest: Track | null = null;
        for (const file of files) {
          latest = await FerriteApi.importBrowserAudioFile(file, selectedPlaylistIdRef.current);
        }
        const fresh = await FerriteApi.bootstrap();
        setTracks(fresh.tracks);
        setPlaylists(fresh.playlists);
        if (latest) setActiveTrack(latest);
        toast.success(`Analyzed ${files.length} ${files.length === 1 ? "song" : "songs"}`);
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
        const neededPct = (targetBpm / full.bpm - 1) * 100;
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
    const needed = (masterEffective / blendTrack.bpm - 1) * 100;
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
    if ((e.target as HTMLElement).closest("button, [role='checkbox'], [role='menuitem']")) return;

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
      toast(`Removed cue ${letter}`);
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
    toast(`Saved cue ${letter} at ${formatTimecode(snapped)}`);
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
      comment: asFourBeatLoop ? "4-beat" : "Bookmark",
      color_id: asFourBeatLoop ? COLOR_ID_MAP.Orange : COLOR_ID_MAP.Aqua,
      loop_beats: asFourBeatLoop ? 4 : 0,
    });
    await syncUpdatedTrack(updated);
    toast(
      asFourBeatLoop
        ? `Looping 4 beats from ${formatTimecode(startMs)}`
        : `Saved bookmark at ${formatTimecode(startMs)}`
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
      comment: "End loop",
      color_id: COLOR_ID_MAP.Red,
      loop_beats: 4,
      is_active_loop: true,
    });
    await syncUpdatedTrack(updated);
    toast(`Safe end loop set at ${formatTimecode(startMs)}`);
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
        : `Paired “${activeTrack.title}” with “${partnerTrack.title}”`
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

  const toggleRowSelection = (trId: number, shiftKey = false) => {
    if (shiftKey && lastClickedTrackIdRef.current !== null) {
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
    setAnalyzingStatus(`Recovering from ${vol.name}…`);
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
      toast.success(`Saved library backup to ${path}`);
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

  const pairedPartnerIds = useMemo(() => {
    const ids = new Set<number>();
    if (!activeTrack) return ids;
    for (const m of trackMatches) {
      if (m.track_a_id === activeTrack.id) ids.add(m.track_b_id);
      else if (m.track_b_id === activeTrack.id) ids.add(m.track_a_id);
    }
    return ids;
  }, [trackMatches, activeTrack]);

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
          return (
            (camelotWheelRank(a.key?.id) - camelotWheelRank(b.key?.id) || a.bpm - b.bpm) * dir
          );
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
    toast.success(`Ordered “${selectedNode.name}” by key & tempo`);
  };

  const handleMaintainLibrary = async (pickFolder: boolean) => {
    if (maintainBusy) return;
    setMaintainBusy(true);
    try {
      const rep = await FerriteApi.maintainLibrary(pickFolder);
      await refreshLibraryState(false);
      if (rep.relocated_tracks > 0 || rep.duplicates_merged > 0) {
        toast.success(
          `Relinked ${rep.relocated_tracks} moved songs, merged ${rep.duplicates_merged} duplicates`
        );
      } else if (rep.missing_remaining > 0) {
        toast(`No matching audio hashes found (${rep.missing_remaining} still missing)`);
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
      fluidBeatgrid ? `Tracking fluid beatgrid for “${tr.title}”…` : `Analyzing “${tr.title}”…`
    );
    try {
      const analyzed = await FerriteApi.reanalyzeTrack(tr.id, fluidBeatgrid);
      setTracks((prev) => prev.map((t) => (t.id === analyzed.id ? analyzed : t)));
      if (activeTrack?.id === analyzed.id) setActiveTrack(analyzed);
      const keyLabel = analyzed.key ? CAMELOT_MAP[analyzed.key.id]?.camelot ?? "" : "";
      toast.success(
        fluidBeatgrid
          ? `Fluid beatgrid locked for “${analyzed.title}”`
          : `Analyzed “${analyzed.title}” — ${analyzed.bpm.toFixed(1)} BPM, ${keyLabel}`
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
      setAnalyzingStatus("Analyzing key, BPM & waveforms…");
      try {
        const [trackCount, playlistCount] = await FerriteApi.pickAndImportAudio(targetPl);
        if (trackCount > 0 || playlistCount > 0) {
          await refreshLibraryState(trackCount > 0);
          setShowImportDialog(false);
          toast.success(`Analyzed ${trackCount} ${trackCount === 1 ? "song" : "songs"}`);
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
    setAnalyzingStatus("Analyzing key, BPM & waveforms…");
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
          ? `Analyzed “${latest.title}” — ${latest.bpm.toFixed(1)} BPM, ${keyTxt}`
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
    setAnalyzingStatus("Syncing Apple Music…");
    try {
      const [trackCount, playlistCount] = await FerriteApi.syncAppleMusic();
      await refreshLibraryState(false);
      if (trackCount > 0 || playlistCount > 0) {
        setShowImportDialog(false);
        toast.success(
          `Synced ${trackCount} songs and ${playlistCount} ${playlistCount === 1 ? "playlist" : "playlists"}`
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
    setAnalyzingStatus("Analyzing key, BPM & waveform…");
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
      toast.success(`Analyzed “${tr.title}” — ${tr.bpm.toFixed(1)} BPM, ${keyTxt}`);
    } catch (err) {
      toast.error(String(err));
    } finally {
      setAnalyzingStatus(null);
    }
  };

  const handleImportXml = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importXmlInput.trim()) return;
    setAnalyzingStatus("Importing XML library…");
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

  const allInViewSelected =
    visibleTracks.length > 0 && visibleTracks.every((t) => selectedTrackIds.includes(t.id));
  const someInViewSelected =
    !allInViewSelected && visibleTracks.some((t) => selectedTrackIds.includes(t.id));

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
            className="pointer-events-none fixed top-0 left-0 z-[120] flex items-center gap-2 rounded-lg border border-border bg-popover px-3 py-1.5 shadow-lg"
          >
            <span className="led size-1.5" />
            <span className="type-caption max-w-[200px] truncate font-medium text-foreground">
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
              <span className="type-caption font-medium text-phosphor-ink">→ Deck A</span>
            )}
            {hoverDropDeck === "B" && (
              <span className="type-caption font-medium text-phosphor-ink">→ Deck B</span>
            )}
          </div>
        )}

        {/* Full-Window File Drag & Drop Overlay */}
        {isExternalFileDrag && (
          <div className="pointer-events-none fixed inset-3 z-[110] flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-phosphor bg-background/90 backdrop-blur-sm">
            <UploadSimple className="size-6 text-phosphor-ink" />
            <div className="type-title">
              {selectedNode && !selectedNode.is_folder && !selectedNode.smart_rule
                ? `Drop songs to add to “${selectedNode.name}”`
                : "Drop songs, folders, or XML libraries"}
            </div>
          </div>
        )}

        {/* ZONE 1 — COMPACT LEFT SIDEBAR (compact-sidebar.png + Rule 4.2a rounded toggle + Rule 5.1 dither avatar) */}
        <aside
          className={cn(
            "flex shrink-0 flex-col bg-sidebar transition-[width] duration-180 ease-out",
            sidebarCollapsed ? "w-[52px]" : "w-[216px]"
          )}
        >
          <div
            className={cn(
              "flex h-11 shrink-0 items-center",
              sidebarCollapsed ? "justify-center px-1" : "justify-between ps-3 pe-2"
            )}
          >
            {!sidebarCollapsed && (
              <div className="flex items-center gap-2">
                <FerriteMark className="text-foreground" />
                <span className="text-[0.875rem] leading-none font-semibold tracking-[-0.02em]">
                  Ferrite
                </span>
              </div>
            )}

            <button
              type="button"
              onClick={() => setSidebarCollapsed((v) => !v)}
              aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
              title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
              className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
            >
              <SidebarToggleIcon collapsed={sidebarCollapsed} />
            </button>
          </div>

          <nav
            aria-label="Music library"
            className={cn(
              "flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pt-1 pb-3",
              sidebarCollapsed ? "px-1.5" : "px-2"
            )}
          >
            {/* Primary navigation — no eyebrow header (compact-sidebar.png) */}
            <div className="flex flex-col gap-0.5">
              <NavItem
                icon={
                  <VinylRecord
                    className="size-4"
                    weight={activeView === "studio" && selectedPlaylistId === null ? "fill" : "regular"}
                  />
                }
                label="All songs"
                count={tracks.length}
                collapsed={sidebarCollapsed}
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
                title="Sync Apple Music / iTunes"
                className={cn(
                  "group flex h-7.5 w-full items-center gap-2 rounded-md text-[0.8125rem] text-sidebar-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground",
                  sidebarCollapsed ? "justify-center px-0" : "px-2"
                )}
              >
                <MusicNotesSimple className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground" />
                {!sidebarCollapsed && (
                  <>
                    <span className="flex-1 truncate text-start">Apple Music</span>
                    <span className="text-xs text-muted-foreground group-hover:text-foreground">
                      {appleSyncBusy ? "Syncing…" : "Sync"}
                    </span>
                  </>
                )}
              </button>
              <NavItem
                icon={
                  <GearSix
                    className="size-4"
                    weight={activeView === "settings" ? "fill" : "regular"}
                  />
                }
                label="Settings"
                collapsed={sidebarCollapsed}
                active={activeView === "settings"}
                onSelect={() => setActiveView("settings")}
              />
            </div>

            {/* Playlists, Folders & Smart Lists (sentence-case header — Rule 2.2) */}
            {!sidebarCollapsed && (
              <div className="flex flex-col gap-0.5">
                <div className="flex h-6 items-center justify-between px-2">
                  <span className="type-label">Playlists</span>
                  <Popover open={cratePopoverOpen} onOpenChange={setCratePopoverOpen}>
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        className="grid size-5 place-items-center rounded text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                        aria-label="Create playlist, smart list, or folder"
                      >
                        <Plus className="size-3.5" />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent side="right" align="start" className="w-72 p-3.5">
                      <form onSubmit={handleCreatePlaylist} className="flex flex-col gap-3">
                        <SegmentedControl size="sm" className="w-full">
                          <SegmentedControlItem
                            active={newCrateMode === "playlist"}
                            onClick={() => setNewCrateMode("playlist")}
                            className="flex-1"
                          >
                            Playlist
                          </SegmentedControlItem>
                          <SegmentedControlItem
                            active={newCrateMode === "smart"}
                            onClick={() => setNewCrateMode("smart")}
                            className="flex-1"
                          >
                            Smart list
                          </SegmentedControlItem>
                          <SegmentedControlItem
                            active={newCrateMode === "folder"}
                            onClick={() => setNewCrateMode("folder")}
                            className="flex-1"
                          >
                            Folder
                          </SegmentedControlItem>
                        </SegmentedControl>

                        <Input
                          id="new-playlist"
                          autoFocus
                          placeholder={
                            newCrateMode === "smart"
                              ? "Peak Hypnotic 135+"
                              : newCrateMode === "folder"
                                ? "Autumn Tour"
                                : "Warmup set"
                          }
                          value={newCrateName}
                          onChange={(e) => setNewCrateName(e.target.value)}
                          className="h-8 border-transparent bg-foreground/[0.045] text-[0.8125rem]"
                        />

                        {newCrateMode === "smart" && (
                          <div className="flex flex-col gap-2.5 border-t border-border pt-2.5">
                            <div className="flex flex-col gap-1.5">
                              <span className="type-label">Include tags</span>
                              <div className="flex flex-wrap gap-1">
                                {allAvailableTags.slice(0, 10).map((tg) => {
                                  const on = smartReqTags.includes(tg);
                                  return (
                                    <StudioChip
                                      key={tg}
                                      pressed={on}
                                      onClick={() =>
                                        setSmartReqTags((prev) =>
                                          on ? prev.filter((x) => x !== tg) : [...prev, tg]
                                        )
                                      }
                                      className="h-6 px-2 text-xs"
                                    >
                                      {tg}
                                    </StudioChip>
                                  );
                                })}
                              </div>
                            </div>

                            <div className="grid grid-cols-2 gap-2">
                              <div className="flex flex-col gap-1">
                                <span className="type-label">Min BPM</span>
                                <Input
                                  type="number"
                                  placeholder="126"
                                  value={smartBpmMin}
                                  onChange={(e) => setSmartBpmMin(e.target.value)}
                                  className="h-7 border-transparent bg-foreground/[0.045] text-xs"
                                />
                              </div>
                              <div className="flex flex-col gap-1">
                                <span className="type-label">Max BPM</span>
                                <Input
                                  type="number"
                                  placeholder="142"
                                  value={smartBpmMax}
                                  onChange={(e) => setSmartBpmMax(e.target.value)}
                                  className="h-7 border-transparent bg-foreground/[0.045] text-xs"
                                />
                              </div>
                            </div>

                            <div className="flex items-center justify-between">
                              <span className="type-label">Min rating</span>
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
                                      weight={s <= smartMinRating ? "fill" : "regular"}
                                      className={cn(
                                        "size-3.5",
                                        s <= smartMinRating && "text-phosphor-ink"
                                      )}
                                    />
                                  </button>
                                ))}
                              </div>
                            </div>
                          </div>
                        )}

                        <div className="flex justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setCratePopoverOpen(false)}
                            className="studio-chip h-7 px-2.5 text-xs"
                          >
                            Cancel
                          </button>
                          <button type="submit" className="portfolio-cta h-7 px-3 text-xs">
                            Create
                          </button>
                        </div>
                      </form>
                    </PopoverContent>
                  </Popover>
                </div>

                {folders.map((folder) => {
                  const isCollapsed = Boolean(collapsedFolders[folder.id]);
                  const isFolderSelected =
                    activeView === "studio" && selectedPlaylistId === folder.id;
                  const folderTotal = folderTrackIdsMap.get(folder.id)?.length ?? 0;
                  const children = playlists.filter(
                    (p) => !p.is_folder && p.parent_id === folder.id
                  );
                  return (
                    <div key={folder.id} className="flex flex-col gap-0.5">
                      <div
                        className={cn(
                          "relative flex h-7.5 w-full items-center rounded-md pe-2 text-[0.8125rem] transition-colors",
                          isFolderSelected
                            ? "bg-sidebar-accent font-medium text-foreground"
                            : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-foreground"
                        )}
                      >
                        <button
                          type="button"
                          aria-label={
                            isCollapsed ? `Expand ${folder.name}` : `Collapse ${folder.name}`
                          }
                          aria-expanded={!isCollapsed}
                          onClick={() =>
                            setCollapsedFolders((prev) => ({
                              ...prev,
                              [folder.id]: !prev[folder.id],
                            }))
                          }
                          className="grid size-6 shrink-0 place-items-center rounded-s-md text-muted-foreground"
                        >
                          <CaretRight
                            className={cn(
                              "size-3 transition-transform duration-150",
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
                          className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-start"
                        >
                          <FolderSimple
                            weight={isFolderSelected ? "fill" : "regular"}
                            className="size-3.5 shrink-0 text-muted-foreground"
                          />
                          <span className="flex-1 truncate">{folder.name}</span>
                          <span className="text-xs text-muted-foreground tabular-nums">
                            {folderTotal}
                          </span>
                        </button>
                      </div>

                      {!isCollapsed && children.length > 0 && (
                        <div className="ms-3 flex flex-col gap-0.5 border-s border-border ps-2">
                          {children.map((pl) => {
                            const active = activeView === "studio" && selectedPlaylistId === pl.id;
                            return (
                              <NavItem
                                key={pl.id}
                                icon={
                                  pl.smart_rule ? (
                                    <Lightning
                                      className="size-3.5"
                                      weight={active ? "fill" : "regular"}
                                    />
                                  ) : (
                                    <ListBullets className="size-3.5" />
                                  )
                                }
                                label={pl.name}
                                count={pl.track_ids.length}
                                active={active}
                                dropPlaylistId={pl.smart_rule ? undefined : pl.id}
                                isDropHover={!pl.smart_rule && hoverDropPlaylistId === pl.id}
                                onSelect={() => {
                                  setActiveView("studio");
                                  setSelectedPlaylistId(pl.id);
                                }}
                              />
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}

                {rootPlaylists.map((pl) => {
                  const active = activeView === "studio" && selectedPlaylistId === pl.id;
                  return (
                    <NavItem
                      key={pl.id}
                      icon={
                        pl.smart_rule ? (
                          <Lightning className="size-3.5" weight={active ? "fill" : "regular"} />
                        ) : (
                          <ListBullets className="size-3.5" />
                        )
                      }
                      label={pl.name}
                      count={pl.track_ids.length}
                      active={active}
                      dropPlaylistId={pl.smart_rule ? undefined : pl.id}
                      isDropHover={!pl.smart_rule && hoverDropPlaylistId === pl.id}
                      onSelect={() => {
                        setActiveView("studio");
                        setSelectedPlaylistId(pl.id);
                      }}
                    />
                  );
                })}
              </div>
            )}
          </nav>

          {/* Bottom Dock: USB Drives + Studio Profile & Theme Switcher */}
          <div className={cn("shrink-0 pb-2", sidebarCollapsed ? "px-1.5" : "px-2")}>
            {!sidebarCollapsed && usbVolumes.length > 0 && (
              <div className="mb-2 flex flex-col gap-0.5">
                <div className="type-label px-2 pb-0.5">USB drives</div>
                {usbVolumes.map((vol) => (
                  <button
                    key={vol.path}
                    type="button"
                    onClick={() => void openUsbSyncForVolume(vol)}
                    className="group flex h-7.5 w-full items-center gap-2 rounded-md px-2 text-[0.8125rem] text-sidebar-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
                  >
                    <HardDrive className="size-3.5 shrink-0 text-muted-foreground group-hover:text-foreground" />
                    <span className="size-1.5 shrink-0 rounded-full bg-success" aria-hidden />
                    <span className="flex-1 truncate text-start" title={vol.name}>
                      {vol.name}
                    </span>
                    <span className="text-xs text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100">
                      Sync
                    </span>
                  </button>
                ))}
              </div>
            )}

            <div
              className={cn(
                "flex h-9 items-center border-t border-border pt-1.5",
                sidebarCollapsed ? "justify-center" : "justify-between px-2"
              )}
            >
              {!sidebarCollapsed && (
                <div className="flex min-w-0 items-center gap-2">
                  <DitherAvatar />
                  <span className="truncate text-[0.8125rem] font-medium text-foreground">
                    Milan
                  </span>
                </div>
              )}
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => setTheme(!isDark)}
                    aria-label={isDark ? "Switch to light theme" : "Switch to dark theme"}
                    className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
                  >
                    {isDark ? <Sun className="size-4" /> : <Moon className="size-4" />}
                  </button>
                </TooltipTrigger>
                <TooltipContent>{isDark ? "Light theme" : "Dark theme"}</TooltipContent>
              </Tooltip>
            </div>
          </div>
        </aside>

        {/* INSET ARCHITECTURAL STUDIO CANVAS (linear.png + Rule 8.3) */}
        <div className="my-2 me-2 flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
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
              {/* ZONE 2 — PLAYER, WAVEFORM & TRANSPORT */}
              <section
                aria-label="Track player"
                data-drop-deck="A"
                className={cn(
                  "flex shrink-0 flex-col gap-3 border-b border-border px-5 pt-3.5 pb-3 transition-shadow",
                  hoverDropDeck === "A" && "ring-2 ring-inset ring-phosphor"
                )}
              >
                {/* Row 1: Song Identity & Borderless Tag Badges (Left) vs Sentence-Case Telemetry (Right, zero vertical dividers per Rule 7.3) */}
                <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <h1 className="type-title truncate" title={activeTrack?.title}>
                      {activeTrack?.title ?? "Select a song"}
                    </h1>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {activeTrack ? (
                        <>
                          <span className="type-caption truncate text-muted-foreground">
                            {activeTrack.artist}
                          </span>
                          {activeTrack.label && (
                            <span className="type-caption truncate text-muted-foreground/65">
                              {activeTrack.label}
                            </span>
                          )}

                          <Popover>
                            <PopoverTrigger asChild>
                              <button
                                type="button"
                                className="inline-flex items-center gap-1 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                title="Edit tags on this song"
                              >
                                {activeTrack.tags.length > 0 ? (
                                  activeTrack.tags.map((tg) => (
                                    <CossBadge key={tg} variant="secondary" size="sm">
                                      {tg}
                                    </CossBadge>
                                  ))
                                ) : (
                                  <CossBadge variant="secondary" size="sm">
                                    <Plus className="size-2.5" />
                                    <span>Tag</span>
                                  </CossBadge>
                                )}
                              </button>
                            </PopoverTrigger>
                            <PopoverContent align="start" className="w-72 p-3.5">
                              <div className="flex flex-col gap-3">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="type-body font-semibold">Tags</span>
                                  <button
                                    type="button"
                                    onClick={() => setActiveView("settings")}
                                    className="text-xs font-medium text-phosphor-ink hover:underline"
                                  >
                                    Manage groups
                                  </button>
                                </div>

                                {studioSettings.tag_categories.map((grp) => (
                                  <div key={grp.id} className="flex flex-col gap-1.5">
                                    <span className="type-label">{grp.name}</span>
                                    <div className="flex flex-wrap gap-1">
                                      {grp.tags.map((tg) => {
                                        const on = activeTrack.tags.some(
                                          (t) => t.toLowerCase() === tg.toLowerCase()
                                        );
                                        return (
                                          <StudioChip
                                            key={tg}
                                            pressed={on}
                                            onClick={() => void handleToggleTrackTag(activeTrack, tg)}
                                            className="h-6 px-2 text-xs"
                                          >
                                            {tg}
                                          </StudioChip>
                                        );
                                      })}
                                    </div>
                                  </div>
                                ))}

                                <form onSubmit={handleAddCustomTag} className="flex gap-1.5 pt-0.5">
                                  <Input
                                    placeholder="New tag…"
                                    value={customTagInput}
                                    onChange={(e) => setCustomTagInput(e.target.value)}
                                    className="h-7 border-transparent bg-foreground/[0.045] text-xs"
                                  />
                                  <button
                                    type="submit"
                                    disabled={!customTagInput.trim()}
                                    className="portfolio-secondary h-7 px-2.5 text-xs"
                                  >
                                    Add
                                  </button>
                                </form>
                              </div>
                            </PopoverContent>
                          </Popover>
                        </>
                      ) : (
                        <span className="type-caption text-muted-foreground">
                          Click any row below to preview and set cues
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Right Readouts — pure spacing separation, zero vertical lines (Rule 7.3), zero uppercase (Rule 2.2) */}
                  <div className="flex shrink-0 items-end gap-7 tabular-nums">
                    <div className="hidden flex-col items-end gap-0.5 md:flex">
                      <span ref={nextCueNameRef} className="type-label max-w-[116px] truncate">
                        Next cue
                      </span>
                      <span
                        ref={nextCueBarsRef}
                        className="text-[0.9375rem] leading-none font-medium text-muted-foreground"
                      >
                        —
                      </span>
                    </div>

                    <div className="flex flex-col items-end gap-0.5">
                      <span className="type-label">Tempo</span>
                      <span className="text-[0.9375rem] leading-none font-semibold">
                        {effectiveBpm === null ? "–" : effectiveBpm.toFixed(1)}
                        <span className="ms-1 text-xs font-normal text-muted-foreground">BPM</span>
                      </span>
                    </div>

                    {activeKeyInfo && (
                      <div className="flex flex-col items-end gap-0.5">
                        <span className="type-label">Key</span>
                        <span className="text-[0.9375rem] leading-none font-semibold">
                          {studioSettings.key_display === "musical"
                            ? activeKeyInfo.classic
                            : activeKeyInfo.camelot}
                          {studioSettings.key_display === "both" && (
                            <span className="ms-1 text-xs font-normal text-muted-foreground">
                              {activeKeyInfo.classic}
                            </span>
                          )}
                        </span>
                      </div>
                    )}

                    <div className="flex flex-col items-end gap-0.5">
                      <div className="flex items-center gap-2">
                        <span className="type-label">Time</span>
                        <span
                          ref={remainingRef}
                          className="text-xs leading-none text-muted-foreground"
                        />
                      </div>
                      <span ref={timecodeRef} className="type-timecode" />
                    </div>
                  </div>
                </div>

                {/* Row 2: Instant-Seek 120fps Waveform & Platter */}
                <div className={cn("oled flex", showBlendDeck ? "h-[138px]" : "h-[164px]")}>
                  <WebGpuWaveform
                    track={activeTrack}
                    clock={deck.clock}
                    activeLoop={activeLoop}
                    isDark={isDark}
                    colorMode={studioSettings.waveform_style ?? "rgb"}
                    onChangeColorMode={(mode) =>
                      void handleUpdateStudioSettings({ ...studioSettings, waveform_style: mode })
                    }
                    onSeek={(ms) => deck.seek(ms)}
                  />
                  <JogRing track={activeTrack} clock={deck.clock} isDark={isDark} />
                </div>

                {/* Row 3: Portfolio Transport + Bencho WakeSlider Pitch + Borderless Cue Tray + Studio Chips */}
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                  <div className="flex items-center gap-2">
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          disabled={!activeTrack}
                          onClick={togglePlay}
                          className="portfolio-cta h-7.5 w-[76px] px-2.5 text-xs"
                        >
                          {isPlaying ? (
                            <Pause className="size-3.5" weight="fill" />
                          ) : (
                            <Play className="size-3.5" weight="fill" />
                          )}
                          <span>{isPlaying ? "Pause" : "Play"}</span>
                        </button>
                      </TooltipTrigger>
                      <TooltipContent>
                        Play or pause <Kbd size="sm">Space</Kbd>
                      </TooltipContent>
                    </Tooltip>

                    <Tooltip>
                      <TooltipTrigger asChild>
                        <StudioChip disabled={!activeTrack} onClick={returnToStart}>
                          <ArrowCounterClockwise className="size-3.5" />
                          <span>Start</span>
                        </StudioChip>
                      </TooltipTrigger>
                      <TooltipContent>
                        Jump to first beat <Kbd size="sm">C</Kbd>
                      </TooltipContent>
                    </Tooltip>

                    <div className="ms-1.5 hidden items-center gap-1.5 sm:flex">
                      <PitchWakeSlider
                        value={pitchPct}
                        min={-8}
                        max={8}
                        step={0.1}
                        defaultValue={0}
                        bars={19}
                        bipolar
                        ariaLabel="Playback speed"
                        onChange={setPitchPct}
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

                  {/* Flat borderless Hot Cue Pads A–H (Rule 7.1) */}
                  <div className="cue-tray" role="group" aria-label="Saved jump points">
                    {HOT_CUE_PADS.map((pad) => {
                      const letter = String.fromCharCode(64 + pad);
                      const cue = activeTrack?.cues.find((c) => c.hot_cue === pad);
                      const cueHex = cue
                        ? CDJ_CUE_HEX[
                            cue.color && cue.color !== "None"
                              ? cue.color
                              : (HOT_CUE_COLORS[pad - 1] ?? "Green")
                          ]
                        : undefined;
                      return (
                        <Tooltip key={pad}>
                          <TooltipTrigger asChild>
                            <button
                              type="button"
                              disabled={!activeTrack}
                              data-has-cue={Boolean(cue)}
                              aria-label={cue ? `Jump to cue ${letter}` : `Save cue ${letter}`}
                              onClick={(e) => void handleHotCuePad(pad, e.shiftKey)}
                              onContextMenu={(e) => {
                                e.preventDefault();
                                void handleHotCuePad(pad, true);
                              }}
                              className="cue-pad"
                            >
                              {letter}
                              {cue && (
                                <span
                                  className="absolute top-[3px] left-1/2 size-[3.5px] -translate-x-1/2 rounded-full"
                                  style={{ backgroundColor: cueHex }}
                                />
                              )}
                            </button>
                          </TooltipTrigger>
                          <TooltipContent>
                            {cue
                              ? `${cue.comment || `Cue ${letter}`} (${formatTimecode(cue.time_ms)}) — right-click to clear`
                              : `Save cue ${letter}`}{" "}
                            <Kbd size="sm">{pad}</Kbd>
                          </TooltipContent>
                        </Tooltip>
                      );
                    })}
                  </div>

                  {/* Right Prep Actions — borderless chips separated by space (Rules 7.1 & 7.3) */}
                  <div className="flex items-center gap-1.5">
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <StudioChip
                          pressed={activeLoop !== null}
                          disabled={!activeTrack}
                          onClick={() => void handleSetBookmarkOrLoop(true)}
                        >
                          {activeLoop ? "Exit loop" : "Loop"}
                        </StudioChip>
                      </TooltipTrigger>
                      <TooltipContent>
                        4-beat loop <Kbd size="sm">L</Kbd>
                      </TooltipContent>
                    </Tooltip>

                    <Tooltip>
                      <TooltipTrigger asChild>
                        <StudioChip
                          disabled={!activeTrack}
                          onClick={() => void handleSetBookmarkOrLoop(false)}
                        >
                          Bookmark
                        </StudioChip>
                      </TooltipTrigger>
                      <TooltipContent>
                        Save CDJ memory cue <Kbd size="sm">M</Kbd>
                      </TooltipContent>
                    </Tooltip>

                    <Popover>
                      <PopoverTrigger asChild>
                        <StudioChip pressed={hasSafeEndLoop} disabled={!activeTrack}>
                          Beat grid
                        </StudioChip>
                      </PopoverTrigger>
                      <PopoverContent align="end" className="w-72 p-4">
                        <div className="flex flex-col gap-3.5">
                          <div className="type-body font-semibold">Beat & phrase prep</div>

                          <div className="flex flex-col gap-2.5 border-y border-border py-2.5">
                            <div className="flex items-center justify-between gap-3">
                              <span className="type-caption font-medium">Snap cues to beat</span>
                              <CossSwitch
                                aria-label="Snap cues to beat"
                                checked={quantizeSnap}
                                onCheckedChange={(v) => setQuantizeSnap(Boolean(v))}
                              />
                            </div>
                            <div className="flex items-center justify-between gap-3">
                              <span className="type-caption font-medium">Safe outro loop</span>
                              <CossSwitch
                                aria-label="Safe outro loop"
                                checked={hasSafeEndLoop}
                                onCheckedChange={() => void handleToggleSafeEndLoop()}
                              />
                            </div>
                          </div>

                          <div className="flex flex-col gap-1.5">
                            <span className="type-label">Shift beatgrid</span>
                            <div className="grid grid-cols-3 gap-1">
                              <StudioChip onClick={() => void handleBeatGridAdjust("slip-left")}>
                                Earlier
                              </StudioChip>
                              <StudioChip onClick={() => void handleBeatGridAdjust("set-here")}>
                                Beat 1
                              </StudioChip>
                              <StudioChip onClick={() => void handleBeatGridAdjust("slip-right")}>
                                Later
                              </StudioChip>
                            </div>
                          </div>

                          <div className="flex flex-col gap-1.5">
                            <span className="type-label">Tempo adjustment</span>
                            <div className="grid grid-cols-3 gap-1">
                              <StudioChip onClick={() => void handleBeatGridAdjust("half")}>
                                ÷ 2
                              </StudioChip>
                              <StudioChip onClick={() => void handleBeatGridAdjust("double")}>
                                × 2
                              </StudioChip>
                              <StudioChip onClick={() => void handleTapTempo()}>
                                Tap BPM
                              </StudioChip>
                            </div>
                          </div>

                          <div className="flex flex-col gap-1.5 border-t border-border pt-2.5">
                            <button
                              type="button"
                              onClick={() => void handleAutoPhraseMarkers()}
                              className="portfolio-secondary h-7.5 w-full text-xs"
                            >
                              Auto-mark phrases & outro loop
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                activeTrack && void handleReanalyzeTrack(activeTrack, true)
                              }
                              className="portfolio-secondary h-7.5 w-full text-xs"
                            >
                              Fluid beatgrid (vinyl & live)
                            </button>
                          </div>
                        </div>
                      </PopoverContent>
                    </Popover>

                    <Tooltip>
                      <TooltipTrigger asChild>
                        <StudioChip
                          pressed={showBlendDeck}
                          disabled={!activeTrack}
                          onClick={handleOpenBlendTester}
                        >
                          Test mix
                        </StudioChip>
                      </TooltipTrigger>
                      <TooltipContent>Audition a 2-song blend and save track pairs</TooltipContent>
                    </Tooltip>
                  </div>
                </div>

                {/* OPTIONAL DECK B — 2-DECK TRANSITION TESTER */}
                {showBlendDeck && (
                  <div
                    data-drop-deck="B"
                    className={cn(
                      "mt-0.5 flex flex-col gap-2.5 rounded-xl bg-foreground/[0.028] p-3 transition-shadow",
                      hoverDropDeck === "B" && "ring-2 ring-phosphor"
                    )}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2">
                        <CossBadge variant="ember" size="sm">
                          Deck B
                        </CossBadge>
                        <span className="type-body truncate font-medium">
                          {blendTrack ? blendTrack.title : "Drag any song here to test transition"}
                        </span>
                        {blendTrack && (
                          <span className="type-caption hidden truncate text-muted-foreground sm:inline">
                            {blendTrack.artist}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-4 tabular-nums">
                        {effectiveBpmB !== null && (
                          <span className="type-caption font-medium">
                            {effectiveBpmB.toFixed(1)}{" "}
                            <span className="font-normal text-muted-foreground">BPM</span>
                          </span>
                        )}
                        {blendKeyInfo && (
                          <span className="type-caption font-medium">
                            {blendKeyInfo.camelot}{" "}
                            <span className="font-normal text-muted-foreground">
                              {blendKeyInfo.classic}
                            </span>
                          </span>
                        )}
                        <span
                          ref={timecodeBRef}
                          className="text-sm font-semibold text-foreground tabular-nums"
                        >
                          00:00.00
                        </span>
                      </div>
                    </div>

                    <div className="oled flex h-[80px]">
                      <WebGpuWaveform
                        track={blendTrack}
                        clock={deckB.clock}
                        activeLoop={null}
                        isDark={isDark}
                        colorMode={studioSettings.waveform_style ?? "rgb"}
                        onSeek={(ms) => deckB.seek(ms)}
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={!blendTrack}
                          onClick={togglePlayB}
                          className="portfolio-cta h-7 w-[70px] px-2 text-xs"
                        >
                          {isPlayingB ? (
                            <Pause className="size-3" weight="fill" />
                          ) : (
                            <Play className="size-3" weight="fill" />
                          )}
                          <span>{isPlayingB ? "Pause" : "Play"}</span>
                        </button>
                        <StudioChip disabled={!blendTrack} onClick={returnToStartB}>
                          <ArrowCounterClockwise className="size-3" />
                          <span>Start</span>
                        </StudioChip>
                        <StudioChip
                          disabled={!blendTrack || !activeTrack}
                          onClick={handleSyncDeckBTempo}
                        >
                          Match tempo
                        </StudioChip>
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="type-label">A</span>
                        <PitchWakeSlider
                          value={crossfader}
                          min={0}
                          max={1}
                          step={0.02}
                          defaultValue={0.5}
                          bars={25}
                          bipolar={false}
                          ariaLabel="Transition blend crossfader"
                          onChange={setCrossfader}
                        />
                        <span className="type-label">B</span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <StudioChip
                          pressed={isDecksPaired}
                          disabled={
                            !activeTrack || !blendTrack || activeTrack.id === blendTrack.id
                          }
                          onClick={() => blendTrack && void handleToggleTrackPair(blendTrack)}
                        >
                          <LinkSimple className="size-3.5" />
                          <span>{isDecksPaired ? "Paired" : "Save pair"}</span>
                        </StudioChip>
                        <StudioChip
                          onClick={() => setShowBlendDeck(false)}
                          aria-label="Close Deck B"
                          className="px-2"
                        >
                          <X className="size-3.5" />
                        </StudioChip>
                      </div>
                    </div>
                  </div>
                )}
              </section>

              {/* ZONE 3 — SONG COLLECTION TOOLBAR & TABLE */}
              <main className="flex min-h-0 flex-1 flex-col bg-card">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-2.5">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <div className="flex items-baseline gap-2 pe-1.5">
                      <h2 className="type-title truncate">
                        {selectedNode ? selectedNode.name : "All songs"}
                      </h2>
                      <span className="type-caption text-muted-foreground tabular-nums">
                        {visibleTracks.length}
                      </span>
                    </div>

                    <div className="relative w-48 lg:w-56">
                      <MagnifyingGlass className="pointer-events-none absolute top-1/2 start-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        ref={searchInputRef}
                        type="search"
                        aria-label="Search songs"
                        placeholder="Search songs…"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        className="h-7.5 border-border bg-foreground/[0.035] ps-8 pe-7 text-[0.8125rem] dark:bg-white/[0.04]"
                      />
                      {searchQuery ? (
                        <button
                          type="button"
                          aria-label="Clear search"
                          onClick={() => setSearchQuery("")}
                          className="absolute top-1/2 end-2 grid size-4 -translate-y-1/2 place-items-center rounded text-muted-foreground hover:text-foreground"
                        >
                          <X className="size-3" />
                        </button>
                      ) : (
                        <span className="pointer-events-none absolute top-1/2 end-2 -translate-y-1/2 text-[11px] text-muted-foreground/60">
                          /
                        </span>
                      )}
                    </div>

                    {/* Borderless filter chips — zero counts on segmented/filter chips (avoid-12.png & Rule 7.1) */}
                    <div className="flex items-center gap-1" role="group" aria-label="Mix filters">
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <StudioChip
                            pressed={harmonicOnly}
                            disabled={!activeKeyInfo}
                            onClick={() => setHarmonicOnly((v) => !v)}
                          >
                            In key
                          </StudioChip>
                        </TooltipTrigger>
                        <TooltipContent>
                          Filter to songs in harmonic key with the loaded track
                        </TooltipContent>
                      </Tooltip>

                      <Tooltip>
                        <TooltipTrigger asChild>
                          <StudioChip
                            pressed={pairedOrRelatedOnly}
                            disabled={!activeTrack}
                            onClick={() => setPairedOrRelatedOnly((v) => !v)}
                          >
                            <LinkSimple className="size-3.5" />
                            <span>Next up</span>
                          </StudioChip>
                        </TooltipTrigger>
                        <TooltipContent>
                          Show saved transition pairs and songs within ±6% tempo & key
                        </TooltipContent>
                      </Tooltip>

                      <Popover>
                        <PopoverTrigger asChild>
                          <StudioChip pressed={activeTagFilterCount > 0}>
                            <SlidersHorizontal className="size-3.5" />
                            <span>Tags</span>
                            {activeTagFilterCount > 0 && (
                              <span className="led size-1.5" aria-hidden />
                            )}
                          </StudioChip>
                        </PopoverTrigger>
                        <PopoverContent align="start" className="w-72 p-3.5">
                          <div className="flex flex-col gap-2.5">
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
                                  Manage
                                </button>
                              </div>
                            </div>
                            <div className="flex flex-wrap gap-1">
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
                                      "h-6 rounded-md px-2 text-xs font-medium transition-colors",
                                      inc
                                        ? "bg-phosphor/14 text-phosphor-ink"
                                        : exc
                                          ? "bg-destructive/12 text-destructive line-through"
                                          : "bg-foreground/[0.045] text-muted-foreground hover:text-foreground"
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
                            <StudioChip onClick={() => void handleSortPlaylistHarmonic()}>
                              <ArrowsDownUp className="size-3.5" />
                              <span>Order by key</span>
                            </StudioChip>
                          </TooltipTrigger>
                          <TooltipContent>
                            Order playlist along the Camelot key wheel and BPM
                          </TooltipContent>
                        </Tooltip>
                      )}

                    {analyzingStatus && (
                      <span className="type-caption inline-flex items-center gap-1.5 font-medium text-phosphor-ink">
                        <ArrowsClockwise className="size-3.5 animate-spin" />
                        <span>{analyzingStatus}</span>
                      </span>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      className="portfolio-secondary h-7.5 px-3"
                      onClick={() => setShowImportDialog(true)}
                    >
                      <Plus className="size-3.5" />
                      <span>Add music</span>
                    </button>
                    <button
                      type="button"
                      className="portfolio-cta h-7.5 px-3.5"
                      onClick={() => void openUsbSyncForVolume()}
                    >
                      Export to USB
                    </button>
                  </div>
                </div>

                {/* Multi-Select Action Bar */}
                {selectedTrackIds.length >= 1 && (
                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border bg-foreground/[0.025] px-5 py-1.5">
                    <div className="flex items-center gap-3">
                      <span className="type-caption font-medium text-foreground tabular-nums">
                        {selectedTrackIds.length} selected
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

                    <div className="flex flex-wrap items-center gap-1.5">
                      <Popover>
                        <PopoverTrigger asChild>
                          <StudioChip className="h-7">
                            <Tag className="size-3.5" />
                            <span>Tag songs</span>
                          </StudioChip>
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
                                Edit groups
                              </button>
                            </div>

                            {studioSettings.tag_categories.map((cat) => (
                              <div key={cat.id} className="flex flex-col gap-1.5">
                                <span className="type-label">{cat.name}</span>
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
                                          "inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors",
                                          allHave
                                            ? "bg-phosphor/15 text-phosphor-ink"
                                            : someHave
                                              ? "bg-foreground/[0.08] text-foreground"
                                              : "bg-foreground/[0.045] text-muted-foreground hover:text-foreground"
                                        )}
                                      >
                                        {allHave && <Check className="size-3" weight="bold" />}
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
                                placeholder="New tag…"
                                value={batchNewTagInput}
                                onChange={(e) => setBatchNewTagInput(e.target.value)}
                                className="h-7 border-transparent bg-foreground/[0.045] text-xs"
                              />
                              <button
                                type="submit"
                                disabled={!batchNewTagInput.trim()}
                                className="portfolio-secondary h-7 px-2.5 text-xs"
                              >
                                Apply
                              </button>
                            </form>
                          </div>
                        </PopoverContent>
                      </Popover>

                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <StudioChip className="h-7">
                            <ListBullets className="size-3.5" />
                            <span>Add to playlist</span>
                          </StudioChip>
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
                        <StudioChip
                          className="h-7"
                          onClick={() => void handleBatchRemoveFromCurrentPlaylist()}
                        >
                          Remove from playlist
                        </StudioChip>
                      )}

                      <div
                        className="flex h-7 items-center gap-0.5 rounded-md bg-foreground/[0.042] px-1.5"
                        aria-label="Rate selected songs"
                      >
                        {[1, 2, 3, 4, 5].map((s) => (
                          <button
                            key={s}
                            type="button"
                            title={`Rate ${s} stars`}
                            onClick={() => void handleBatchRate(s)}
                            className="grid size-5 place-items-center rounded text-muted-foreground/60 hover:text-phosphor-ink"
                          >
                            <Star className="size-3" />
                          </button>
                        ))}
                      </div>

                      <StudioChip
                        onClick={() => void handleBatchDeleteTracks()}
                        className="h-7 hover:bg-destructive/12 hover:text-destructive"
                      >
                        <Trash className="size-3.5" />
                        <span>Delete</span>
                      </StudioChip>
                    </div>
                  </div>
                )}

                {/* Song Data Table (Coss UI Checkbox + sentence-case headers — Rule 2.2) */}
                <div className="min-h-0 flex-1 overflow-y-auto scroll-pt-9 overscroll-contain">
                  {visibleTracks.length === 0 ? (
                    <div className="flex h-56 flex-col items-center justify-center gap-2.5 px-6 text-center">
                      <p className="type-body font-medium text-foreground">
                        {isFiltered
                          ? "No songs match active filters"
                          : selectedNode
                            ? `“${selectedNode.name}” is empty`
                            : "No songs in library"}
                      </p>
                      {isFiltered ? (
                        <button
                          type="button"
                          className="portfolio-secondary h-7.5 px-3"
                          onClick={() => {
                            setSearchQuery("");
                            setHarmonicOnly(false);
                            setPairedOrRelatedOnly(false);
                            setIncludedFilterTags([]);
                            setExcludedFilterTags([]);
                          }}
                        >
                          Reset filters
                        </button>
                      ) : (
                        <div className="flex flex-wrap items-center justify-center gap-2">
                          {selectedNode && (
                            <button
                              type="button"
                              className="portfolio-secondary h-7.5 px-3"
                              onClick={() => setSelectedPlaylistId(null)}
                            >
                              Browse all songs
                            </button>
                          )}
                          <button
                            type="button"
                            className="portfolio-cta h-7.5 px-3"
                            onClick={() => void triggerBrowseFiles()}
                          >
                            Choose audio files
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <table className="w-full table-fixed border-collapse">
                      <thead className="sticky top-0 z-10 border-b border-border bg-card/95 backdrop-blur-xs">
                        <tr className="h-9">
                          <th className="w-10 ps-5 pe-1 text-start">
                            <div className="flex items-center">
                              <CossCheckbox
                                checked={allInViewSelected}
                                indeterminate={someInViewSelected}
                                aria-label="Select all songs in view"
                                onCheckedChange={() => {
                                  setSelectedTrackIds(
                                    allInViewSelected ? [] : visibleTracks.map((t) => t.id)
                                  );
                                }}
                              />
                            </div>
                          </th>
                          <th className="type-label w-10 px-1.5 text-start">#</th>
                          <th className="type-label px-2.5 text-start">
                            <button
                              type="button"
                              onClick={() => toggleColumnSort("title")}
                              className="inline-flex items-center gap-1 transition-colors hover:text-foreground"
                            >
                              <span>Song</span>
                              {sortCol === "title" && <span>{sortAsc ? "↑" : "↓"}</span>}
                            </button>
                          </th>
                          <th className="type-label hidden w-[26%] px-2.5 text-start md:table-cell">
                            <button
                              type="button"
                              onClick={() => toggleColumnSort("artist")}
                              className="inline-flex items-center gap-1 transition-colors hover:text-foreground"
                            >
                              <span>Artist</span>
                              {sortCol === "artist" && <span>{sortAsc ? "↑" : "↓"}</span>}
                            </button>
                          </th>
                          <th className="type-label w-20 px-2.5 text-end">
                            <button
                              type="button"
                              onClick={() => toggleColumnSort("bpm")}
                              className="inline-flex items-center justify-end gap-1 transition-colors hover:text-foreground"
                            >
                              <span>Tempo</span>
                              {sortCol === "bpm" && <span>{sortAsc ? "↑" : "↓"}</span>}
                            </button>
                          </th>
                          <th className="type-label w-24 ps-4 pe-2.5 text-start">
                            <button
                              type="button"
                              onClick={() => toggleColumnSort("key")}
                              className="inline-flex items-center gap-1 transition-colors hover:text-foreground"
                            >
                              <span>Key</span>
                              {sortCol === "key" && <span>{sortAsc ? "↑" : "↓"}</span>}
                            </button>
                          </th>
                          <th className="type-label hidden w-16 px-2.5 text-end sm:table-cell">
                            <button
                              type="button"
                              onClick={() => toggleColumnSort("duration")}
                              className="inline-flex items-center justify-end gap-1 transition-colors hover:text-foreground"
                            >
                              <span>Length</span>
                              {sortCol === "duration" && <span>{sortAsc ? "↑" : "↓"}</span>}
                            </button>
                          </th>
                          <th className="w-12 ps-2 pe-5 text-end" aria-label="Actions" />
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
                                  e.stopPropagation();
                                  toggleRowSelection(tr.id, e.shiftKey);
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
                                "group/row h-10 cursor-pointer transition-colors duration-100 select-none",
                                isBatchSelected
                                  ? "bg-phosphor/[0.085]"
                                  : isLoaded
                                    ? "bg-foreground/[0.04]"
                                    : isLoadedB
                                      ? "bg-phosphor/[0.05]"
                                      : "hover:bg-foreground/[0.022]",
                                isBeingDragged && "opacity-45"
                              )}
                            >
                              <td
                                className="ps-5 pe-1"
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (e.target === e.currentTarget) {
                                    toggleRowSelection(tr.id, e.shiftKey);
                                  }
                                }}
                              >
                                <div className="flex items-center">
                                  <CossCheckbox
                                    checked={isBatchSelected}
                                    aria-label={`Select ${tr.title}`}
                                    onPointerDown={(e) => {
                                      rowCheckboxShiftRef.current = e.shiftKey;
                                      e.stopPropagation();
                                    }}
                                    onClick={(e) => e.stopPropagation()}
                                    onCheckedChange={() => {
                                      toggleRowSelection(tr.id, rowCheckboxShiftRef.current);
                                      rowCheckboxShiftRef.current = false;
                                    }}
                                  />
                                </div>
                              </td>

                              <td className="px-1.5 text-xs text-muted-foreground tabular-nums">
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
                              </td>

                              <td className="px-2.5" title={tr.title}>
                                <div className="flex items-center gap-1.5">
                                  <span className="type-body truncate font-medium text-foreground">
                                    {tr.title}
                                  </span>
                                  {isPaired && (
                                    <Tooltip>
                                      <TooltipTrigger asChild>
                                        <span
                                          className="inline-flex shrink-0 text-phosphor-ink"
                                          aria-label="Saved transition pair"
                                        >
                                          <LinkSimple className="size-3.5" />
                                        </span>
                                      </TooltipTrigger>
                                      <TooltipContent>
                                        Paired with “{activeTrack?.title}”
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
                                <span className="type-caption text-muted-foreground">
                                  {tr.artist}
                                </span>
                              </td>

                              <td className="type-body px-2.5 text-end font-medium tabular-nums">
                                {tr.bpm.toFixed(1)}
                              </td>

                              <td className="type-caption ps-4 pe-2.5 tabular-nums">
                                {keyEntry ? (
                                  <span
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
                                      <span className="text-xs text-muted-foreground/75">
                                        {keyEntry.classic}
                                      </span>
                                    )}
                                    {isHarmonic && (
                                      <span
                                        className="size-1.5 shrink-0 rounded-full bg-success"
                                        aria-label="Harmonic match"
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

                              <td
                                className="ps-2 pe-5 text-end"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild>
                                    <button
                                      type="button"
                                      aria-label={`Options for ${tr.title}`}
                                      className="inline-grid size-7 place-items-center rounded-md text-muted-foreground opacity-65 transition-[opacity,background-color,color] group-hover/row:opacity-100 hover:bg-foreground/[0.065] hover:text-foreground aria-expanded:bg-foreground/[0.08] aria-expanded:text-foreground aria-expanded:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                                    >
                                      <DotsThree className="size-4" weight="bold" />
                                    </button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="end" className="w-60">
                                    <div className="px-2.5 pt-1.5 pb-1">
                                      <div className="type-caption truncate font-medium text-foreground">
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
                                      <Play className="size-3.5" weight="fill" />
                                      <span>Play song</span>
                                    </DropdownMenuItem>

                                    {!isLoaded && (
                                      <DropdownMenuItem
                                        onClick={() => void loadTrackOnBlendDeck(tr.id, true)}
                                      >
                                        <VinylRecord className="size-3.5" />
                                        <span>Test transition on Deck B</span>
                                      </DropdownMenuItem>
                                    )}

                                    {activeTrack && !isLoaded && (
                                      <DropdownMenuItem
                                        onClick={() => void handleToggleTrackPair(tr)}
                                      >
                                        <LinkSimple className="size-3.5" />
                                        <span>
                                          {isPaired ? "Unpair from current song" : "Pair with current song"}
                                        </span>
                                      </DropdownMenuItem>
                                    )}

                                    <DropdownMenuItem
                                      onClick={() => void handleReanalyzeTrack(tr, false)}
                                    >
                                      <Waveform className="size-3.5" />
                                      <span>Re-analyze key & BPM</span>
                                    </DropdownMenuItem>

                                    <DropdownMenuItem
                                      onClick={() => void handleReanalyzeTrack(tr, true)}
                                    >
                                      <ArrowsClockwise className="size-3.5" />
                                      <span>Fluid beatgrid (vinyl / live)</span>
                                    </DropdownMenuItem>

                                    <DropdownMenuSeparator />

                                    <div className="flex items-center justify-between px-2.5 pb-0.5">
                                      <DropdownMenuLabel className="p-0">Tags</DropdownMenuLabel>
                                      <button
                                        type="button"
                                        onClick={() => setActiveView("settings")}
                                        className="text-[11px] font-medium text-phosphor-ink hover:underline"
                                      >
                                        Manage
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
                                              "h-5.5 rounded px-1.5 text-[11px] font-medium transition-colors",
                                              has
                                                ? "bg-phosphor/15 text-phosphor-ink"
                                                : "bg-foreground/[0.045] text-muted-foreground hover:text-foreground"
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
                                    <div className="flex items-center justify-between px-2.5 py-1">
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
                                              weight={star <= tr.rating ? "fill" : "regular"}
                                              className={cn(
                                                "size-3.5",
                                                star <= tr.rating && "text-phosphor-ink"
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
                                        <p className="px-2.5 py-1.5 text-xs text-muted-foreground">
                                          Hi-res master — auto-converts to 44.1 kHz PCM WAV on USB
                                          export.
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
        </div>

        {/* EXPORT TO USB DIALOG */}
        <Dialog open={showUsbDialog} onOpenChange={setShowUsbDialog}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Export to USB</DialogTitle>
              <DialogDescription>
                Writes playlists, keys, beatgrids, cues, tags, and track pairs for CDJ, XDJ, and
                OneLibrary players.
              </DialogDescription>
            </DialogHeader>

            <div className="flex flex-col gap-1.5">
              <span className="type-label">Drive</span>
              {usbVolumes.length === 0 ? (
                <p className="type-caption rounded-xl bg-foreground/[0.035] px-3.5 py-4 text-center text-muted-foreground">
                  Plug in a USB drive to export.
                </p>
              ) : (
                <div
                  role="radiogroup"
                  aria-label="Choose USB drive"
                  className="overflow-hidden rounded-xl border border-border"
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
                        className="flex h-10 w-full items-center gap-2.5 border-t border-border px-3.5 text-start transition-colors outline-none first:border-t-0 hover:bg-foreground/[0.025]"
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
                            selected ? "font-medium text-foreground" : "text-muted-foreground"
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

            <div className="flex flex-col divide-y divide-border overflow-hidden rounded-xl border border-border">
              <div className="flex items-center justify-between gap-4 px-3.5 py-3">
                <span className="type-body font-medium">
                  Convert hi-res & FLAC for older CDJs
                </span>
                <CossSwitch
                  aria-label="Support older club players"
                  checked={convertForOlderPlayers}
                  onCheckedChange={(v) => setConvertForOlderPlayers(Boolean(v))}
                />
              </div>
              <div className="flex items-center justify-between gap-4 px-3.5 py-3">
                <span className="type-body font-medium">Match song loudness on USB</span>
                <CossSwitch
                  aria-label="Match song loudness on USB"
                  checked={matchUsbLoudness}
                  onCheckedChange={(v) => setMatchUsbLoudness(Boolean(v))}
                />
              </div>
            </div>

            {(exportReport || healthReport) && (
              <div className="flex flex-col gap-2" aria-live="polite">
                {exportReport && (
                  <StatusReadout
                    ok
                    title={`Exported ${exportReport.tracks_exported} songs and ${exportReport.playlists_exported} playlists`}
                    detail={`${exportReport.elapsed_ms} ms`}
                  />
                )}
                {healthReport && (
                  <StatusReadout
                    ok={healthReport.healthy}
                    title={
                      healthReport.healthy
                        ? "Drive healthy — all audio & databases verified"
                        : `${healthReport.issues.length} issue(s) found`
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
                <button
                  type="button"
                  disabled={!usbTarget || usbBusy || auditBusy}
                  onClick={() => void handleRunUsbAudit()}
                  className="portfolio-secondary h-8 px-3"
                >
                  {auditBusy ? "Checking…" : "Verify drive"}
                </button>
                <button
                  type="button"
                  onClick={() => void handleExportRekordboxXml()}
                  className="studio-chip h-8 px-2.5"
                >
                  Save XML
                </button>
              </div>
              <button
                type="button"
                disabled={!usbTarget || auditBusy || usbBusy}
                onClick={() => void handleRunUsbExport()}
                className="portfolio-cta h-8 px-4"
              >
                {usbBusy ? "Exporting…" : "Export drive"}
              </button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* ADD & ORGANIZE MUSIC DIALOG */}
        <Dialog open={showImportDialog} onOpenChange={setShowImportDialog}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Add music</DialogTitle>
              <DialogDescription>
                Imported tracks are automatically analyzed for key, BPM, beatgrid, and CDJ
                waveforms.
              </DialogDescription>
            </DialogHeader>

            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => void triggerBrowseFiles()}
                className="flex flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-border-strong bg-foreground/[0.025] px-4 py-4 text-center transition-colors hover:bg-foreground/[0.045]"
              >
                <span className="type-body font-medium text-foreground">
                  Browse audio files on your Mac
                </span>
                <span className="type-caption text-muted-foreground">
                  WAV, AIFF, FLAC, MP3, or M4A
                </span>
              </button>

              <form onSubmit={handleImportAudio} className="flex gap-2">
                <Input
                  id="import-audio"
                  aria-label="File path"
                  placeholder="Or paste an audio file path…"
                  value={importAudioInput}
                  onChange={(e) => setImportAudioInput(e.target.value)}
                  className="h-8 border-transparent bg-foreground/[0.045] text-[0.8125rem]"
                />
                <button
                  type="submit"
                  disabled={!importAudioInput.trim()}
                  className="portfolio-secondary h-8 shrink-0 px-3"
                >
                  Add
                </button>
              </form>
            </div>

            <div className="flex flex-col divide-y divide-border overflow-hidden rounded-xl border border-border">
              <div className="flex items-center justify-between gap-4 px-3.5 py-3">
                <span className="type-body font-medium">Apple Music / iTunes</span>
                <button
                  type="button"
                  disabled={appleSyncBusy}
                  onClick={() => void handleSyncAppleMusic()}
                  className="portfolio-secondary h-7.5 shrink-0 px-3 text-xs"
                >
                  {appleSyncBusy ? "Syncing…" : "Sync library"}
                </button>
              </div>

              <div className="flex items-center justify-between gap-4 px-3.5 py-3">
                <span className="type-body font-medium">Moved files & JSON backup</span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    disabled={maintainBusy}
                    onClick={() => void handleMaintainLibrary(isTauriRuntime())}
                    className="portfolio-secondary h-7.5 px-2.5 text-xs"
                  >
                    {maintainBusy ? "Scanning…" : "Relocate"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExportFreeBackup()}
                    className="studio-chip h-7.5 px-2.5 text-xs"
                  >
                    Backup
                  </button>
                </div>
              </div>

              {usbVolumes.some((v) => v.has_pioneer_folder) && (
                <div className="flex items-center justify-between gap-4 px-3.5 py-3">
                  <span className="type-body font-medium">Recover from CDJ USB</span>
                  <button
                    type="button"
                    onClick={() => {
                      const stick = usbVolumes.find((v) => v.has_pioneer_folder) ?? usbVolumes[0];
                      if (stick) void handleRecoverFromCdjUsb(stick);
                    }}
                    className="portfolio-secondary h-7.5 shrink-0 px-2.5 text-xs"
                  >
                    Recover USB
                  </button>
                </div>
              )}
            </div>

            <form onSubmit={handleImportXml} className="flex flex-col gap-1.5">
              <label htmlFor="import-xml" className="type-label">
                Rekordbox or iTunes XML
              </label>
              <div className="flex gap-2">
                <Input
                  id="import-xml"
                  placeholder="/Users/milan/Music/rekordbox.xml"
                  value={importXmlInput}
                  onChange={(e) => setImportXmlInput(e.target.value)}
                  className="h-8 border-transparent bg-foreground/[0.045] text-[0.8125rem]"
                />
                <button
                  type="submit"
                  disabled={!importXmlInput.trim()}
                  className="portfolio-secondary h-8 shrink-0 px-3"
                >
                  Import
                </button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      </div>
    </MotionConfig>
  );
};
