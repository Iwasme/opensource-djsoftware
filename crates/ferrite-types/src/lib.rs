//! Core domain models shared across the Ferrite DJ engine.
//!
//! Designed for zero-bloat, strongly-typed invariants across:
//! - Local SQLite track collection (`ferrite-library`)
//! - Audio & SIMD DSP analyzer (`ferrite-dsp`)
//! - Legacy CDJ DeviceSQL `export.pdb` compiler (`ferrite-pdb`)
//! - CDJ `USBANLZ` `.DAT` / `.EXT` / `.2EX` compiler (`ferrite-anlz`)
//! - Modern AlphaTheta SQLCipher `exportLibrary.db` OneLibrary compiler (`ferrite-onelib`)
//! - Pre-flight verified USB sync engine (`ferrite-sync`)

use serde::{Deserialize, Serialize};

/// Audio container formats recognized by Pioneer DJ / AlphaTheta CDJ & XDJ players.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum CdjaudioFormat {
    Mp3,
    M4a,
    Flac,
    Wav,
    Aiff,
    Unknown,
}

impl CdjaudioFormat {
    /// Returns the DeviceSQL `file_type` `u16` code stored in `export.pdb` and `exportLibrary.db`.
    #[must_use]
    pub const fn pdb_file_type_code(self) -> u16 {
        match self {
            Self::Mp3 => 0x01,
            Self::M4a => 0x04,
            Self::Flac => 0x05,
            Self::Wav => 0x0B,
            Self::Aiff => 0x0C,
            Self::Unknown => 0x00,
        }
    }

    #[must_use]
    pub const fn from_pdb_code(code: u16) -> Self {
        match code {
            0x01 => Self::Mp3,
            0x04 => Self::M4a,
            0x05 => Self::Flac,
            0x0B => Self::Wav,
            0x0C => Self::Aiff,
            _ => Self::Unknown,
        }
    }

    #[must_use]
    pub fn from_extension(ext: &str) -> Self {
        match ext.trim_start_matches('.').to_ascii_lowercase().as_str() {
            "mp3" => Self::Mp3,
            "m4a" | "aac" | "mp4" => Self::M4a,
            "flac" => Self::Flac,
            "wav" => Self::Wav,
            "aif" | "aiff" => Self::Aiff,
            _ => Self::Unknown,
        }
    }

    #[must_use]
    pub const fn extension(self) -> &'static str {
        match self {
            Self::Mp3 => "mp3",
            Self::M4a => "m4a",
            Self::Flac => "flac",
            Self::Wav => "wav",
            Self::Aiff => "aiff",
            Self::Unknown => "bin",
        }
    }

    /// Checks whether universal CDJ hardware (including CDJ-2000 / NXS / NXS2 / XDJ-RX)
    /// plays this file natively without risking "E-8305: UNSUPPORTED FILE FORMAT".
    #[must_use]
    pub const fn is_universal_cdj_safe(
        self,
        sample_rate: u32,
        bit_depth: u16,
        allow_flac: bool,
    ) -> bool {
        let rate_ok = matches!(sample_rate, 44_100 | 48_000);
        let depth_ok = matches!(bit_depth, 0 | 16 | 24);
        match self {
            Self::Wav | Self::Aiff | Self::Mp3 | Self::M4a => rate_ok && depth_ok,
            Self::Flac => allow_flac && rate_ok && depth_ok,
            Self::Unknown => false,
        }
    }
}

/// Rekordbox color palette indices (1..=8, 0 = None).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[repr(u8)]
pub enum TrackColor {
    #[default]
    None = 0,
    Pink = 1,
    Red = 2,
    Orange = 3,
    Yellow = 4,
    Green = 5,
    Aqua = 6,
    Blue = 7,
    Purple = 8,
}

impl TrackColor {
    #[must_use]
    pub const fn from_id(id: u8) -> Self {
        match id {
            1 => Self::Pink,
            2 => Self::Red,
            3 => Self::Orange,
            4 => Self::Yellow,
            5 => Self::Green,
            6 => Self::Aqua,
            7 => Self::Blue,
            8 => Self::Purple,
            _ => Self::None,
        }
    }

