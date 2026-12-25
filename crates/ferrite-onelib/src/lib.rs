//! Modern AlphaTheta / Pioneer DJ **OneLibrary** (`exportLibrary.db`, formerly Device Library Plus)
//! SQLCipher-4 encrypted SQLite compiler and pre-flight verifier.
//!
//! Required for native browsing, hot cues, MyTags, and playlists on:
//! - XDJ-AZ, OPUS-QUAD, OMNIS-DUO, CDJ-3000X, and Rekordbox 7+ ecosystems.

use std::collections::BTreeMap;
use std::io::Read;
use std::path::Path;

use ferrite_types::{CAMELOT_KEYS, ExportSnapshot, TrackColor};
use flate2::read::ZlibDecoder;
use rusqlite::{Connection, OpenFlags, params};
use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum OneLibError {
    #[error("SQLCipher / SQLite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("Key derivation error: {0}")]
    KeyDerivation(String),
    #[error("OneLibrary verification failure: {0}")]
    VerificationFailed(String),
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
}

pub type Result<T> = std::result::Result<T, OneLibError>;

const OBFUSCATED_BLOB: &[u8] =
    b"PN_1dH8$oLJY)16j_RvM6qphWw`476>;C1cWmI#se(PG`j}~xAjlufj?`#0i{;=glh(SkW)y0>n?YEiD`l%t(";
const XOR_KEY: &[u8] = b"657f48f84c437cc1";
const BASE85_ALPHABET: &[u8] =
    b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!#$%&()*+-;<=>?@^_`{|}~";

fn rfc1924_base85_decode(input: &[u8]) -> Result<Vec<u8>> {
    let mut lut = [255u8; 256];
    for (idx, &ch) in BASE85_ALPHABET.iter().enumerate() {
        lut[ch as usize] = idx as u8;
    }

    let mut out = Vec::with_capacity((input.len() * 4) / 5 + 4);
    for chunk in input.chunks(5) {
        let mut acc: u64 = 0;
        for &ch in chunk {
            let v = lut[ch as usize];
            if v == 255 {
                return Err(OneLibError::KeyDerivation(format!(
                    "Invalid RFC1924 Base85 byte: {ch:#x}"
                )));
            }
            acc = acc * 85 + u64::from(v);
        }
        let bytes = (acc as u32).to_be_bytes();
        let take = if chunk.len() == 5 { 4 } else { chunk.len().saturating_sub(1) };
        out.extend_from_slice(&bytes[..take]);
    }
    Ok(out)
}

/// Derives the static hardware SQLCipher-4 passphrase used by AlphaTheta OneLibrary devices.
pub fn derive_onelibrary_key() -> Result<String> {
    let decoded = rfc1924_base85_decode(OBFUSCATED_BLOB)?;
    let xored: Vec<u8> = decoded
        .iter()
        .enumerate()
        .map(|(i, &b)| b ^ XOR_KEY[i % XOR_KEY.len()])
        .collect();

    let mut decoder = ZlibDecoder::new(&xored[..]);
    let mut key = String::new();
    decoder
        .read_to_string(&mut key)
        .map_err(|e| OneLibError::KeyDerivation(format!("zlib inflate failed: {e}")))?;

    if !key.starts_with("r8gd") {
        return Err(OneLibError::KeyDerivation(
            "Derived OneLibrary SQLCipher key failed prefix sanity check".into(),
        ));
    }
    Ok(key)
}

fn configure_sqlcipher(conn: &Connection, key: &str) -> Result<()> {
    let escaped = key.replace('\'', "''");
    conn.execute_batch(&format!(
        "PRAGMA key = '{escaped}';
         PRAGMA cipher_compatibility = 4;"
    ))?;
    Ok(())
}

/// Per-track USB path tuple shared with `ferrite-pdb`.
#[derive(Debug, Clone)]
pub struct OneLibTrackPaths {
    pub usb_audio_path: String,
    pub usb_file_name: String,
    pub usb_anlz_dat_path: String,
}

const ONELIB_SCHEMA_SQL: &str = "
CREATE TABLE property (
    deviceName TEXT,
    dbVersion TEXT,
    numberOfContents INTEGER,
    createdDate TEXT,
    backGroundColorType INTEGER,
    myTagMasterDBID INTEGER
);

