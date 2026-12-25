//! High-speed local DJ track library powered by SQLite WAL + FTS5 instant search,
//! Rekordbox `collection.xml` migration importer, smart harmonic filtering, and demo synthesis.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use chrono::Utc;
use ferrite_anlz::parse_and_verify_anlz;
use ferrite_dsp::{
    analyze_audio_file, analyze_audio_file_with_options, synthesize_club_demo_wav,
};
use ferrite_pdb::parse_and_verify_pdb;
use ferrite_types::{
    BeatGridEntry, CdjaudioFormat, CuePoint, ExportSnapshot, MusicalKey, PlaylistNode,
    SmartPlaylistRule, StudioSettings, Track, TrackColor, TrackMatch, WaveformAnalysis,
};
use quick_xml::Reader;
use quick_xml::events::{BytesStart, Event};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum LibraryError {
    #[error("SQLite library error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("DSP analysis error: {0}")]
    Dsp(#[from] ferrite_dsp::DspError),
    #[error("XML parse error: {0}")]
    Xml(String),
    #[error("JSON serialization error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("CDJ USB parse error: {0}")]
    UsbParse(String),
    #[error("Track {0} not found")]
    TrackNotFound(u32),
}

pub type Result<T> = std::result::Result<T, LibraryError>;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TrackQuery {
    pub search: Option<String>,
    pub playlist_id: Option<u32>,
    pub harmonic_with_key: Option<String>,
    pub bpm_min: Option<f64>,
    pub bpm_max: Option<f64>,
    pub min_rating: Option<u8>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UsbVolumeCandidate {
    pub name: String,
    pub path: String,
    pub has_pioneer_folder: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryStats {
    pub total_tracks: usize,
    pub total_playlists: usize,
    pub total_cues: usize,
    pub avg_bpm: f64,
    pub total_duration_secs: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LibraryMaintenanceReport {
    pub missing_before: usize,
    pub relocated_tracks: usize,
    pub duplicates_merged: usize,
    pub missing_remaining: usize,
}

pub struct FerriteLibrary {
    conn: Connection,
    db_dir: PathBuf,
}

const LIBRARY_SCHEMA: &str = "
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS tracks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    artist TEXT NOT NULL DEFAULT '',
    album TEXT NOT NULL DEFAULT '',
    remixer TEXT NOT NULL DEFAULT '',
    label TEXT NOT NULL DEFAULT '',
    composer TEXT NOT NULL DEFAULT '',
    genre TEXT NOT NULL DEFAULT '',
    comment TEXT NOT NULL DEFAULT '',
    mix_name TEXT NOT NULL DEFAULT '',
    source_path TEXT NOT NULL UNIQUE,
    file_name TEXT NOT NULL,
    file_size INTEGER NOT NULL DEFAULT 0,
    format_code INTEGER NOT NULL DEFAULT 11,
    bpm REAL NOT NULL DEFAULT 128.0,
    first_beat_ms INTEGER NOT NULL DEFAULT 0,
    key_id INTEGER,
    duration_secs INTEGER NOT NULL DEFAULT 0,
    sample_rate INTEGER NOT NULL DEFAULT 44100,
    bit_depth INTEGER NOT NULL DEFAULT 16,
    bitrate_kbps INTEGER NOT NULL DEFAULT 1411,
    rating INTEGER NOT NULL DEFAULT 0,
    color_id INTEGER NOT NULL DEFAULT 0,
    track_number INTEGER NOT NULL DEFAULT 1,
    disc_number INTEGER NOT NULL DEFAULT 1,
    year INTEGER NOT NULL DEFAULT 2026,
    play_count INTEGER NOT NULL DEFAULT 0,
    autoload_hotcues INTEGER NOT NULL DEFAULT 1,
    date_added TEXT NOT NULL,
    lufs REAL NOT NULL DEFAULT -9.0,
    content_hash TEXT NOT NULL DEFAULT '',
    beat_grid_json TEXT NOT NULL DEFAULT '[]',
    waveform_json TEXT,
    tags_json TEXT NOT NULL DEFAULT '[]'
);

CREATE VIRTUAL TABLE IF NOT EXISTS tracks_fts USING fts5(
    title, artist, album, label, genre, comment, tags,
    content=''
);

CREATE TABLE IF NOT EXISTS cues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    hot_cue INTEGER NOT NULL DEFAULT 0,
    is_loop INTEGER NOT NULL DEFAULT 0,
    is_active_loop INTEGER NOT NULL DEFAULT 0,
    time_ms INTEGER NOT NULL,
    loop_end_ms INTEGER,
    comment TEXT NOT NULL DEFAULT '',
    color_id INTEGER NOT NULL DEFAULT 0,
    loop_numerator INTEGER NOT NULL DEFAULT 0,
    loop_denominator INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS playlists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    parent_id INTEGER NOT NULL DEFAULT 0,
    name TEXT NOT NULL,
    is_folder INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    smart_rule_json TEXT
);

CREATE TABLE IF NOT EXISTS playlist_tracks (
    playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    PRIMARY KEY (playlist_id, track_id)
);

CREATE TABLE IF NOT EXISTS track_matches (
    track_a_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    track_b_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    note TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (track_a_id, track_b_id)
);

CREATE TABLE IF NOT EXISTS studio_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    settings_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cues_track ON cues(track_id);
CREATE INDEX IF NOT EXISTS idx_pl_tracks_order ON playlist_tracks(playlist_id, position);
";

impl FerriteLibrary {
    pub fn open(db_path: &Path) -> Result<Self> {
        if let Some(parent) = db_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let db_dir = db_path
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .to_path_buf();
        let conn = Connection::open(db_path)?;
        conn.execute_batch(LIBRARY_SCHEMA)?;
        // Forward-compatible migration for existing SQLite files created before smart playlists
        let _ = conn.execute("ALTER TABLE playlists ADD COLUMN smart_rule_json TEXT", []);
        Ok(Self { conn, db_dir })
    }

    #[must_use]
    pub fn data_dir(&self) -> &Path {
        &self.db_dir
    }

    pub fn get_settings(&self) -> Result<StudioSettings> {
        let raw: Option<String> = self
            .conn
            .query_row(
                "SELECT settings_json FROM studio_settings WHERE id = 1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(json_str) = raw {
            if let Ok(parsed) = serde_json::from_str::<StudioSettings>(&json_str) {
                return Ok(parsed);
            }
        }
        let defaults = StudioSettings::default();
        let json_str = serde_json::to_string(&defaults)?;
        let _ = self.conn.execute(
            "INSERT OR REPLACE INTO studio_settings (id, settings_json) VALUES (1, ?1)",
            params![json_str],
        );
        Ok(defaults)
    }

    pub fn save_settings(&self, settings: &StudioSettings) -> Result<StudioSettings> {
        let json_str = serde_json::to_string(settings)?;
        self.conn.execute(
            "INSERT OR REPLACE INTO studio_settings (id, settings_json) VALUES (1, ?1)",
            params![json_str],
        )?;
        Ok(settings.clone())
    }

    /// Renames or deletes (`new_name == None`) a tag across all songs and StudioSettings categories.
    pub fn rename_or_delete_tag_globally(
        &self,
        old_name: &str,
        new_name: Option<&str>,
    ) -> Result<StudioSettings> {
        let target_old = old_name.trim();
        let clean_new = new_name.map(str::trim).filter(|s| !s.is_empty());

        // 1. Update StudioSettings tag_categories
        let mut settings = self.get_settings()?;
        for cat in &mut settings.tag_categories {
            let mut updated_tags: Vec<String> = Vec::new();
            for tg in &cat.tags {
                if tg.eq_ignore_ascii_case(target_old) {
                    if let Some(nn) = clean_new {
                        if !updated_tags.iter().any(|e| e.eq_ignore_ascii_case(nn)) {
                            updated_tags.push(nn.to_string());
                        }
                    }
                } else if !updated_tags.iter().any(|e| e.eq_ignore_ascii_case(tg)) {
                    updated_tags.push(tg.clone());
                }
            }
            cat.tags = updated_tags;
        }
        self.save_settings(&settings)?;

        // 2. Update every track that carries `old_name`
        let tracks = self.query_tracks(&TrackQuery::default(), false)?;
        for tr in tracks {
            if tr.tags.iter().any(|t| t.eq_ignore_ascii_case(target_old)) {
                let mut next_tags: Vec<String> = Vec::new();
                for t in &tr.tags {
                    if t.eq_ignore_ascii_case(target_old) {
                        if let Some(nn) = clean_new {
                            if !next_tags.iter().any(|e| e.eq_ignore_ascii_case(nn)) {
                                next_tags.push(nn.to_string());
                            }
                        }
                    } else if !next_tags.iter().any(|e| e.eq_ignore_ascii_case(t)) {
                        next_tags.push(t.clone());
                    }
                }
                let _ = self.set_track_tags(tr.id, next_tags);
            }
        }

        Ok(settings)
    }

    pub fn delete_tracks_batch(&self, track_ids: &[u32]) -> Result<()> {
        for &tid in track_ids {
            self.conn
                .execute("DELETE FROM tracks WHERE id = ?1", params![tid])?;
            let _ = self.conn.execute(
                "DELETE FROM tracks_fts WHERE rowid = ?1",
                params![i64::from(tid)],
            );
        }
        Ok(())
    }

    pub fn stats(&self) -> Result<LibraryStats> {
        let total_tracks: i64 =
            self.conn
                .query_row("SELECT COUNT(*) FROM tracks", [], |r| r.get(0))?;
        let total_playlists: i64 =
            self.conn
                .query_row("SELECT COUNT(*) FROM playlists WHERE is_folder = 0", [], |r| {
                    r.get(0)
                })?;
        let total_cues: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM cues", [], |r| r.get(0))?;
        let avg_bpm: f64 = self
            .conn
            .query_row(
                "SELECT COALESCE(AVG(bpm), 0.0) FROM tracks WHERE bpm > 0",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0.0);
        let total_duration_secs: i64 = self
            .conn
            .query_row(
                "SELECT COALESCE(SUM(duration_secs), 0) FROM tracks",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);

        Ok(LibraryStats {
            total_tracks: total_tracks as usize,
            total_playlists: total_playlists as usize,
            total_cues: total_cues as usize,
            avg_bpm: (avg_bpm * 100.0).round() / 100.0,
            total_duration_secs: total_duration_secs.max(0) as u64,
        })
    }

    pub fn upsert_track(&mut self, mut track: Track) -> Result<u32> {
        if track.date_added.is_empty() {
            track.date_added = Utc::now().format("%Y-%m-%d").to_string();
        }
        let beat_json = serde_json::to_string(&track.beat_grid)?;
        let wf_json = track
            .waveform
            .as_ref()
            .map(serde_json::to_string)
            .transpose()?;
        let tags_json = serde_json::to_string(&track.tags)?;
        let key_id = track.key.map(|k| i64::from(k.id));

        let existing_id: Option<u32> = self
            .conn
            .query_row(
                "SELECT id FROM tracks WHERE source_path = ?1",
                params![track.source_path],
                |r| r.get(0),
            )
            .optional()?;

        let track_id = if let Some(id) = existing_id {
            self.conn.execute(
                "UPDATE tracks SET
                    title=?1, artist=?2, album=?3, remixer=?4, label=?5, composer=?6, genre=?7,
                    comment=?8, mix_name=?9, file_name=?10, file_size=?11, format_code=?12,
                    bpm=?13, first_beat_ms=?14, key_id=?15, duration_secs=?16, sample_rate=?17,
                    bit_depth=?18, bitrate_kbps=?19, rating=?20, color_id=?21, track_number=?22,
                    disc_number=?23, year=?24, autoload_hotcues=?25, lufs=?26, content_hash=?27,
                    beat_grid_json=?28, waveform_json=COALESCE(?29, waveform_json), tags_json=?30
                 WHERE id=?31",
                params![
                    track.title,
                    track.artist,
                    track.album,
                    track.remixer,
                    track.label,
                    track.composer,
                    track.genre,
                    track.comment,
                    track.mix_name,
                    track.file_name,
                    track.file_size as i64,
                    i64::from(track.format.pdb_file_type_code()),
                    track.bpm,
                    i64::from(track.first_beat_ms),
                    key_id,
                    i64::from(track.duration_secs),
                    i64::from(track.sample_rate),
                    i64::from(track.bit_depth),
                    i64::from(track.bitrate_kbps),
                    i64::from(track.rating.min(5)),
                    i64::from(track.color as u8),
                    i64::from(track.track_number),
                    i64::from(track.disc_number),
                    i64::from(track.year),
                    i64::from(track.autoload_hotcues),
                    f64::from(track.lufs),
                    track.content_hash,
                    beat_json,
                    wf_json,
                    tags_json,
                    id,
                ],
            )?;
            id
        } else {
            self.conn.execute(
                "INSERT INTO tracks (
                    title, artist, album, remixer, label, composer, genre, comment, mix_name,
                    source_path, file_name, file_size, format_code, bpm, first_beat_ms, key_id,
                    duration_secs, sample_rate, bit_depth, bitrate_kbps, rating, color_id,
                    track_number, disc_number, year, play_count, autoload_hotcues, date_added,
                    lufs, content_hash, beat_grid_json, waveform_json, tags_json
                ) VALUES (
                    ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9,
                    ?10, ?11, ?12, ?13, ?14, ?15, ?16,
                    ?17, ?18, ?19, ?20, ?21, ?22,
                    ?23, ?24, ?25, ?26, ?27, ?28,
                    ?29, ?30, ?31, ?32, ?33
                )",
                params![
                    track.title,
                    track.artist,
                    track.album,
                    track.remixer,
                    track.label,
                    track.composer,
                    track.genre,
                    track.comment,
                    track.mix_name,
                    track.source_path,
                    track.file_name,
                    track.file_size as i64,
                    i64::from(track.format.pdb_file_type_code()),
                    track.bpm,
                    i64::from(track.first_beat_ms),
                    key_id,
                    i64::from(track.duration_secs),
                    i64::from(track.sample_rate),
                    i64::from(track.bit_depth),
                    i64::from(track.bitrate_kbps),
                    i64::from(track.rating.min(5)),
                    i64::from(track.color as u8),
                    i64::from(track.track_number),
                    i64::from(track.disc_number),
                    i64::from(track.year),
                    i64::from(track.play_count),
                    i64::from(track.autoload_hotcues),
                    track.date_added,
                    f64::from(track.lufs),
                    track.content_hash,
                    beat_json,
                    wf_json,
                    tags_json,
                ],
            )?;
            self.conn.last_insert_rowid() as u32
        };

        // Refresh FTS5 row
        let _ = self.conn.execute(
            "DELETE FROM tracks_fts WHERE rowid = ?1",
            params![i64::from(track_id)],
        );
        self.conn.execute(
            "INSERT INTO tracks_fts (rowid, title, artist, album, label, genre, comment, tags)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                i64::from(track_id),
                track.title,
                track.artist,
                track.album,
                track.label,
                track.genre,
                track.comment,
                track.tags.join(" "),
            ],
        )?;

        if !track.cues.is_empty() {
            self.conn.execute(
                "DELETE FROM cues WHERE track_id = ?1",
                params![i64::from(track_id)],
            )?;
            for cue in &track.cues {
                self.insert_cue(track_id, cue)?;
            }
        }

        Ok(track_id)
    }

    pub fn insert_cue(&self, track_id: u32, cue: &CuePoint) -> Result<i64> {
        // Replace existing hot cue on the same pad (1..=8)
        if cue.hot_cue >= 1 && cue.hot_cue <= 8 {
            self.conn.execute(
                "DELETE FROM cues WHERE track_id = ?1 AND hot_cue = ?2",
                params![i64::from(track_id), i64::from(cue.hot_cue)],
            )?;
        }
        self.conn.execute(
            "INSERT INTO cues (
                track_id, hot_cue, is_loop, is_active_loop, time_ms, loop_end_ms,
                comment, color_id, loop_numerator, loop_denominator
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                i64::from(track_id),
                i64::from(cue.hot_cue),
                i64::from(cue.is_loop),
                i64::from(cue.is_active_loop),
                i64::from(cue.time_ms),
                cue.loop_end_ms.map(i64::from),
                cue.comment,
                i64::from(cue.color as u8),
                i64::from(cue.loop_numerator),
                i64::from(cue.loop_denominator),
            ],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    pub fn delete_cue(&self, cue_id: i64) -> Result<()> {
        self.conn
            .execute("DELETE FROM cues WHERE id = ?1", params![cue_id])?;
        Ok(())
    }

    /// Updates structured `My Tag` tags on a track and refreshes FTS5 instant search.
    pub fn set_track_tags(&self, track_id: u32, raw_tags: Vec<String>) -> Result<Track> {
        let mut clean: Vec<String> = Vec::new();
        for t in raw_tags {
            let trimmed = t.trim().to_string();
            if !trimmed.is_empty()
                && !clean.iter().any(|existing| existing.eq_ignore_ascii_case(&trimmed))
            {
                clean.push(trimmed);
            }
        }
        let tags_json = serde_json::to_string(&clean)?;
        self.conn.execute(
            "UPDATE tracks SET tags_json = ?1 WHERE id = ?2",
            params![tags_json, track_id],
        )?;
        let tr = self.get_track(track_id, true)?;
        let _ = self.conn.execute(
            "DELETE FROM tracks_fts WHERE rowid = ?1",
            params![i64::from(track_id)],
        );
        let _ = self.conn.execute(
            "INSERT INTO tracks_fts (rowid, title, artist, album, label, genre, comment, tags)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                i64::from(track_id),
                tr.title,
                tr.artist,
                tr.album,
                tr.label,
                tr.genre,
                tr.comment,
                tr.tags.join(" "),
            ],
        );
        Ok(tr)
    }

    /// Lists all manually verified DJ transition pairs (`Matching Tracks`).
    pub fn list_track_matches(&self) -> Result<Vec<TrackMatch>> {
        let mut stmt = self.conn.prepare(
            "SELECT track_a_id, track_b_id, note FROM track_matches ORDER BY track_a_id ASC, track_b_id ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(TrackMatch {
                track_a_id: r.get(0)?,
                track_b_id: r.get(1)?,
                note: r.get(2)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    /// Toggles a bidirectional proven transition pair between two songs (`Track A <-> Track B`).
    pub fn toggle_track_match(
        &self,
        track_a: u32,
        track_b: u32,
        note: Option<&str>,
    ) -> Result<Vec<TrackMatch>> {
        if track_a == track_b {
            return self.list_track_matches();
        }
        let (lo, hi) = if track_a < track_b {
            (track_a, track_b)
        } else {
            (track_b, track_a)
        };
        let exists: Option<i64> = self
            .conn
            .query_row(
                "SELECT 1 FROM track_matches WHERE track_a_id = ?1 AND track_b_id = ?2",
                params![lo, hi],
                |r| r.get(0),
            )
            .optional()?;
        if exists.is_some() {
            self.conn.execute(
                "DELETE FROM track_matches WHERE track_a_id = ?1 AND track_b_id = ?2",
                params![lo, hi],
            )?;
        } else {
            self.conn.execute(
                "INSERT INTO track_matches (track_a_id, track_b_id, note) VALUES (?1, ?2, ?3)",
                params![lo, hi, note.unwrap_or("").trim()],
            )?;
        }
        self.list_track_matches()
    }

    /// Automatically places quantized 32-bar CDJ Memory Cues (plus an optional Active End-Loop
    /// 16 beats from the end so a song never runs out mid-transition).
    pub fn auto_place_phrase_cues(
        &self,
        track_id: u32,
        include_active_end_loop: bool,
    ) -> Result<Track> {
        let tr = self.get_track(track_id, false)?;
        let safe_bpm = tr.bpm.clamp(50.0, 220.0);
        let beat_ms = 60_000.0 / safe_bpm;
        let bar_ms = beat_ms * 4.0;
        let total_ms = f64::from(tr.duration_secs.max(4)) * 1000.0;
        let start_ms = f64::from(tr.first_beat_ms);

        // Clear existing Memory Cues (`hot_cue = 0`) while keeping Hot Cues A..H untouched
        self.conn.execute(
            "DELETE FROM cues WHERE track_id = ?1 AND hot_cue = 0",
            params![track_id],
        )?;

        // For short demo clips (< 60s), use 4-bar phrases; for full club tracks, use 32-bar phrases.
        let phrase_bars = if tr.duration_secs < 90 { 4.0 } else { 32.0 };
        let phrase_ms = bar_ms * phrase_bars;
        let labels = ["INTRO", "PHRASE 2", "BUILD / BREAK", "MAIN DROP", "MIX OUT"];

        let mut step = 0usize;
        while step < labels.len() {
            let t = start_ms + (step as f64) * phrase_ms;
            if t + bar_ms * 2.0 >= total_ms {
                break;
            }
            let cue = CuePoint {
                id: 0,
                hot_cue: 0,
                is_loop: false,
                is_active_loop: false,
                time_ms: t.round() as u32,
                loop_end_ms: None,
                comment: labels[step].to_string(),
                color: if step + 1 == labels.len() {
                    TrackColor::Orange
                } else {
                    TrackColor::Aqua
                },
                loop_numerator: 0,
                loop_denominator: 0,
            };
            self.insert_cue(track_id, &cue)?;
            step += 1;
        }

        if include_active_end_loop && total_ms > start_ms + beat_ms * 12.0 {
            let total_beats = ((total_ms - start_ms) / beat_ms).floor();
            let outro_start_beats = (total_beats - 8.0).max(4.0);
            let loop_in = (start_ms + outro_start_beats * beat_ms).round() as u32;
            let loop_out = (loop_in as f64 + beat_ms * 4.0).round() as u32;
            let active_loop = CuePoint {
                id: 0,
                hot_cue: 0,
                is_loop: true,
                is_active_loop: true,
                time_ms: loop_in,
                loop_end_ms: Some(loop_out),
                comment: "SAFE END LOOP".to_string(),
                color: TrackColor::Red,
                loop_numerator: 4,
                loop_denominator: 1,
            };
            self.insert_cue(track_id, &active_loop)?;
        }

        self.get_track(track_id, true)
    }

    pub fn update_track_prep(
        &self,
        track_id: u32,
        title: Option<&str>,
        artist: Option<&str>,
        bpm: Option<f64>,
        first_beat_ms: Option<u32>,
        key_str: Option<&str>,
        rating: Option<u8>,
        color_id: Option<u8>,
        comment: Option<&str>,
    ) -> Result<Track> {
        if let Some(v) = title {
            self.conn
                .execute("UPDATE tracks SET title = ?1 WHERE id = ?2", params![v, track_id])?;
        }
        if let Some(v) = artist {
            self.conn
                .execute("UPDATE tracks SET artist = ?1 WHERE id = ?2", params![v, track_id])?;
        }
        if let Some(v) = bpm {
            self.conn
                .execute("UPDATE tracks SET bpm = ?1, beat_grid_json = '[]' WHERE id = ?2", params![v, track_id])?;
        }
        if let Some(v) = first_beat_ms {
            self.conn.execute(
                "UPDATE tracks SET first_beat_ms = ?1, beat_grid_json = '[]' WHERE id = ?2",
                params![v, track_id],
            )?;
        }
        if let Some(k) = key_str {
            let kid = MusicalKey::parse(k).map(|mk| i64::from(mk.id));
            self.conn
                .execute("UPDATE tracks SET key_id = ?1 WHERE id = ?2", params![kid, track_id])?;
        }
        if let Some(r) = rating {
            self.conn.execute(
                "UPDATE tracks SET rating = ?1 WHERE id = ?2",
                params![r.min(5), track_id],
            )?;
        }
        if let Some(c) = color_id {
            self.conn
                .execute("UPDATE tracks SET color_id = ?1 WHERE id = ?2", params![c, track_id])?;
        }
        if let Some(cm) = comment {
            self.conn
                .execute("UPDATE tracks SET comment = ?1 WHERE id = ?2", params![cm, track_id])?;
        }
        self.get_track(track_id, true)
    }

    pub fn get_track(&self, track_id: u32, include_waveform: bool) -> Result<Track> {
        let mut stmt = self.conn.prepare(
            "SELECT id, title, artist, album, remixer, label, composer, genre, comment, mix_name,
                    source_path, file_name, file_size, format_code, bpm, first_beat_ms, key_id,
                    duration_secs, sample_rate, bit_depth, bitrate_kbps, rating, color_id,
                    track_number, disc_number, year, play_count, autoload_hotcues, date_added,
                    lufs, content_hash, beat_grid_json, waveform_json, tags_json
             FROM tracks WHERE id = ?1",
        )?;

        let mut track = stmt
            .query_row(params![track_id], |r| Self::map_track_row(r, include_waveform))
            .optional()?
            .ok_or(LibraryError::TrackNotFound(track_id))?;

        track.cues = self.load_cues_for_track(track_id)?;
        Ok(track)
    }

    pub fn query_tracks(&self, query: &TrackQuery, include_waveforms: bool) -> Result<Vec<Track>> {
        let mut sql = String::from(
            "SELECT t.id, t.title, t.artist, t.album, t.remixer, t.label, t.composer, t.genre,
                    t.comment, t.mix_name, t.source_path, t.file_name, t.file_size, t.format_code,
                    t.bpm, t.first_beat_ms, t.key_id, t.duration_secs, t.sample_rate, t.bit_depth,
                    t.bitrate_kbps, t.rating, t.color_id, t.track_number, t.disc_number, t.year,
                    t.play_count, t.autoload_hotcues, t.date_added, t.lufs, t.content_hash,
                    t.beat_grid_json, t.waveform_json, t.tags_json
             FROM tracks t ",
        );

        if query.playlist_id.is_some() {
            sql.push_str("INNER JOIN playlist_tracks pt ON pt.track_id = t.id ");
        }
        sql.push_str("WHERE 1=1 ");

        if let Some(pl_id) = query.playlist_id {
            sql.push_str(&format!("AND pt.playlist_id = {pl_id} "));
        }
        if let Some(min_r) = query.min_rating {
            sql.push_str(&format!("AND t.rating >= {} ", min_r.min(5)));
        }
        if let Some(bmin) = query.bpm_min {
            sql.push_str(&format!("AND t.bpm >= {bmin} "));
        }
        if let Some(bmax) = query.bpm_max {
            sql.push_str(&format!("AND t.bpm <= {bmax} "));
        }

        if query.playlist_id.is_some() {
            sql.push_str("ORDER BY pt.position ASC");
        } else {
            sql.push_str("ORDER BY t.id DESC");
        }

        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map([], |r| Self::map_track_row(r, include_waveforms))?;

        let needle = query
            .search
            .as_ref()
            .map(|s| s.trim().to_lowercase())
            .filter(|s| !s.is_empty());
        let harmonic_target = query
            .harmonic_with_key
            .as_deref()
            .and_then(MusicalKey::parse);

        let mut all_cues = self.load_all_cues_grouped()?;
        let mut out = Vec::new();
        for row in rows {
            let mut tr = row?;
            if let Some(ref q) = needle {
                let hay = format!(
                    "{} {} {} {} {} {} {} {}",
                    tr.title,
                    tr.artist,
                    tr.album,
                    tr.label,
                    tr.genre,
                    tr.comment,
                    tr.key.map_or("", |k| k.camelot()),
                    tr.tags.join(" ")
                )
                .to_lowercase();
                if !q.split_whitespace().all(|tok| hay.contains(tok)) {
                    continue;
                }
            }
            if let Some(target_key) = harmonic_target {
                match tr.key {
                    Some(tk) if tk.is_harmonic_match(target_key) => {}
                    _ => continue,
                }
            }
            tr.cues = all_cues.remove(&tr.id).unwrap_or_default();
            out.push(tr);
        }
        Ok(out)
    }

    fn map_track_row(r: &rusqlite::Row<'_>, include_waveform: bool) -> rusqlite::Result<Track> {
        let id: u32 = r.get(0)?;
        let format_code: u16 = r.get::<_, i64>(13)? as u16;
        let key_id: Option<u32> = r.get::<_, Option<i64>>(16)?.map(|v| v as u32);
        let beat_json: String = r.get(31)?;
        let wf_json: Option<String> = if include_waveform { r.get(32)? } else { None };
        let tags_json: String = r.get(33)?;

        let beat_grid: Vec<BeatGridEntry> = serde_json::from_str(&beat_json).unwrap_or_default();
        let waveform: Option<WaveformAnalysis> =
            wf_json.and_then(|s| serde_json::from_str(&s).ok());
        let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();

        Ok(Track {
            id,
            title: r.get(1)?,
            artist: r.get(2)?,
            album: r.get(3)?,
            remixer: r.get(4)?,
            label: r.get(5)?,
            composer: r.get(6)?,
            genre: r.get(7)?,
            comment: r.get(8)?,
            mix_name: r.get(9)?,
            source_path: r.get(10)?,
            file_name: r.get(11)?,
            file_size: r.get::<_, i64>(12)?.max(0) as u64,
            format: CdjaudioFormat::from_pdb_code(format_code),
            bpm: r.get(14)?,
            first_beat_ms: r.get::<_, i64>(15)?.max(0) as u32,
            key: key_id.filter(|&k| (1..=24).contains(&k)).map(|id| MusicalKey { id }),
            duration_secs: r.get::<_, i64>(17)?.max(0) as u32,
            sample_rate: r.get::<_, i64>(18)?.max(44_100) as u32,
            bit_depth: r.get::<_, i64>(19)?.max(16) as u16,
            bitrate_kbps: r.get::<_, i64>(20)?.max(128) as u32,
            rating: (r.get::<_, i64>(21)?.clamp(0, 5)) as u8,
            color: TrackColor::from_id(r.get::<_, i64>(22)? as u8),
            track_number: r.get::<_, i64>(23)?.max(0) as u32,
            disc_number: r.get::<_, i64>(24)?.max(0) as u16,
            year: r.get::<_, i64>(25)?.max(0) as u16,
            play_count: r.get::<_, i64>(26)?.max(0) as u16,
            autoload_hotcues: r.get::<_, i64>(27)? != 0,
            date_added: r.get(28)?,
            lufs: r.get::<_, f64>(29)? as f32,
            content_hash: r.get(30)?,
            cues: Vec::new(),
            beat_grid,
            waveform,
            tags,
        })
    }

    fn load_cues_for_track(&self, track_id: u32) -> Result<Vec<CuePoint>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, hot_cue, is_loop, is_active_loop, time_ms, loop_end_ms,
                    comment, color_id, loop_numerator, loop_denominator
             FROM cues WHERE track_id = ?1 ORDER BY hot_cue ASC, time_ms ASC",
        )?;
        let rows = stmt.query_map(params![track_id], |r| {
            Ok(CuePoint {
                id: r.get(0)?,
                hot_cue: r.get::<_, i64>(1)? as u8,
                is_loop: r.get::<_, i64>(2)? != 0,
                is_active_loop: r.get::<_, i64>(3)? != 0,
                time_ms: r.get::<_, i64>(4)?.max(0) as u32,
                loop_end_ms: r.get::<_, Option<i64>>(5)?.map(|v| v.max(0) as u32),
                comment: r.get(6)?,
                color: TrackColor::from_id(r.get::<_, i64>(7)? as u8),
                loop_numerator: r.get::<_, i64>(8)?.max(0) as u16,
                loop_denominator: r.get::<_, i64>(9)?.max(0) as u16,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
    }

    fn load_all_cues_grouped(&self) -> Result<HashMap<u32, Vec<CuePoint>>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, track_id, hot_cue, is_loop, is_active_loop, time_ms, loop_end_ms,
                    comment, color_id, loop_numerator, loop_denominator
             FROM cues ORDER BY hot_cue ASC, time_ms ASC",
        )?;
        let mut map: HashMap<u32, Vec<CuePoint>> = HashMap::new();
        let rows = stmt.query_map([], |r| {
            let tid = r.get::<_, i64>(1)? as u32;
            let cue = CuePoint {
                id: r.get(0)?,
                hot_cue: r.get::<_, i64>(2)? as u8,
                is_loop: r.get::<_, i64>(3)? != 0,
                is_active_loop: r.get::<_, i64>(4)? != 0,
                time_ms: r.get::<_, i64>(5)?.max(0) as u32,
                loop_end_ms: r.get::<_, Option<i64>>(6)?.map(|v| v.max(0) as u32),
                comment: r.get(7)?,
                color: TrackColor::from_id(r.get::<_, i64>(8)? as u8),
                loop_numerator: r.get::<_, i64>(9)?.max(0) as u16,
                loop_denominator: r.get::<_, i64>(10)?.max(0) as u16,
            };
            Ok((tid, cue))
        })?;
        for item in rows {
            let (tid, cue) = item?;
            map.entry(tid).or_default().push(cue);
        }
        Ok(map)
    }

    // ========================================================================
    // Playlists / Crates Management
    // ========================================================================

    pub fn create_playlist(&self, name: &str, parent_id: u32, is_folder: bool) -> Result<u32> {
        let next_order: i64 = self.conn.query_row(
            "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM playlists WHERE parent_id = ?1",
            params![parent_id],
            |r| r.get(0),
        )?;
        self.conn.execute(
            "INSERT INTO playlists (parent_id, name, is_folder, sort_order, smart_rule_json) VALUES (?1, ?2, ?3, ?4, NULL)",
            params![parent_id, name.trim(), i64::from(is_folder), next_order],
        )?;
        Ok(self.conn.last_insert_rowid() as u32)
    }

    pub fn create_smart_playlist(
        &self,
        name: &str,
        parent_id: u32,
        rule: &SmartPlaylistRule,
    ) -> Result<u32> {
        let next_order: i64 = self.conn.query_row(
            "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM playlists WHERE parent_id = ?1",
            params![parent_id],
            |r| r.get(0),
        )?;
        let rule_json = serde_json::to_string(rule)?;
        self.conn.execute(
            "INSERT INTO playlists (parent_id, name, is_folder, sort_order, smart_rule_json) VALUES (?1, ?2, 0, ?3, ?4)",
            params![parent_id, name.trim(), next_order, rule_json],
        )?;
        Ok(self.conn.last_insert_rowid() as u32)
    }

    /// Reorders a playlist along the Camelot harmonic wheel (`1A -> 1B -> 2A...`) and ascending BPM
    /// so tracks flow harmonically on CDJ screens without needing external tools like `headroom`.
    pub fn sort_playlist_by_key_bpm(&mut self, playlist_id: u32) -> Result<Vec<PlaylistNode>> {
        let tracks = self.query_tracks(
            &TrackQuery {
                playlist_id: Some(playlist_id),
                ..Default::default()
            },
            false,
        )?;
        if tracks.len() > 1 {
            let mut ordered = tracks;
            ordered.sort_by(|a, b| {
                let camelot_slot = |t: &Track| -> u32 {
                    match t.key {
                        Some(k) => {
                            let num = ((k.id - 1) % 12) + 1;
                            let is_maj = u32::from(k.id > 12);
                            num * 2 + is_maj
                        }
                        None => 999,
                    }
                };
                camelot_slot(a)
                    .cmp(&camelot_slot(b))
                    .then_with(|| a.bpm.total_cmp(&b.bpm))
                    .then_with(|| a.title.cmp(&b.title))
            });
            let tx = self.conn.transaction()?;
            for (idx, tr) in ordered.iter().enumerate() {
                tx.execute(
                    "UPDATE playlist_tracks SET position = ?1 WHERE playlist_id = ?2 AND track_id = ?3",
                    params![(idx + 1) as i64, playlist_id, tr.id],
                )?;
            }
            tx.commit()?;
        }
        self.list_playlists()
    }

    pub fn delete_playlist(&self, playlist_id: u32) -> Result<()> {
        self.conn
            .execute("DELETE FROM playlists WHERE id = ?1 OR parent_id = ?1", params![playlist_id])?;
        Ok(())
    }

    pub fn add_track_to_playlist(&self, playlist_id: u32, track_id: u32) -> Result<()> {
        let pos: i64 = self.conn.query_row(
            "SELECT COALESCE(MAX(position), 0) + 1 FROM playlist_tracks WHERE playlist_id = ?1",
            params![playlist_id],
            |r| r.get(0),
        )?;
        self.conn.execute(
            "INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, position) VALUES (?1, ?2, ?3)",
            params![playlist_id, track_id, pos],
        )?;
        Ok(())
    }

    pub fn remove_track_from_playlist(&self, playlist_id: u32, track_id: u32) -> Result<()> {
        self.conn.execute(
            "DELETE FROM playlist_tracks WHERE playlist_id = ?1 AND track_id = ?2",
            params![playlist_id, track_id],
        )?;
        Ok(())
    }

    pub fn list_playlists(&self) -> Result<Vec<PlaylistNode>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, parent_id, name, is_folder, sort_order, smart_rule_json
             FROM playlists ORDER BY parent_id ASC, sort_order ASC, id ASC",
        )?;
        let nodes = stmt
            .query_map([], |r| {
                let smart_json: Option<String> = r.get(5)?;
                let smart_rule: Option<SmartPlaylistRule> =
                    smart_json.and_then(|s| serde_json::from_str(&s).ok());
                Ok(PlaylistNode {
                    id: r.get(0)?,
                    parent_id: r.get(1)?,
                    name: r.get(2)?,
                    is_folder: r.get::<_, i64>(3)? != 0,
                    sort_order: r.get(4)?,
                    track_ids: Vec::new(),
                    smart_rule,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let mut entry_stmt = self.conn.prepare(
            "SELECT playlist_id, track_id FROM playlist_tracks ORDER BY playlist_id ASC, position ASC",
        )?;
        let mut map: HashMap<u32, Vec<u32>> = HashMap::new();
        let rows = entry_stmt.query_map([], |r| Ok((r.get::<_, u32>(0)?, r.get::<_, u32>(1)?)))?;
        for pair in rows {
            let (pid, tid) = pair?;
            map.entry(pid).or_default().push(tid);
        }

        let has_smart = nodes.iter().any(|n| n.smart_rule.is_some());
        let all_tracks = if has_smart {
            self.query_tracks(&TrackQuery::default(), false)?
        } else {
            Vec::new()
        };

        Ok(nodes
            .into_iter()
            .map(|mut n| {
                if let Some(ref rule) = n.smart_rule {
                    n.track_ids = Self::evaluate_smart_rule(rule, &all_tracks);
                } else {
                    n.track_ids = map.remove(&n.id).unwrap_or_default();
                }
                n
            })
            .collect())
    }

    fn evaluate_smart_rule(rule: &SmartPlaylistRule, all_tracks: &[Track]) -> Vec<u32> {
        let target_key = rule
            .harmonic_key
            .as_deref()
            .and_then(MusicalKey::parse);
        let mut matched: Vec<&Track> = all_tracks
            .iter()
            .filter(|tr| {
                if let Some(min_r) = rule.min_rating {
                    if tr.rating < min_r {
                        return false;
                    }
                }
                if let Some(bmin) = rule.bpm_min {
                    if tr.bpm < bmin {
                        return false;
                    }
                }
                if let Some(bmax) = rule.bpm_max {
                    if tr.bpm > bmax {
                        return false;
                    }
                }
                if let Some(tk) = target_key {
                    match tr.key {
                        Some(k) if k.is_harmonic_match(tk) => {}
                        _ => return false,
                    }
                }
                for req in &rule.required_tags {
                    let needle = req.trim();
                    if !needle.is_empty()
                        && !tr.tags.iter().any(|tg| tg.eq_ignore_ascii_case(needle))
                    {
                        return false;
                    }
                }
                for exc in &rule.excluded_tags {
                    let needle = exc.trim();
                    if !needle.is_empty()
                        && tr.tags.iter().any(|tg| tg.eq_ignore_ascii_case(needle))
                    {
                        return false;
                    }
                }
                true
            })
            .collect();

        matched.sort_by(|a, b| a.bpm.total_cmp(&b.bpm).then_with(|| a.title.cmp(&b.title)));
        matched.into_iter().map(|t| t.id).collect()
    }

    /// Relocates moved or renamed audio files by **BLAKE3 content hash** (100% immune to filename edits!)
    /// and merges duplicate copies onto the highest-fidelity lossless file while preserving cues, tags,
    /// transition pairs, and playlist memberships.
    pub fn relocate_and_clean_library(
        &mut self,
        search_root: Option<&Path>,
    ) -> Result<LibraryMaintenanceReport> {
        let tracks = self.query_tracks(&TrackQuery::default(), false)?;
        let missing: Vec<&Track> = tracks
            .iter()
            .filter(|t| !Path::new(&t.source_path).is_file())
            .collect();
        let missing_before = missing.len();
        let mut relocated_tracks = 0usize;

        if !missing.is_empty() {
            let mut candidate_roots: Vec<PathBuf> = Vec::new();
            if let Some(root) = search_root {
                if root.is_dir() {
                    candidate_roots.push(root.to_path_buf());
                }
            }
            for tr in &tracks {
                if let Some(parent) = Path::new(&tr.source_path).parent() {
                    if parent.is_dir() && !candidate_roots.iter().any(|r| r == parent) {
                        candidate_roots.push(parent.to_path_buf());
                    }
                }
            }

            let mut candidate_files: Vec<PathBuf> = Vec::new();
            fn walk_audio(dir: &Path, out: &mut Vec<PathBuf>, depth: usize) {
                if depth > 5 || out.len() >= 10_000 {
                    return;
                }
                if let Ok(entries) = fs::read_dir(dir) {
                    for e in entries.flatten() {
                        let p = e.path();
                        if p.is_dir() {
                            walk_audio(&p, out, depth + 1);
                        } else if FerriteLibrary::is_supported_audio_ext(&p) {
                            out.push(p);
                        }
                    }
                }
            }
            for root in &candidate_roots {
                walk_audio(root, &mut candidate_files, 0);
            }

            let claimed_paths: std::collections::HashSet<String> = tracks
                .iter()
                .filter(|t| Path::new(&t.source_path).is_file())
                .map(|t| t.source_path.clone())
                .collect();

            let mut hash_index: HashMap<String, PathBuf> = HashMap::new();
            for cf in &candidate_files {
                let cf_str = cf.display().to_string();
                if claimed_paths.contains(&cf_str) {
                    continue;
                }
                if let Ok(bytes) = fs::read(cf) {
                    let h = blake3::hash(&bytes).to_hex().to_string();
                    hash_index.entry(h).or_insert_with(|| cf.clone());
                }
            }

            for m in &missing {
                let matched_path = if !m.content_hash.is_empty() {
                    hash_index.remove(&m.content_hash)
                } else {
                    None
                }
                .or_else(|| {
                    let norm_title = m.title.to_lowercase();
                    candidate_files.iter().find(|cf| {
                        let s = cf.display().to_string();
                        if claimed_paths.contains(&s) {
                            return false;
                        }
                        let stem = cf
                            .file_stem()
                            .and_then(|x| x.to_str())
                            .unwrap_or_default()
                            .to_lowercase();
                        !norm_title.is_empty() && (stem.contains(&norm_title) || norm_title.contains(&stem))
                    }).cloned()
                });

                if let Some(found) = matched_path {
                    let new_path = found.display().to_string();
                    let new_name = found
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or(&m.file_name)
                        .to_string();
                    if self
                        .conn
                        .execute(
                            "UPDATE tracks SET source_path = ?1, file_name = ?2 WHERE id = ?3",
                            params![new_path, new_name, m.id],
                        )
                        .is_ok()
                    {
                        relocated_tracks += 1;
                    }
                }
            }
        }

        // Deduplicate tracks sharing identical BLAKE3 content_hash (keep lossless / highest bitrate)
        let refreshed = self.query_tracks(&TrackQuery::default(), false)?;
        let mut by_hash: HashMap<String, Vec<Track>> = HashMap::new();
        for tr in refreshed {
            if !tr.content_hash.is_empty() {
                by_hash.entry(tr.content_hash.clone()).or_default().push(tr);
            }
        }

        let mut duplicates_merged = 0usize;
        for (_, mut group) in by_hash {
            if group.len() < 2 {
                continue;
            }
            group.sort_by(|a, b| {
                let rank = |f: CdjaudioFormat| match f {
                    CdjaudioFormat::Wav | CdjaudioFormat::Aiff => 3,
                    CdjaudioFormat::Flac => 2,
                    CdjaudioFormat::M4a | CdjaudioFormat::Mp3 => 1,
                    CdjaudioFormat::Unknown => 0,
                };
                rank(b.format)
                    .cmp(&rank(a.format))
                    .then_with(|| b.sample_rate.cmp(&a.sample_rate))
                    .then_with(|| b.bitrate_kbps.cmp(&a.bitrate_kbps))
                    .then_with(|| a.id.cmp(&b.id))
            });

            let survivor = &group[0];
            let mut merged_tags = survivor.tags.clone();
            for dup in &group[1..] {
                for tg in &dup.tags {
                    if !merged_tags.iter().any(|e| e.eq_ignore_ascii_case(tg)) {
                        merged_tags.push(tg.clone());
                    }
                }
                // Move playlist memberships to survivor
                let _ = self.conn.execute(
                    "UPDATE OR IGNORE playlist_tracks SET track_id = ?1 WHERE track_id = ?2",
                    params![survivor.id, dup.id],
                );
                // Move cues that survivor doesn't already have on that hot_cue slot
                for c in &dup.cues {
                    if c.hot_cue == 0
                        || !survivor.cues.iter().any(|sc| sc.hot_cue == c.hot_cue)
                    {
                        let _ = self.insert_cue(survivor.id, c);
                    }
                }
                self.conn
                    .execute("DELETE FROM tracks WHERE id = ?1", params![dup.id])?;
                let _ = self.conn.execute(
                    "DELETE FROM tracks_fts WHERE rowid = ?1",
                    params![i64::from(dup.id)],
                );
                duplicates_merged += 1;
            }
            if merged_tags.len() > survivor.tags.len() {
                let _ = self.set_track_tags(survivor.id, merged_tags);
            }
        }

        let after = self.query_tracks(&TrackQuery::default(), false)?;
        let missing_remaining = after
            .iter()
            .filter(|t| !Path::new(&t.source_path).is_file())
            .count();

        Ok(LibraryMaintenanceReport {
            missing_before,
            relocated_tracks,
            duplicates_merged,
            missing_remaining,
        })
    }

    pub fn build_export_snapshot(&self, device_name: &str) -> Result<ExportSnapshot> {
        let tracks = self.query_tracks(&TrackQuery::default(), true)?;
        let playlists = self.list_playlists()?;
        let track_matches = self.list_track_matches()?;
        Ok(ExportSnapshot {
            device_name: device_name.to_string(),
            export_date: Utc::now().format("%Y-%m-%d").to_string(),
            tracks,
            playlists,
            track_matches,
        })
    }

    // ========================================================================
    // Audio File Analyzer & Importer
    // ========================================================================

    pub fn import_audio_file(&mut self, path: &Path) -> Result<Track> {
        let analysis = analyze_audio_file(path)?;
        let file_name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("track.wav")
            .to_string();
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Untitled");

        let (fallback_artist, fallback_title) = if let Some((a, t)) = stem.split_once(" - ") {
            (a.trim().to_string(), t.trim().to_string())
        } else {
            ("Unknown Artist".to_string(), stem.trim().to_string())
        };

        let title = analysis
            .tags
            .title
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(fallback_title);
        let artist = analysis
            .tags
            .artist
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(fallback_artist);
        let album = analysis.tags.album.unwrap_or_default();
        let label = analysis.tags.label.unwrap_or_default();
        let genre = analysis
            .tags
            .genre
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "Electronic".to_string());

        let beat_grid = Self::build_constant_beat_grid(
            analysis.bpm,
            analysis.first_beat_ms,
            analysis.duration_secs,
        );

        let track = Track {
            id: 0,
            title,
            artist,
            album,
            remixer: String::new(),
            label,
            composer: String::new(),
            genre,
            comment: String::new(),
            mix_name: String::new(),
            source_path: path.display().to_string(),
            file_name,
            file_size: analysis.file_size,
            format: analysis.format,
            bpm: analysis.bpm,
            first_beat_ms: analysis.first_beat_ms,
            key: Some(analysis.key),
            duration_secs: analysis.duration_secs,
            sample_rate: analysis.sample_rate,
            bit_depth: analysis.bit_depth,
            bitrate_kbps: analysis.bitrate_kbps,
            rating: 0,
            color: TrackColor::None,
            track_number: 1,
            disc_number: 1,
            year: 2026,
            play_count: 0,
            autoload_hotcues: true,
            date_added: Utc::now().format("%Y-%m-%d").to_string(),
            lufs: analysis.lufs,
            content_hash: analysis.content_hash,
            cues: vec![CuePoint {
                id: 0,
                hot_cue: 1,
                is_loop: false,
                is_active_loop: false,
                time_ms: analysis.first_beat_ms,
                loop_end_ms: None,
                comment: "Beat 1".into(),
                color: TrackColor::Green,
                loop_numerator: 0,
                loop_denominator: 0,
            }],
            beat_grid,
            waveform: Some(analysis.waveform),
            tags: Vec::new(),
        };

        let id = self.upsert_track(track)?;
        self.get_track(id, false)
    }

    /// Re-runs full DSP Key + BPM + Downbeat + 3-Band CDJ Waveform analysis on an existing track.
    pub fn reanalyze_track(&mut self, track_id: u32) -> Result<Track> {
        self.reanalyze_track_with_mode(track_id, false)
    }

    /// Re-analyzes a track with either a locked electronic grid (`fluid_beatgrid = false`)
    /// or a phase-locked dynamic beatgrid (`fluid_beatgrid = true`) for vinyl rips, disco, and live drums.
    pub fn reanalyze_track_with_mode(
        &mut self,
        track_id: u32,
        fluid_beatgrid: bool,
    ) -> Result<Track> {
        let mut tr = self.get_track(track_id, false)?;
        let path = PathBuf::from(&tr.source_path);
        if !path.exists() {
            return Err(LibraryError::Io(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                format!("Audio file missing on disk: {}", tr.source_path),
            )));
        }
        let analysis = analyze_audio_file_with_options(&path, fluid_beatgrid)?;
        tr.bpm = analysis.bpm;
        tr.first_beat_ms = analysis.first_beat_ms;
        tr.key = Some(analysis.key);
        tr.sample_rate = analysis.sample_rate;
        tr.bit_depth = analysis.bit_depth;
        tr.bitrate_kbps = analysis.bitrate_kbps;
        tr.duration_secs = analysis.duration_secs;
        tr.lufs = analysis.lufs;
        tr.content_hash = analysis.content_hash;
        tr.beat_grid = if fluid_beatgrid && !analysis.dynamic_beat_grid.is_empty() {
            analysis.dynamic_beat_grid
        } else {
            Self::build_constant_beat_grid(
                analysis.bpm,
                analysis.first_beat_ms,
                analysis.duration_secs,
            )
        };
        tr.waveform = Some(analysis.waveform);
        if tr.cues.is_empty() {
            tr.cues.push(CuePoint {
                id: 0,
                hot_cue: 1,
                is_loop: false,
                is_active_loop: false,
                time_ms: analysis.first_beat_ms,
                loop_end_ms: None,
                comment: "Beat 1".into(),
                color: TrackColor::Green,
                loop_numerator: 0,
                loop_denominator: 0,
            });
        }
        let id = self.upsert_track(tr)?;
        self.get_track(id, true)
    }

    /// Reverse-imports an existing Rekordbox / CDJ USB drive (`/PIONEER/rekordbox/export.pdb` + `USBANLZ`),
    /// rescuing every song, playlist folder tree, Hot Cue A..H, Memory Cue, Active Loop, and BeatGrid
    /// directly into Ferrite without Rekordbox installed.
    pub fn import_cdj_usb(&mut self, usb_root: &Path) -> Result<(usize, usize)> {
        let pdb_path = usb_root.join("PIONEER").join("rekordbox").join("export.pdb");
        if !pdb_path.is_file() {
            return Err(LibraryError::UsbParse(format!(
                "No /PIONEER/rekordbox/export.pdb found on {}",
                usb_root.display()
            )));
        }
        let pdb_bytes = fs::read(&pdb_path)?;
        let summary = parse_and_verify_pdb(&pdb_bytes)
            .map_err(|e| LibraryError::UsbParse(e.to_string()))?;

        let recovered_dir = self.db_dir.join("usb_recovered");
        fs::create_dir_all(&recovered_dir)?;

        let mut usb_id_to_local: HashMap<u32, u32> = HashMap::new();
        let mut imported_tracks = 0usize;

        for ptr in &summary.tracks {
            let usb_audio = usb_root.join(ptr.file_path.trim_start_matches('/'));
            let local_audio_path = if usb_audio.is_file() {
                let safe_name = usb_audio
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("recovered.wav");
                let dst = recovered_dir.join(safe_name);
                if !dst.is_file() {
                    let _ = fs::copy(&usb_audio, &dst);
                }
                dst
            } else {
                usb_audio
            };

            let artist = summary
                .artists
                .get(&ptr.artist_id)
                .cloned()
                .unwrap_or_default();
            let album = summary
                .albums
                .get(&ptr.album_id)
                .cloned()
                .unwrap_or_default();
            let genre = summary
                .genres
                .get(&ptr.genre_id)
                .cloned()
                .unwrap_or_default();
            let key = summary
                .keys
                .get(&ptr.key_id)
                .and_then(|k| MusicalKey::parse(k))
                .or_else(|| {
                    (1..=24)
                        .contains(&ptr.key_id)
                        .then_some(MusicalKey { id: ptr.key_id })
                });

            // Parse cues & beatgrid from ANLZ0000.EXT (colored/named cues) or ANLZ0000.DAT
            let anlz_dat = usb_root.join(ptr.analyze_path.trim_start_matches('/'));
            let anlz_ext = anlz_dat.with_extension("EXT");
            let mut cues = Vec::new();
            let mut beat_grid = Vec::new();

            if let Ok(dat_bytes) = fs::read(&anlz_dat) {
                if let Ok(parsed_dat) = parse_and_verify_anlz(&dat_bytes) {
                    beat_grid = parsed_dat.beat_grid;
                    cues.extend(parsed_dat.memory_cues);
                    cues.extend(parsed_dat.hot_cues);
                }
            }
            if let Ok(ext_bytes) = fs::read(&anlz_ext) {
                if let Ok(parsed_ext) = parse_and_verify_anlz(&ext_bytes) {
                    if !parsed_ext.hot_cues.is_empty() || !parsed_ext.memory_cues.is_empty() {
                        cues.clear();
                        cues.extend(parsed_ext.memory_cues);
                        cues.extend(parsed_ext.hot_cues);
                    }
                }
            }

            let first_beat_ms = beat_grid.first().map_or(0, |b| b.time_ms);
            let file_name = local_audio_path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("track.wav")
                .to_string();

            let mut tr = Track {
                id: 0,
                title: ptr.title.clone(),
                artist,
                album,
                remixer: String::new(),
                label: String::new(),
                composer: String::new(),
                genre,
                comment: String::new(),
                mix_name: String::new(),
                source_path: local_audio_path.display().to_string(),
                file_name,
                file_size: fs::metadata(&local_audio_path).map_or(0, |m| m.len()),
                format: ptr.format,
                bpm: f64::from(ptr.tempo_x100) / 100.0,
                first_beat_ms,
                key,
                duration_secs: u32::from(ptr.duration_secs),
                sample_rate: 44_100,
                bit_depth: 16,
                bitrate_kbps: 1411,
                rating: ptr.rating.min(5),
                color: TrackColor::from_id(ptr.color_id),
                track_number: 1,
                disc_number: 1,
                year: 2026,
                play_count: 0,
                autoload_hotcues: true,
                date_added: Utc::now().format("%Y-%m-%d").to_string(),
                lufs: -9.0,
                content_hash: String::new(),
                cues,
                beat_grid,
                waveform: None,
                tags: Vec::new(),
            };

            tr = Self::enrich_imported_track_with_dsp(tr);
            let local_id = self.upsert_track(tr)?;
            usb_id_to_local.insert(ptr.id, local_id);
            imported_tracks += 1;
        }

        // Reconstruct folder & playlist hierarchy under a recovered root folder
        let usb_folder_name = usb_root
            .file_name()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("Recovered USB");
        let root_folder = self.find_or_create_folder(&format!("USB · {usb_folder_name}"))?;
        let mut pl_id_map: HashMap<u32, u32> = HashMap::new();
        pl_id_map.insert(0, root_folder);

        let mut imported_playlists = 0usize;
        let mut remaining = summary.playlists.clone();
        for _ in 0..8 {
            if remaining.is_empty() {
                break;
            }
            let mut next_round = Vec::new();
            for node in remaining {
                if let Some(&mapped_parent) = pl_id_map.get(&node.parent_id) {
                    let created_id = if node.is_folder {
                        self.create_playlist(&node.name, mapped_parent, true)?
                    } else {
                        let pid =
                            self.find_or_create_playlist_in_folder(&node.name, mapped_parent)?;
                        for usb_tid in &node.track_ids {
                            if let Some(&local_tid) = usb_id_to_local.get(usb_tid) {
                                let _ = self.add_track_to_playlist(pid, local_tid);
                            }
                        }
                        imported_playlists += 1;
                        pid
                    };
                    pl_id_map.insert(node.id, created_id);
                } else {
                    next_round.push(node);
                }
            }
            remaining = next_round;
        }

        Ok((imported_tracks, imported_playlists))
    }

    /// Writes a zero-subscription, human-readable portable JSON backup of the entire DJ library
    /// (tracks, cues, loops, fluid beatgrids, My Tags, Smart Lists, and proven Track Match pairs).
    pub fn export_portable_backup(&self, out_path: &Path) -> Result<String> {
        let snapshot = self.build_export_snapshot("FERRITE-PORTABLE-BACKUP")?;
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let bytes = serde_json::to_vec_pretty(&snapshot)?;
        fs::write(out_path, bytes)?;
        Ok(out_path.display().to_string())
    }

    /// Atomically updates `<ferrite-data>/now-playing.json` so OBS streamers, radio overlays,
    /// and VJ software get real-time structured track metadata without screen-scraping.
    pub fn write_now_playing_feed(&self, track_id: u32) -> Result<String> {
        let tr = self.get_track(track_id, false)?;
        let payload = serde_json::json!({
            "track_id": tr.id,
            "title": tr.title,
            "artist": tr.artist,
            "album": tr.album,
            "label": tr.label,
            "genre": tr.genre,
            "bpm": tr.bpm,
            "key_camelot": tr.key.map(|k| k.camelot()),
            "key_classic": tr.key.map(|k| k.classic()),
            "lufs": tr.lufs,
            "duration_secs": tr.duration_secs,
            "tags": tr.tags,
            "updated_at": Utc::now().to_rfc3339(),
        });
        let feed_path = self.db_dir.join("now-playing.json");
        let tmp_path = self.db_dir.join("now-playing.json.tmp");
        fs::write(&tmp_path, serde_json::to_vec_pretty(&payload)?)?;
        fs::rename(&tmp_path, &feed_path)?;
        Ok(feed_path.display().to_string())
    }

    fn build_constant_beat_grid(
        bpm: f64,
        first_beat_ms: u32,
        duration_secs: u32,
    ) -> Vec<BeatGridEntry> {
        let safe_bpm = bpm.clamp(45.0, 240.0);
        let beat_ms = 60_000.0 / safe_bpm;
        let max_ms = f64::from(duration_secs.max(1)) * 1000.0;
        let bpm_x100 = (safe_bpm * 100.0).round() as u16;
        let mut grid = Vec::new();
        let mut b = 0u32;
        loop {
            let t = f64::from(first_beat_ms) + (b as f64) * beat_ms;
            if t > max_ms || grid.len() >= 4096 {
                break;
            }
            grid.push(BeatGridEntry {
                beat_number: ((b % 4) + 1) as u16,
                bpm_x100,
                time_ms: t.round() as u32,
            });
            b += 1;
        }
        grid
    }

    /// Ensures any track imported from XML / iTunes whose local audio file exists on disk
    /// is automatically DSP-analyzed for Key, BPM, BeatGrid, and 3-Band Rekordbox Waveforms.
    fn enrich_imported_track_with_dsp(mut tr: Track) -> Track {
        let p = Path::new(&tr.source_path);
        if p.is_file() {
            if let Ok(analysis) = analyze_audio_file(p) {
                if tr.key.is_none() {
                    tr.key = Some(analysis.key);
                }
                if tr.bpm <= 20.0 || (tr.bpm - 128.0).abs() < 0.001 {
                    tr.bpm = analysis.bpm;
                    if tr.first_beat_ms == 0 {
                        tr.first_beat_ms = analysis.first_beat_ms;
                    }
                }
                tr.sample_rate = analysis.sample_rate;
                tr.bit_depth = analysis.bit_depth;
                tr.bitrate_kbps = analysis.bitrate_kbps;
                if tr.duration_secs == 0 {
                    tr.duration_secs = analysis.duration_secs;
                }
                tr.file_size = analysis.file_size;
                tr.format = analysis.format;
                tr.lufs = analysis.lufs;
                tr.content_hash = analysis.content_hash;
                tr.waveform = Some(analysis.waveform);
                if tr.beat_grid.is_empty() {
                    tr.beat_grid = Self::build_constant_beat_grid(
                        tr.bpm,
                        tr.first_beat_ms,
                        tr.duration_secs,
                    );
                }
                if tr.cues.is_empty() {
                    tr.cues.push(CuePoint {
                        id: 0,
                        hot_cue: 1,
                        is_loop: false,
                        is_active_loop: false,
                        time_ms: tr.first_beat_ms,
                        loop_end_ms: None,
                        comment: "Beat 1".into(),
                        color: TrackColor::Green,
                        loop_numerator: 0,
                        loop_denominator: 0,
                    });
                }
            }
        }
        tr
    }

    // ========================================================================
    // Rekordbox `collection.xml` Migration Importer
    // ========================================================================

    pub fn import_rekordbox_xml(&mut self, xml_path: &Path) -> Result<(usize, usize)> {
        let xml = fs::read_to_string(xml_path)?;
        let mut reader = Reader::from_str(&xml);
        reader.config_mut().trim_text(true);

        let attr_map = |e: &BytesStart<'_>| -> HashMap<String, String> {
            let mut m = HashMap::new();
            for a in e.attributes().flatten() {
                let k = String::from_utf8_lossy(a.key.as_ref()).to_string();
                let v = a.unescape_value().map(|s| s.to_string()).unwrap_or_default();
                m.insert(k, v);
            }
            m
        };

        let mut rb_id_to_local: HashMap<String, u32> = HashMap::new();
        let mut current_track: Option<(String, Track)> = None;
        let mut playlist_stack: Vec<u32> = vec![0]; // parent_id stack
        let mut imported_tracks = 0usize;
        let mut imported_playlists = 0usize;

        loop {
            match reader.read_event() {
                Ok(Event::Start(ref e)) => {
                    let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                    match tag.as_str() {
                        "TRACK" if current_track.is_none() => {
                            let attrs = attr_map(e);
                            if let Some(rb_id) = attrs.get("TrackID").cloned() {
                                let tr = Self::track_from_rb_xml_attrs(&attrs);
                                current_track = Some((rb_id, tr));
                            }
                        }
                        "TEMPO" => {
                            if let Some((_, ref mut tr)) = current_track {
                                let attrs = attr_map(e);
                                if let Some(inizio) = attrs.get("Inizio").and_then(|s| s.parse::<f64>().ok()) {
                                    if tr.first_beat_ms == 0 {
                                        tr.first_beat_ms = (inizio * 1000.0).round().max(0.0) as u32;
                                    }
                                }
                                if let Some(bpm) = attrs.get("Bpm").and_then(|s| s.parse::<f64>().ok()) {
                                    if bpm > 0.0 {
                                        tr.bpm = bpm;
                                    }
                                }
                            }
                        }
                        "POSITION_MARK" => {
                            if let Some((_, ref mut tr)) = current_track {
                                let attrs = attr_map(e);
                                if let Some(cue) = Self::cue_from_rb_xml_attrs(&attrs) {
                                    tr.cues.push(cue);
                                }
                            }
                        }
                        "NODE" => {
                            let attrs = attr_map(e);
                            let node_type = attrs.get("Type").map(String::as_str).unwrap_or("1");
                            let name = attrs.get("Name").cloned().unwrap_or_else(|| "Crate".into());
                            if name == "ROOT" {
                                playlist_stack.push(0);
                            } else {
                                let parent_id = *playlist_stack.last().unwrap_or(&0);
                                let is_folder = node_type == "0";
                                let pid = self.create_playlist(&name, parent_id, is_folder)?;
                                imported_playlists += 1;
                                playlist_stack.push(pid);
                            }
                        }
                        _ => {}
                    }
                }
                Ok(Event::Empty(ref e)) => {
                    let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                    match tag.as_str() {
                        "TRACK" if current_track.is_none() => {
                            let attrs = attr_map(e);
                            if let Some(rb_id) = attrs.get("TrackID").cloned() {
                                if attrs.contains_key("Location") || attrs.contains_key("Name") {
                                    let tr = Self::enrich_imported_track_with_dsp(
                                        Self::track_from_rb_xml_attrs(&attrs),
                                    );
                                    let local_id = self.upsert_track(tr)?;
                                    rb_id_to_local.insert(rb_id, local_id);
                                    imported_tracks += 1;
                                }
                            } else if let Some(key_ref) = attrs.get("Key") {
                                // Playlist <TRACK Key="123"/> entry!
                                let cur_pl = *playlist_stack.last().unwrap_or(&0);
                                if cur_pl != 0 {
                                    if let Some(&local_tid) = rb_id_to_local.get(key_ref) {
                                        self.add_track_to_playlist(cur_pl, local_tid)?;
                                    }
                                }
                            }
                        }
                        "TEMPO" => {
                            if let Some((_, ref mut tr)) = current_track {
                                let attrs = attr_map(e);
                                if let Some(inizio) = attrs.get("Inizio").and_then(|s| s.parse::<f64>().ok()) {
                                    tr.first_beat_ms = (inizio * 1000.0).round().max(0.0) as u32;
                                }
                                if let Some(bpm) = attrs.get("Bpm").and_then(|s| s.parse::<f64>().ok()) {
                                    if bpm > 0.0 {
                                        tr.bpm = bpm;
                                    }
                                }
                            }
                        }
                        "POSITION_MARK" => {
                            if let Some((_, ref mut tr)) = current_track {
                                let attrs = attr_map(e);
                                if let Some(cue) = Self::cue_from_rb_xml_attrs(&attrs) {
                                    tr.cues.push(cue);
                                }
                            }
                        }
                        _ => {}
                    }
                }
                Ok(Event::End(ref e)) => {
                    let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                    match tag.as_str() {
                        "TRACK" => {
                            if let Some((rb_id, tr)) = current_track.take() {
                                let tr = Self::enrich_imported_track_with_dsp(tr);
                                let local_id = self.upsert_track(tr)?;
                                rb_id_to_local.insert(rb_id, local_id);
                                imported_tracks += 1;
                            }
                        }
                        "NODE" => {
                            if playlist_stack.len() > 1 {
                                playlist_stack.pop();
                            }
                        }
                        _ => {}
                    }
                }
                Ok(Event::Eof) => break,
                Err(e) => return Err(LibraryError::Xml(e.to_string())),
                _ => {}
            }
        }

        Ok((imported_tracks, imported_playlists))
    }

    /// Exports the entire Ferrite library (with auto-detected Keys, BeatGrids, Hot Cues,
    /// Loops, and Playlists) as a Rekordbox-compatible `collection.xml` (`DJ_PLAYLISTS`).
    pub fn export_rekordbox_xml(&self, xml_path: &Path) -> Result<(usize, usize)> {
        let tracks = self.query_tracks(&TrackQuery::default(), false)?;
        let playlists = self.list_playlists()?;

        let esc = |s: &str| -> String {
            s.replace('&', "&amp;")
                .replace('"', "&quot;")
                .replace('<', "&lt;")
                .replace('>', "&gt;")
        };

        let mut out = String::with_capacity(tracks.len() * 512 + 2048);
        out.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
        out.push_str("<DJ_PLAYLISTS Version=\"1.0.0\">\n");
        out.push_str("  <PRODUCT Name=\"Ferrite\" Version=\"0.2.0\" Company=\"Ferrite Open Source\"/>\n");
        out.push_str(&format!("  <COLLECTION Entries=\"{}\">\n", tracks.len()));

        for tr in &tracks {
            let loc_encoded = tr
                .source_path
                .split('/')
                .map(|seg| urlencoding::encode(seg).into_owned())
                .collect::<Vec<_>>()
                .join("/");
            let location = format!("file://localhost{loc_encoded}");
            let tonality = tr.key.map_or("", |k| k.camelot());
            let rb_rating = u16::from(tr.rating.min(5)) * 51;
            let kind = match tr.format {
                CdjaudioFormat::Wav => "WAV File",
                CdjaudioFormat::Aiff => "AIFF File",
                CdjaudioFormat::Flac => "FLAC File",
                CdjaudioFormat::M4a => "M4A File",
                _ => "MP3 File",
            };

            out.push_str(&format!(
                "    <TRACK TrackID=\"{}\" Name=\"{}\" Artist=\"{}\" Album=\"{}\" Genre=\"{}\" Label=\"{}\" Kind=\"{}\" Size=\"{}\" TotalTime=\"{}\" AverageBpm=\"{:.2}\" Tonality=\"{}\" SampleRate=\"{}\" BitRate=\"{}\" Rating=\"{}\" DateAdded=\"{}\" Location=\"{}\">\n",
                tr.id,
                esc(&tr.title),
                esc(&tr.artist),
                esc(&tr.album),
                esc(&tr.genre),
                esc(&tr.label),
                kind,
                tr.file_size,
                tr.duration_secs,
                tr.bpm,
                tonality,
                tr.sample_rate,
                tr.bitrate_kbps,
                rb_rating,
                esc(&tr.date_added),
                esc(&location),
            ));

            let inizio_sec = f64::from(tr.first_beat_ms) / 1000.0;
            out.push_str(&format!(
                "      <TEMPO Inizio=\"{:.3}\" Bpm=\"{:.2}\" Metro=\"4/4\" Battito=\"1\"/>\n",
                inizio_sec, tr.bpm
            ));

            for cue in &tr.cues {
                let start_sec = f64::from(cue.time_ms) / 1000.0;
                let num: i32 = if cue.hot_cue >= 1 && cue.hot_cue <= 8 {
                    i32::from(cue.hot_cue) - 1
                } else {
                    -1
                };
                let mark_type = if cue.is_loop { 4 } else { 0 };
                if let Some(end_ms) = cue.loop_end_ms.filter(|&e| cue.is_loop && e > cue.time_ms) {
                    out.push_str(&format!(
                        "      <POSITION_MARK Name=\"{}\" Type=\"{}\" Start=\"{:.3}\" End=\"{:.3}\" Num=\"{}\"/>\n",
                        esc(&cue.comment),
                        mark_type,
                        start_sec,
                        f64::from(end_ms) / 1000.0,
                        num
                    ));
                } else {
                    out.push_str(&format!(
                        "      <POSITION_MARK Name=\"{}\" Type=\"{}\" Start=\"{:.3}\" Num=\"{}\"/>\n",
                        esc(&cue.comment),
                        mark_type,
                        start_sec,
                        num
                    ));
                }
            }
            out.push_str("    </TRACK>\n");
        }
        out.push_str("  </COLLECTION>\n");

        // Playlists tree
        let root_nodes: Vec<&PlaylistNode> = playlists.iter().filter(|p| p.parent_id == 0).collect();
        out.push_str("  <PLAYLISTS>\n");
        out.push_str(&format!(
            "    <NODE Type=\"0\" Name=\"ROOT\" Count=\"{}\">\n",
            root_nodes.len()
        ));

        fn write_pl_node(
            out: &mut String,
            node: &PlaylistNode,
            all: &[PlaylistNode],
            indent: usize,
            esc: &dyn Fn(&str) -> String,
        ) {
            let pad = " ".repeat(indent);
            if node.is_folder {
                let kids: Vec<&PlaylistNode> =
                    all.iter().filter(|p| p.parent_id == node.id).collect();
                out.push_str(&format!(
                    "{pad}<NODE Name=\"{}\" Type=\"0\" Count=\"{}\">\n",
                    esc(&node.name),
                    kids.len()
                ));
                for k in kids {
                    write_pl_node(out, k, all, indent + 2, esc);
                }
                out.push_str(&format!("{pad}</NODE>\n"));
            } else {
                out.push_str(&format!(
                    "{pad}<NODE Name=\"{}\" Type=\"1\" KeyType=\"0\" Entries=\"{}\">\n",
                    esc(&node.name),
                    node.track_ids.len()
                ));
                for tid in &node.track_ids {
                    out.push_str(&format!("{pad}  <TRACK Key=\"{tid}\"/>\n"));
                }
                out.push_str(&format!("{pad}</NODE>\n"));
            }
        }

        for n in root_nodes {
            write_pl_node(&mut out, n, &playlists, 6, &esc);
        }

        out.push_str("    </NODE>\n");
        out.push_str("  </PLAYLISTS>\n");
        out.push_str("</DJ_PLAYLISTS>\n");

        if let Some(parent) = xml_path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(xml_path, out)?;
        let user_pl_count = playlists.iter().filter(|p| !p.is_folder).count();
        Ok((tracks.len(), user_pl_count))
    }

    /// Parses an Apple Music / iTunes `Library.xml` (`iTunes Music Library.xml` `<plist>`)
    /// and automatically DSP-analyzes local audio tracks for Key, BPM, BeatGrid, and Waveforms.
    pub fn import_itunes_xml(&mut self, xml_path: &Path) -> Result<(usize, usize)> {
        let xml = fs::read_to_string(xml_path)?;
        let mut reader = Reader::from_str(&xml);
        reader.config_mut().trim_text(true);

        let mut dict_depth = 0i32;
        let mut array_depth = 0i32;
        let mut in_tracks_dict = false;
        let mut in_playlists_array = false;

        let mut cur_tag = String::new();
        let mut last_key_at_depth: HashMap<i32, String> = HashMap::new();
        let mut track_fields: HashMap<String, String> = HashMap::new();
        let mut playlist_name = String::new();
        let mut playlist_is_system = false;
        let mut playlist_track_ids: Vec<String> = Vec::new();
        let mut in_playlist_items = false;

        let mut itunes_id_to_local: HashMap<String, u32> = HashMap::new();
        let mut imported_tracks = 0usize;
        let mut imported_playlists = 0usize;

        let apple_folder_id = self.find_or_create_folder("Apple Music")?;

        loop {
            match reader.read_event() {
                Ok(Event::Start(ref e)) => {
                    let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                    cur_tag.clone_from(&tag);
                    if tag == "dict" {
                        dict_depth += 1;
                        if dict_depth == 2 {
                            if let Some(k) = last_key_at_depth.get(&1) {
                                in_tracks_dict = k == "Tracks";
                            }
                        } else if in_tracks_dict && dict_depth == 3 {
                            track_fields.clear();
                        } else if in_playlists_array && dict_depth == 2 {
                            playlist_name.clear();
                            playlist_is_system = false;
                            playlist_track_ids.clear();
                        }
                    } else if tag == "array" {
                        array_depth += 1;
                        if dict_depth == 1 && array_depth == 1 {
                            if let Some(k) = last_key_at_depth.get(&1) {
                                in_playlists_array = k == "Playlists";
                            }
                        } else if in_playlists_array && dict_depth == 2 {
                            if let Some(k) = last_key_at_depth.get(&2) {
                                if k == "Playlist Items" {
                                    in_playlist_items = true;
                                }
                            }
                        }
                    }
                }
                Ok(Event::Empty(ref e)) => {
                    let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                    if in_playlists_array && dict_depth == 2 && (tag == "true" || tag == "false") {
                        if let Some(k) = last_key_at_depth.get(&2) {
                            if (k == "Master"
                                || k == "Distinguished Kind"
                                || k == "Music"
                                || k == "Movies"
                                || k == "TV Shows"
                                || k == "Podcasts"
                                || k == "Audiobooks"
                                || k == "Folder")
                                && tag == "true"
                            {
                                playlist_is_system = true;
                            }
                        }
                    }
                }
                Ok(Event::Text(ref t)) => {
                    let txt = t.unescape().map(|s| s.into_owned()).unwrap_or_default();
                    if cur_tag == "key" {
                        last_key_at_depth.insert(dict_depth, txt);
                    } else if !cur_tag.is_empty() {
                        if in_tracks_dict && dict_depth == 3 {
                            if let Some(k) = last_key_at_depth.get(&3) {
                                track_fields.insert(k.clone(), txt);
                            }
                        } else if in_playlists_array && dict_depth == 2 && !in_playlist_items {
                            if let Some(k) = last_key_at_depth.get(&2) {
                                if k == "Name" {
                                    playlist_name = txt;
                                } else if k == "Distinguished Kind" {
                                    playlist_is_system = true;
                                }
                            }
                        } else if in_playlists_array && in_playlist_items && dict_depth == 3 {
                            if let Some(k) = last_key_at_depth.get(&3) {
                                if k == "Track ID" {
                                    playlist_track_ids.push(txt);
                                }
                            }
                        }
                    }
                }
                Ok(Event::End(ref e)) => {
                    let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                    cur_tag.clear();
                    if tag == "dict" {
                        if in_tracks_dict && dict_depth == 3 {
                            if let (Some(tid), Some(loc)) = (
                                track_fields.get("Track ID").cloned(),
                                track_fields.get("Location").cloned(),
                            ) {
                                let clean = loc
                                    .trim_start_matches("file://localhost")
                                    .trim_start_matches("file://");
                                let decoded = urlencoding::decode(clean)
                                    .map(|s| s.into_owned())
                                    .unwrap_or_else(|_| clean.to_string());
                                let p = Path::new(&decoded);
                                if Self::is_supported_audio_ext(p) {
                                    let mut tr = if p.is_file() {
                                        match self.import_audio_file(p) {
                                            Ok(t) => t,
                                            Err(_) => {
                                                dict_depth -= 1;
                                                continue;
                                            }
                                        }
                                    } else {
                                        Self::track_from_rb_xml_attrs(&HashMap::from([
                                            ("TrackID".into(), tid.clone()),
                                            (
                                                "Name".into(),
                                                track_fields
                                                    .get("Name")
                                                    .cloned()
                                                    .unwrap_or_else(|| "Untitled".into()),
                                            ),
                                            (
                                                "Artist".into(),
                                                track_fields
                                                    .get("Artist")
                                                    .cloned()
                                                    .unwrap_or_default(),
                                            ),
                                            (
                                                "Album".into(),
                                                track_fields
                                                    .get("Album")
                                                    .cloned()
                                                    .unwrap_or_default(),
                                            ),
                                            (
                                                "Genre".into(),
                                                track_fields
                                                    .get("Genre")
                                                    .cloned()
                                                    .unwrap_or_default(),
                                            ),
                                            ("Location".into(), loc),
                                        ]))
                                    };
                                    if let Some(name) =
                                        track_fields.get("Name").filter(|s| !s.is_empty())
                                    {
                                        tr.title.clone_from(name);
                                    }
                                    if let Some(artist) =
                                        track_fields.get("Artist").filter(|s| !s.is_empty())
                                    {
                                        tr.artist.clone_from(artist);
                                    }
                                    if let Some(album) =
                                        track_fields.get("Album").filter(|s| !s.is_empty())
                                    {
                                        tr.album.clone_from(album);
                                    }
                                    if let Some(genre) =
                                        track_fields.get("Genre").filter(|s| !s.is_empty())
                                    {
                                        tr.genre.clone_from(genre);
                                    }
                                    let full = self.get_track(tr.id.max(1), true).unwrap_or(tr);
                                    let local_id = self.upsert_track(full)?;
                                    itunes_id_to_local.insert(tid, local_id);
                                    imported_tracks += 1;
                                }
                            }
                        } else if in_playlists_array && dict_depth == 2 {
                            if !playlist_is_system
                                && !playlist_name.is_empty()
                                && playlist_name != "Library"
                                && playlist_name != "Music"
                                && playlist_name != "Downloaded"
                                && !playlist_track_ids.is_empty()
                            {
                                let pid = self.create_playlist(
                                    &playlist_name,
                                    apple_folder_id,
                                    false,
                                )?;
                                let mut added_any = false;
                                for it_id in &playlist_track_ids {
                                    if let Some(&local_tid) = itunes_id_to_local.get(it_id) {
                                        self.add_track_to_playlist(pid, local_tid)?;
                                        added_any = true;
                                    }
                                }
                                if added_any {
                                    imported_playlists += 1;
                                } else {
                                    let _ = self.delete_playlist(pid);
                                }
                            }
                        } else if dict_depth == 2 && in_tracks_dict {
                            in_tracks_dict = false;
                        }
                        dict_depth -= 1;
                    } else if tag == "array" {
                        if in_playlist_items {
                            in_playlist_items = false;
                        } else if in_playlists_array && array_depth == 1 {
                            in_playlists_array = false;
                        }
                        array_depth -= 1;
                    }
                }
                Ok(Event::Eof) => break,
                Err(e) => return Err(LibraryError::Xml(e.to_string())),
                _ => {}
            }
        }

        Ok((imported_tracks, imported_playlists))
    }

    pub fn find_or_create_folder(&self, name: &str) -> Result<u32> {
        let existing = self.list_playlists()?;
        if let Some(found) = existing
            .iter()
            .find(|p| p.is_folder && p.name.eq_ignore_ascii_case(name))
        {
            return Ok(found.id);
        }
        self.create_playlist(name, 0, true)
    }

    pub fn find_or_create_playlist_in_folder(&self, name: &str, parent_id: u32) -> Result<u32> {
        let existing = self.list_playlists()?;
        if let Some(found) = existing
            .iter()
            .find(|p| !p.is_folder && p.parent_id == parent_id && p.name == name)
        {
            return Ok(found.id);
        }
        self.create_playlist(name, parent_id, false)
    }

    pub fn is_supported_audio_ext(path: &Path) -> bool {
        matches!(
            path.extension()
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_ascii_lowercase()
                .as_str(),
            "wav" | "aif" | "aiff" | "flac" | "mp3" | "m4a" | "aac"
        )
    }

    /// Recursively imports dropped files, folders of songs, Rekordbox XML, or iTunes XML,
    /// automatically running Key + BPM + 3-Band Rekordbox Waveform analysis on every track.
    pub fn import_paths_batch(
        &mut self,
        paths: &[PathBuf],
        target_playlist_id: Option<u32>,
    ) -> Result<(usize, usize)> {
        let mut audio_files = Vec::new();
        let mut xml_files = Vec::new();

        fn collect_paths(p: &Path, audio: &mut Vec<PathBuf>, xml: &mut Vec<PathBuf>, depth: usize) {
            if depth > 6 {
                return;
            }
            if p.is_dir() {
                if let Ok(entries) = fs::read_dir(p) {
                    let mut sorted: Vec<PathBuf> =
                        entries.flatten().map(|e| e.path()).collect();
                    sorted.sort();
                    for child in sorted {
                        collect_paths(&child, audio, xml, depth + 1);
                    }
                }
            } else if p.is_file() {
                let ext = p
                    .extension()
                    .and_then(|s| s.to_str())
                    .unwrap_or_default()
                    .to_ascii_lowercase();
                if ext == "xml" {
                    xml.push(p.to_path_buf());
                } else if FerriteLibrary::is_supported_audio_ext(p) {
                    audio.push(p.to_path_buf());
                }
            }
        }

        for p in paths {
            collect_paths(p, &mut audio_files, &mut xml_files, 0);
        }

        let mut total_tracks = 0usize;
        let mut total_playlists = 0usize;

        for xf in &xml_files {
            let head = fs::read_to_string(xf).unwrap_or_default();
            let (tc, pc) = if head.contains("<plist") {
                self.import_itunes_xml(xf)?
            } else {
                self.import_rekordbox_xml(xf)?
            };
            total_tracks += tc;
            total_playlists += pc;
        }

        for af in &audio_files {
            if let Ok(tr) = self.import_audio_file(af) {
                total_tracks += 1;
                if let Some(pid) = target_playlist_id {
                    let _ = self.add_track_to_playlist(pid, tr.id);
                }
            }
        }

        Ok((total_tracks, total_playlists))
    }

    fn track_from_rb_xml_attrs(attrs: &HashMap<String, String>) -> Track {
        let raw_loc = attrs.get("Location").cloned().unwrap_or_default();
        let clean_path = raw_loc
            .trim_start_matches("file://localhost")
            .trim_start_matches("file://");
        let decoded_path = urlencoding::decode(clean_path)
            .map(|s| s.into_owned())
            .unwrap_or_else(|_| clean_path.to_string());
        let file_name = Path::new(&decoded_path)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("track.wav")
            .to_string();
        let ext = Path::new(&file_name)
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("wav")
            .to_string();
        let format = CdjaudioFormat::from_extension(&ext);

        // Rekordbox XML Rating uses 0, 51, 102, 153, 204, 255
        let raw_rating: u16 = attrs
            .get("Rating")
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        let stars = if raw_rating <= 5 {
            raw_rating as u8
        } else {
            ((raw_rating + 25) / 51).min(5) as u8
        };

        Track {
            id: 0,
            title: attrs.get("Name").cloned().unwrap_or_else(|| "Untitled".into()),
            artist: attrs.get("Artist").cloned().unwrap_or_default(),
            album: attrs.get("Album").cloned().unwrap_or_default(),
            remixer: attrs.get("Remixer").cloned().unwrap_or_default(),
            label: attrs.get("Label").cloned().unwrap_or_default(),
            composer: attrs.get("Composer").cloned().unwrap_or_default(),
            genre: attrs.get("Genre").cloned().unwrap_or_default(),
            comment: attrs.get("Comments").cloned().unwrap_or_default(),
            mix_name: attrs.get("Mix").cloned().unwrap_or_default(),
            source_path: if decoded_path.is_empty() {
                format!("/rekordbox-import/{}", attrs.get("TrackID").cloned().unwrap_or_default())
            } else {
                decoded_path
            },
            file_name,
            file_size: attrs.get("Size").and_then(|s| s.parse().ok()).unwrap_or(0),
            format,
            bpm: attrs
                .get("AverageBpm")
                .and_then(|s| s.parse().ok())
                .unwrap_or(128.0),
            first_beat_ms: 0,
            key: attrs.get("Tonality").and_then(|k| MusicalKey::parse(k)),
            duration_secs: attrs
                .get("TotalTime")
                .and_then(|s| s.parse().ok())
                .unwrap_or(0),
            sample_rate: attrs
                .get("SampleRate")
                .and_then(|s| s.parse().ok())
                .unwrap_or(44_100),
            bit_depth: 16,
            bitrate_kbps: attrs
                .get("BitRate")
                .and_then(|s| s.parse().ok())
                .unwrap_or(320),
            rating: stars,
            color: TrackColor::None,
            track_number: attrs
                .get("TrackNumber")
                .and_then(|s| s.parse().ok())
                .unwrap_or(1),
            disc_number: attrs
                .get("DiscNumber")
                .and_then(|s| s.parse().ok())
                .unwrap_or(1),
            year: attrs.get("Year").and_then(|s| s.parse().ok()).unwrap_or(2026),
            play_count: attrs
                .get("PlayCount")
                .and_then(|s| s.parse().ok())
                .unwrap_or(0),
            autoload_hotcues: true,
            date_added: attrs
                .get("DateAdded")
                .cloned()
                .unwrap_or_else(|| Utc::now().format("%Y-%m-%d").to_string()),
            lufs: -8.5,
            content_hash: String::new(),
            cues: Vec::new(),
            beat_grid: Vec::new(),
            waveform: None,
            tags: Vec::new(),
        }
    }

    fn cue_from_rb_xml_attrs(attrs: &HashMap<String, String>) -> Option<CuePoint> {
        let start_s: f64 = attrs.get("Start")?.parse().ok()?;
        let end_s: Option<f64> = attrs.get("End").and_then(|s| s.parse().ok());
        let num: i32 = attrs.get("Num").and_then(|s| s.parse().ok()).unwrap_or(-1);
        let mark_type: u8 = attrs.get("Type").and_then(|s| s.parse().ok()).unwrap_or(0);

        let hot_cue: u8 = if (0..=7).contains(&num) {
            (num + 1) as u8
        } else {
            0
        };
        let time_ms = (start_s * 1000.0).round().max(0.0) as u32;
        let loop_end_ms = end_s
            .map(|e| (e * 1000.0).round().max(0.0) as u32)
            .filter(|&e| e > time_ms);
        let is_loop = mark_type == 4 || loop_end_ms.is_some();

        let color = match hot_cue {
            1 => TrackColor::Green,
            2 => TrackColor::Orange,
            3 => TrackColor::Aqua,
            4 => TrackColor::Purple,
            5 => TrackColor::Pink,
            6 => TrackColor::Red,
            7 => TrackColor::Blue,
            8 => TrackColor::Yellow,
            _ => TrackColor::Orange,
        };

        Some(CuePoint {
            id: 0,
            hot_cue,
            is_loop,
            is_active_loop: false,
            time_ms,
            loop_end_ms,
            comment: attrs.get("Name").cloned().unwrap_or_default(),
            color,
            loop_numerator: 0,
            loop_denominator: 0,
        })
    }

    // ========================================================================
    // Playable Club Demo Crate Seeder
    // ========================================================================

    pub fn seed_demo_club_library(&mut self) -> Result<usize> {
        let audio_dir = self.db_dir.join("demo_masters");
        fs::create_dir_all(&audio_dir)?;

        struct DemoSpec {
            file: &'static str,
            title: &'static str,
            artist: &'static str,
            album: &'static str,
            label: &'static str,
            genre: &'static str,
            bpm: f64,
            root_hz: f32,
            key: &'static str,
            color: TrackColor,
            rating: u8,
            tags: &'static [&'static str],
        }

        let specs = [
            DemoSpec {
                file: "01_ferrite_subzero_dub.wav",
                title: "Subzero Valve (Original Mix)",
                artist: "Klockwerk & Ignez",
                album: "Ferrite Reference 001",
                label: "Ostgut Vault",
                genre: "Hypnotic Techno",
                bpm: 136.0,
                root_hz: 55.0, // A1 -> 8A
                key: "8A",
                color: TrackColor::Aqua,
                rating: 5,
                tags: &["Hypnotic", "Peak", "Vinyl-Master"],
            },
            DemoSpec {
                file: "02_ferrite_marcel_groove.wav",
                title: "Concrete Hardgroove",
                artist: "Alarico & Chlär",
                album: "Mutual Rhythm",
                label: "Vault Series",
                genre: "Hardgroove Techno",
                bpm: 140.0,
                root_hz: 58.27, // Bb1 -> 3A
                key: "3A",
                color: TrackColor::Red,
                rating: 5,
                tags: &["Peak", "Percussive", "4AM"],
            },
            DemoSpec {
                file: "03_ferrite_acid_303_weapon.wav",
                title: "Phuture 303 Overdrive",
                artist: "Helena Hauff",
                album: "Return To Disorder",
                label: "Tresor",
                genre: "Acid / Electro",
                bpm: 134.0,
                root_hz: 43.65, // F1 -> 4A
                key: "4A",
                color: TrackColor::Yellow,
                rating: 4,
                tags: &["Acid", "303", "Raw"],
            },
            DemoSpec {
                file: "04_ferrite_panorama_sunrise.wav",
                title: "Panorama Glasshouse (08:00 Mix)",
                artist: "Palms Trax & Hunee",
                album: "Dekmantel Selectors",
                label: "Dekmantel",
                genre: "Deep House",
                bpm: 126.0,
                root_hz: 65.41, // C2 -> 5A
                key: "5A",
                color: TrackColor::Orange,
                rating: 5,
                tags: &["Sunrise", "Warmup", " Euphoric"],
            },
            DemoSpec {
                file: "05_ferrite_berghain_closing.wav",
                title: "Iron Oxide Cathedral",
                artist: "DVS1",
                album: "HUSH",
                label: "HUSH",
                genre: "Driving Techno",
                bpm: 138.0,
                root_hz: 49.00, // G1 -> 6A
                key: "6A",
                color: TrackColor::Purple,
                rating: 5,
                tags: &["Closing", "Sub-Heavy"],
            },
            DemoSpec {
                file: "06_ferrite_detroit_transit.wav",
                title: "Jefferson Ave Nightbus",
                artist: "Jeff Mills",
                album: "Axis",
                label: "Axis Records",
                genre: "Detroit Techno",
                bpm: 135.0,
                root_hz: 73.42, // D2 -> 7A
                key: "7A",
                color: TrackColor::Green,
                rating: 5,
                tags: &["Detroit", "909", "Classic"],
            },
        ];

        let mut created_ids = Vec::new();
        for (idx, sp) in specs.iter().enumerate() {
            let wav_path = audio_dir.join(sp.file);
            if !wav_path.exists() {
                synthesize_club_demo_wav(&wav_path, sp.bpm, sp.root_hz, 24)?;
            }
            let analysis = analyze_audio_file(&wav_path)?;
            let beat_ms = (60_000.0 / sp.bpm).round() as u32;

            let cues = vec![
                CuePoint {
                    id: 0,
                    hot_cue: 1, // Pad A
                    is_loop: false,
                    is_active_loop: false,
                    time_ms: 0,
                    loop_end_ms: None,
                    comment: "INTRO KICK".into(),
                    color: TrackColor::Green,
                    loop_numerator: 0,
                    loop_denominator: 0,
                },
                CuePoint {
                    id: 0,
                    hot_cue: 2, // Pad B
                    is_loop: false,
                    is_active_loop: false,
                    time_ms: beat_ms * 16,
                    loop_end_ms: None,
                    comment: "BASS DROP".into(),
                    color: TrackColor::Red,
                    loop_numerator: 0,
                    loop_denominator: 0,
                },
                CuePoint {
                    id: 0,
                    hot_cue: 3, // Pad C 4-beat quantized loop
                    is_loop: true,
                    is_active_loop: false,
                    time_ms: beat_ms * 24,
                    loop_end_ms: Some(beat_ms * 28),
                    comment: "BREAK LOOP".into(),
                    color: TrackColor::Orange,
                    loop_numerator: 4,
                    loop_denominator: 1,
                },
                CuePoint {
                    id: 0,
                    hot_cue: 0, // Memory Cue
                    is_loop: false,
                    is_active_loop: false,
                    time_ms: beat_ms * 36,
                    loop_end_ms: None,
                    comment: "MIX OUT".into(),
                    color: TrackColor::Aqua,
                    loop_numerator: 0,
                    loop_denominator: 0,
                },
            ];

            let track = Track {
                id: 0,
                title: sp.title.to_string(),
                artist: sp.artist.to_string(),
                album: sp.album.to_string(),
                remixer: String::new(),
                label: sp.label.to_string(),
                composer: String::new(),
                genre: sp.genre.to_string(),
                comment: format!("Mastered 44.1kHz/16b // {:.1} LUFS", analysis.lufs),
                mix_name: "Original Mix".into(),
                source_path: wav_path.display().to_string(),
                file_name: sp.file.to_string(),
                file_size: analysis.file_size,
                format: CdjaudioFormat::Wav,
                bpm: sp.bpm,
                first_beat_ms: 0,
                key: MusicalKey::parse(sp.key),
                duration_secs: analysis.duration_secs,
                sample_rate: analysis.sample_rate,
                bit_depth: analysis.bit_depth,
                bitrate_kbps: analysis.bitrate_kbps,
                rating: sp.rating,
                color: sp.color,
                track_number: (idx + 1) as u32,
                disc_number: 1,
                year: 2026,
                play_count: (idx as u16) * 3,
                autoload_hotcues: true,
                date_added: Utc::now().format("%Y-%m-%d").to_string(),
                lufs: analysis.lufs,
                content_hash: analysis.content_hash,
                cues,
                beat_grid: Vec::new(),
                waveform: Some(analysis.waveform),
                tags: sp.tags.iter().map(|t| t.trim().to_string()).collect(),
            };
            created_ids.push(self.upsert_track(track)?);
        }

        // Seed Club Folder & Playlists if empty
        if self.list_playlists()?.is_empty() {
            let folder = self.create_playlist("2026 GIG CRATES", 0, true)?;
            let peak = self.create_playlist("Berghain 04:00 Peak", folder, false)?;
            let warmup = self.create_playlist("Panorama Sunrise", folder, false)?;

            for &tid in &[created_ids[0], created_ids[1], created_ids[2], created_ids[4], created_ids[5]] {
                self.add_track_to_playlist(peak, tid)?;
            }
            for &tid in &[created_ids[3], created_ids[5], created_ids[0]] {
                self.add_track_to_playlist(warmup, tid)?;
            }
        }

        if self.list_track_matches()?.is_empty() && created_ids.len() >= 6 {
            let _ = self.toggle_track_match(created_ids[0], created_ids[4], Some("Swap bass at bar 33"));
            let _ = self.toggle_track_match(created_ids[0], created_ids[1], Some("Peak percussion lift"));
            let _ = self.toggle_track_match(created_ids[3], created_ids[5], Some("Morning groove blend"));
        }

        Ok(created_ids.len())
    }
}