    #[must_use]
    pub const fn rgb(self) -> (u8, u8, u8) {
        match self {
            Self::None => (140, 148, 160),
            Self::Pink => (248, 86, 179),
            Self::Red => (244, 63, 78),
            Self::Orange => (251, 146, 44),
            Self::Yellow => (245, 208, 42),
            Self::Green => (46, 213, 115),
            Self::Aqua => (34, 211, 238),
            Self::Blue => (59, 130, 246),
            Self::Purple => (168, 85, 247),
        }
    }

    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::None => "None",
            Self::Pink => "Pink",
            Self::Red => "Red",
            Self::Orange => "Orange",
            Self::Yellow => "Yellow",
            Self::Green => "Green",
            Self::Aqua => "Aqua",
            Self::Blue => "Blue",
            Self::Purple => "Purple",
        }
    }
}

/// Canonical 24-key harmonic representation supporting both Camelot (`1A`..`12B`)
/// and Traditional (`Abm`, `B`, `Ebm`, etc.) notation used by CDJ key-sync & traffic-light matching.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct MusicalKey {
    /// 1..=24 canonical key ID (1..=12 minor A, 13..=24 major B).
    pub id: u32,
}

pub const CAMELOT_KEYS: &[(u32, &str, &str)] = &[
    (1, "1A", "Abm"),
    (2, "2A", "Ebm"),
    (3, "3A", "Bbm"),
    (4, "4A", "Fm"),
    (5, "5A", "Cm"),
    (6, "6A", "Gm"),
    (7, "7A", "Dm"),
    (8, "8A", "Am"),
    (9, "9A", "Em"),
    (10, "10A", "Bm"),
    (11, "11A", "F#m"),
    (12, "12A", "Dbm"),
    (13, "1B", "B"),
    (14, "2B", "F#"),
    (15, "3B", "Db"),
    (16, "4B", "Ab"),
    (17, "5B", "Eb"),
    (18, "6B", "Bb"),
    (19, "7B", "F"),
    (20, "8B", "C"),
    (21, "9B", "G"),
    (22, "10B", "D"),
    (23, "11B", "A"),
    (24, "12B", "E"),
];

impl MusicalKey {
    #[must_use]
    pub fn parse(raw: &str) -> Option<Self> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return None;
        }
        let upper = trimmed.to_ascii_uppercase();
        for &(id, camelot, classic) in CAMELOT_KEYS {
            if upper == camelot || trimmed.eq_ignore_ascii_case(classic) {
                return Some(Self { id });
            }
        }
        // Common enharmonic aliases from ID3 / Rekordbox XML
        let alias_id = match upper.as_str() {
            "G#M" => Some(1),
            "D#M" => Some(2),
            "A#M" => Some(3),
            "C#M" => Some(12),
            "CB" => Some(13),
            "GB" => Some(14),
            "C#" => Some(15),
            "G#" => Some(16),
            "D#" => Some(17),
            "A#" => Some(18),
            "AMIN" => Some(8),
            "EMIN" => Some(9),
            "DMIN" => Some(7),
            "CMIN" => Some(5),
            "FMIN" => Some(4),
            "GMIN" => Some(6),
            "CMAJ" => Some(20),
            "GMAJ" => Some(21),
            "FMAJ" => Some(19),
            _ => None,
        };
        alias_id.map(|id| Self { id })
    }

    #[must_use]
    pub fn camelot(self) -> &'static str {
        CAMELOT_KEYS
            .iter()
            .find(|(id, _, _)| *id == self.id)
            .map_or("8A", |(_, c, _)| *c)
    }

    #[must_use]
    pub fn classic(self) -> &'static str {
        CAMELOT_KEYS
            .iter()
            .find(|(id, _, _)| *id == self.id)
            .map_or("Am", |(_, _, cl)| *cl)
    }

    /// Returns true if two keys are harmonically compatible on the Camelot wheel
    /// (same number, +-1 hour on same ring, or relative major/minor A<->B).
    #[must_use]
    pub fn is_harmonic_match(self, other: Self) -> bool {
        let self_is_major = self.id > 12;
        let other_is_major = other.id > 12;
        let self_num = ((self.id - 1) % 12) + 1;
        let other_num = ((other.id - 1) % 12) + 1;

        if self_num == other_num {
            return true; // exact match or relative major/minor
        }
        if self_is_major == other_is_major {
            let diff = self_num.abs_diff(other_num);
            return diff == 1 || diff == 11;
        }
        false
    }
}