CREATE TABLE artist (
    artist_id INTEGER PRIMARY KEY,
    name TEXT,
    nameForSearch TEXT
);

CREATE TABLE image (
    image_id INTEGER PRIMARY KEY,
    path TEXT
);

CREATE TABLE album (
    album_id INTEGER PRIMARY KEY,
    name TEXT,
    artist_id INTEGER,
    image_id INTEGER,
    isComplation INTEGER,
    nameForSearch TEXT
);

CREATE TABLE genre (
    genre_id INTEGER PRIMARY KEY,
    name TEXT
);

CREATE TABLE key (
    key_id INTEGER PRIMARY KEY,
    name TEXT
);

CREATE TABLE color (
    color_id INTEGER PRIMARY KEY,
    name TEXT
);

CREATE TABLE label (
    label_id INTEGER PRIMARY KEY,
    name TEXT
);

CREATE TABLE content (
    content_id INTEGER PRIMARY KEY,
    title TEXT,
    titleForSearch TEXT,
    subtitle TEXT,
    bpmx100 INTEGER,
    length INTEGER,
    trackNo INTEGER,
    discNo INTEGER,
    artist_id_artist INTEGER,
    artist_id_remixer INTEGER,
    artist_id_originalArtist INTEGER,
    artist_id_composer INTEGER,
    artist_id_lyricist INTEGER,
    album_id INTEGER,
    genre_id INTEGER,
    label_id INTEGER,
    key_id INTEGER,
    color_id INTEGER,
    image_id INTEGER,
    djComment TEXT,
    rating INTEGER,
    releaseYear INTEGER,
    releaseDate TEXT,
    dateCreated TEXT,
    dateAdded TEXT,
    path TEXT,
    fileName TEXT,
    fileSize INTEGER,
    fileType INTEGER,
    bitrate INTEGER,
    bitDepth INTEGER,
    samplingRate INTEGER,
    isrc TEXT,
    djPlayCount INTEGER,
    isHotCueAutoLoadOn INTEGER,
    isKuvoDeliverStatusOn INTEGER,
    kuvoDeliveryComment TEXT,
    masterDbId INTEGER,
    masterContentId INTEGER,
    analysisDataFilePath TEXT,
    analysedBits INTEGER,
    contentLink INTEGER,
    hasModified INTEGER,
    cueUpdateCount INTEGER,
    analysisDataUpdateCount INTEGER,
    informationUpdateCount INTEGER
);

CREATE TABLE cue (
    cue_id INTEGER PRIMARY KEY,
    content_id INTEGER,
    kind INTEGER,
    colorTableIndex INTEGER,
    cueComment TEXT,
    isActiveLoop INTEGER,
    beatLoopNumerator INTEGER,
    beatLoopDenominator INTEGER,
    inUsec INTEGER,
    outUsec INTEGER,
    in150FramePerSec INTEGER,
    out150FramePerSec INTEGER,
    inMpegFrameNumber INTEGER,
    outMpegFrameNumber INTEGER,
    inMpegAbs INTEGER,
    outMpegAbs INTEGER,
    inDecodingStartFramePosition INTEGER,
    outDecodingStartFramePosition INTEGER,
    inFileOffsetInBlock INTEGER,
    OutFileOffsetInBlock INTEGER,
    inNumberOfSampleInBlock INTEGER,
    outNumberOfSampleInBlock INTEGER
);

CREATE TABLE playlist (
    playlist_id INTEGER PRIMARY KEY,
    sequenceNo INTEGER,
    name TEXT,
    image_id INTEGER,
    attribute INTEGER,
    playlist_id_parent INTEGER
);

CREATE TABLE playlist_content (
    playlist_id INTEGER,
    content_id INTEGER,
    sequenceNo INTEGER
);

CREATE TABLE myTag (
    myTag_id INTEGER PRIMARY KEY,
    sequenceNo INTEGER,
    name TEXT,
    attribute INTEGER,
    myTag_id_parent INTEGER
);

CREATE TABLE myTag_content (
    myTag_id INTEGER,
    content_id INTEGER
);

CREATE TABLE history (
    history_id INTEGER PRIMARY KEY,
    sequenceNo INTEGER,
    name TEXT,
    attribute INTEGER,
    history_id_parent INTEGER
);

