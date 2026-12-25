import React, { useEffect, useMemo, useRef, useState } from "react";
import { motion, MotionConfig } from "motion/react";
import { toast } from "sonner";
import { Check, Moon, MoreHorizontal, Pause, Play, Plus, Search, Sun } from "lucide-react";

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
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

import { FerriteApi } from "./api";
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

/** Colours written to the exported cues, as shown on the players. */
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
const RATINGS = [0, 1, 2, 3, 4, 5];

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

/** A flush key for use inside a `.keywell`. `pressed` latches it down and lights it. */
function Key({
  pressed,
  className,
  ...props
}: React.ComponentProps<"button"> & { pressed?: boolean }) {
  return <button type="button" aria-pressed={pressed} className={cn("key", className)} {...props} />;
}

function NavItem({
  label,
  count,
  active,
  onSelect,
}: {
  label: string;
  count: number;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={active || undefined}
      className={cn(
        "relative flex h-7 w-full items-center gap-2 px-4 text-[13px] transition-colors duration-150",
        active
          ? "font-semibold text-foreground"
          : "font-medium text-sidebar-foreground hover:text-foreground"
      )}
    >
      {active && (
        <motion.span
          layoutId="sidebar-indicator"
          transition={{ type: "spring", duration: 0.25, bounce: 0 }}
          className="absolute inset-y-1.5 left-0 w-0.5 bg-phosphor"
        />
      )}
      <span className="flex-1 truncate text-start">{label}</span>
      <span className="text-[11px] font-medium text-muted-foreground tabular-nums">{count}</span>
    </button>
  );
}

function SwitchRow({
  label,
  hint,
  checked,
  onCheckedChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5">
      <div className="min-w-0">
        <div className="text-[13px] font-medium">{label}</div>
        <div className="text-[11.5px] text-muted-foreground">{hint}</div>
      </div>
      <Switch
        aria-label={label}
        checked={checked}
        onCheckedChange={onCheckedChange}
        className="data-[on=true]:bg-phosphor"
      />
    </div>
  );
}

