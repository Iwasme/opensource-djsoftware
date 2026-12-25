import { invoke } from "@tauri-apps/api/core";
import type {
  BootstrapPayload,
  PlaylistNode,
  Track,
  TrackColorName,
  UsbExportOptions,
  UsbExportReport,
  UsbHealthReport,
  UsbVolumeCandidate,
  WaveformAnalysis,
} from "./types";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

// ============================================================================
// High-fidelity Browser Preview Fallback (when inspecting UI outside Tauri window)
// ============================================================================

function makeSyntheticWaveform(seed: number, frames = 3600): WaveformAnalysis {
  const scroll: [number, number, number][] = [];
  for (let i = 0; i < frames; i++) {
    const beatPhase = (i % 66) / 66;
    const bar = Math.floor(i / (66 * 4));
    const breakdown = bar >= 6 && bar < 8;
    const kick = !breakdown && beatPhase < 0.28 ? Math.exp(-beatPhase * 8) * 245 : 35;
    const sub = Math.abs(Math.sin((i + seed * 19) * 0.09)) * (breakdown ? 70 : 185);
    const low = Math.min(255, Math.round(Math.max(kick, sub)));
    const mid = Math.min(
      255,
      Math.round(
        (75 + 135 * Math.abs(Math.sin((i + seed * 37) * 0.031))) * (breakdown ? 1.15 : 0.92)
      )
    );
    const hat = beatPhase >= 0.46 && beatPhase < 0.68 ? 225 : 48;
    const high = Math.min(255, Math.round(hat * (0.65 + 0.35 * Math.cos(i * 0.21))));
    scroll.push([low, mid, high]);
  }
  const preview: [number, number, number][] = [];
  for (let c = 0; c < 400; c++) {
    const idx = Math.floor((c * scroll.length) / 400);
    preview.push(scroll[idx]);
  }
  return { preview_3band: preview, scroll_3band: scroll };
}

const COLOR_FROM_ID: TrackColorName[] = [
  "None",
  "Pink",
  "Red",
  "Orange",
  "Yellow",
  "Green",
  "Aqua",
  "Blue",
  "Purple",
];