CREATE TABLE history_content (
    history_id INTEGER,
    content_id INTEGER,
    sequenceNo INTEGER
);

CREATE TABLE hotCueBankList (
    hotCueBankList_id INTEGER PRIMARY KEY,
    sequenceNo INTEGER,
    name TEXT,
    image_id INTEGER,
    attribute INTEGER,
    hotCueBankList_id_parent INTEGER
);

CREATE TABLE hotCueBankList_cue (
    hotCueBankList_id INTEGER,
    cue_id INTEGER,
    sequenceNo INTEGER
);

CREATE TABLE menuItem (
    menuItem_id INTEGER PRIMARY KEY,
    kind INTEGER,
    name TEXT
);

CREATE TABLE category (
    category_id INTEGER PRIMARY KEY,
    menuItem_id INTEGER,
    sequenceNo INTEGER,
    isVisible INTEGER
);

CREATE TABLE sort (
    sort_id INTEGER PRIMARY KEY,
    menuItem_id INTEGER,
    sequenceNo INTEGER,
    isVisible INTEGER,
    isSelectedAsSubColumn INTEGER
);

CREATE TABLE recommendedLike (
    content_id_1 INTEGER,
    content_id_2 INTEGER,
    rating INTEGER,
    createdDate INTEGER
);

CREATE INDEX idx_content_artist ON content(artist_id_artist);
CREATE INDEX idx_content_album ON content(album_id);
CREATE INDEX idx_content_genre ON content(genre_id);
CREATE INDEX idx_content_key ON content(key_id);
CREATE INDEX idx_cue_content ON cue(content_id);
CREATE INDEX idx_playlist_content_pl ON playlist_content(playlist_id, sequenceNo);
";

