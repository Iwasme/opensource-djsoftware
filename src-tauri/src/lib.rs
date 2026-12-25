use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::Engine;
use ferrite_library::{
    FerriteLibrary, LibraryMaintenanceReport, LibraryStats, TrackQuery, UsbVolumeCandidate,
    detect_usb_volumes,
};
use ferrite_sync::{
    UsbExportOptions, UsbExportReport, UsbHealthReport, export_to_usb, inspect_usb_health,
};
use ferrite_types::{
    CuePoint, PlaylistNode, SmartPlaylistRule, StudioSettings, Track, TrackColor, TrackMatch,
};
use serde::{Deserialize, Serialize};
use tauri::State;

pub struct AppState {
    pub library: Mutex<FerriteLibrary>,
    pub virtual_usb_dir: PathBuf,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BootstrapPayload {
    pub stats: LibraryStats,
    pub settings: StudioSettings,
    pub tracks: Vec<Track>,
    pub playlists: Vec<PlaylistNode>,
    pub track_matches: Vec<TrackMatch>,
    pub usb_volumes: Vec<UsbVolumeCandidate>,
    pub active_track: Option<Track>,
}

fn map_err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

#[tauri::command]
fn bootstrap_studio(state: State<'_, AppState>) -> Result<BootstrapPayload, String> {
    let mut lib = state.library.lock().map_err(map_err)?;
    let mut stats = lib.stats().map_err(map_err)?;
    if stats.total_tracks == 0 {
        lib.seed_demo_club_library().map_err(map_err)?;
        stats = lib.stats().map_err(map_err)?;
    }
    let tracks = lib
        .query_tracks(&TrackQuery::default(), false)
        .map_err(map_err)?;
    let active_track = if let Some(first) = tracks.first() {
        Some(lib.get_track(first.id, true).map_err(map_err)?)
    } else {
        None
    };
    let settings = lib.get_settings().map_err(map_err)?;
    let playlists = lib.list_playlists().map_err(map_err)?;
    let track_matches = lib.list_track_matches().map_err(map_err)?;
    let usb_volumes = detect_usb_volumes(&state.virtual_usb_dir);

    Ok(BootstrapPayload {
        stats,
        settings,
        tracks,
        playlists,
        track_matches,
        usb_volumes,
        active_track,
    })
}

#[tauri::command]
fn query_library_tracks(
    state: State<'_, AppState>,
    query: TrackQuery,
) -> Result<Vec<Track>, String> {
    let lib = state.library.lock().map_err(map_err)?;
    lib.query_tracks(&query, false).map_err(map_err)
}

#[tauri::command]
fn load_deck_track(state: State<'_, AppState>, track_id: u32) -> Result<Track, String> {
    let lib = state.library.lock().map_err(map_err)?;
    let _ = lib.write_now_playing_feed(track_id);
    lib.get_track(track_id, true).map_err(map_err)
}

#[tauri::command]
fn load_track_audio_base64(state: State<'_, AppState>, track_id: u32) -> Result<String, String> {
    let source_path = {
        let lib = state.library.lock().map_err(map_err)?;
        let tr = lib.get_track(track_id, false).map_err(map_err)?;
        tr.source_path
    };
    let path = Path::new(&source_path);
    if !path.exists() {
        return Err(format!("Audio file not found on disk: {source_path}"));
    }
    let bytes = fs::read(path).map_err(map_err)?;
    let mime = match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("wav")
        .to_ascii_lowercase()
        .as_str()
    {
        "mp3" => "audio/mpeg",
        "flac" => "audio/flac",
        "m4a" | "aac" => "audio/mp4",
        "aif" | "aiff" => "audio/aiff",
        _ => "audio/wav",
    };
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(format!("data:{mime};base64,{encoded}"))
}

#[derive(Debug, Deserialize)]
pub struct UpdatePrepInput {
    pub track_id: u32,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub bpm: Option<f64>,
    pub first_beat_ms: Option<u32>,
    pub key_str: Option<String>,
    pub rating: Option<u8>,
    pub color_id: Option<u8>,
    pub comment: Option<String>,
}

#[tauri::command]
fn update_track_prep_cmd(
    state: State<'_, AppState>,
    input: UpdatePrepInput,
) -> Result<Track, String> {
    let lib = state.library.lock().map_err(map_err)?;
    lib.update_track_prep(
        input.track_id,
        input.title.as_deref(),
        input.artist.as_deref(),
        input.bpm,
        input.first_beat_ms,
        input.key_str.as_deref(),
        input.rating,
        input.color_id,
        input.comment.as_deref(),
    )
    .map_err(map_err)
}

#[derive(Debug, Deserialize)]
pub struct SetCueInput {
    pub track_id: u32,
    pub hot_cue: u8,
    pub time_ms: u32,
    pub loop_end_ms: Option<u32>,
    pub comment: String,
    pub color_id: u8,
    pub loop_beats: u16,
    #[serde(default)]
    pub is_active_loop: bool,
}

#[tauri::command]
fn set_cue_point_cmd(state: State<'_, AppState>, input: SetCueInput) -> Result<Track, String> {
    let lib = state.library.lock().map_err(map_err)?;
    let is_loop = input.loop_end_ms.is_some();
    let cue = CuePoint {
        id: 0,
        hot_cue: input.hot_cue,
        is_loop,
        is_active_loop: is_loop && input.is_active_loop,
        time_ms: input.time_ms,
        loop_end_ms: input.loop_end_ms,
        comment: input.comment,
        color: TrackColor::from_id(input.color_id),
        loop_numerator: if is_loop { input.loop_beats } else { 0 },
        loop_denominator: if is_loop && input.loop_beats > 0 { 1 } else { 0 },
    };
    lib.insert_cue(input.track_id, &cue).map_err(map_err)?;
    lib.get_track(input.track_id, true).map_err(map_err)
}

#[tauri::command]
fn delete_cue_point_cmd(
    state: State<'_, AppState>,
    track_id: u32,
    cue_id: i64,
) -> Result<Track, String> {
    let lib = state.library.lock().map_err(map_err)?;
    lib.delete_cue(cue_id).map_err(map_err)?;
    lib.get_track(track_id, true).map_err(map_err)
}

#[tauri::command]
fn create_crate_cmd(
    state: State<'_, AppState>,
    name: String,
    parent_id: u32,
    is_folder: bool,
) -> Result<Vec<PlaylistNode>, String> {
    let lib = state.library.lock().map_err(map_err)?;
    lib.create_playlist(&name, parent_id, is_folder)
        .map_err(map_err)?;
    lib.list_playlists().map_err(map_err)
}

#[tauri::command]
fn create_smart_crate_cmd(
    state: State<'_, AppState>,
    name: String,
    parent_id: u32,
    rule: SmartPlaylistRule,
) -> Result<Vec<PlaylistNode>, String> {
    let lib = state.library.lock().map_err(map_err)?;
    lib.create_smart_playlist(&name, parent_id, &rule)
        .map_err(map_err)?;
    lib.list_playlists().map_err(map_err)
}

#[tauri::command]
fn sort_playlist_key_bpm_cmd(
    state: State<'_, AppState>,
    playlist_id: u32,
) -> Result<Vec<PlaylistNode>, String> {
    let mut lib = state.library.lock().map_err(map_err)?;
    lib.sort_playlist_by_key_bpm(playlist_id).map_err(map_err)
}

#[tauri::command]
fn save_studio_settings_cmd(
    state: State<'_, AppState>,
    settings: StudioSettings,
) -> Result<StudioSettings, String> {
    let lib = state.library.lock().map_err(map_err)?;
    lib.save_settings(&settings).map_err(map_err)
}

#[tauri::command]
fn rename_or_delete_tag_cmd(
    state: State<'_, AppState>,
    old_name: String,
    new_name: Option<String>,
) -> Result<StudioSettings, String> {
    let lib = state.library.lock().map_err(map_err)?;
    lib.rename_or_delete_tag_globally(&old_name, new_name.as_deref())
        .map_err(map_err)
}

#[tauri::command]
fn delete_tracks_batch_cmd(
    state: State<'_, AppState>,
    track_ids: Vec<u32>,
) -> Result<(), String> {
    let lib = state.library.lock().map_err(map_err)?;
    lib.delete_tracks_batch(&track_ids).map_err(map_err)
}

#[tauri::command]
fn set_track_tags_cmd(
    state: State<'_, AppState>,
    track_id: u32,
    tags: Vec<String>,
) -> Result<Track, String> {
    let lib = state.library.lock().map_err(map_err)?;
    lib.set_track_tags(track_id, tags).map_err(map_err)
}

#[tauri::command]
fn toggle_track_match_cmd(
    state: State<'_, AppState>,
    track_a_id: u32,
    track_b_id: u32,
    note: Option<String>,
) -> Result<Vec<TrackMatch>, String> {
    let lib = state.library.lock().map_err(map_err)?;
    lib.toggle_track_match(track_a_id, track_b_id, note.as_deref())
        .map_err(map_err)
}

#[tauri::command]
fn auto_phrase_cues_cmd(
    state: State<'_, AppState>,
    track_id: u32,
    include_active_end_loop: bool,
) -> Result<Track, String> {
    let lib = state.library.lock().map_err(map_err)?;
    lib.auto_place_phrase_cues(track_id, include_active_end_loop)
        .map_err(map_err)
}

#[tauri::command]
fn maintain_library_cmd(
    state: State<'_, AppState>,
    search_folder: Option<String>,
    pick_folder: bool,
) -> Result<LibraryMaintenanceReport, String> {
    let folder_path = if pick_folder {
        let out = std::process::Command::new("osascript")
            .args([
                "-e",
                "POSIX path of (choose folder with prompt \"Choose folder to scan for moved or renamed songs:\")",
            ])
            .output()
            .map_err(map_err)?;
        if !out.status.success() {
            None
        } else {
            let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if s.is_empty() { None } else { Some(PathBuf::from(s)) }
        }
    } else {
        search_folder
            .filter(|s| !s.trim().is_empty())
            .map(|s| PathBuf::from(s.trim()))
    };

    let mut lib = state.library.lock().map_err(map_err)?;
    lib.relocate_and_clean_library(folder_path.as_deref())
        .map_err(map_err)
}

#[tauri::command]
fn delete_crate_cmd(
    state: State<'_, AppState>,
    playlist_id: u32,
) -> Result<Vec<PlaylistNode>, String> {
    let lib = state.library.lock().map_err(map_err)?;
    lib.delete_playlist(playlist_id).map_err(map_err)?;
    lib.list_playlists().map_err(map_err)
}

#[tauri::command]
fn add_track_to_crate_cmd(
    state: State<'_, AppState>,
    playlist_id: u32,
    track_id: u32,
) -> Result<Vec<PlaylistNode>, String> {
    let lib = state.library.lock().map_err(map_err)?;
    lib.add_track_to_playlist(playlist_id, track_id)
        .map_err(map_err)?;
    lib.list_playlists().map_err(map_err)
}

#[tauri::command]
fn remove_track_from_crate_cmd(
    state: State<'_, AppState>,
    playlist_id: u32,
    track_id: u32,
) -> Result<Vec<PlaylistNode>, String> {
    let lib = state.library.lock().map_err(map_err)?;
    lib.remove_track_from_playlist(playlist_id, track_id)
        .map_err(map_err)?;
    lib.list_playlists().map_err(map_err)
}

#[tauri::command]
fn import_audio_path_cmd(state: State<'_, AppState>, path: String) -> Result<Track, String> {
    let mut lib = state.library.lock().map_err(map_err)?;
    lib.import_audio_file(Path::new(path.trim()))
        .map_err(map_err)
}

#[tauri::command]
fn import_rekordbox_xml_cmd(
    state: State<'_, AppState>,
    xml_path: String,
) -> Result<(usize, usize), String> {
    let mut lib = state.library.lock().map_err(map_err)?;
    let p = Path::new(xml_path.trim());
    let head = fs::read_to_string(p).map_err(map_err)?;
    if head.contains("<plist") {
        lib.import_itunes_xml(p).map_err(map_err)
    } else {
        lib.import_rekordbox_xml(p).map_err(map_err)
    }
}

#[tauri::command]
fn import_paths_batch_cmd(
    state: State<'_, AppState>,
    paths: Vec<String>,
    target_playlist_id: Option<u32>,
) -> Result<(usize, usize), String> {
    let clean: Vec<PathBuf> = paths
        .into_iter()
        .map(|s| PathBuf::from(s.trim()))
        .filter(|p| !p.as_os_str().is_empty())
        .collect();
    let mut lib = state.library.lock().map_err(map_err)?;
    lib.import_paths_batch(&clean, target_playlist_id)
        .map_err(map_err)
}

#[tauri::command]
fn reanalyze_track_cmd(
    state: State<'_, AppState>,
    track_id: u32,
    fluid_beatgrid: Option<bool>,
) -> Result<Track, String> {
    let mut lib = state.library.lock().map_err(map_err)?;
    lib.reanalyze_track_with_mode(track_id, fluid_beatgrid.unwrap_or(false))
        .map_err(map_err)
}

#[tauri::command]
fn import_cdj_usb_cmd(
    state: State<'_, AppState>,
    usb_path: String,
) -> Result<(usize, usize), String> {
    let mut lib = state.library.lock().map_err(map_err)?;
    lib.import_cdj_usb(Path::new(usb_path.trim()))
        .map_err(map_err)
}

#[tauri::command]
fn export_portable_backup_cmd(
    state: State<'_, AppState>,
    target_path: Option<String>,
) -> Result<String, String> {
    let out_path = if let Some(custom) = target_path.filter(|s| !s.trim().is_empty()) {
        PathBuf::from(custom.trim())
    } else {
        let home = std::env::var("HOME").unwrap_or_else(|_| ".".into());
        PathBuf::from(home)
            .join("Desktop")
            .join("ferrite-library-backup.json")
    };
    let lib = state.library.lock().map_err(map_err)?;
    lib.export_portable_backup(&out_path).map_err(map_err)
}

#[tauri::command]
fn export_rekordbox_xml_cmd(
    state: State<'_, AppState>,
    target_path: Option<String>,
) -> Result<String, String> {
    let out_path = if let Some(custom) = target_path.filter(|s| !s.trim().is_empty()) {
        PathBuf::from(custom.trim())
    } else {
        let home = std::env::var("HOME").unwrap_or_else(|_| ".".into());
        PathBuf::from(home).join("Desktop").join("ferrite-rekordbox.xml")
    };
    let lib = state.library.lock().map_err(map_err)?;
    lib.export_rekordbox_xml(&out_path).map_err(map_err)?;
    Ok(out_path.display().to_string())
}

#[tauri::command]
fn pick_and_import_audio_cmd(
    state: State<'_, AppState>,
    target_playlist_id: Option<u32>,
) -> Result<(usize, usize), String> {
    let output = std::process::Command::new("osascript")
        .args([
            "-e",
            "set picked to choose file with prompt \"Choose songs or folders to import into Ferrite:\" of type {\"public.audio\", \"public.xml\"} with multiple selections allowed",
            "-e",
            "set out to \"\"",
            "-e",
            "repeat with f in picked",
            "-e",
            "set out to out & POSIX path of f & linefeed",
            "-e",
            "end repeat",
            "-e",
            "return out",
        ])
        .output()
        .map_err(map_err)?;

    if !output.status.success() {
        // User clicked Cancel in Finder — return (0, 0) cleanly without error
        return Ok((0, 0));
    }

    let text = String::from_utf8_lossy(&output.stdout);
    let paths: Vec<PathBuf> = text
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .collect();
    if paths.is_empty() {
        return Ok((0, 0));
    }
    let mut lib = state.library.lock().map_err(map_err)?;
    lib.import_paths_batch(&paths, target_playlist_id)
        .map_err(map_err)
}

#[derive(Deserialize)]
struct JxaAppleMusicPayload {
    tracks: Vec<JxaTrack>,
    playlists: Vec<JxaPlaylist>,
}

#[derive(Deserialize)]
struct JxaTrack {
    id: String,
    name: String,
    artist: String,
    album: String,
    genre: String,
    path: String,
}

#[derive(Deserialize)]
struct JxaPlaylist {
    name: String,
    track_ids: Vec<String>,
}

#[tauri::command]
fn sync_apple_music_cmd(state: State<'_, AppState>) -> Result<(usize, usize), String> {
    let home = std::env::var("HOME").unwrap_or_else(|_| ".".into());
    let home_path = PathBuf::from(&home);

    // 1. Check standard iTunes / Apple Music XML library files first
    let candidate_xmls = [
        home_path.join("Music/Music/Library.xml"),
        home_path.join("Music/iTunes/iTunes Music Library.xml"),
        home_path.join("Music/iTunes/iTunes Library.xml"),
    ];
    for xml_candidate in &candidate_xmls {
        if xml_candidate.is_file() {
            let mut lib = state.library.lock().map_err(map_err)?;
            let (tc, pc) = lib.import_itunes_xml(xml_candidate).map_err(map_err)?;
            if tc > 0 {
                return Ok((tc, pc));
            }
        }
    }

    // 2. Query live macOS Music.app directly via JXA (works without manual XML export!)
    let jxa = r#"
      try {
        const Music = Application('Music');
        const tracksOut = [];
        const idSet = new Set();
        const fts = Music.fileTracks();
        for (let i = 0; i < fts.length && tracksOut.length < 500; i++) {
          try {
            const loc = fts[i].location();
            if (!loc) continue;
            const p = loc.toString();
            const pid = String(fts[i].persistentID());
            idSet.add(pid);
            tracksOut.push({
              id: pid,
              name: String(fts[i].name() || ''),
              artist: String(fts[i].artist() || ''),
              album: String(fts[i].album() || ''),
              genre: String(fts[i].genre() || ''),
              path: p
            });
          } catch (e) {}
        }
        const plsOut = [];
        const ups = Music.userPlaylists();
        for (let j = 0; j < ups.length; j++) {
          try {
            const pname = String(ups[j].name() || '');
            if (!pname || pname === 'Music' || pname === 'Library' || pname === 'Downloaded') continue;
            const ptracks = ups[j].tracks();
            const tids = [];
            for (let k = 0; k < ptracks.length; k++) {
              try {
                const tid = String(ptracks[k].persistentID());
                if (idSet.has(tid)) tids.push(tid);
              } catch (e) {}
            }
            if (tids.length > 0) plsOut.push({ name: pname, track_ids: tids });
          } catch (e) {}
        }
        JSON.stringify({ tracks: tracksOut, playlists: plsOut });
      } catch (err) {
        JSON.stringify({ tracks: [], playlists: [] });
      }
    "#;

    if let Ok(output) = std::process::Command::new("osascript")
        .args(["-l", "JavaScript", "-e", jxa])
        .output()
    {
        if output.status.success() {
            let stdout = String::from_utf8_lossy(&output.stdout);
            if let Ok(parsed) = serde_json::from_str::<JxaAppleMusicPayload>(stdout.trim()) {
                if !parsed.tracks.is_empty() {
                    let mut lib = state.library.lock().map_err(map_err)?;
                    let folder_id = lib.find_or_create_folder("Apple Music").map_err(map_err)?;
                    let mut pid_map: HashMap<String, u32> = HashMap::new();
                    let mut tc = 0usize;
                    let mut pc = 0usize;

                    for jt in parsed.tracks {
                        let p = PathBuf::from(&jt.path);
                        if p.is_file() && FerriteLibrary::is_supported_audio_ext(&p) {
                            if let Ok(mut imported) = lib.import_audio_file(&p) {
                                if !jt.name.is_empty() {
                                    imported.title = jt.name;
                                }
                                if !jt.artist.is_empty() {
                                    imported.artist = jt.artist;
                                }
                                if !jt.album.is_empty() {
                                    imported.album = jt.album;
                                }
                                if !jt.genre.is_empty() {
                                    imported.genre = jt.genre;
                                }
                                if let Ok(full) = lib.get_track(imported.id, true) {
                                    let mut merged = full;
                                    merged.title = imported.title;
                                    merged.artist = imported.artist;
                                    merged.album = imported.album;
                                    merged.genre = imported.genre;
                                    if let Ok(id) = lib.upsert_track(merged) {
                                        pid_map.insert(jt.id, id);
                                        tc += 1;
                                    }
                                }
                            }
                        }
                    }

                    for jpl in parsed.playlists {
                        if let Ok(pl_id) =
                            lib.find_or_create_playlist_in_folder(&jpl.name, folder_id)
                        {
                            let mut any = false;
                            for tid in jpl.track_ids {
                                if let Some(&local_id) = pid_map.get(&tid) {
                                    let _ = lib.add_track_to_playlist(pl_id, local_id);
                                    any = true;
                                }
                            }
                            if any {
                                pc += 1;
                            }
                        }
                    }

                    if tc > 0 {
                        return Ok((tc, pc));
                    }
                }
            }
        }
    }

    // 3. Scan default Apple Music Media folder on macOS if present
    let media_dirs = [
        home_path.join("Music/Music/Media.localized/Music"),
        home_path.join("Music/Music/Media/Music"),
        home_path.join("Music/iTunes/iTunes Media/Music"),
    ];
    for md in &media_dirs {
        if md.is_dir() {
            let mut lib = state.library.lock().map_err(map_err)?;
            let folder_id = lib.find_or_create_folder("Apple Music").map_err(map_err)?;
            let all_pl = lib
                .find_or_create_playlist_in_folder("Apple Music Songs", folder_id)
                .map_err(map_err)?;
            let (tc, _) = lib
                .import_paths_batch(&[md.clone()], Some(all_pl))
                .map_err(map_err)?;
            if tc > 0 {
                return Ok((tc, 1));
            }
        }
    }

    // 4. Fallback: prompt user in Finder to pick their Apple Music / iTunes Library.xml or Music folder
    let pick_xml = std::process::Command::new("osascript")
        .args([
            "-e",
            "POSIX path of (choose file with prompt \"Select your Apple Music or iTunes Library.xml (in Apple Music: File → Library → Export Library…):\" of type {\"public.xml\"})",
        ])
        .output()
        .map_err(map_err)?;

    if !pick_xml.status.success() {
        return Ok((0, 0));
    }
    let chosen = String::from_utf8_lossy(&pick_xml.stdout).trim().to_string();
    if chosen.is_empty() {
        return Ok((0, 0));
    }
    let mut lib = state.library.lock().map_err(map_err)?;
    lib.import_itunes_xml(Path::new(&chosen)).map_err(map_err)
}

#[tauri::command]
fn list_usb_targets_cmd(state: State<'_, AppState>) -> Vec<UsbVolumeCandidate> {
    detect_usb_volumes(&state.virtual_usb_dir)
}

#[tauri::command]
fn export_cdj_usb_cmd(
    state: State<'_, AppState>,
    target_path: String,
    options: UsbExportOptions,
) -> Result<UsbExportReport, String> {
    let snapshot = {
        let lib = state.library.lock().map_err(map_err)?;
        lib.build_export_snapshot(&options.device_name)
            .map_err(map_err)?
    };
    export_to_usb(snapshot, Path::new(target_path.trim()), &options).map_err(map_err)
}

#[tauri::command]
fn audit_cdj_usb_cmd(target_path: String) -> Result<UsbHealthReport, String> {
    Ok(inspect_usb_health(Path::new(target_path.trim())))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let base_dir = std::env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("ferrite-data");
    let db_path = base_dir.join("library.sqlite");
    let virtual_usb_dir = base_dir.join("virtual-cdj-usb");

    let library = FerriteLibrary::open(&db_path).expect("Failed to initialize Ferrite SQLite WAL library");

    tauri::Builder::default()
        .manage(AppState {
            library: Mutex::new(library),
            virtual_usb_dir,
        })
        .invoke_handler(tauri::generate_handler![
            bootstrap_studio,
            query_library_tracks,
            load_deck_track,
            load_track_audio_base64,
            update_track_prep_cmd,
            set_cue_point_cmd,
            delete_cue_point_cmd,
            create_crate_cmd,
            create_smart_crate_cmd,
            sort_playlist_key_bpm_cmd,
            set_track_tags_cmd,
            save_studio_settings_cmd,
            rename_or_delete_tag_cmd,
            delete_tracks_batch_cmd,
            toggle_track_match_cmd,
            auto_phrase_cues_cmd,
            maintain_library_cmd,
            delete_crate_cmd,
            add_track_to_crate_cmd,
            remove_track_from_crate_cmd,
            import_audio_path_cmd,
            import_rekordbox_xml_cmd,
            import_paths_batch_cmd,
            pick_and_import_audio_cmd,
            reanalyze_track_cmd,
            import_cdj_usb_cmd,
            export_portable_backup_cmd,
            sync_apple_music_cmd,
            export_rekordbox_xml_cmd,
            list_usb_targets_cmd,
            export_cdj_usb_cmd,
            audit_cdj_usb_cmd,
        ])
        .run(tauri::generate_context!())
        .expect("Error while running Ferrite DJ Tauri application");
}