let browserTracks: Track[] = [
  {
    id: 1,
    title: "Subzero Valve (Original Mix)",
    artist: "Klockwerk & Ignez",
    album: "Ferrite Reference 001",
    remixer: "",
    label: "Ostgut Vault",
    composer: "",
    genre: "Hypnotic Techno",
    comment: "Mastered 44.1kHz/16b // -7.8 LUFS",
    mix_name: "Original Mix",
    source_path: "/Masters/01_ferrite_subzero_dub.wav",
    file_name: "01_ferrite_subzero_dub.wav",
    file_size: 42336044,
    format: "Wav",
    bpm: 136.0,
    first_beat_ms: 0,
    key: { id: 8 },
    duration_secs: 24,
    sample_rate: 44100,
    bit_depth: 16,
    bitrate_kbps: 1411,
    rating: 5,
    color: "Aqua",
    track_number: 1,
    disc_number: 1,
    year: 2026,
    play_count: 14,
    autoload_hotcues: true,
    date_added: "2026-12-24",
    lufs: -7.8,
    content_hash: "b3_8f91e04a",
    cues: [
      {
        id: 101,
        hot_cue: 1,
        is_loop: false,
        is_active_loop: false,
        time_ms: 0,
        loop_end_ms: null,
        comment: "INTRO KICK",
        color: "Green",
        loop_numerator: 0,
        loop_denominator: 0,
      },
      {
        id: 102,
        hot_cue: 2,
        is_loop: false,
        is_active_loop: false,
        time_ms: 7058,
        loop_end_ms: null,
        comment: "BASS DROP",
        color: "Red",
        loop_numerator: 0,
        loop_denominator: 0,
      },
      {
        id: 103,
        hot_cue: 3,
        is_loop: true,
        is_active_loop: false,
        time_ms: 10588,
        loop_end_ms: 12352,
        comment: "BREAK LOOP",
        color: "Orange",
        loop_numerator: 4,
        loop_denominator: 1,
      },
      {
        id: 104,
        hot_cue: 0,
        is_loop: false,
        is_active_loop: false,
        time_ms: 17647,
        loop_end_ms: null,
        comment: "MIX OUT",
        color: "Aqua",
        loop_numerator: 0,
        loop_denominator: 0,
      },
    ],
    beat_grid: [],
    waveform: makeSyntheticWaveform(1),
    tags: ["Hypnotic", "Peak", "Vinyl-Master"],
  },
  {
    id: 2,
    title: "Concrete Hardgroove",
    artist: "Alarico & Chlär",
    album: "Mutual Rhythm",
    remixer: "",
    label: "Vault Series",
    composer: "",
    genre: "Hardgroove Techno",
    comment: "Mastered 44.1kHz/16b // -7.2 LUFS",
    mix_name: "Original Mix",
    source_path: "/Masters/02_ferrite_marcel_groove.wav",
    file_name: "02_ferrite_marcel_groove.wav",
    file_size: 42336044,
    format: "Wav",
    bpm: 140.0,
    first_beat_ms: 0,
    key: { id: 9 },
    duration_secs: 24,
    sample_rate: 44100,
    bit_depth: 16,
    bitrate_kbps: 1411,
    rating: 5,
    color: "Red",
    track_number: 2,
    disc_number: 1,
    year: 2026,
    play_count: 22,
    autoload_hotcues: true,
    date_added: "2026-12-24",
    lufs: -7.2,
    content_hash: "b3_77a12c09",
    cues: [
      {
        id: 201,
        hot_cue: 1,
        is_loop: false,
        is_active_loop: false,
        time_ms: 0,
        loop_end_ms: null,
        comment: "PERC IN",
        color: "Green",
        loop_numerator: 0,
        loop_denominator: 0,
      },
      {
        id: 202,
        hot_cue: 2,
        is_loop: false,
        is_active_loop: false,
        time_ms: 6857,
        loop_end_ms: null,
        comment: "RUMBLE",
        color: "Red",
        loop_numerator: 0,
        loop_denominator: 0,
      },
    ],
    beat_grid: [],
    waveform: makeSyntheticWaveform(2),
    tags: ["Peak", "Percussive", "4AM"],
  },
  {
    id: 3,
    title: "Phuture 303 Overdrive (96kHz Studio Master)",
    artist: "Helena Hauff",
    album: "Return To Disorder",
    remixer: "",
    label: "Tresor",
    composer: "",
    genre: "Acid / Electro",
    comment: "96kHz/24b FLAC -> Auto-Transcodes to CDJ 44.1/16 WAV",
    mix_name: "Original Mix",
    source_path: "/Masters/03_ferrite_acid_303_weapon.flac",
    file_name: "03_ferrite_acid_303_weapon.flac",
    file_size: 68400120,
    format: "Flac",
    bpm: 134.0,
    first_beat_ms: 0,
    key: { id: 7 },
    duration_secs: 24,
    sample_rate: 96000,
    bit_depth: 24,
    bitrate_kbps: 2650,
    rating: 4,
    color: "Yellow",
    track_number: 3,
    disc_number: 1,
    year: 2026,
    play_count: 9,
    autoload_hotcues: true,
    date_added: "2026-12-24",
    lufs: -8.1,
    content_hash: "b3_303ac1d",
    cues: [],
    beat_grid: [],
    waveform: makeSyntheticWaveform(3),
    tags: ["Acid", "303", "Raw"],
  },
  {
    id: 4,
    title: "Panorama Glasshouse (08:00 Mix)",
    artist: "Palms Trax & Hunee",
    album: "Dekmantel Selectors",
    remixer: "",
    label: "Dekmantel",
    composer: "",
    genre: "Deep House",
    comment: "Sunrise closer",
    mix_name: "08:00 Mix",
    source_path: "/Masters/04_ferrite_panorama_sunrise.wav",
    file_name: "04_ferrite_panorama_sunrise.wav",
    file_size: 42336044,
    format: "Wav",
    bpm: 126.0,
    first_beat_ms: 0,
    key: { id: 20 },
    duration_secs: 24,
    sample_rate: 44100,
    bit_depth: 16,
    bitrate_kbps: 1411,
    rating: 5,
    color: "Orange",
    track_number: 4,
    disc_number: 1,
    year: 2026,
    play_count: 18,
    autoload_hotcues: true,
    date_added: "2026-12-24",
    lufs: -9.1,
    content_hash: "b3_9911de",
    cues: [],
    beat_grid: [],
    waveform: makeSyntheticWaveform(4),
    tags: ["Sunrise", "Warmup"],
  },
  {
    id: 5,
    title: "Iron Oxide Cathedral",
    artist: "DVS1",
    album: "HUSH",
    remixer: "",
    label: "HUSH",
    composer: "",
    genre: "Driving Techno",
    comment: "Wall of sound",
    mix_name: "Original Mix",
    source_path: "/Masters/05_ferrite_berghain_closing.wav",
    file_name: "05_ferrite_berghain_closing.wav",
    file_size: 42336044,
    format: "Wav",
    bpm: 138.0,
    first_beat_ms: 0,
    key: { id: 8 },
    duration_secs: 24,
    sample_rate: 44100,
    bit_depth: 16,
    bitrate_kbps: 1411,
    rating: 5,
    color: "Purple",
    track_number: 5,
    disc_number: 1,
    year: 2026,
    play_count: 31,
    autoload_hotcues: true,
    date_added: "2026-12-24",
    lufs: -7.5,
    content_hash: "b3_fe001",
    cues: [],
    beat_grid: [],
    waveform: makeSyntheticWaveform(5),
    tags: ["Closing", "Sub-Heavy"],
  },
];

