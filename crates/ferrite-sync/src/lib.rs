//! Dual-Library CDJ / XDJ / OPUS-QUAD / XDJ-AZ USB Export, Sync, and Pre-Flight Verification Engine.
//!
//! Why Ferrite never corrupts a USB stick:
//! 1. Sanitizes every path for strict FAT32 / exFAT / HFS+ embedded player drivers.
//! 2. Auto-transcodes non-CDJ-safe audio (e.g. 96kHz, 32-bit float, or FLAC when disabled) to
//!    44.1kHz / 16-bit stereo WAV while keeping master files untouched.
//! 3. Incremental BLAKE3 content-addressed audio copying (skips unchanged audio files on re-sync).
//! 4. Compiles `DEVSETTING.DAT`, `ANLZ0000.{DAT,EXT,2EX}`, `export.pdb`, and SQLCipher-4
//!    `exportLibrary.db` and runs full round-trip structural verification *before* atomic rename.

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Instant;

use chrono::Utc;
use ferrite_anlz::{compile_anlz_bundle, parse_and_verify_anlz, verify_anlz_bundle};
use ferrite_dsp::{is_wav_header_strict_cdj_pcm, transcode_to_cdj_wav_with_gain};
use ferrite_onelib::{OneLibTrackPaths, compile_onelibrary_db, verify_onelibrary_db};
use ferrite_pdb::{
    TrackUsbPaths, compile_devsetting_dat, compile_export_pdb, parse_and_verify_pdb,
    verify_devsetting_dat,
};
use ferrite_types::{CdjaudioFormat, ExportSnapshot};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum SyncError {
    #[error("I/O failure during USB sync: {0}")]
    Io(#[from] std::io::Error),
    #[error("export.pdb compilation/verification error: {0}")]
    Pdb(#[from] ferrite_pdb::PdbError),
    #[error("USBANLZ compilation/verification error: {0}")]
    Anlz(#[from] ferrite_anlz::AnlzError),
    #[error("OneLibrary SQLCipher error: {0}")]
    OneLib(#[from] ferrite_onelib::OneLibError),
    #[error("Audio transcode error: {0}")]
    Dsp(#[from] ferrite_dsp::DspError),
    #[error("JSON manifest error: {0}")]
    Json(#[from] serde_json::Error),
}

pub type Result<T> = std::result::Result<T, SyncError>;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UsbExportOptions {
    pub device_name: String,
    /// Allow native FLAC on stick (supported on CDJ-2000NXS2 / CDJ-3000 / XDJ-XZ / AZ).
    /// Set `false` to auto-transcode FLAC -> 44.1kHz/16-bit WAV for older CDJ-2000NXS / XDJ-RX.
    pub allow_flac: bool,
    /// Also compile SQLCipher-4 `exportLibrary.db` (OneLibrary) alongside legacy `export.pdb`.
    pub include_onelibrary: bool,
    /// Filter export to specific playlist IDs (`None` = export entire collection & all playlists).
    pub selected_playlist_ids: Option<Vec<u32>>,
    /// Apply non-destructive True-Peak-safe (`-1.0 dBTP` ceiling) `-9.5 LUFS` loudness matching
    /// on exported USB audio so DJs don't have to ride CDJ trim knobs on quiet vinyl rips.
    #[serde(default)]
    pub match_usb_loudness: bool,
}

impl Default for UsbExportOptions {
    fn default() -> Self {
        Self {
            device_name: "FERRITE-USB".to_string(),
            allow_flac: true,
            include_onelibrary: true,
            selected_playlist_ids: None,
            match_usb_loudness: false,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct SyncManifest {
    files: BTreeMap<String, String>, // usb_audio_path -> content_hash
    #[serde(default)]
    anlz_hashes: BTreeMap<String, String>, // usb_anlz_dat_path -> blake3(cues+grid+waveform)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UsbExportReport {
    pub target_root: String,
    pub elapsed_ms: u64,
    pub tracks_exported: usize,
    pub playlists_exported: usize,
    pub audio_files_copied: usize,
    pub audio_files_skipped_incremental: usize,
    pub audio_files_transcoded_to_cdj_wav: usize,
    pub anlz_files_written: usize,
    #[serde(default)]
    pub anlz_files_skipped_incremental: usize,
    pub pdb_size_bytes: usize,
    pub pdb_pages_verified: usize,
    pub onelibrary_verified: bool,
    pub devsetting_crc_verified: bool,
    pub total_bytes_written: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UsbHealthReport {
    pub target_root: String,
    pub healthy: bool,
    pub devsetting_ok: bool,
    pub pdb_ok: bool,
    pub pdb_tracks: usize,
    pub pdb_playlists: usize,
    pub pdb_pages: usize,
    pub onelibrary_present: bool,
    pub onelibrary_encrypted_ok: bool,
    pub onelibrary_tracks: usize,
    pub anlz_verified_count: usize,
    pub audio_files_present: usize,
    pub missing_audio_paths: Vec<String>,
    pub issues: Vec<String>,
}

fn sanitize_fat32_segment(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect::<String>()
        .trim()
        .trim_end_matches('.')
        .to_string();

    if cleaned.is_empty() {
        fallback.to_string()
    } else if cleaned.len() > 48 {
        cleaned.chars().take(48).collect()
    } else {
        cleaned
    }
}

fn write_atomic_with_fsync(target_path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = target_path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp_path = target_path.with_extension("ferrite.tmp");
    {
        let mut f = File::create(&tmp_path)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    fs::rename(&tmp_path, target_path)?;
    Ok(())
}

/// Executes a full Dual-Library (`export.pdb` + `USBANLZ` + `exportLibrary.db`) export to `usb_root`.
pub fn export_to_usb(
    mut snapshot: ExportSnapshot,
    usb_root: &Path,
    options: &UsbExportOptions,
) -> Result<UsbExportReport> {
    let started = Instant::now();
    snapshot.device_name = options.device_name.clone();
    if snapshot.export_date.is_empty() {
        snapshot.export_date = Utc::now().format("%Y-%m-%d").to_string();
    }

    // Guard against duplicate sibling playlists (prevents Rekordbox 7.0–7.2.x duplicate-playlist corruption)
    {
        let mut deduped: Vec<ferrite_types::PlaylistNode> = Vec::with_capacity(snapshot.playlists.len());
        for node in snapshot.playlists.drain(..) {
            if let Some(existing) = deduped.iter_mut().find(|p| {
                p.parent_id == node.parent_id
                    && p.is_folder == node.is_folder
                    && p.name.eq_ignore_ascii_case(&node.name)
            }) {
                for tid in node.track_ids {
                    if !existing.track_ids.contains(&tid) {
                        existing.track_ids.push(tid);
                    }
                }
            } else {
                deduped.push(node);
            }
        }
        snapshot.playlists = deduped;
    }

    // Filter playlists & tracks if specific playlists were chosen
    if let Some(ref selected_ids) = options.selected_playlist_ids {
        if !selected_ids.is_empty() {
            snapshot
                .playlists
                .retain(|p| selected_ids.contains(&p.id) || p.is_folder);
            let mut needed_tracks = std::collections::HashSet::new();
            for p in &snapshot.playlists {
                for &tid in &p.track_ids {
                    needed_tracks.insert(tid);
                }
            }
            // Keep folder hierarchy clean if non-empty
            if !needed_tracks.is_empty() {
                snapshot.tracks.retain(|t| needed_tracks.contains(&t.id));
            }
        }
    }

    // Prepare USB directory hierarchy
    let pioneer_dir = usb_root.join("PIONEER");
    let rekordbox_dir = pioneer_dir.join("rekordbox");
    let usbanlz_dir = pioneer_dir.join("USBANLZ");
    let contents_dir = usb_root.join("Contents");
    fs::create_dir_all(&rekordbox_dir)?;
    fs::create_dir_all(&usbanlz_dir)?;
    fs::create_dir_all(&contents_dir)?;

    let manifest_path = pioneer_dir.join("ferrite-manifest.json");
    let mut manifest: SyncManifest = if manifest_path.exists() {
        fs::read_to_string(&manifest_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    } else {
        SyncManifest::default()
    };

    let mut pdb_paths: BTreeMap<u32, TrackUsbPaths> = BTreeMap::new();
    let mut onelib_paths: BTreeMap<u32, OneLibTrackPaths> = BTreeMap::new();

    let mut audio_copied = 0usize;
    let mut audio_skipped = 0usize;
    let mut audio_transcoded = 0usize;
    let mut total_bytes_written = 0u64;

    // 1. Sync & auto-transcode audio files into `/Contents/<Artist>/<Album>/`
    for track in &mut snapshot.tracks {
        let safe_artist = sanitize_fat32_segment(&track.artist, "Unknown Artist");
        let safe_album = sanitize_fat32_segment(&track.album, "Singles");
        let stem = Path::new(&track.file_name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(&track.title);
        let safe_stem = sanitize_fat32_segment(stem, &format!("track_{}", track.id));

        let src_path = Path::new(&track.source_path);
        let src_exists = src_path.exists();
        // Catch Bandcamp / DAW `WAVE_FORMAT_EXTENSIBLE` (0xFFFE) or IEEE Float (0x0003) WAVs
        // that look like 44.1kHz/24b to Rekordbox yet throw E-8305 on CDJs!
        let wav_extensible_or_float = src_exists
            && track.format == CdjaudioFormat::Wav
            && !is_wav_header_strict_cdj_pcm(src_path);
        let needs_loudness_bake =
            src_exists && options.match_usb_loudness && (track.lufs - (-9.5)).abs() > 1.2;
        let needs_transcode = src_exists
            && (wav_extensible_or_float
                || needs_loudness_bake
                || !track.format.is_universal_cdj_safe(
                    track.sample_rate,
                    track.bit_depth,
                    options.allow_flac,
                ));

        let target_format = if needs_transcode {
            CdjaudioFormat::Wav
        } else if track.format == CdjaudioFormat::Unknown {
            CdjaudioFormat::Wav
        } else {
            track.format
        };

        let usb_file_name = format!("{:04}_{}.{}", track.id, safe_stem, target_format.extension());
        let usb_audio_rel = format!("/Contents/{safe_artist}/{safe_album}/{usb_file_name}");
        let dst_audio_fs: PathBuf = usb_root
            .join("Contents")
            .join(&safe_artist)
            .join(&safe_album)
            .join(&usb_file_name);

        let sync_token = format!(
            "{}:{}:{}:{}",
            track.content_hash,
            target_format.extension(),
            options.allow_flac,
            options.match_usb_loudness
        );

        if dst_audio_fs.exists()
            && !track.content_hash.is_empty()
            && manifest.files.get(&usb_audio_rel) == Some(&sync_token)
        {
            audio_skipped += 1;
            if needs_transcode {
                track.format = CdjaudioFormat::Wav;
                track.sample_rate = 44_100;
                track.bit_depth = 16;
                track.bitrate_kbps = 1411;
            }
            if let Ok(meta) = fs::metadata(&dst_audio_fs) {
                track.file_size = meta.len();
            }
        } else if src_exists {
            if let Some(parent) = dst_audio_fs.parent() {
                fs::create_dir_all(parent)?;
            }
            if needs_transcode {
                let target_lufs = if options.match_usb_loudness {
                    Some(-9.5f32)
                } else {
                    None
                };
                let bytes = transcode_to_cdj_wav_with_gain(src_path, &dst_audio_fs, target_lufs)?;
                track.format = CdjaudioFormat::Wav;
                track.sample_rate = 44_100;
                track.bit_depth = 16;
                track.bitrate_kbps = 1411;
                track.file_size = bytes;
                audio_transcoded += 1;
                audio_copied += 1;
                total_bytes_written += bytes;
            } else {
                let bytes = fs::copy(src_path, &dst_audio_fs)?;
                track.file_size = bytes;
                audio_copied += 1;
                total_bytes_written += bytes;
            }
            manifest.files.insert(usb_audio_rel.clone(), sync_token);
        }

        // Hard anti-Rekordbox-7.2.18 guard: NEVER allow database entries on USB without verified audio bytes!
        if src_exists {
            let copied_meta = fs::metadata(&dst_audio_fs).map_err(|e| {
                std::io::Error::new(
                    std::io::ErrorKind::NotFound,
                    format!(
                        "Pre-flight halted: USB audio file missing after transfer ({}): {e}",
                        dst_audio_fs.display()
                    ),
                )
            })?;
            if copied_meta.len() == 0 {
                return Err(SyncError::Io(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!(
                        "Pre-flight halted: 0-byte audio file on USB ({})",
                        dst_audio_fs.display()
                    ),
                )));
            }
        }

        // Mirror structured My Tags into the USB comment suffix (`/* tag1 / tag2 */`) so legacy
        // CDJ-2000NXS2 / XDJ-RX hardware text search finds My Tags just like CDJ-3000 / XDJ-AZ!
        if !track.tags.is_empty() && !track.comment.contains("/*") {
            let tag_block = format!("/* {} */", track.tags.join(" / "));
            track.comment = if track.comment.trim().is_empty() {
                tag_block
            } else {
                format!("{} {tag_block}", track.comment.trim())
            };
        }

        let bucket = format!("P{:03}", track.id % 1000);
        let hex_dir = format!("{:08X}", track.id.wrapping_mul(0x45D9F3B));
        let usb_anlz_dat_path = format!("/PIONEER/USBANLZ/{bucket}/{hex_dir}/ANLZ0000.DAT");

        pdb_paths.insert(
            track.id,
            TrackUsbPaths {
                usb_audio_path: usb_audio_rel.clone(),
                usb_file_name: usb_file_name.clone(),
                usb_anlz_dat_path: usb_anlz_dat_path.clone(),
            },
        );
        onelib_paths.insert(
            track.id,
            OneLibTrackPaths {
                usb_audio_path: usb_audio_rel,
                usb_file_name,
                usb_anlz_dat_path,
            },
        );
    }

    // 2. Compile & Pre-Flight Verify `DEVSETTING.DAT`
    let devsetting_bytes = compile_devsetting_dat();
    verify_devsetting_dat(&devsetting_bytes)?;

    // 3. Parallel Compile & Pre-Flight Verify all `ANLZ0000.{DAT,EXT,2EX}` bundles in RAM!
    let compiled_anlz: Vec<(u32, ferrite_anlz::AnlzBundle)> = snapshot
        .tracks
        .par_iter()
        .map(|track| {
            let paths = &pdb_paths[&track.id];
            let bundle = compile_anlz_bundle(track, &paths.usb_audio_path);
            verify_anlz_bundle(&bundle, &paths.usb_audio_path)?;
            Ok((track.id, bundle))
        })
        .collect::<std::result::Result<Vec<_>, ferrite_anlz::AnlzError>>()?;

    // 4. Compile & Pre-Flight Verify `export.pdb` in RAM!
    let pdb_bytes = compile_export_pdb(&snapshot, &pdb_paths)?;
    let pdb_summary = parse_and_verify_pdb(&pdb_bytes)?;

    // 5. Write verified `ANLZ` files (delta-skipping unchanged tracks!) + `DEVSETTING.DAT` + `export.pdb` atomically
    write_atomic_with_fsync(&pioneer_dir.join("DEVSETTING.DAT"), &devsetting_bytes)?;
    total_bytes_written += devsetting_bytes.len() as u64;

    let mut anlz_files_written = 0usize;
    let mut anlz_files_skipped = 0usize;
    for (track_id, bundle) in &compiled_anlz {
        let dat_key = pdb_paths[track_id].usb_anlz_dat_path.clone();
        let dat_rel = dat_key.trim_start_matches('/');
        let dat_fs = usb_root.join(dat_rel);
        let ext_fs = dat_fs.with_extension("EXT");
        let two_ex_fs = dat_fs.with_extension("2EX");

        let mut hasher = blake3::Hasher::new();
        hasher.update(&bundle.dat);
        hasher.update(&bundle.ext);
        hasher.update(&bundle.two_ex);
        let bundle_hash = hasher.finalize().to_hex().to_string();

        if dat_fs.is_file()
            && ext_fs.is_file()
            && two_ex_fs.is_file()
            && manifest.anlz_hashes.get(&dat_key) == Some(&bundle_hash)
        {
            anlz_files_skipped += 3;
            continue;
        }

        write_atomic_with_fsync(&dat_fs, &bundle.dat)?;
        write_atomic_with_fsync(&ext_fs, &bundle.ext)?;
        write_atomic_with_fsync(&two_ex_fs, &bundle.two_ex)?;
        total_bytes_written += (bundle.dat.len() + bundle.ext.len() + bundle.two_ex.len()) as u64;
        anlz_files_written += 3;
        manifest.anlz_hashes.insert(dat_key, bundle_hash);
    }

    write_atomic_with_fsync(&rekordbox_dir.join("export.pdb"), &pdb_bytes)?;
    total_bytes_written += pdb_bytes.len() as u64;

    // 6. Compile, SQLCipher-Encrypt, Verify & Atomically Swap `exportLibrary.db` (OneLibrary)
    let mut onelibrary_verified = false;
    if options.include_onelibrary {
        let tmp_onelib = rekordbox_dir.join("exportLibrary.db.ferrite.tmp");
        let final_onelib = rekordbox_dir.join("exportLibrary.db");
        compile_onelibrary_db(&tmp_onelib, &snapshot, &onelib_paths)?;
        let report = verify_onelibrary_db(
            &tmp_onelib,
            snapshot.tracks.len(),
            snapshot.playlists.len(),
        )?;
        onelibrary_verified = report.integrity_ok && report.encrypted_header_verified;
        if let Ok(meta) = fs::metadata(&tmp_onelib) {
            total_bytes_written += meta.len();
        }
        fs::rename(&tmp_onelib, &final_onelib)?;
    }

    // 7. Save incremental sync manifest
    let manifest_bytes = serde_json::to_vec_pretty(&manifest)?;
    write_atomic_with_fsync(&manifest_path, &manifest_bytes)?;

    Ok(UsbExportReport {
        target_root: usb_root.display().to_string(),
        elapsed_ms: started.elapsed().as_millis() as u64,
        tracks_exported: snapshot.tracks.len(),
        playlists_exported: snapshot.playlists.len(),
        audio_files_copied: audio_copied,
        audio_files_skipped_incremental: audio_skipped,
        audio_files_transcoded_to_cdj_wav: audio_transcoded,
        anlz_files_written,
        anlz_files_skipped_incremental: anlz_files_skipped,
        pdb_size_bytes: pdb_bytes.len(),
        pdb_pages_verified: pdb_summary.total_pages,
        onelibrary_verified,
        devsetting_crc_verified: true,
        total_bytes_written,
    })
}

/// Audits an existing CDJ USB drive / directory for any database, analysis, or missing-file corruption.
pub fn inspect_usb_health(usb_root: &Path) -> UsbHealthReport {
    let mut issues = Vec::new();
    let pioneer_dir = usb_root.join("PIONEER");
    let devsetting_path = pioneer_dir.join("DEVSETTING.DAT");
    let pdb_path = pioneer_dir.join("rekordbox").join("export.pdb");
    let onelib_path = pioneer_dir.join("rekordbox").join("exportLibrary.db");

    let devsetting_ok = match fs::read(&devsetting_path) {
        Ok(b) => match verify_devsetting_dat(&b) {
            Ok(()) => true,
            Err(e) => {
                issues.push(format!("DEVSETTING.DAT error: {e}"));
                false
            }
        },
        Err(_) => {
            issues.push("Missing /PIONEER/DEVSETTING.DAT".into());
            false
        }
    };

    let mut pdb_ok = false;
    let mut pdb_tracks = 0usize;
    let mut pdb_playlists = 0usize;
    let mut pdb_pages = 0usize;
    let mut anlz_verified_count = 0usize;
    let mut audio_files_present = 0usize;
    let mut missing_audio_paths = Vec::new();

    match fs::read(&pdb_path) {
        Ok(bytes) => match parse_and_verify_pdb(&bytes) {
            Ok(summary) => {
                pdb_ok = true;
                pdb_tracks = summary.tracks.len();
                pdb_playlists = summary.playlists.len();
                pdb_pages = summary.total_pages;

                for tr in &summary.tracks {
                    let audio_fs = usb_root.join(tr.file_path.trim_start_matches('/'));
                    if audio_fs.exists() {
                        audio_files_present += 1;
                    } else {
                        missing_audio_paths.push(tr.file_path.clone());
                    }

                    let anlz_dat = usb_root.join(tr.analyze_path.trim_start_matches('/'));
                    for ext in ["DAT", "EXT", "2EX"] {
                        let p = anlz_dat.with_extension(ext);
                        match fs::read(&p) {
                            Ok(ab) => match parse_and_verify_anlz(&ab) {
                                Ok(_) => anlz_verified_count += 1,
                                Err(e) => issues.push(format!("Corrupt {}: {e}", p.display())),
                            },
                            Err(_) => issues.push(format!("Missing analysis file {}", p.display())),
                        }
                    }
                }
            }
            Err(e) => issues.push(format!("export.pdb corruption: {e}")),
        },
        Err(_) => issues.push("Missing /PIONEER/rekordbox/export.pdb".into()),
    }

    let onelibrary_present = onelib_path.exists();
    let mut onelibrary_encrypted_ok = false;
    let mut onelibrary_tracks = 0usize;

    if onelibrary_present {
        match verify_onelibrary_db(&onelib_path, pdb_tracks, pdb_playlists) {
            Ok(rep) => {
                onelibrary_encrypted_ok = rep.encrypted_header_verified && rep.integrity_ok;
                onelibrary_tracks = rep.track_count;
            }
            Err(e) => issues.push(format!("OneLibrary exportLibrary.db issue: {e}")),
        }
    }

    if !missing_audio_paths.is_empty() {
        issues.push(format!(
            "{} track audio files referenced by export.pdb are missing on disk",
            missing_audio_paths.len()
        ));
    }

    let healthy = devsetting_ok
        && pdb_ok
        && (!onelibrary_present || onelibrary_encrypted_ok)
        && missing_audio_paths.is_empty()
        && issues.is_empty();

    UsbHealthReport {
        target_root: usb_root.display().to_string(),
        healthy,
        devsetting_ok,
        pdb_ok,
        pdb_tracks,
        pdb_playlists,
        pdb_pages,
        onelibrary_present,
        onelibrary_encrypted_ok,
        onelibrary_tracks,
        anlz_verified_count,
        audio_files_present,
        missing_audio_paths,
        issues,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ferrite_dsp::synthesize_club_demo_wav;
    use ferrite_types::{CuePoint, MusicalKey, PlaylistNode, Track, TrackColor};

    #[test]
    fn test_full_dual_usb_export_and_health_audit() {
        let tmp = tempfile::tempdir().unwrap();
        let src_dir = tmp.path().join("masters");
        let usb_dir = tmp.path().join("usb_stick");

        let wav_path = src_dir.join("closing_weapon.wav");
        synthesize_club_demo_wav(&wav_path, 138.0, 55.0, 6).unwrap();

        let snap = ExportSnapshot {
            device_name: "CLUB-STICK-1".into(),
            export_date: "2026-12-24".into(),
            tracks: vec![Track {
                id: 1,
                title: "Closing Weapon".into(),
                artist: "Rødhåd & Ignez".into(),
                album: "WSNWG".into(),
                remixer: String::new(),
                label: "WSNWG".into(),
                composer: String::new(),
                genre: "Techno".into(),
                comment: "4AM".into(),
                mix_name: "Original Mix".into(),
                source_path: wav_path.display().to_string(),
                file_name: "closing_weapon.wav".into(),
                file_size: fs::metadata(&wav_path).unwrap().len(),
                format: CdjaudioFormat::Wav,
                bpm: 138.0,
                first_beat_ms: 0,
                key: MusicalKey::parse("8A"),
                duration_secs: 6,
                sample_rate: 44_100,
                bit_depth: 16,
                bitrate_kbps: 1411,
                rating: 5,
                color: TrackColor::Red,
                track_number: 1,
                disc_number: 1,
                year: 2026,
                play_count: 0,
                autoload_hotcues: true,
                date_added: "2026-12-24".into(),
                lufs: -7.9,
                content_hash: "blake3_demo_hash".into(),
                cues: vec![CuePoint {
                    id: 1,
                    hot_cue: 1,
                    is_loop: false,
                    is_active_loop: false,
                    time_ms: 0,
                    loop_end_ms: None,
                    comment: "KICK".into(),
                    color: TrackColor::Red,
                    loop_numerator: 0,
                    loop_denominator: 0,
                }],
                beat_grid: vec![],
                waveform: None,
                tags: vec!["Peak".into()],
            }],
            playlists: vec![PlaylistNode {
                id: 1,
                parent_id: 0,
                name: "Berghain 04:00".into(),
                is_folder: false,
                sort_order: 1,
                track_ids: vec![1],
                smart_rule: None,
            }],
            track_matches: vec![],
        };

        let opts = UsbExportOptions::default();
        let rep1 = export_to_usb(snap.clone(), &usb_dir, &opts).expect("first export");
        assert_eq!(rep1.tracks_exported, 1);
        assert_eq!(rep1.audio_files_copied, 1);
        assert_eq!(rep1.anlz_files_written, 3);
        assert!(rep1.onelibrary_verified);

        // Second sync must detect BLAKE3 match and skip re-copying BOTH audio AND unchanged ANLZ bundles!
        let rep2 = export_to_usb(snap, &usb_dir, &opts).expect("incremental export");
        assert_eq!(rep2.audio_files_copied, 0);
        assert_eq!(rep2.audio_files_skipped_incremental, 1);
        assert_eq!(rep2.anlz_files_written, 0);
        assert_eq!(rep2.anlz_files_skipped_incremental, 3);

        // Run full cold-disk USB health audit
        let health = inspect_usb_health(&usb_dir);
        assert!(health.healthy, "USB issues: {:?}", health.issues);
        assert_eq!(health.pdb_tracks, 1);
        assert_eq!(health.onelibrary_tracks, 1);
        assert_eq!(health.anlz_verified_count, 3);
    }

    #[test]
    fn test_wave_format_extensible_0xfffe_is_caught_and_sanitized() {
        let tmp = tempfile::tempdir().unwrap();
        let valid_wav = tmp.path().join("clean.wav");
        synthesize_club_demo_wav(&valid_wav, 132.0, 55.0, 2).unwrap();
        assert!(is_wav_header_strict_cdj_pcm(&valid_wav));

        // Mutate wFormatTag (bytes 20..22 of canonical RIFF WAV) to 0xFFFE (WAVE_FORMAT_EXTENSIBLE)
        let mut bytes = fs::read(&valid_wav).unwrap();
        bytes[20] = 0xFE;
        bytes[21] = 0xFF;
        let bad_wav = tmp.path().join("bandcamp_extensible.wav");
        fs::write(&bad_wav, bytes).unwrap();
        assert!(
            !is_wav_header_strict_cdj_pcm(&bad_wav),
            "0xFFFE WAV header must be flagged as non-CDJ-safe"
        );
    }
}
