use std::path::PathBuf;

use anyhow::Result;
use clap::{Parser, Subcommand};
use ferrite_library::{FerriteLibrary, TrackQuery};
use ferrite_sync::{UsbExportOptions, export_to_usb, inspect_usb_health};

#[derive(Parser)]
#[command(
    name = "ferrite",
    version,
    about = "FERRITE // Blazing-fast open-source DJ Track Manager & Dual-Format CDJ USB Compiler"
)]
struct Cli {
    /// Path to local Ferrite SQLite library
    #[arg(long, default_value = "./ferrite-data/library.sqlite")]
    db: PathBuf,

    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Seed playable 44.1kHz/16-bit synthetic club tracks, 3-band FFT waveforms, cues & crates
    SeedDemo,
    /// List tracks in the local collection
    List {
        #[arg(long)]
        search: Option<String>,
        #[arg(long)]
        harmonic_key: Option<String>,
    },
    /// Import tracks, hot cues, memory loops & playlists from a Rekordbox collection.xml file
    ImportXml {
        path: PathBuf,
    },
    /// Analyze & import an audio file (WAV, AIFF, FLAC, MP3, M4A)
    ImportAudio {
        path: PathBuf,
    },
    /// Compile & pre-flight verify a Dual-Library CDJ USB stick (export.pdb + USBANLZ + OneLibrary exportLibrary.db)
    ExportUsb {
        target: PathBuf,
        #[arg(long, default_value = "FERRITE-USB")]
        device_name: String,
        #[arg(long, default_value_t = false)]
        transcode_flac: bool,
    },
    /// Run a cold-disk binary health & integrity audit on an exported CDJ USB stick
    VerifyUsb {
        target: PathBuf,
    },
}

fn main() -> Result<()> {
    let cli = Cli::parse();

    match cli.command {
        Commands::SeedDemo => {
            let mut lib = FerriteLibrary::open(&cli.db)?;
            let count = lib.seed_demo_club_library()?;
            let stats = lib.stats()?;
            println!(
                "FERRITE // Seeded {count} playable club masters ({} total tracks, {} crates, {} cues)",
                stats.total_tracks, stats.total_playlists, stats.total_cues
            );
        }
        Commands::List {
            search,
            harmonic_key,
        } => {
            let lib = FerriteLibrary::open(&cli.db)?;
            let tracks = lib.query_tracks(
                &TrackQuery {
                    search,
                    harmonic_with_key: harmonic_key,
                    ..Default::default()
                },
                false,
            )?;
            println!(
                "{:<4} | {:<6} | {:<4} | {:<24} | {:<28} | {:<5}",
                "ID", "BPM", "KEY", "ARTIST", "TITLE", "CUES"
            );
            println!("{}", "-".repeat(84));
            for t in tracks {
                println!(
                    "{:<4} | {:>6.2} | {:<4} | {:<24} | {:<28} | {:<5}",
                    t.id,
                    t.bpm,
                    t.key.map_or("--", |k| k.camelot()),
                    truncate(&t.artist, 24),
                    truncate(&t.title, 28),
                    t.cues.len()
                );
            }
        }
        Commands::ImportXml { path } => {
            let mut lib = FerriteLibrary::open(&cli.db)?;
            let (tracks, playlists) = lib.import_rekordbox_xml(&path)?;
            println!("FERRITE // Imported {tracks} tracks and {playlists} playlists from {}", path.display());
        }
        Commands::ImportAudio { path } => {
            let mut lib = FerriteLibrary::open(&cli.db)?;
            let track = lib.import_audio_file(&path)?;
            println!(
                "FERRITE // Analyzed [{}] {} - {} // {:.2} BPM // Key {} // {:.1} LUFS",
                track.id,
                track.artist,
                track.title,
                track.bpm,
                track.key.map_or("--", |k| k.camelot()),
                track.lufs
            );
        }
        Commands::ExportUsb {
            target,
            device_name,
            transcode_flac,
        } => {
            let lib = FerriteLibrary::open(&cli.db)?;
            let snap = lib.build_export_snapshot(&device_name)?;
            let report = export_to_usb(
                snap,
                &target,
                &UsbExportOptions {
                    device_name,
                    allow_flac: !transcode_flac,
                    include_onelibrary: true,
                    selected_playlist_ids: None,
                    match_usb_loudness: false,
                },
            )?;
            println!("{}", serde_json::to_string_pretty(&report)?);
        }
        Commands::VerifyUsb { target } => {
            let health = inspect_usb_health(&target);
            println!("{}", serde_json::to_string_pretty(&health)?);
            if !health.healthy {
                std::process::exit(1);
            }
        }
    }

    Ok(())
}

fn truncate(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        let mut t: String = s.chars().take(max.saturating_sub(1)).collect();
        t.push('…');
        t
    }
}