/// Compiles a fresh SQLCipher-4 encrypted `exportLibrary.db` at `db_path`.
pub fn compile_onelibrary_db(
    db_path: &Path,
    snapshot: &ExportSnapshot,
    path_map: &BTreeMap<u32, OneLibTrackPaths>,
) -> Result<()> {
    if db_path.exists() {
        std::fs::remove_file(db_path)?;
    }
    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent)?;
    }

    let key = derive_onelibrary_key()?;
    let mut conn = Connection::open(db_path)?;
    configure_sqlcipher(&conn, &key)?;
    conn.execute_batch(ONELIB_SCHEMA_SQL)?;

    let tx = conn.transaction()?;

    // 1. Device Property
    tx.execute(
        "INSERT INTO property (deviceName, dbVersion, numberOfContents, createdDate, backGroundColorType, myTagMasterDBID)
         VALUES (?1, '1.00', ?2, ?3, 0, 1)",
        params![
            snapshot.device_name,
            snapshot.tracks.len() as i64,
            snapshot.export_date,
        ],
    )?;

    // 2. Default Hardware Browse Menu Items & Categories
    let default_menus: &[(i64, i64, &str, i64)] = &[
        (1, 132, "PLAYLIST", 1),
        (2, 131, "TRACK", 1),
        (3, 129, "ARTIST", 1),
        (4, 130, "ALBUM", 1),
        (5, 139, "KEY", 1),
        (6, 133, "BPM", 1),
        (7, 128, "GENRE", 1),
        (8, 142, "COLOR", 1),
        (9, 145, "SEARCH", 1),
        (10, 144, "FOLDER", 1),
        (11, 149, "HISTORY", 1),
        (12, 146, "MY TAG", 1),
        (13, 147, "MATCHING", 1),
    ];
    for &(id, kind, name, vis) in default_menus {
        tx.execute(
            "INSERT INTO menuItem (menuItem_id, kind, name) VALUES (?1, ?2, ?3)",
            params![id, kind, name],
        )?;
        tx.execute(
            "INSERT INTO category (category_id, menuItem_id, sequenceNo, isVisible) VALUES (?1, ?1, ?1, ?2)",
            params![id, vis],
        )?;
    }

    let default_sorts: &[(i64, i64, &str)] = &[
        (101, 161, "DEFAULT"),
        (102, 162, "ALPHABET"),
        (103, 133, "BPM"),
        (104, 139, "KEY"),
        (105, 134, "RATING"),
    ];
    for (seq, &(id, kind, name)) in default_sorts.iter().enumerate() {
        tx.execute(
            "INSERT INTO menuItem (menuItem_id, kind, name) VALUES (?1, ?2, ?3)",
            params![id, kind, name],
        )?;
        tx.execute(
            "INSERT INTO sort (sort_id, menuItem_id, sequenceNo, isVisible, isSelectedAsSubColumn)
             VALUES (?1, ?2, ?3, 1, ?4)",
            params![(seq + 1) as i64, id, (seq + 1) as i64, i64::from(kind == 133)],
        )?;
    }

    // 3. Colors & Keys
    for c_id in 1..=8u8 {
        let c = TrackColor::from_id(c_id);
        tx.execute(
            "INSERT INTO color (color_id, name) VALUES (?1, ?2)",
            params![i64::from(c_id), c.name()],
        )?;
    }
    for &(id, camelot, _) in CAMELOT_KEYS {
        tx.execute(
            "INSERT INTO key (key_id, name) VALUES (?1, ?2)",
            params![i64::from(id), camelot],
        )?;
    }

    // 4. Deduplicate Artists, Albums, Genres, Labels, MyTags
    let mut artist_ids: BTreeMap<String, i64> = BTreeMap::new();
    let mut genre_ids: BTreeMap<String, i64> = BTreeMap::new();
    let mut label_ids: BTreeMap<String, i64> = BTreeMap::new();
    let mut album_ids: BTreeMap<(String, i64), i64> = BTreeMap::new();
    let mut tag_ids: BTreeMap<String, i64> = BTreeMap::new();

    for t in &snapshot.tracks {
        for name in [&t.artist, &t.remixer, &t.composer] {
            let trimmed = name.trim();
            if !trimmed.is_empty() && !artist_ids.contains_key(trimmed) {
                let id = (artist_ids.len() + 1) as i64;
                artist_ids.insert(trimmed.to_string(), id);
                tx.execute(
                    "INSERT INTO artist (artist_id, name, nameForSearch) VALUES (?1, ?2, ?3)",
                    params![id, trimmed, trimmed.to_uppercase()],
                )?;
            }
        }
        let g = t.genre.trim();
        if !g.is_empty() && !genre_ids.contains_key(g) {
            let id = (genre_ids.len() + 1) as i64;
            genre_ids.insert(g.to_string(), id);
            tx.execute(
                "INSERT INTO genre (genre_id, name) VALUES (?1, ?2)",
                params![id, g],
            )?;
        }
        let l = t.label.trim();
        if !l.is_empty() && !label_ids.contains_key(l) {
            let id = (label_ids.len() + 1) as i64;
            label_ids.insert(l.to_string(), id);
            tx.execute(
                "INSERT INTO label (label_id, name) VALUES (?1, ?2)",
                params![id, l],
            )?;
        }
        let alb = t.album.trim();
        if !alb.is_empty() {
            let aid = artist_ids.get(t.artist.trim()).copied().unwrap_or(0);
            let k = (alb.to_string(), aid);
            if !album_ids.contains_key(&k) {
                let id = (album_ids.len() + 1) as i64;
                album_ids.insert(k, id);
                tx.execute(
                    "INSERT INTO album (album_id, name, artist_id, image_id, isComplation, nameForSearch)
                     VALUES (?1, ?2, ?3, NULL, 0, ?4)",
                    params![id, alb, if aid == 0 { None } else { Some(aid) }, alb.to_uppercase()],
                )?;
            }
        }
        for raw_tag in &t.tags {
            let tg = raw_tag.trim();
            if !tg.is_empty() && !tag_ids.contains_key(tg) {
                let id = (tag_ids.len() + 1) as i64;
                tag_ids.insert(tg.to_string(), id);
                tx.execute(
                    "INSERT INTO myTag (myTag_id, sequenceNo, name, attribute, myTag_id_parent)
                     VALUES (?1, ?1, ?2, 0, NULL)",
                    params![id, tg],
                )?;
            }
        }
    }

    // 5. Insert Tracks (`content`), Cues (`cue`), and MyTag mappings
    let mut next_cue_id: i64 = 1;
    for t in &snapshot.tracks {
        let opt_id = |v: i64| if v == 0 { None } else { Some(v) };
        let aid = artist_ids.get(t.artist.trim()).copied().unwrap_or(0);
        let remix_id = artist_ids.get(t.remixer.trim()).copied().unwrap_or(0);
        let comp_id = artist_ids.get(t.composer.trim()).copied().unwrap_or(0);
        let gid = genre_ids.get(t.genre.trim()).copied().unwrap_or(0);
        let lid = label_ids.get(t.label.trim()).copied().unwrap_or(0);
        let albid = if t.album.trim().is_empty() {
            0
        } else {
            album_ids
                .get(&(t.album.trim().to_string(), aid))
                .copied()
                .unwrap_or(0)
        };
        let kid = t.key.map_or(0, |k| i64::from(k.id));
        let col_id = i64::from(t.color as u8);

        let fallback = OneLibTrackPaths {
            usb_audio_path: format!("/Contents/{}", t.file_name),
            usb_file_name: t.file_name.clone(),
            usb_anlz_dat_path: format!(
                "/PIONEER/USBANLZ/P{:03}/{:08X}/ANLZ0000.DAT",
                t.id % 1000,
                t.id
            ),
        };
        let paths = path_map.get(&t.id).unwrap_or(&fallback);

        tx.execute(
            "INSERT INTO content (
                content_id, title, titleForSearch, subtitle, bpmx100, length, trackNo, discNo,
                artist_id_artist, artist_id_remixer, artist_id_originalArtist, artist_id_composer, artist_id_lyricist,
                album_id, genre_id, label_id, key_id, color_id, image_id,
                djComment, rating, releaseYear, releaseDate, dateCreated, dateAdded,
                path, fileName, fileSize, fileType, bitrate, bitDepth, samplingRate, isrc,
                djPlayCount, isHotCueAutoLoadOn, isKuvoDeliverStatusOn, kuvoDeliveryComment,
                masterDbId, masterContentId, analysisDataFilePath, analysedBits, contentLink,
                hasModified, cueUpdateCount, analysisDataUpdateCount, informationUpdateCount
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
                ?9, ?10, NULL, ?11, NULL,
                ?12, ?13, ?14, ?15, ?16, NULL,
                ?17, ?18, ?19, NULL, ?20, ?20,
                ?21, ?22, ?23, ?24, ?25, ?26, ?27, '',
                ?28, ?29, 0, '',
                1, ?1, ?30, 7, ?1,
                0, 1, 1, 1
            )",
            params![
                i64::from(t.id),
                t.title,
                t.title.to_uppercase(),
                t.mix_name,
                i64::from(t.bpm_x100()),
                i64::from(t.duration_secs),
                i64::from(t.track_number),
                i64::from(t.disc_number),
                opt_id(aid),
                opt_id(remix_id),
                opt_id(comp_id),
                opt_id(albid),
                opt_id(gid),
                opt_id(lid),
                opt_id(kid),
                opt_id(col_id),
                t.comment,
                i64::from(t.rating.min(5)),
                i64::from(t.year),
                t.date_added,
                paths.usb_audio_path,
                paths.usb_file_name,
                t.file_size as i64,
                i64::from(t.format.pdb_file_type_code()),
                i64::from(t.bitrate_kbps.max(320)),
                i64::from(t.bit_depth.max(16)),
                i64::from(t.sample_rate.max(44_100)),
                i64::from(t.play_count),
                i64::from(t.autoload_hotcues),
                paths.usb_anlz_dat_path,
            ],
        )?;

        for cue in &t.cues {
            let kind = i64::from(cue.hot_cue); // 0 = memory cue, 1..8 = hot cue A..H
            let in_usec = i64::from(cue.time_ms) * 1000;
            let out_usec = if cue.is_loop {
                cue.loop_end_ms.map(|ms| i64::from(ms) * 1000)
            } else {
                None
            };
            let in_150 = (i64::from(cue.time_ms) * 150) / 1000;
            let out_150 = out_usec.map(|u| (u * 150) / 1_000_000);
            tx.execute(
                "INSERT INTO cue (
                    cue_id, content_id, kind, colorTableIndex, cueComment, isActiveLoop,
                    beatLoopNumerator, beatLoopDenominator, inUsec, outUsec,
                    in150FramePerSec, out150FramePerSec
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![
                    next_cue_id,
                    i64::from(t.id),
                    kind,
                    i64::from(cue.color as u8),
                    cue.comment,
                    i64::from(cue.is_active_loop),
                    i64::from(cue.loop_numerator),
                    i64::from(cue.loop_denominator),
                    in_usec,
                    out_usec,
                    in_150,
                    out_150,
                ],
            )?;
            next_cue_id += 1;
        }

        for raw_tag in &t.tags {
            if let Some(&tid) = tag_ids.get(raw_tag.trim()) {
                tx.execute(
                    "INSERT INTO myTag_content (myTag_id, content_id) VALUES (?1, ?2)",
                    params![tid, i64::from(t.id)],
                )?;
            }
        }
    }

    // 6. Playlists & Folders
    for node in &snapshot.playlists {
        let parent: Option<i64> = if node.parent_id == 0 {
            None
        } else {
            Some(i64::from(node.parent_id))
        };
        let attr: i64 = if node.is_folder { 1 } else { 0 };
        tx.execute(
            "INSERT INTO playlist (playlist_id, sequenceNo, name, image_id, attribute, playlist_id_parent)
             VALUES (?1, ?2, ?3, NULL, ?4, ?5)",
            params![
                i64::from(node.id),
                i64::from(node.sort_order),
                node.name,
                attr,
                parent,
            ],
        )?;
        if !node.is_folder {
            for (idx, &tid) in node.track_ids.iter().enumerate() {
                tx.execute(
                    "INSERT INTO playlist_content (playlist_id, content_id, sequenceNo)
                     VALUES (?1, ?2, ?3)",
                    params![i64::from(node.id), i64::from(tid), (idx + 1) as i64],
                )?;
            }
        }
    }

    // 7. Proven Track-Pair Links (`recommendedLike` = CDJ / XDJ-AZ / CDJ-3000X Matching Tracks)
    let exported_ids: std::collections::HashSet<u32> =
        snapshot.tracks.iter().map(|t| t.id).collect();
    for pair in &snapshot.track_matches {
        if pair.track_a_id != pair.track_b_id
            && exported_ids.contains(&pair.track_a_id)
            && exported_ids.contains(&pair.track_b_id)
        {
            for (c1, c2) in [
                (pair.track_a_id, pair.track_b_id),
                (pair.track_b_id, pair.track_a_id),
            ] {
                tx.execute(
                    "INSERT INTO recommendedLike (content_id_1, content_id_2, rating, createdDate)
                     VALUES (?1, ?2, 1, 20261225)",
                    params![i64::from(c1), i64::from(c2)],
                )?;
            }
        }
    }

    tx.commit()?;
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OneLibVerificationReport {
    pub integrity_ok: bool,
    pub track_count: usize,
    pub playlist_count: usize,
    pub cue_count: usize,
    pub encrypted_header_verified: bool,
}