/// Scans `/Volumes` on macOS (or `/media` on Linux) for mounted external USB sticks.
#[must_use]
pub fn detect_usb_volumes(default_sandbox_usb: &Path) -> Vec<UsbVolumeCandidate> {
    let mut out = Vec::new();
    let volumes_root = Path::new("/Volumes");
    if volumes_root.is_dir() {
        if let Ok(entries) = fs::read_dir(volumes_root) {
            for entry in entries.flatten() {
                let path = entry.path();
                let name = entry.file_name().to_string_lossy().to_string();
                if name == "Macintosh HD"
                    || name == "Macintosh HD - Data"
                    || name == "Recovery"
                    || name == "Preboot"
                    || name.starts_with('.')
                {
                    continue;
                }
                // Skip symlinks to root `/`
                if fs::symlink_metadata(&path)
                    .map(|m| m.file_type().is_symlink())
                    .unwrap_or(false)
                {
                    continue;
                }
                if path.is_dir() {
                    let has_pioneer = path.join("PIONEER").is_dir();
                    out.push(UsbVolumeCandidate {
                        name: name.clone(),
                        path: path.display().to_string(),
                        has_pioneer_folder: has_pioneer,
                    });
                }
            }
        }
    }

    // Always provide a local Virtual CDJ USB target for instant safe testing without a flash stick plugged in
    out.push(UsbVolumeCandidate {
        name: "Virtual CDJ-3000 / XDJ-AZ Test Stick (Local)".to_string(),
        path: default_sandbox_usb.display().to_string(),
        has_pioneer_folder: default_sandbox_usb.join("PIONEER").is_dir(),
    });
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_rekordbox_xml_import_and_harmonic_filter() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("ferrite.sqlite");
        let mut lib = FerriteLibrary::open(&db_path).unwrap();

        let sample_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<DJ_PLAYLISTS Version="1.0.0">
  <PRODUCT Name="rekordbox" Version="6.8.5" Company="AlphaTheta"/>
  <COLLECTION Entries="2">
    <TRACK TrackID="101" Name="Bells" Artist="Jeff Mills" Album="Purpose Maker" Genre="Techno"
           TotalTime="290" AverageBpm="137.00" Tonality="8A" Rating="255"
           Location="file://localhost/Music/Jeff%20Mills/Bells.wav">
      <TEMPO Inizio="0.045" Bpm="137.00" Metro="4/4" Battito="1"/>
      <POSITION_MARK Name="INTRO" Type="0" Start="0.045" Num="0"/>
      <POSITION_MARK Name="MAIN LOOP" Type="4" Start="32.000" End="35.503" Num="1"/>
      <POSITION_MARK Name="MEM OUT" Type="0" Start="240.000" Num="-1"/>
    </TRACK>
    <TRACK TrackID="102" Name="Clash" Artist="Truncate" Genre="Techno"
           TotalTime="300" AverageBpm="138.00" Tonality="2A" Rating="204"
           Location="file://localhost/Music/Truncate/Clash.wav"/>
  </COLLECTION>
  <PLAYLISTS>
    <NODE Type="0" Name="ROOT" Count="1">
      <NODE Name="Detroit Weapons" Type="1" KeyType="0" Entries="2">
        <TRACK Key="101"/>
        <TRACK Key="102"/>
      </NODE>
    </NODE>
  </PLAYLISTS>
</DJ_PLAYLISTS>"#;

        let xml_file = tmp.path().join("collection.xml");
        fs::write(&xml_file, sample_xml).unwrap();

        let (t_cnt, p_cnt) = lib.import_rekordbox_xml(&xml_file).unwrap();
        assert_eq!(t_cnt, 2);
        assert_eq!(p_cnt, 1);

        let all = lib.query_tracks(&TrackQuery::default(), false).unwrap();
        assert_eq!(all.len(), 2);
        let bells = all.iter().find(|t| t.title == "Bells").unwrap();
        assert_eq!(bells.rating, 5);
        assert_eq!(bells.first_beat_ms, 45);
        assert_eq!(bells.cues.len(), 3);

        // Harmonic filter for 9A (matches 8A, 9A, 10A, 9B — excludes 2A!)
        let harmonic = lib
            .query_tracks(
                &TrackQuery {
                    harmonic_with_key: Some("9A".into()),
                    ..Default::default()
                },
                false,
            )
            .unwrap();
        assert_eq!(harmonic.len(), 1);
        assert_eq!(harmonic[0].title, "Bells");
    }

    #[test]
    fn test_mytag_smart_playlists_track_match_and_blake3_relocate() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("ferrite.sqlite");
        let mut lib = FerriteLibrary::open(&db_path).unwrap();

        let audio_dir = tmp.path().join("incoming");
        fs::create_dir_all(&audio_dir).unwrap();
        let wav_a = audio_dir.join("original_filename.wav");
        let wav_b = audio_dir.join("second_track.wav");
        synthesize_club_demo_wav(&wav_a, 136.0, 55.0, 8).unwrap();
        synthesize_club_demo_wav(&wav_b, 140.0, 65.41, 8).unwrap();

        let t1 = lib.import_audio_file(&wav_a).unwrap();
        let t2 = lib.import_audio_file(&wav_b).unwrap();

        // 1. My Tag structured update
        let tagged = lib
            .set_track_tags(t1.id, vec!["Peak time".into(), "Hypnotic".into(), "peak time".into()])
            .unwrap();
        assert_eq!(tagged.tags, vec!["Peak time", "Hypnotic"]);

        // 2. Smart Playlist live evaluation
        let smart_id = lib
            .create_smart_playlist(
                "Peak Hypnotic",
                0,
                &SmartPlaylistRule {
                    required_tags: vec!["Peak time".into()],
                    excluded_tags: vec!["Vocal".into()],
                    bpm_min: Some(130.0),
                    bpm_max: Some(138.0),
                    min_rating: None,
                    harmonic_key: None,
                },
            )
            .unwrap();
        let pls = lib.list_playlists().unwrap();
        let smart = pls.iter().find(|p| p.id == smart_id).unwrap();
        assert_eq!(smart.track_ids, vec![t1.id]);

        // 3. Proven Track-Pair linking (Matching Tracks)
        let matches = lib.toggle_track_match(t2.id, t1.id, Some("Drop at bar 17")).unwrap();
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].track_a_id, t1.id.min(t2.id));

        // 4. Auto 32/4-bar phrase cues + Active End-Loop
        let phrased = lib.auto_place_phrase_cues(t1.id, true).unwrap();
        assert!(phrased.cues.iter().any(|c| c.hot_cue == 0 && c.is_active_loop));

        // 5. BLAKE3 Content-Hash Auto-Relocate even after complete filename rename & folder move!
        let moved_dir = tmp.path().join("renamed_archive");
        fs::create_dir_all(&moved_dir).unwrap();
        let completely_renamed = moved_dir.join("totally_different_name_999.wav");
        fs::rename(&wav_a, &completely_renamed).unwrap();
        assert!(!wav_a.exists());

        let rep = lib.relocate_and_clean_library(Some(&moved_dir)).unwrap();
        assert_eq!(rep.missing_before, 1);
        assert_eq!(rep.relocated_tracks, 1);
        assert_eq!(rep.missing_remaining, 0);

        let reloaded = lib.get_track(t1.id, false).unwrap();
        assert_eq!(reloaded.source_path, completely_renamed.display().to_string());

        // 6. Fluid / Dynamic beatgrid analysis for vinyl / live drums
        let fluid = lib.reanalyze_track_with_mode(t1.id, true).unwrap();
        assert!(!fluid.beat_grid.is_empty());
    }

    #[test]
    fn test_studio_settings_global_tag_rename_and_batch_delete() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("ferrite.sqlite");
        let mut lib = FerriteLibrary::open(&db_path).unwrap();

        let audio_dir = tmp.path().join("tracks");
        fs::create_dir_all(&audio_dir).unwrap();
        let wav_a = audio_dir.join("track_a.wav");
        let wav_b = audio_dir.join("track_b.wav");
        synthesize_club_demo_wav(&wav_a, 134.0, 55.0, 4).unwrap();
        synthesize_club_demo_wav(&wav_b, 138.0, 65.41, 4).unwrap();

        let t1 = lib.import_audio_file(&wav_a).unwrap();
        let t2 = lib.import_audio_file(&wav_b).unwrap();

        // Default settings come pre-populated with customizable categories
        let mut settings = lib.get_settings().unwrap();
        assert!(!settings.tag_categories.is_empty());
        settings.key_display = "camelot".into();
        settings.tag_categories.push(ferrite_types::TagCategory {
            id: "venue".into(),
            name: "Venue".into(),
            tags: vec!["Warehouse".into(), "Open air".into()],
        });
        let saved = lib.save_settings(&settings).unwrap();
        assert_eq!(saved.key_display, "camelot");
        assert!(saved.tag_categories.iter().any(|c| c.id == "venue"));

        // Tag both tracks with "Warehouse", then globally rename "Warehouse" -> "Basement"
        lib.set_track_tags(t1.id, vec!["Warehouse".into(), "Hypnotic".into()])
            .unwrap();
        lib.set_track_tags(t2.id, vec!["Warehouse".into()])
            .unwrap();

        let after_rename = lib
            .rename_or_delete_tag_globally("Warehouse", Some("Basement"))
            .unwrap();
        let venue_cat = after_rename
            .tag_categories
            .iter()
            .find(|c| c.id == "venue")
            .unwrap();
        assert_eq!(venue_cat.tags, vec!["Basement", "Open air"]);
        assert_eq!(
            lib.get_track(t1.id, false).unwrap().tags,
            vec!["Basement", "Hypnotic"]
        );
        assert_eq!(lib.get_track(t2.id, false).unwrap().tags, vec!["Basement"]);

        // Globally delete "Basement" -> removed from settings AND from every track
        let after_delete = lib.rename_or_delete_tag_globally("Basement", None).unwrap();
        let venue_cat = after_delete
            .tag_categories
            .iter()
            .find(|c| c.id == "venue")
            .unwrap();
        assert_eq!(venue_cat.tags, vec!["Open air"]);
        assert_eq!(lib.get_track(t1.id, false).unwrap().tags, vec!["Hypnotic"]);
        assert!(lib.get_track(t2.id, false).unwrap().tags.is_empty());

        // Batch delete tracks
        lib.delete_tracks_batch(&[t1.id, t2.id]).unwrap();
        assert_eq!(lib.stats().unwrap().total_tracks, 0);
    }
}