function Readout({ ok, label, value }: { ok: boolean; label: string; value: string }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 3 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.14, ease: [0.23, 1, 0.32, 1] }}
      className="flex items-center gap-2 text-xs"
    >
      <span
        className={cn("size-1.5 shrink-0 rounded-full", ok ? "bg-success" : "bg-destructive")}
      />
      <span className="flex-1 font-medium">{label}</span>
      <span className="telemetry text-muted-foreground">{value}</span>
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
  const [harmonicOnly, setHarmonicOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  // The playhead is not state: it lives in `deck.clock`, which draws it directly.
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
  const [usbAllowFlac, setUsbAllowFlac] = useState(true);
  const [usbIncludeOneLib, setUsbIncludeOneLib] = useState(true);
  const [usbBusy, setUsbBusy] = useState(false);
  const [auditBusy, setAuditBusy] = useState(false);
  const [exportReport, setExportReport] = useState<UsbExportReport | null>(null);
  const [healthReport, setHealthReport] = useState<UsbHealthReport | null>(null);

  const [importAudioInput, setImportAudioInput] = useState("");
  const [importXmlInput, setImportXmlInput] = useState("");

  const searchInputRef = useRef<HTMLInputElement>(null);
  const timecodeRef = useRef<HTMLSpanElement>(null);
  const remainingRef = useRef<HTMLSpanElement>(null);
  const deckRequestRef = useRef(0);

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

  // Written straight to the DOM on every frame, without a React render.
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

  const togglePlay = () => {
    if (!activeTrack) return;
    if (deck.clock.playing) deck.pause();
    else deck.play();
    setIsPlaying(deck.clock.playing);
  };

  const returnToCue = () => {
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

  const selectTrackForDeck = async (trackId: number) => {
    // Every selection counts, so picking the loaded track cancels a pending load.
    const request = ++deckRequestRef.current;
    if (activeTrack?.id === trackId) return;
    try {
      const full = await FerriteApi.loadDeckTrack(trackId);
      if (request !== deckRequestRef.current) return;
      setActiveLoop(null);
      setActiveTrack(full);
    } catch (err) {
      toast.error(`Unable to load track: ${String(err)}`);
    }
  };

  const syncUpdatedTrack = (updated: Track) => {
    // Cue and grid edits leave the audio alone; keeping the waveform avoids redrawing it.
    setActiveTrack((prev) =>
      prev?.id === updated.id ? { ...updated, waveform: prev.waveform ?? updated.waveform } : prev
    );
    setTracks((prev) =>
      prev.map((t) => (t.id === updated.id ? { ...updated, waveform: t.waveform } : t))
    );
  };

  const handleHotCuePad = async (padNum: number, clear: boolean) => {
    if (!activeTrack) return;
    const letter = String.fromCharCode(64 + padNum);
    const existing = activeTrack.cues.find((c) => c.hot_cue === padNum);

    if (clear) {
      if (!existing) return;
      syncUpdatedTrack(await FerriteApi.deleteCuePoint(activeTrack.id, existing.id));
      toast(`Cleared cue ${letter}`);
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
    toast(`Cue ${letter} set at ${formatTimecode(snapped)}`);
  };

  const handleSetMemoryOrLoop = async (asFourBeatLoop: boolean) => {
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

  // No dependency list: the handler always sees the current render, and playback causes none.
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
        returnToCue();
      } else if (e.code === "KeyL") {
        void handleSetMemoryOrLoop(true);
      } else if (/^Digit[1-8]$/.test(e.code)) {
        // By code: with Shift held, `key` is a symbol rather than the digit.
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
        const keyTxt = t.key ? CAMELOT_MAP[t.key.id]?.camelot ?? "" : "";
        const hay =
          `${t.title} ${t.artist} ${t.album} ${t.label} ${t.genre} ${keyTxt}`.toLowerCase();
        return tokens.every((tok) => hay.includes(tok));
      });
    }
    return list;
  }, [tracks, playlists, selectedPlaylistId, harmonicOnly, activeTrack?.key, searchQuery]);

  const chooseUsbTarget = (volume: UsbVolumeCandidate | null) => {
    setUsbTarget(volume);
    // The reports describe the drive they ran on.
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
      toast.error(`Unable to list drives: ${String(err)}`);
    }
  };

  const handleRunUsbExport = async () => {
    if (!usbTarget || usbBusy) return;
    setUsbBusy(true);
    setHealthReport(null);
    try {
      const rep = await FerriteApi.exportCdjUsb(usbTarget.path, {
        device_name: usbTarget.name || "CLUB_USB",
        allow_flac: usbAllowFlac,
        include_onelibrary: usbIncludeOneLib,
        selected_playlist_ids: null,
      });
      setExportReport(rep);
    } catch (err) {
      toast.error(`Sync failed: ${String(err)}`);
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
      toast.error(`Verify failed: ${String(err)}`);
    } finally {
      setAuditBusy(false);
    }
  };

  const handleCreateCrate = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newCrateName.trim();
    if (!name) return;
    setPlaylists(await FerriteApi.createCrate(name, 0, false));
    setNewCrateName("");
    setCratePopoverOpen(false);
    toast(`Created "${name}"`);
  };

  const handleRate = async (trackId: number, rating: number) => {
    syncUpdatedTrack(await FerriteApi.updateTrackPrep({ track_id: trackId, rating }));
  };

  const handleAddToCrate = async (crate: PlaylistNode, trackId: number) => {
    setPlaylists(await FerriteApi.addTrackToCrate(crate.id, trackId));
    toast(`Added to ${crate.name}`);
  };

  const handleImportAudio = async (e: React.FormEvent) => {
    e.preventDefault();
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
  };

  const handleImportXml = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importXmlInput.trim()) return;
    try {
      const [trackCount, crateCount] = await FerriteApi.importRekordboxXml(importXmlInput);
      const fresh = await FerriteApi.bootstrap();
      setTracks(fresh.tracks);
      setPlaylists(fresh.playlists);
      setImportXmlInput("");
      setShowImportDialog(false);
      toast.success(`Imported ${trackCount} tracks and ${crateCount} crates`);
    } catch (err) {
      toast.error(String(err));
    }
  };

  const effectiveBpm = activeTrack ? activeTrack.bpm * (1 + pitchPct / 100) : null;
  const activeKeyInfo = activeTrack?.key ? CAMELOT_MAP[activeTrack.key.id] : null;
  const crates = playlists.filter((p) => !p.is_folder);
  const selectedCrate = crates.find((p) => p.id === selectedPlaylistId);
  const isFiltered = harmonicOnly || searchQuery.trim() !== "";

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex h-dvh w-full overflow-hidden bg-background text-foreground">
        {/* SIDEBAR */}
        <aside className="flex w-[200px] shrink-0 flex-col border-r border-border bg-sidebar select-none">
          <div className="flex h-12 shrink-0 items-center gap-2 pr-2.5 pl-4">
            <span className="text-[15px] font-semibold tracking-tight">ferrite</span>
            <span className="led mt-1 size-1" />
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={isDark ? "Switch to light theme" : "Switch to dark theme"}
              className="ml-auto grid size-6 place-items-center rounded-md text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              {isDark ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
            </button>
          </div>

          <nav className="flex min-h-0 flex-1 flex-col overflow-y-auto pt-1 pb-4">
            <NavItem
              label="Collection"
              count={tracks.length}
              active={selectedPlaylistId === null}
              onSelect={() => setSelectedPlaylistId(null)}
            />

            <div className="mt-5 flex h-7 items-center justify-between pr-2.5 pl-4">
              <span className="text-[11px] font-medium text-muted-foreground">Crates</span>
              <Popover open={cratePopoverOpen} onOpenChange={setCratePopoverOpen}>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className="grid size-6 place-items-center rounded-md text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    aria-label="Create crate"
                  >
                    <Plus className="size-3.5" />
                  </button>
                </PopoverTrigger>
                <PopoverContent side="right" align="start" className="w-56">
                  <form onSubmit={handleCreateCrate} className="flex flex-col gap-2.5">
                    <label htmlFor="new-crate" className="text-xs font-medium">
                      New crate
                    </label>
                    <Input
                      id="new-crate"
                      autoFocus
                      placeholder="Closing set"
                      value={newCrateName}
                      onChange={(e) => setNewCrateName(e.target.value)}
                    />
                    <Button type="submit" flat size="xs" className="self-end">
                      Create
                    </Button>
                  </form>
                </PopoverContent>
              </Popover>
            </div>

            {playlists.map((pl) =>
              pl.is_folder ? (
                <div
                  key={pl.id}
                  className="flex h-7 items-center truncate px-4 text-[11px] text-muted-foreground/80"
                >
                  {pl.name}
                </div>
              ) : (
                <NavItem
                  key={pl.id}
                  label={pl.name}
                  count={pl.track_ids.length}
                  active={selectedPlaylistId === pl.id}
                  onSelect={() => setSelectedPlaylistId(pl.id)}
                />
              )
            )}
          </nav>

          <div className="shrink-0 border-t border-border py-2.5">
            <div className="flex h-6 items-center px-4 text-[11px] font-medium text-muted-foreground">
              Drives
            </div>
            {usbVolumes.length === 0 && (
              <div className="flex h-7 items-center px-4 text-xs text-muted-foreground">
                None connected
              </div>
            )}
            {usbVolumes.map((vol) => (
              <button
                key={vol.path}
                type="button"
                onClick={() => void openUsbSyncForVolume(vol)}
                className="group flex h-7 w-full items-center gap-2 px-4 text-xs font-medium text-sidebar-foreground transition-colors hover:text-foreground"
              >
                <span className="flex-1 truncate text-start">{vol.name}</span>
                <span className="text-[11px] opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                  Sync
                </span>
              </button>
            ))}
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {/* DECK */}
          <section className="flex shrink-0 flex-col gap-3 border-b border-border bg-card px-4 pt-3 pb-3">
            <div className="flex items-end justify-between gap-6">
              <div className="min-w-0">
                <h1 className="truncate text-[15px] leading-5 font-semibold tracking-tight">
                  {activeTrack?.title ?? "Select a track"}
                </h1>
                <p className="truncate text-xs leading-4 text-muted-foreground">
                  {activeTrack
                    ? [activeTrack.artist, activeTrack.label].filter(Boolean).join(" · ")
                    : "Nothing on the deck"}
                </p>
              </div>

              <div className="flex shrink-0 items-baseline gap-4 leading-none whitespace-nowrap tabular-nums">
                <span className="text-[13px] font-medium">
                  {effectiveBpm === null ? "–" : effectiveBpm.toFixed(2)}
                  <span className="ml-1 text-[11px] text-muted-foreground">BPM</span>
                </span>
                {activeKeyInfo && (
                  <span className="text-[13px] font-medium">{activeKeyInfo.camelot}</span>
                )}
                {/* The playback clock owns the text of these two. */}
                <span ref={remainingRef} className="text-[13px] text-muted-foreground" />
                <span
                  ref={timecodeRef}
                  className="font-[family-name:var(--font-code)] text-[26px] tracking-[-0.04em]"
                />
              </div>
            </div>

            <div className="oled flex h-[182px]">
              <WebGpuWaveform track={activeTrack} clock={deck.clock} activeLoop={activeLoop} />
              <JogRing track={activeTrack} clock={deck.clock} />
            </div>

            {/* INSTRUMENT STRIP: every item is fixed width, so the row never wraps. */}
            <div className="flex items-center gap-3">
              <div className="keywell">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Key
                      pressed={isPlaying}
                      disabled={!activeTrack}
                      onClick={togglePlay}
                      aria-label="Play"
                      className="w-10"
                    >
                      {isPlaying ? (
                        <Pause className="size-3 fill-current" />
                      ) : (
                        <Play className="size-3 fill-current" />
                      )}
                      {isPlaying && <span className="led absolute top-1 right-1 size-[3px]" />}
                    </Key>
                  </TooltipTrigger>
                  <TooltipContent>
                    Play or pause <Kbd size="sm">Space</Kbd>
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Key disabled={!activeTrack} onClick={returnToCue} className="w-10">
                      Cue
                    </Key>
                  </TooltipTrigger>
                  <TooltipContent>
                    Return to first beat <Kbd size="sm">C</Kbd>
                  </TooltipContent>
                </Tooltip>
              </div>

              <div className="flex w-[104px] shrink-0 items-center gap-2">
                <input
                  type="range"
                  aria-label="Pitch"
                  min={-8}
                  max={8}
                  step={0.1}
                  value={pitchPct}
                  onChange={(e) => setPitchPct(Number(e.target.value))}
                  className="pitch min-w-0 flex-1"
                />
                <button
                  type="button"
                  onClick={() => setPitchPct(0)}
                  aria-label="Reset pitch"
                  className={cn(
                    "w-10 shrink-0 text-end text-[11px] font-medium tabular-nums transition-colors hover:text-foreground",
                    pitchPct === 0 ? "text-muted-foreground" : "text-phosphor-ink"
                  )}
                >
                  {pitchPct > 0 ? "+" : ""}
                  {pitchPct.toFixed(1)}%
                </button>
              </div>

              <div className="keywell" role="group" aria-label="Hot cues">
                {HOT_CUE_PADS.map((pad) => {
                  const letter = String.fromCharCode(64 + pad);
                  const cue = activeTrack?.cues.find((c) => c.hot_cue === pad);
                  return (
                    <Tooltip key={pad}>
                      <TooltipTrigger asChild>
                        <Key
                          disabled={!activeTrack}
                          aria-label={cue ? `Jump to cue ${letter}` : `Set cue ${letter}`}
                          onClick={(e) => void handleHotCuePad(pad, e.shiftKey)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            void handleHotCuePad(pad, true);
                          }}
                          className={cn(
                            "w-[26px] lg:w-8 xl:w-9",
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
                          ? `${cue.comment || `Cue ${letter}`} at ${formatTimecode(cue.time_ms)}. Shift-click clears`
                          : `Set cue ${letter}`}
                        <Kbd size="sm">{pad}</Kbd>
                      </TooltipContent>
                    </Tooltip>
                  );
                })}
              </div>

              <div className="keywell ml-auto">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Key
                      pressed={activeLoop !== null}
                      disabled={!activeTrack}
                      onClick={() => void handleSetMemoryOrLoop(true)}
                      className="w-11"
                    >
                      Loop
                    </Key>
                  </TooltipTrigger>
                  <TooltipContent>
                    {activeLoop ? "Exit loop" : "4-beat loop"} <Kbd size="sm">L</Kbd>
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Key
                      disabled={!activeTrack}
                      onClick={() => void handleSetMemoryOrLoop(false)}
                      className="w-10"
                    >
                      Mem
                    </Key>
                  </TooltipTrigger>
                  <TooltipContent>Save memory cue</TooltipContent>
                </Tooltip>
                <Popover>
                  <PopoverTrigger asChild>
                    <Key disabled={!activeTrack} className="w-10">
                      Grid
                    </Key>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-52">
                    <div className="flex flex-col gap-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium">Snap to beat</span>
                        <Switch
                          aria-label="Snap to beat"
                          checked={quantizeSnap}
                          onCheckedChange={setQuantizeSnap}
                          className="data-[on=true]:bg-phosphor"
                        />
                      </div>
                      <div className="keywell">
                        <Key
                          className="flex-1"
                          onClick={() => void handleBeatGridAdjust("slip-left")}
                        >
                          −5 ms
                        </Key>
                        <Key
                          className="flex-1"
                          onClick={() => void handleBeatGridAdjust("set-here")}
                        >
                          Set 1.1
                        </Key>
                        <Key
                          className="flex-1"
                          onClick={() => void handleBeatGridAdjust("slip-right")}
                        >
                          +5 ms
                        </Key>
                      </div>
                      <div className="keywell">
                        <Key className="flex-1" onClick={() => void handleBeatGridAdjust("half")}>
                          ÷2 BPM
                        </Key>
                        <Key className="flex-1" onClick={() => void handleBeatGridAdjust("double")}>
                          ×2 BPM
                        </Key>
                      </div>
                    </div>
                  </PopoverContent>
                </Popover>
              </div>
            </div>
          </section>

          {/* TRACK TABLE */}
          <main className="flex min-h-0 flex-1 flex-col">
            <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4">
              <div className="relative w-full max-w-[240px]">
                <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  ref={searchInputRef}
                  type="search"
                  aria-label="Search tracks"
                  placeholder={selectedCrate ? `Search ${selectedCrate.name}` : "Search"}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="h-7 border-transparent bg-well ps-7 text-[13px] md:text-[13px] dark:bg-well"
                />
              </div>
              <div className="keywell">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Key
                      pressed={harmonicOnly}
                      disabled={!activeKeyInfo}
                      onClick={() => setHarmonicOnly((v) => !v)}
                      className="h-6 px-2.5"
                    >
                      Harmonic
                    </Key>
                  </TooltipTrigger>
                  <TooltipContent>
                    {activeKeyInfo
                      ? `Only keys that mix with ${activeKeyInfo.camelot}`
                      : "Load a track with a key first"}
                  </TooltipContent>
                </Tooltip>
              </div>

              <div className="ml-auto flex shrink-0 items-center gap-1.5">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2.5 text-xs"
                  onClick={() => setShowImportDialog(true)}
                >
                  Add tracks
                </Button>
                <Button
                  flat
                  size="sm"
                  className="h-7 px-2.5 text-xs"
                  onClick={() => void openUsbSyncForVolume()}
                >
                  Sync USB
                </Button>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
              {visibleTracks.length === 0 ? (
                <div className="flex h-40 flex-col items-center justify-center gap-2 text-[13px] text-muted-foreground">
                  <p>
                    {isFiltered
                      ? "No tracks match"
                      : selectedCrate
                        ? "This crate is empty"
                        : "No tracks yet"}
                  </p>
                  {isFiltered && (
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => {
                        setSearchQuery("");
                        setHarmonicOnly(false);
                      }}
                    >
                      Clear filters
                    </Button>
                  )}
                </div>
              ) : (
                <table className="w-full table-fixed border-collapse text-[13px]">
                  <thead className="sticky top-0 z-10 bg-background">
                    <tr className="h-8 text-[11px] text-muted-foreground [&>th]:font-medium">
                      <th className="w-11 pr-2 pl-4 text-start">#</th>
                      <th className="px-2 text-start">Title</th>
                      <th className="w-[26%] px-2 text-start">Artist</th>
                      <th className="w-16 px-2 text-end">BPM</th>
                      <th className="w-16 px-2 pl-5 text-start">Key</th>
                      <th className="w-14 px-2 text-end">Time</th>
                      <th className="w-12 pr-4" aria-label="Actions" />
                    </tr>
                  </thead>
                  <tbody>
                    {visibleTracks.map((tr, idx) => {
                      const isLoaded = activeTrack?.id === tr.id;
                      const camelot = tr.key ? CAMELOT_MAP[tr.key.id]?.camelot : undefined;
                      const isHarmonic =
                        !isLoaded && isHarmonicCamelotMatch(tr.key?.id, activeTrack?.key?.id);

                      return (
                        <tr
                          key={tr.id}
                          onClick={() => void selectTrackForDeck(tr.id)}
                          className={cn(
                            "group/row h-9 border-t border-border transition-colors duration-100",
                            isLoaded ? "bg-foreground/[0.045]" : "hover:bg-foreground/[0.025]"
                          )}
                        >
                          <td className="pr-2 pl-4 text-[11px] text-muted-foreground tabular-nums">
                            {isLoaded ? (
                              <span className="led block size-[5px]" aria-label="On deck" />
                            ) : (
                              idx + 1
                            )}
                          </td>
                          <td className="truncate px-2 font-medium" title={tr.title}>
                            {tr.title}
                          </td>
                          <td className="truncate px-2 text-muted-foreground" title={tr.artist}>
                            {tr.artist}
                          </td>
                          <td className="px-2 text-end tabular-nums">{tr.bpm.toFixed(1)}</td>
                          <td className="px-2 pl-5 tabular-nums">
                            <span
                              className={cn(
                                "inline-flex items-center gap-1.5",
                                !isLoaded && !isHarmonic && "text-muted-foreground"
                              )}
                            >
                              {camelot ?? "–"}
                              {isHarmonic && (
                                <span
                                  className="size-1 rounded-full bg-success"
                                  title="Mixes with the loaded track"
                                />
                              )}
                            </span>
                          </td>
                          <td className="px-2 text-end text-muted-foreground tabular-nums">
                            {formatDurationShort(tr.duration_secs)}
                          </td>
                          <td className="pr-4 text-end" onClick={(e) => e.stopPropagation()}>
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="icon-xs"
                                  className="text-muted-foreground/50 group-hover/row:text-foreground aria-expanded:text-foreground"
                                  aria-label={`Actions for ${tr.title}`}
                                >
                                  <MoreHorizontal className="size-3.5" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" className="w-52">
                                <DropdownMenuItem onClick={() => void selectTrackForDeck(tr.id)}>
                                  Load to deck
                                </DropdownMenuItem>
                                <DropdownMenuSub>
                                  <DropdownMenuSubTrigger>Rating</DropdownMenuSubTrigger>
                                  <DropdownMenuSubContent className="min-w-32">
                                    <DropdownMenuRadioGroup
                                      value={tr.rating}
                                      onValueChange={(rating: number) =>
                                        void handleRate(tr.id, rating)
                                      }
                                    >
                                      {RATINGS.map((rating) => (
                                        <DropdownMenuRadioItem key={rating} value={rating}>
                                          {rating === 0 ? "None" : "★".repeat(rating)}
                                        </DropdownMenuRadioItem>
                                      ))}
                                    </DropdownMenuRadioGroup>
                                  </DropdownMenuSubContent>
                                </DropdownMenuSub>
                                <DropdownMenuSeparator />
                                <DropdownMenuLabel>Add to crate</DropdownMenuLabel>
                                {crates.map((crate) => {
                                  const alreadyIn = crate.track_ids.includes(tr.id);
                                  return (
                                    <DropdownMenuItem
                                      key={crate.id}
                                      disabled={alreadyIn}
                                      onClick={() => void handleAddToCrate(crate, tr.id)}
                                    >
                                      <span className="flex-1 truncate">{crate.name}</span>
                                      {alreadyIn && <Check />}
                                    </DropdownMenuItem>
                                  );
                                })}
                                {needsCdjConversion(tr) && (
                                  <>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuLabel>
                                      {(tr.sample_rate / 1000).toFixed(1)} kHz, {tr.bit_depth}-bit.
                                      Older CDJs need the 44.1 kHz WAV option when syncing.
                                    </DropdownMenuLabel>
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

        {/* SYNC USB */}
        <Dialog open={showUsbDialog} onOpenChange={setShowUsbDialog}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Sync USB</DialogTitle>
              <DialogDescription>
                Writes crates, cues and waveforms for CDJ, XDJ and Opus-Quad players.
              </DialogDescription>
            </DialogHeader>

            {usbVolumes.length === 0 ? (
              <p className="rounded-lg bg-well px-3 py-4 text-center text-xs text-muted-foreground">
                No drives found. Plug one in and open this again.
              </p>
            ) : (
              <div
                role="radiogroup"
                aria-label="Drive"
                className="overflow-hidden rounded-lg bg-well shadow-(--well-shadow)"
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
                      className="flex h-10 w-full items-center gap-2.5 border-t border-border px-3 text-start transition-colors outline-none first:border-t-0 hover:bg-foreground/[0.03] focus-visible:bg-foreground/[0.05]"
                    >
                      <span
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          selected ? "led" : "bg-foreground/15"
                        )}
                      />
                      <span
                        className={cn(
                          "text-[13px] font-medium",
                          !selected && "text-muted-foreground"
                        )}
                      >
                        {v.name}
                      </span>
                      <span className="telemetry ml-auto min-w-0 truncate text-muted-foreground">
                        {v.path}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="-my-1.5 divide-y divide-border">
              <SwitchRow
                label="OneLibrary"
                hint="For Opus-Quad, XDJ-AZ and CDJ-3000X"
                checked={usbIncludeOneLib}
                onCheckedChange={setUsbIncludeOneLib}
              />
              <SwitchRow
                label="44.1 kHz WAV compatibility"
                hint="Converts FLAC and 96 kHz files for older CDJs"
                checked={!usbAllowFlac}
                onCheckedChange={(checked) => setUsbAllowFlac(!checked)}
              />
            </div>

            {(exportReport || healthReport) && (
              <div className="flex flex-col gap-1.5" aria-live="polite">
                {exportReport && (
                  <Readout
                    ok
                    label={`Synced ${exportReport.tracks_exported} tracks, ${exportReport.playlists_exported} crates`}
                    value={`${exportReport.elapsed_ms} ms`}
                  />
                )}
                {healthReport && (
                  <Readout
                    ok={healthReport.healthy}
                    label={
                      healthReport.healthy
                        ? "Verified, no problems found"
                        : `Problems found: ${healthReport.issues.length}`
                    }
                    value={`${healthReport.pdb_tracks} tracks`}
                  />
                )}
                {healthReport?.issues.slice(0, 4).map((issue) => (
                  <p key={issue} className="pl-3.5 text-[11.5px] text-muted-foreground">
                    {issue}
                  </p>
                ))}
              </div>
            )}

            <DialogFooter className="mt-0 flex-row justify-end">
              <Button
                variant="outline"
                flat
                size="sm"
                className="h-7 text-xs"
                loading={auditBusy}
                disabled={!usbTarget || usbBusy}
                onClick={handleRunUsbAudit}
              >
                Verify
              </Button>
              <Button
                flat
                size="sm"
                className="h-7 text-xs"
                loading={usbBusy}
                disabled={!usbTarget || auditBusy}
                onClick={handleRunUsbExport}
              >
                Sync drive
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* ADD TRACKS */}
        <Dialog open={showImportDialog} onOpenChange={setShowImportDialog}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Add tracks</DialogTitle>
              <DialogDescription>
                Import an audio file, or bring over a Rekordbox library.
              </DialogDescription>
            </DialogHeader>

            <form onSubmit={handleImportAudio} className="flex flex-col gap-1.5">
              <label htmlFor="import-audio" className="text-xs font-medium">
                Audio file path
              </label>
              <div className="flex gap-2">
                <Input
                  id="import-audio"
                  placeholder="/Users/you/Music/track.wav"
                  value={importAudioInput}
                  onChange={(e) => setImportAudioInput(e.target.value)}
                  className="md:text-[13px]"
                />
                <Button type="submit" variant="outline" flat className="w-[68px] text-xs">
                  Add
                </Button>
              </div>
            </form>

            <form onSubmit={handleImportXml} className="flex flex-col gap-1.5">
              <label htmlFor="import-xml" className="text-xs font-medium">
                Rekordbox XML path
              </label>
              <div className="flex gap-2">
                <Input
                  id="import-xml"
                  placeholder="/Users/you/Documents/rekordbox.xml"
                  value={importXmlInput}
                  onChange={(e) => setImportXmlInput(e.target.value)}
                  className="md:text-[13px]"
                />
                <Button type="submit" variant="outline" flat className="w-[68px] text-xs">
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