/// Opens `exportLibrary.db` from cold storage using SQLCipher-4 decryption,
/// verifies raw bytes are AES-256 encrypted (NOT plain SQLite!), runs `PRAGMA integrity_check`,
/// and validates relational counts.
pub fn verify_onelibrary_db(
    db_path: &Path,
    expected_tracks: usize,
    expected_playlists: usize,
) -> Result<OneLibVerificationReport> {
    let raw_header = std::fs::read(db_path)?;
    if raw_header.len() < 16 {
        return Err(OneLibError::VerificationFailed("Database file < 16 bytes".into()));
    }
    let encrypted_header_verified = !raw_header.starts_with(b"SQLite format 3");
    if !encrypted_header_verified {
        return Err(OneLibError::VerificationFailed(
            "exportLibrary.db is plaintext SQLite instead of SQLCipher-4 encrypted!".into(),
        ));
    }

    let key = derive_onelibrary_key()?;
    let conn = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    configure_sqlcipher(&conn, &key)?;

    let integrity: String = conn.query_row("PRAGMA integrity_check;", [], |r| r.get(0))?;
    if integrity.to_lowercase() != "ok" {
        return Err(OneLibError::VerificationFailed(format!(
            "SQLite integrity_check failed: {integrity}"
        )));
    }

    let track_count: i64 = conn.query_row("SELECT COUNT(*) FROM content", [], |r| r.get(0))?;
    let playlist_count: i64 = conn.query_row("SELECT COUNT(*) FROM playlist", [], |r| r.get(0))?;
    let cue_count: i64 = conn.query_row("SELECT COUNT(*) FROM cue", [], |r| r.get(0))?;

    if track_count as usize != expected_tracks {
        return Err(OneLibError::VerificationFailed(format!(
            "OneLibrary track count mismatch: expected {expected_tracks}, got {track_count}"
        )));
    }
    if playlist_count as usize != expected_playlists {
        return Err(OneLibError::VerificationFailed(format!(
            "OneLibrary playlist count mismatch: expected {expected_playlists}, got {playlist_count}"
        )));
    }

    Ok(OneLibVerificationReport {
        integrity_ok: true,
        track_count: track_count as usize,
        playlist_count: playlist_count as usize,
        cue_count: cue_count as usize,
        encrypted_header_verified,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use ferrite_types::{CdjaudioFormat, CuePoint, MusicalKey, PlaylistNode, Track};

    #[test]
    fn test_sqlcipher_key_derivation_and_fixture_compatibility() {
        let key = derive_onelibrary_key().expect("derive SQLCipher key");
        assert!(key.starts_with("r8gd"));

        // If the real Rekordbox OneLibrary fixture was downloaded during spec verification,
        // prove our SQLCipher 4 configuration decrypts and queries a real Rekordbox exportLibrary.db!
        let fixture = Path::new(
            "/Users/antonpokorny/.gemini/antigravity/brain/5965b133-997e-49ac-aa15-b765aebcc676/scratch/specs/test-onelibrary.db",
        );
        if fixture.exists() {
            let conn = Connection::open_with_flags(fixture, OpenFlags::SQLITE_OPEN_READ_ONLY)
                .expect("open fixture");
            configure_sqlcipher(&conn, &key).expect("configure sqlcipher");
            let count: i64 = conn
                .query_row("SELECT COUNT(*) FROM content", [], |r| r.get(0))
                .expect("decrypt real Rekordbox OneLibrary fixture");
            assert!(count >= 0);
        }
    }

    #[test]
    fn test_compile_and_verify_encrypted_onelibrary() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("exportLibrary.db");

        let snap = ExportSnapshot {
            device_name: "FERRITE-AZ".into(),
            export_date: "2026-12-24".into(),
            tracks: vec![Track {
                id: 1,
                title: "Acid Phase".into(),
                artist: " Emmanuel Top ".trim().into(),
                album: "Release".into(),
                remixer: String::new(),
                label: "Attack Records".into(),
                composer: String::new(),
                genre: "Acid Techno".into(),
                comment: "303".into(),
                mix_name: "Original".into(),
                source_path: "/Music/acid.wav".into(),
                file_name: "acid.wav".into(),
                file_size: 32_000_000,
                format: CdjaudioFormat::Wav,
                bpm: 135.0,
                first_beat_ms: 0,
                key: MusicalKey::parse("4A"),
                duration_secs: 310,
                sample_rate: 44_100,
                bit_depth: 16,
                bitrate_kbps: 1411,
                rating: 5,
                color: TrackColor::Yellow,
                track_number: 1,
                disc_number: 1,
                year: 1994,
                play_count: 12,
                autoload_hotcues: true,
                date_added: "2026-12-24".into(),
                lufs: -8.5,
                content_hash: "h1".into(),
                cues: vec![CuePoint {
                    id: 1,
                    hot_cue: 1,
                    is_loop: false,
                    is_active_loop: false,
                    time_ms: 16_000,
                    loop_end_ms: None,
                    comment: "303 IN".into(),
                    color: TrackColor::Yellow,
                    loop_numerator: 0,
                    loop_denominator: 0,
                }],
                beat_grid: vec![],
                waveform: None,
                tags: vec!["Peak".into(), "303".into()],
            }],
            playlists: vec![PlaylistNode {
                id: 1,
                parent_id: 0,
                name: "90s Acid".into(),
                is_folder: false,
                sort_order: 1,
                track_ids: vec![1],
                smart_rule: None,
            }],
            track_matches: vec![],
        };

        compile_onelibrary_db(&db_path, &snap, &BTreeMap::new()).expect("compile OneLibrary");
        let report = verify_onelibrary_db(&db_path, 1, 1).expect("verify OneLibrary");
        assert!(report.encrypted_header_verified);
        assert_eq!(report.track_count, 1);
        assert_eq!(report.cue_count, 1);
    }
}