/// Individual beat inside a CDJ quantized BeatGrid (`PQTZ`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BeatGridEntry {
    /// Position in bar: 1, 2, 3, or 4 (1 = downbeat / red bar marker on CDJs).
    pub beat_number: u16,
    /// Tempo at this beat in centi-BPM (e.g. `12800` = `128.00 BPM`).
    pub bpm_x100: u16,
    /// Timestamp in milliseconds from start of track at 0% pitch.
    pub time_ms: u32,
}

/// Hot Cue (A..H -> `hot_cue = 1..=8`) or Memory Cue / Loop (`hot_cue = 0`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CuePoint {
    pub id: i64,
    /// `0` for Memory Cue/Loop, `1..=8` for Hot Cue pads A..H.
    pub hot_cue: u8,
    /// True if this cue is a loop (`loop_end_ms > Some(time_ms)`).
    pub is_loop: bool,
    /// True if CDJ should auto-activate this loop when playhead reaches `time_ms`.
    pub is_active_loop: bool,
    /// Start position in milliseconds.
    pub time_ms: u32,
    /// Loop out position in milliseconds if `is_loop` is true.
    pub loop_end_ms: Option<u32>,
    /// Optional DJ label shown on CDJ-2000NXS2 / CDJ-3000 / XDJ-AZ screen.
    pub comment: String,
    /// Color index (0..=8 or Rekordbox hot cue palette code).
    pub color: TrackColor,
    /// Quantized beat loop fraction (e.g., 4/1 for 4-beat loop), if quantized.
    pub loop_numerator: u16,
    pub loop_denominator: u16,
}

impl CuePoint {
    #[must_use]
    pub fn pad_label(&self) -> String {
        if self.hot_cue >= 1 && self.hot_cue <= 8 {
            let ch = (b'A' + (self.hot_cue - 1)) as char;
            ch.to_string()
        } else {
            "MEM".to_string()
        }
    }
}

/// Multi-resolution 3-band waveform data (CDJ-3000 `.2EX` `PWV6`/`PWV7`, NXS2 `.EXT` `PWV4`/`PWV5`, and legacy `.DAT` `PWAV`/`PWV3`).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct WaveformAnalysis {
    /// 400-column touch-strip overview: `[low, mid, high]` per column (`0..=255`).
    pub preview_3band: Vec<[u8; 3]>,
    /// High-res scrolling waveform (~150 frames/sec): `[low, mid, high]` per frame (`0..=255`).
    pub scroll_3band: Vec<[u8; 3]>,
}

impl WaveformAnalysis {
    /// Generates legacy 400-byte monochrome `PWAV` preview (5-bit height `0..=31` + 3-bit whiteness `0..=7`).
    #[must_use]
    pub fn to_legacy_pwav_400(&self) -> Vec<u8> {
        let mut out = vec![0u8; 400];
        if self.preview_3band.is_empty() {
            return out;
        }
        for (i, slot) in out.iter_mut().enumerate() {
            let idx = (i * self.preview_3band.len()) / 400;
            let [low, mid, high] = self.preview_3band[idx.min(self.preview_3band.len() - 1)];
            let peak = low.max(mid).max(high);
            let height = ((u16::from(peak) * 31) / 255) as u8; // 0..=31 (bits 0..4)
            let high_ratio = if peak == 0 {
                0
            } else {
                ((u16::from(high) * 7) / u16::from(peak)).min(7) as u8
            };
            *slot = (high_ratio << 5) | (height & 0x1F);
        }
        out
    }

