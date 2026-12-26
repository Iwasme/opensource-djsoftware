export type TrackColorName =
  | "None"
  | "Pink"
  | "Red"
  | "Orange"
  | "Yellow"
  | "Green"
  | "Aqua"
  | "Blue"
  | "Purple";

export interface MusicalKey {
  id: number;
}

export interface BeatGridEntry {
  beat_number: number;
  bpm_x100: number;
  time_ms: number;
}

export interface CuePoint {
  id: number;
  hot_cue: number; // 0 = Memory, 1..8 = Hot Cue A..H
  is_loop: boolean;
  is_active_loop: boolean;
  time_ms: number;
  loop_end_ms: number | null;
  comment: string;
  color: TrackColorName;
  loop_numerator: number;
  loop_denominator: number;
}

export interface WaveformAnalysis {
  preview_3band: [number, number, number][];
  scroll_3band: [number, number, number][];
}

export interface Track {
  id: number;
  title: string;
  artist: string;
  album: string;
  remixer: string;
  label: string;
  composer: string;
  genre: string;
  comment: string;
  mix_name: string;
  source_path: string;
  file_name: string;
  file_size: number;
  format: "Mp3" | "M4a" | "Flac" | "Wav" | "Aiff" | "Unknown";
  bpm: number;
  first_beat_ms: number;
  key: MusicalKey | null;
  duration_secs: number;
  sample_rate: number;
  bit_depth: number;
  bitrate_kbps: number;
  rating: number;
  color: TrackColorName;
  track_number: number;
  disc_number: number;
  year: number;
  play_count: number;
  autoload_hotcues: boolean;
  date_added: string;
  lufs: number;
  content_hash: string;
  cues: CuePoint[];
  beat_grid: BeatGridEntry[];
  waveform: WaveformAnalysis | null;
  tags: string[];
}

export interface SmartPlaylistRule {
  required_tags: string[];
  excluded_tags: string[];
  bpm_min: number | null;
  bpm_max: number | null;
  min_rating: number | null;
  harmonic_key: string | null;
}

export interface TrackMatch {
  track_a_id: number;
  track_b_id: number;
  note: string;
}

export interface LibraryMaintenanceReport {
  missing_before: number;
  relocated_tracks: number;
  duplicates_merged: number;
  missing_remaining: number;
}

export interface PlaylistNode {
  id: number;
  parent_id: number;
  name: string;
  is_folder: boolean;
  sort_order: number;
  track_ids: number[];
  smart_rule?: SmartPlaylistRule | null;
}

export interface UsbVolumeCandidate {
  name: string;
  path: string;
  has_pioneer_folder: boolean;
}

export interface LibraryStats {
  total_tracks: number;
  total_playlists: number;
  total_cues: number;
  avg_bpm: number;
  total_duration_secs: number;
}

export type KeyDisplayMode = "both" | "camelot" | "musical";
export type WaveformColorMode = "rgb" | "3band" | "blue";

export const CDJ_CUE_HEX: Record<TrackColorName, string> = {
  None: "#e5e5e5",
  Green: "#22c55e",
  Red: "#ef4444",
  Orange: "#f97316",
  Aqua: "#06b6d4",
  Blue: "#3b82f6",
  Purple: "#a855f7",
  Pink: "#ec4899",
  Yellow: "#eab308",
};

export interface TagCategory {
  id: string;
  name: string;
  tags: string[];
}

export interface StudioSettings {
  tag_categories: TagCategory[];
  key_display: KeyDisplayMode;
  waveform_style: WaveformColorMode;
  default_grid_mode: "electronic" | "fluid";
  auto_cue_on_import: "beat1" | "phrases" | "none";
  quantize_snap_default: boolean;
  preview_headroom_match: boolean;
  default_usb_name: string;
  usb_convert_for_older_cdjs: boolean;
  usb_match_loudness: boolean;
  usb_include_onelibrary: boolean;
  live_now_playing_feed: boolean;
}

export const DEFAULT_STUDIO_SETTINGS: StudioSettings = {
  tag_categories: [
    {
      id: "set-time",
      name: "Set time",
      tags: ["Warmup", "Peak", "Closing", "Afterhours"],
    },
    {
      id: "vibe",
      name: "Vibe",
      tags: ["Hypnotic", "Groovy", "Driving", "Deep"],
    },
    {
      id: "elements",
      name: "Elements",
      tags: ["Vocal", "Acid", "Percussive", "Sub-Heavy"],
    },
  ],
  key_display: "both",
  waveform_style: "rgb",
  default_grid_mode: "electronic",
  auto_cue_on_import: "beat1",
  quantize_snap_default: true,
  preview_headroom_match: true,
  default_usb_name: "Club Main A",
  usb_convert_for_older_cdjs: true,
  usb_match_loudness: true,
  usb_include_onelibrary: true,
  live_now_playing_feed: true,
};

