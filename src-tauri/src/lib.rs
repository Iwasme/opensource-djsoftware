use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::Engine;
use ferrite_library::{
    FerriteLibrary, LibraryStats, TrackQuery, UsbVolumeCandidate, detect_usb_volumes,
};
use ferrite_sync::{
    UsbExportOptions, UsbExportReport, UsbHealthReport, export_to_usb, inspect_usb_health,
};
use ferrite_types::{CuePoint, PlaylistNode, Track, TrackColor};
use serde::{Deserialize, Serialize};
use tauri::State;

pub struct AppState {
    pub library: Mutex<FerriteLibrary>,
    pub virtual_usb_dir: PathBuf,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BootstrapPayload {
    pub stats: LibraryStats,
    pub tracks: Vec<Track>,
    pub playlists: Vec<PlaylistNode>,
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
    let playlists = lib.list_playlists().map_err(map_err)?;
    let usb_volumes = detect_usb_volumes(&state.virtual_usb_dir);

    Ok(BootstrapPayload {
        stats,
        tracks,
        playlists,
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
}

#[tauri::command]
fn set_cue_point_cmd(state: State<'_, AppState>, input: SetCueInput) -> Result<Track, String> {
    let lib = state.library.lock().map_err(map_err)?;
    let is_loop = input.loop_end_ms.is_some();
    let cue = CuePoint {
        id: 0,
        hot_cue: input.hot_cue,
        is_loop,
        is_active_loop: false,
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
    lib.import_rekordbox_xml(Path::new(xml_path.trim()))
        .map_err(map_err)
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
            delete_crate_cmd,
            add_track_to_crate_cmd,
            remove_track_from_crate_cmd,
            import_audio_path_cmd,
            import_rekordbox_xml_cmd,
            list_usb_targets_cmd,
            export_cdj_usb_cmd,
            audit_cdj_usb_cmd,
        ])
        .run(tauri::generate_context!())
        .expect("Error while running Ferrite DJ Tauri application");
}