    /// Generates legacy 100-byte tiny `PWV2` preview (4-bit height `0..=15`).
    #[must_use]
    pub fn to_legacy_pwv2_100(&self) -> Vec<u8> {
        let mut out = vec![0u8; 100];
        if self.preview_3band.is_empty() {
            return out;
        }
        for (i, slot) in out.iter_mut().enumerate() {
            let idx = (i * self.preview_3band.len()) / 100;
            let [low, mid, high] = self.preview_3band[idx.min(self.preview_3band.len() - 1)];
            let peak = low.max(mid).max(high);
            *slot = ((u16::from(peak) * 15) / 255) as u8 & 0x0F;
        }
        out
    }
}

/// Complete canonical Track record in Ferrite.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Track {
    pub id: u32,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub remixer: String,
    pub label: String,
    pub composer: String,
    pub genre: String,
    pub comment: String,
    pub mix_name: String,
    /// Absolute local path on the DJ's machine.
    pub source_path: String,
    pub file_name: String,
    pub file_size: u64,
    pub format: CdjaudioFormat,
    /// BPM (e.g., `128.00`).
    pub bpm: f64,
    /// First downbeat offset in milliseconds (used to build/shift the BeatGrid).
    pub first_beat_ms: u32,
    pub key: Option<MusicalKey>,
    /// Duration in seconds.
    pub duration_secs: u32,
    pub sample_rate: u32,
    pub bit_depth: u16,
    pub bitrate_kbps: u32,
    pub rating: u8, // 0..=5
    pub color: TrackColor,
    pub track_number: u32,
    pub disc_number: u16,
    pub year: u16,
    pub play_count: u16,
    pub autoload_hotcues: bool,
    pub date_added: String,
    /// Integrated loudness estimate in LUFS (e.g. `-8.4`).
    pub lufs: f32,
    /// Content BLAKE3 hash for zero-duplicate incremental USB sync.
    pub content_hash: String,
    pub cues: Vec<CuePoint>,
    pub beat_grid: Vec<BeatGridEntry>,
    pub waveform: Option<WaveformAnalysis>,
    pub tags: Vec<String>,
}

impl Track {
    #[must_use]
    pub fn bpm_x100(&self) -> u32 {
        if self.bpm <= 0.0 {
            0
        } else {
            (self.bpm * 100.0).round() as u32
        }
    }

    /// Generates a deterministic quantized 4/4 `BeatGridEntry` list across the track duration
    /// if no custom dynamic beatgrid is stored.
    #[must_use]
    pub fn effective_beat_grid(&self) -> Vec<BeatGridEntry> {
        if !self.beat_grid.is_empty() {
            return self.beat_grid.clone();
        }
        let bpm = if self.bpm > 20.0 { self.bpm } else { 128.0 };
        let bpm_x100 = (bpm * 100.0).round().clamp(2000.0, 30000.0) as u16;
        let beat_interval_ms = 60_000.0 / bpm;
        let total_ms = f64::from(self.duration_secs.max(1)) * 1000.0;
        let mut beats = Vec::new();
        let mut t = f64::from(self.first_beat_ms);
        let mut idx: u32 = 0;
        while t <= total_ms && beats.len() < 16_384 {
            beats.push(BeatGridEntry {
                beat_number: ((idx % 4) + 1) as u16,
                bpm_x100,
                time_ms: t.round() as u32,
            });
            t += beat_interval_ms;
            idx += 1;
        }
        beats
    }
}

/// Dynamic rule specification for a Smart Playlist (auto-evaluated locally & baked onto CDJ USBs).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SmartPlaylistRule {
    #[serde(default)]
    pub required_tags: Vec<String>,
    #[serde(default)]
    pub excluded_tags: Vec<String>,
    #[serde(default)]
    pub bpm_min: Option<f64>,
    #[serde(default)]
    pub bpm_max: Option<f64>,
    #[serde(default)]
    pub min_rating: Option<u8>,
    #[serde(default)]
    pub harmonic_key: Option<String>,
}