export interface BootstrapPayload {
  stats: LibraryStats;
  settings: StudioSettings;
  tracks: Track[];
  playlists: PlaylistNode[];
  track_matches: TrackMatch[];
  usb_volumes: UsbVolumeCandidate[];
  active_track: Track | null;
}

export interface UsbExportOptions {
  device_name: string;
  allow_flac: boolean;
  include_onelibrary: boolean;
  selected_playlist_ids: number[] | null;
  match_usb_loudness?: boolean;
}

export interface UsbExportReport {
  target_root: string;
  elapsed_ms: number;
  tracks_exported: number;
  playlists_exported: number;
  audio_files_copied: number;
  audio_files_skipped_incremental: number;
  audio_files_transcoded_to_cdj_wav: number;
  anlz_files_written: number;
  anlz_files_skipped_incremental?: number;
  pdb_size_bytes: number;
  pdb_pages_verified: number;
  onelibrary_verified: boolean;
  devsetting_crc_verified: boolean;
  total_bytes_written: number;
}

export interface UsbHealthReport {
  target_root: string;
  healthy: boolean;
  devsetting_ok: boolean;
  pdb_ok: boolean;
  pdb_tracks: number;
  pdb_playlists: number;
  pdb_pages: number;
  onelibrary_present: boolean;
  onelibrary_encrypted_ok: boolean;
  onelibrary_tracks: number;
  anlz_verified_count: number;
  audio_files_present: number;
  missing_audio_paths: string[];
  issues: string[];
}

export const CAMELOT_MAP: Record<number, { camelot: string; classic: string }> = {
  1: { camelot: "1A", classic: "Abm" },
  2: { camelot: "2A", classic: "Ebm" },
  3: { camelot: "3A", classic: "Bbm" },
  4: { camelot: "4A", classic: "Fm" },
  5: { camelot: "5A", classic: "Cm" },
  6: { camelot: "6A", classic: "Gm" },
  7: { camelot: "7A", classic: "Dm" },
  8: { camelot: "8A", classic: "Am" },
  9: { camelot: "9A", classic: "Em" },
  10: { camelot: "10A", classic: "Bm" },
  11: { camelot: "11A", classic: "F#m" },
  12: { camelot: "12A", classic: "Dbm" },
  13: { camelot: "1B", classic: "B" },
  14: { camelot: "2B", classic: "F#" },
  15: { camelot: "3B", classic: "Db" },
  16: { camelot: "4B", classic: "Ab" },
  17: { camelot: "5B", classic: "Eb" },
  18: { camelot: "6B", classic: "Bb" },
  19: { camelot: "7B", classic: "F" },
  20: { camelot: "8B", classic: "C" },
  21: { camelot: "9B", classic: "G" },
  22: { camelot: "10B", classic: "D" },
  23: { camelot: "11B", classic: "A" },
  24: { camelot: "12B", classic: "E" },
};

export const COLOR_HEX: Record<TrackColorName, string> = {
  None: "#525866",
  Pink: "#F856B3",
  Red: "#FF3B4E",
  Orange: "#FF8A1E",
  Yellow: "#F5D02A",
  Green: "#22D37A",
  Aqua: "#22D3EE",
  Blue: "#3B82F6",
  Purple: "#A855F7",
};

export const COLOR_ID_MAP: Record<TrackColorName, number> = {
  None: 0,
  Pink: 1,
  Red: 2,
  Orange: 3,
  Yellow: 4,
  Green: 5,
  Aqua: 6,
  Blue: 7,
  Purple: 8,
};

export function isHarmonicCamelotMatch(idA?: number | null, idB?: number | null): boolean {
  if (!idA || !idB) return false;
  const majA = idA > 12;
  const majB = idB > 12;
  const numA = ((idA - 1) % 12) + 1;
  const numB = ((idB - 1) % 12) + 1;
  if (numA === numB) return true;
  if (majA === majB) {
    const diff = Math.abs(numA - numB);
    return diff === 1 || diff === 11;
  }
  return false;
}