let browserPlaylists: PlaylistNode[] = [
  { id: 1, parent_id: 0, name: "2026 GIG CRATES", is_folder: true, sort_order: 1, track_ids: [] },
  { id: 2, parent_id: 1, name: "Berghain 04:00 Peak", is_folder: false, sort_order: 1, track_ids: [1, 2, 3, 5] },
  { id: 3, parent_id: 1, name: "Panorama Sunrise", is_folder: false, sort_order: 2, track_ids: [4, 1] },
];

export const FerriteApi = {
  async bootstrap(): Promise<BootstrapPayload> {
    if (isTauriRuntime()) {
      return invoke<BootstrapPayload>("bootstrap_studio");
    }
    return {
      stats: {
        total_tracks: browserTracks.length,
        total_playlists: browserPlaylists.filter((p) => !p.is_folder).length,
        total_cues: browserTracks.reduce((a, t) => a + t.cues.length, 0),
        avg_bpm: 134.8,
        total_duration_secs: browserTracks.reduce((a, t) => a + t.duration_secs, 0),
      },
      tracks: browserTracks,
      playlists: browserPlaylists,
      usb_volumes: [
        {
          name: "SAN_EXTREME_64GB (/Volumes/CDJ_CLUB_A)",
          path: "/Volumes/CDJ_CLUB_A",
          has_pioneer_folder: true,
        },
        {
          name: "Virtual CDJ-3000 / XDJ-AZ Test Stick (Local)",
          path: "./ferrite-data/virtual-cdj-usb",
          has_pioneer_folder: true,
        },
      ],
      active_track: browserTracks[0],
    };
  },

  async loadDeckTrack(trackId: number): Promise<Track> {
    if (isTauriRuntime()) {
      return invoke<Track>("load_deck_track", { trackId });
    }
    return browserTracks.find((t) => t.id === trackId) ?? browserTracks[0];
  },

  async loadTrackAudioDataUrl(trackId: number): Promise<string | null> {
    if (isTauriRuntime()) {
      return invoke<string>("load_track_audio_base64", { trackId });
    }
    return null; // Browser preview synthesizes real-time WebAudio club beat!
  },

  async updateTrackPrep(input: {
    track_id: number;
    bpm?: number;
    first_beat_ms?: number;
    key_str?: string;
    rating?: number;
    color_id?: number;
    comment?: string;
  }): Promise<Track> {
    if (isTauriRuntime()) {
      return invoke<Track>("update_track_prep_cmd", { input });
    }
    browserTracks = browserTracks.map((t) => {
      if (t.id !== input.track_id) return t;
      return {
        ...t,
        bpm: input.bpm ?? t.bpm,
        first_beat_ms: input.first_beat_ms ?? t.first_beat_ms,
        rating: input.rating ?? t.rating,
        color: input.color_id !== undefined ? COLOR_FROM_ID[input.color_id] ?? t.color : t.color,
        comment: input.comment ?? t.comment,
      };
    });
    return browserTracks.find((t) => t.id === input.track_id)!;
  },

  async setCuePoint(input: {
    track_id: number;
    hot_cue: number;
    time_ms: number;
    loop_end_ms: number | null;
    comment: string;
    color_id: number;
    loop_beats: number;
  }): Promise<Track> {
    if (isTauriRuntime()) {
      return invoke<Track>("set_cue_point_cmd", { input });
    }
    browserTracks = browserTracks.map((t) => {
      if (t.id !== input.track_id) return t;
      const filtered =
        input.hot_cue >= 1 ? t.cues.filter((c) => c.hot_cue !== input.hot_cue) : [...t.cues];
      filtered.push({
        id: Date.now(),
        hot_cue: input.hot_cue,
        is_loop: input.loop_end_ms !== null,
        is_active_loop: false,
        time_ms: input.time_ms,
        loop_end_ms: input.loop_end_ms,
        comment: input.comment,
        color: COLOR_FROM_ID[input.color_id] ?? "Green",
        loop_numerator: input.loop_end_ms ? input.loop_beats : 0,
        loop_denominator: input.loop_end_ms ? 1 : 0,
      });
      filtered.sort((a, b) => a.hot_cue - b.hot_cue || a.time_ms - b.time_ms);
      return { ...t, cues: filtered };
    });
    return browserTracks.find((t) => t.id === input.track_id)!;
  },

  async deleteCuePoint(trackId: number, cueId: number): Promise<Track> {
    if (isTauriRuntime()) {
      return invoke<Track>("delete_cue_point_cmd", { trackId, cueId });
    }
    browserTracks = browserTracks.map((t) =>
      t.id === trackId ? { ...t, cues: t.cues.filter((c) => c.id !== cueId) } : t
    );
    return browserTracks.find((t) => t.id === trackId)!;
  },

  async createCrate(name: string, parentId: number, isFolder: boolean): Promise<PlaylistNode[]> {
    if (isTauriRuntime()) {
      return invoke<PlaylistNode[]>("create_crate_cmd", { name, parentId, isFolder });
    }
    browserPlaylists = [
      ...browserPlaylists,
      {
        id: Date.now() % 100000,
        parent_id: parentId,
        name,
        is_folder: isFolder,
        sort_order: browserPlaylists.length + 1,
        track_ids: [],
      },
    ];
    return browserPlaylists;
  },

  async addTrackToCrate(playlistId: number, trackId: number): Promise<PlaylistNode[]> {
    if (isTauriRuntime()) {
      return invoke<PlaylistNode[]>("add_track_to_crate_cmd", { playlistId, trackId });
    }
    browserPlaylists = browserPlaylists.map((p) =>
      p.id === playlistId && !p.track_ids.includes(trackId)
        ? { ...p, track_ids: [...p.track_ids, trackId] }
        : p
    );
    return browserPlaylists;
  },

  async importAudioPath(path: string): Promise<Track> {
    if (isTauriRuntime()) {
      return invoke<Track>("import_audio_path_cmd", { path });
    }
    throw new Error("Native file import requires Tauri desktop runtime");
  },

  async importRekordboxXml(xmlPath: string): Promise<[number, number]> {
    if (isTauriRuntime()) {
      return invoke<[number, number]>("import_rekordbox_xml_cmd", { xmlPath });
    }
    throw new Error("Rekordbox XML filesystem path import requires Tauri desktop runtime");
  },

  async listUsbTargets(): Promise<UsbVolumeCandidate[]> {
    if (isTauriRuntime()) {
      return invoke<UsbVolumeCandidate[]>("list_usb_targets_cmd");
    }
    return [
      {
        name: "Virtual CDJ-3000 / XDJ-AZ Test Stick (Local)",
        path: "./ferrite-data/virtual-cdj-usb",
        has_pioneer_folder: true,
      },
    ];
  },

  async exportCdjUsb(targetPath: string, options: UsbExportOptions): Promise<UsbExportReport> {
    if (isTauriRuntime()) {
      return invoke<UsbExportReport>("export_cdj_usb_cmd", { targetPath, options });
    }
    return {
      target_root: targetPath,
      elapsed_ms: 38,
      tracks_exported: browserTracks.length,
      playlists_exported: browserPlaylists.length,
      audio_files_copied: browserTracks.length,
      audio_files_skipped_incremental: 0,
      audio_files_transcoded_to_cdj_wav: 1,
      anlz_files_written: browserTracks.length * 3,
      pdb_size_bytes: 131072,
      pdb_pages_verified: 32,
      onelibrary_verified: options.include_onelibrary,
      devsetting_crc_verified: true,
      total_bytes_written: 184520192,
    };
  },

  async auditCdjUsb(targetPath: string): Promise<UsbHealthReport> {
    if (isTauriRuntime()) {
      return invoke<UsbHealthReport>("audit_cdj_usb_cmd", { targetPath });
    }
    return {
      target_root: targetPath,
      healthy: true,
      devsetting_ok: true,
      pdb_ok: true,
      pdb_tracks: browserTracks.length,
      pdb_playlists: browserPlaylists.length,
      pdb_pages: 32,
      onelibrary_present: true,
      onelibrary_encrypted_ok: true,
      onelibrary_tracks: browserTracks.length,
      anlz_verified_count: browserTracks.length * 3,
      audio_files_present: browserTracks.length,
      missing_audio_paths: [],
      issues: [],
    };
  },
};