/// Verified DJ transition pair ("Matching Tracks" on CDJ / XDJ / OneLibrary `recommendedLike`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrackMatch {
    pub track_a_id: u32,
    pub track_b_id: u32,
    #[serde(default)]
    pub note: String,
}

/// Hierarchical playlist, folder, or smart playlist node.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PlaylistNode {
    pub id: u32,
    pub parent_id: u32, // 0 = root
    pub name: String,
    pub is_folder: bool,
    pub sort_order: u32,
    /// Ordered list of track IDs (empty if `is_folder == true`).
    pub track_ids: Vec<u32>,
    /// Present if this node is a live Smart Playlist.
    #[serde(default)]
    pub smart_rule: Option<SmartPlaylistRule>,
}

/// User-customizable tag group for CDJ `My Tag` organization (managed in Studio Settings).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TagCategory {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub tags: Vec<String>,
}

fn default_waveform_style() -> String {
    "rgb".to_string()
}

/// Persisted user preferences & custom DJ tag taxonomy.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StudioSettings {
    pub tag_categories: Vec<TagCategory>,
    /// `"both"` (`8A Am`), `"camelot"` (`8A`), or `"musical"` (`Am`)
    pub key_display: String,
    /// `"rgb"` (Rekordbox/Serato Red-Green-Blue), `"3band"` (CDJ-3000 Blue-Amber-White), or `"blue"` (Classic CDJ Blue)
    #[serde(default = "default_waveform_style")]
    pub waveform_style: String,
    /// `"electronic"` or `"fluid"`
    pub default_grid_mode: String,
    /// `"beat1"`, `"phrases"`, or `"none"`
    pub auto_cue_on_import: String,
    pub quantize_snap_default: bool,
    pub preview_headroom_match: bool,
    pub default_usb_name: String,
    pub usb_convert_for_older_cdjs: bool,
    pub usb_match_loudness: bool,
    pub usb_include_onelibrary: bool,
    pub live_now_playing_feed: bool,
}

impl Default for StudioSettings {
    fn default() -> Self {
        Self {
            tag_categories: vec![
                TagCategory {
                    id: "set-time".to_string(),
                    name: "Set time".to_string(),
                    tags: vec![
                        "Warmup".to_string(),
                        "Peak".to_string(),
                        "Closing".to_string(),
                        "Afterhours".to_string(),
                    ],
                },
                TagCategory {
                    id: "vibe".to_string(),
                    name: "Vibe".to_string(),
                    tags: vec![
                        "Hypnotic".to_string(),
                        "Groovy".to_string(),
                        "Driving".to_string(),
                        "Deep".to_string(),
                    ],
                },
                TagCategory {
                    id: "elements".to_string(),
                    name: "Elements".to_string(),
                    tags: vec![
                        "Vocal".to_string(),
                        "Acid".to_string(),
                        "Percussive".to_string(),
                        "Sub-Heavy".to_string(),
                    ],
                },
            ],
            key_display: "both".to_string(),
            waveform_style: "rgb".to_string(),
            default_grid_mode: "electronic".to_string(),
            auto_cue_on_import: "beat1".to_string(),
            quantize_snap_default: true,
            preview_headroom_match: true,
            default_usb_name: "CLUB_USB".to_string(),
            usb_convert_for_older_cdjs: true,
            usb_match_loudness: true,
            usb_include_onelibrary: true,
            live_now_playing_feed: true,
        }
    }
}

/// Complete snapshot of a DJ library ready for dual-format USB compilation.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ExportSnapshot {
    pub device_name: String,
    pub export_date: String,
    pub tracks: Vec<Track>,
    pub playlists: Vec<PlaylistNode>,
    #[serde(default)]
    pub track_matches: Vec<TrackMatch>,
}
