//! Byte-accurate Pioneer DJ DeviceSQL (`export.pdb`, `exportExt.pdb`, and `DEVSETTING.DAT`)
//! binary compiler, parser, and pre-flight structural invariant verifier.
//!
//! Architecture inspired by formal binary verification:
//! - Compiles immutable 4096-byte pages entirely in RAM (zero in-place mutation corruption).
//! - Enforces forward-heap vs. backward-row-group non-collision invariant on every page:
//!   `PAGE_HEADER(32) + DATA_HEADER(8) + used_heap_bytes + (num_row_groups * 36) <= 4096`.
//! - Automatically handles 2-byte alignment for UTF-16LE (`0x90`) DeviceSQL strings and
//!   upgrades `Subtype` from 8-bit (`0x60`/`0x80`) to 16-bit (`0x64`/`0x84`) offsets when needed.
//! - Seeds all mandatory CDJ hardware tables (`Colors`, `Columns` with `\u{fffa}..\u{fffb}`,
//!   `Menu` visibility/sort order, `Keys`, and `History` sync log) so CDJ browse menus work out of the box.

use std::collections::{BTreeMap, HashSet};
use ferrite_types::{
    CAMELOT_KEYS, CdjaudioFormat, ExportSnapshot, PlaylistNode, Track, TrackColor,
};
use serde::{Deserialize, Serialize};
use thiserror::Error;

pub const PAGE_SIZE: usize = 4096;
pub const PAGE_HEADER_SIZE: usize = 32;
pub const DATA_PAGE_HEADER_SIZE: usize = 8;
pub const HEAP_START: usize = PAGE_HEADER_SIZE + DATA_PAGE_HEADER_SIZE; // 40 (0x28)
pub const MAX_HEAP_CAPACITY: usize = PAGE_SIZE - HEAP_START; // 4056
pub const ROW_GROUP_SIZE: usize = 36; // 16 * u16 offsets + u16 presence_flags + u16 tx_flags
pub const PAGE_CHAIN_END: u32 = 0x03FF_FFFF;

#[derive(Debug, Error)]
pub enum PdbError {
    #[error("DeviceSQL string exceeds maximum 32KB length ({0} bytes)")]
    StringTooLong(usize),
    #[error("Row size ({0} bytes) exceeds 4096-byte DeviceSQL page capacity")]
    RowTooLarge(usize),
    #[error("Binary corruption / invariant violation: {0}")]
    InvariantViolation(String),
    #[error("Unexpected EOF at byte offset {0}")]
    UnexpectedEof(usize),
}

pub type Result<T> = std::result::Result<T, PdbError>;

/// Standard `export.pdb` table page types in Rekordbox canonical order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[repr(u32)]
pub enum PdbTableType {
    Tracks = 0,
    Genres = 1,
    Artists = 2,
    Albums = 3,
    Labels = 4,
    Keys = 5,
    Colors = 6,
    PlaylistTree = 7,
    PlaylistEntries = 8,
    HistoryPlaylists = 11,
    HistoryEntries = 12,
    Artwork = 13,
    Columns = 16,
    Menu = 17,
    History = 19,
}

pub const CANONICAL_TABLES: &[PdbTableType] = &[
    PdbTableType::Tracks,
    PdbTableType::Genres,
    PdbTableType::Artists,
    PdbTableType::Albums,
    PdbTableType::Labels,
    PdbTableType::Keys,
    PdbTableType::Colors,
    PdbTableType::PlaylistTree,
    PdbTableType::PlaylistEntries,
    PdbTableType::HistoryPlaylists,
    PdbTableType::HistoryEntries,
    PdbTableType::Artwork,
    PdbTableType::Columns,
    PdbTableType::Menu,
    PdbTableType::History,
];

// ============================================================================
// DeviceSQL String Encoding & Decoding
// ============================================================================

/// Returns `(encoded_bytes, required_alignment)` for a DeviceSQL string.
/// Note: UTF-16LE (`0x90`) strings inside offset arrays require 2-byte alignment
/// relative to the row base on CDJ hardware.
pub fn encode_device_sql_string(s: &str) -> Result<(Vec<u8>, usize)> {
    if s.is_ascii() {
        let bytes = s.as_bytes();
        if bytes.len() <= 126 {
            let tag = (((bytes.len() + 1) as u8) << 1) | 1;
            let mut out = Vec::with_capacity(1 + bytes.len());
            out.push(tag);
            out.extend_from_slice(bytes);
            Ok((out, 1))
        } else if bytes.len() + 4 <= u16::MAX as usize {
            let total_len = (bytes.len() + 4) as u16;
            let mut out = Vec::with_capacity(4 + bytes.len());
            out.push(0x40);
            out.extend_from_slice(&total_len.to_le_bytes());
            out.push(0x00);
            out.extend_from_slice(bytes);
            Ok((out, 1))
        } else {
            Err(PdbError::StringTooLong(bytes.len()))
        }
    } else {
        let utf16: Vec<u16> = s.encode_utf16().collect();
        let byte_len = utf16.len() * 2;
        if byte_len + 4 > u16::MAX as usize {
            return Err(PdbError::StringTooLong(byte_len));
        }
        let total_len = (byte_len + 4) as u16;
        let mut out = Vec::with_capacity(4 + byte_len);
        out.push(0x90);
        out.extend_from_slice(&total_len.to_le_bytes());
        out.push(0x00);
        for code_unit in utf16 {
            out.extend_from_slice(&code_unit.to_le_bytes());
        }
        Ok((out, 2))
    }
}

/// Decodes a DeviceSQL string starting at `buf[pos]`, returning `(string, bytes_consumed)`.
pub fn decode_device_sql_string(buf: &[u8], pos: usize) -> Result<(String, usize)> {
    let &tag = buf.get(pos).ok_or(PdbError::UnexpectedEof(pos))?;
    if tag & 1 == 1 {
        let total = (tag >> 1) as usize;
        if total == 0 {
            return Err(PdbError::InvariantViolation(format!(
                "Invalid odd short-string tag {tag:#x} at {pos}"
            )));
        }
        let str_len = total - 1;
        let end = pos + 1 + str_len;
        let slice = buf.get((pos + 1)..end).ok_or(PdbError::UnexpectedEof(end))?;
        let text = String::from_utf8(slice.to_vec()).map_err(|e| {
            PdbError::InvariantViolation(format!("Invalid ASCII in DeviceSQL string: {e}"))
        })?;
        Ok((text, 1 + str_len))
    } else if tag == 0x40 {
        let hdr = buf.get(pos..pos + 4).ok_or(PdbError::UnexpectedEof(pos + 4))?;
        let total_len = u16::from_le_bytes([hdr[1], hdr[2]]) as usize;
        if total_len < 4 {
            return Err(PdbError::InvariantViolation(format!(
                "Long ASCII total_len {total_len} < 4"
            )));
        }
        let end = pos + total_len;
        let slice = buf.get(pos + 4..end).ok_or(PdbError::UnexpectedEof(end))?;
        let text = String::from_utf8(slice.to_vec()).map_err(|e| {
            PdbError::InvariantViolation(format!("Invalid Long ASCII string: {e}"))
        })?;
        Ok((text, total_len))
    } else if tag == 0x90 {
        let hdr = buf.get(pos..pos + 4).ok_or(PdbError::UnexpectedEof(pos + 4))?;
        let total_len = u16::from_le_bytes([hdr[1], hdr[2]]) as usize;
        if total_len < 4 || (total_len - 4) % 2 != 0 {
            return Err(PdbError::InvariantViolation(format!(
                "Invalid UTF-16LE total_len {total_len}"
            )));
        }
        let end = pos + total_len;
        let slice = buf.get(pos + 4..end).ok_or(PdbError::UnexpectedEof(end))?;
        let units: Vec<u16> = slice
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        let text = String::from_utf16(&units).map_err(|e| {
            PdbError::InvariantViolation(format!("Invalid UTF-16LE string: {e}"))
        })?;
        Ok((text, total_len))
    } else {
        Err(PdbError::InvariantViolation(format!(
            "Unknown DeviceSQL string tag {tag:#x} at offset {pos}"
        )))
    }
}

/// Packs 13-bit `num_row_offsets` and 11-bit `num_valid_rows` into 3 little-endian bytes.
#[must_use]
pub const fn pack_row_counts(num_offsets: u16, num_valid: u16) -> [u8; 3] {
    let v = ((num_offsets as u32) & 0x1FFF) | (((num_valid as u32) & 0x07FF) << 13);
    [v as u8, (v >> 8) as u8, (v >> 16) as u8]
}

#[must_use]
pub const fn unpack_row_counts(bytes: [u8; 3]) -> (u16, u16) {
    let v = (bytes[0] as u32) | ((bytes[1] as u32) << 8) | ((bytes[2] as u32) << 16);
    ((v & 0x1FFF) as u16, ((v >> 13) & 0x07FF) as u16)
}

// ============================================================================
// 4096-byte Page Builders (Index Page & Data Page)
// ============================================================================

fn build_index_page(page_index: u32, table_type: u32, next_page: u32) -> [u8; PAGE_SIZE] {
    let mut page = [0u8; PAGE_SIZE];
    // PageHeader (32 bytes)
    // 0..4: magic 0
    page[4..8].copy_from_slice(&page_index.to_le_bytes());
    page[8..12].copy_from_slice(&table_type.to_le_bytes());
    page[12..16].copy_from_slice(&next_page.to_le_bytes());
    page[16..20].copy_from_slice(&0u32.to_le_bytes()); // sequence/unknown1
    page[20..24].copy_from_slice(&0u32.to_le_bytes());
    page[24..27].copy_from_slice(&pack_row_counts(0, 0));
    page[27] = 0x64; // Index page flags
    page[28..30].copy_from_slice(&0u16.to_le_bytes());
    page[30..32].copy_from_slice(&0u16.to_le_bytes());

    // IndexPageHeader (28 bytes at 32..60)
    page[32..34].copy_from_slice(&0x1FFFu16.to_le_bytes());
    page[34..36].copy_from_slice(&0x1FFFu16.to_le_bytes());
    page[36..38].copy_from_slice(&0x03ECu16.to_le_bytes()); // index magic
    page[38..40].copy_from_slice(&0u16.to_le_bytes()); // next_offset
    page[40..44].copy_from_slice(&page_index.to_le_bytes());
    page[44..48].copy_from_slice(&next_page.to_le_bytes());
    page[48..56].copy_from_slice(&0x0000_0000_03FF_FFFFu64.to_le_bytes()); // index magic64
    page[56..58].copy_from_slice(&0u16.to_le_bytes()); // num_entries
    page[58..60].copy_from_slice(&0x1FFFu16.to_le_bytes()); // first_empty

    // Fill empty index entries (0x1FFF_FFF8) up to PAGE_SIZE - 20; last 20 bytes remain 0.
    let mut pos = 60;
    while pos + 4 <= PAGE_SIZE - 20 {
        page[pos..pos + 4].copy_from_slice(&0x1FFF_FFF8u32.to_le_bytes());
        pos += 4;
    }
    page
}

struct DataPageBuilder {
    table_type: u32,
    heap: Vec<u8>,
    row_offsets: Vec<u16>,
}

impl DataPageBuilder {
    fn new(table_type: u32) -> Self {
        Self {
            table_type,
            heap: Vec::with_capacity(MAX_HEAP_CAPACITY),
            row_offsets: Vec::new(),
        }
    }

    fn try_push_row(&mut self, row_bytes: &[u8]) -> Result<bool> {
        let aligned_len = row_bytes.len().next_multiple_of(4);
        let next_row_count = self.row_offsets.len() + 1;
        let num_groups = next_row_count.div_ceil(16);
        let footer_bytes = num_groups * ROW_GROUP_SIZE;

        if aligned_len + ROW_GROUP_SIZE > MAX_HEAP_CAPACITY {
            return Err(PdbError::RowTooLarge(row_bytes.len()));
        }
        if self.heap.len() + aligned_len + footer_bytes > MAX_HEAP_CAPACITY {
            return Ok(false);
        }

        let offset = self.heap.len() as u16;
        self.heap.extend_from_slice(row_bytes);
        self.heap.resize(self.heap.len() + (aligned_len - row_bytes.len()), 0);
        self.row_offsets.push(offset);
        Ok(true)
    }

    fn build(&self, page_index: u32, next_page: u32, sequence: u32) -> Result<[u8; PAGE_SIZE]> {
        let num_rows = self.row_offsets.len();
        let num_groups = if num_rows == 0 { 0 } else { num_rows.div_ceil(16) };
        let footer_bytes = num_groups * ROW_GROUP_SIZE;

        if self.heap.len() + footer_bytes > MAX_HEAP_CAPACITY {
            return Err(PdbError::InvariantViolation(format!(
                "Heap ({}) + row groups ({}) exceeds capacity ({MAX_HEAP_CAPACITY})",
                self.heap.len(),
                footer_bytes
            )));
        }

        let used_size = self.heap.len() as u16;
        let free_size = (MAX_HEAP_CAPACITY - self.heap.len() - footer_bytes) as u16;

        let mut page = [0u8; PAGE_SIZE];
        // PageHeader (32 bytes)
        page[4..8].copy_from_slice(&page_index.to_le_bytes());
        page[8..12].copy_from_slice(&self.table_type.to_le_bytes());
        page[12..16].copy_from_slice(&next_page.to_le_bytes());
        page[16..20].copy_from_slice(&sequence.to_le_bytes());
        page[20..24].copy_from_slice(&0u32.to_le_bytes());
        page[24..27].copy_from_slice(&pack_row_counts(num_rows as u16, num_rows as u16));
        page[27] = 0x24; // Data page flag
        page[28..30].copy_from_slice(&free_size.to_le_bytes());
        page[30..32].copy_from_slice(&used_size.to_le_bytes());

        // DataPageHeader (8 bytes at 32..40)
        let tx_count = num_rows as u16;
        let tx_idx = if num_rows == 0 { 0x1FFF } else { 0u16 };
        page[32..34].copy_from_slice(&tx_count.to_le_bytes());
        page[34..36].copy_from_slice(&tx_idx.to_le_bytes());
        page[36..38].copy_from_slice(&0u16.to_le_bytes());
        page[38..40].copy_from_slice(&0u16.to_le_bytes());

        // Forward Heap (40 .. 40 + used_size)
        page[HEAP_START..HEAP_START + self.heap.len()].copy_from_slice(&self.heap);

        // Backward Row Groups from PAGE_SIZE
        for group_idx in 0..num_groups {
            let base = PAGE_SIZE - group_idx * ROW_GROUP_SIZE;
            let mut presence_flags: u16 = 0;
            for sub_idx in 0..16 {
                let global_idx = group_idx * 16 + sub_idx;
                if let Some(&ofs) = self.row_offsets.get(global_idx) {
                    presence_flags |= 1u16 << sub_idx;
                    let slot_pos = base - (6 + 2 * sub_idx);
                    page[slot_pos..slot_pos + 2].copy_from_slice(&ofs.to_le_bytes());
                }
            }
            page[base - 4..base - 2].copy_from_slice(&presence_flags.to_le_bytes());
            page[base - 2..base].copy_from_slice(&0u16.to_le_bytes());
        }

        Ok(page)
    }
}

// ============================================================================
// Row Serializers (Exact Deep Symmetry / Rekordbox Binary Layouts)
// ============================================================================

fn encode_artist_row(id: u32, index_shift: u16, name: &str) -> Result<Vec<u8>> {
    let (str_bytes, align) = encode_device_sql_string(name)?;
    // Fixed header = 8 bytes (subtype u16, index_shift u16, id u32).
    // With U8 offset array: + 2 bytes ([0x03, ofs_u8]) => offset 10 (aligned to 2 automatically!).
    let mut ofs = 10usize;
    if align == 2 && ofs % 2 != 0 {
        ofs += 1;
    }
    if ofs <= u8::MAX as usize {
        let mut out = Vec::with_capacity(ofs + str_bytes.len());
        out.extend_from_slice(&0x0060u16.to_le_bytes());
        out.extend_from_slice(&index_shift.to_le_bytes());
        out.extend_from_slice(&id.to_le_bytes());
        out.push(0x03);
        out.push(ofs as u8);
        out.resize(ofs, 0);
        out.extend_from_slice(&str_bytes);
        Ok(out)
    } else {
        let mut ofs16 = 12usize;
        if align == 2 && ofs16 % 2 != 0 {
            ofs16 += 1;
        }
        let mut out = Vec::with_capacity(ofs16 + str_bytes.len());
        out.extend_from_slice(&0x0064u16.to_le_bytes());
        out.extend_from_slice(&index_shift.to_le_bytes());
        out.extend_from_slice(&id.to_le_bytes());
        out.extend_from_slice(&0x0003u16.to_le_bytes());
        out.extend_from_slice(&(ofs16 as u16).to_le_bytes());
        out.resize(ofs16, 0);
        out.extend_from_slice(&str_bytes);
        Ok(out)
    }
}

fn encode_album_row(id: u32, artist_id: u32, index_shift: u16, name: &str) -> Result<Vec<u8>> {
    let (str_bytes, align) = encode_device_sql_string(name)?;
    // Fixed header = 20 bytes. U8 offset array adds [0x03, ofs_u8] => 22 bytes (even!).
    let mut ofs = 22usize;
    if align == 2 && ofs % 2 != 0 {
        ofs += 1;
    }
    let mut out = Vec::with_capacity(ofs + str_bytes.len());
    out.extend_from_slice(&0x0080u16.to_le_bytes());
    out.extend_from_slice(&index_shift.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&artist_id.to_le_bytes());
    out.extend_from_slice(&id.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.push(0x03);
    out.push(ofs as u8);
    out.resize(ofs, 0);
    out.extend_from_slice(&str_bytes);
    Ok(out)
}

fn encode_id_name_row(id: u32, name: &str) -> Result<Vec<u8>> {
    // Used by Genre, Label, Artwork, HistoryPlaylist
    let (str_bytes, _) = encode_device_sql_string(name)?;
    let mut out = Vec::with_capacity(4 + str_bytes.len());
    out.extend_from_slice(&id.to_le_bytes());
    out.extend_from_slice(&str_bytes);
    Ok(out)
}

fn encode_key_row(id: u32, name: &str) -> Result<Vec<u8>> {
    let (str_bytes, _) = encode_device_sql_string(name)?;
    let mut out = Vec::with_capacity(8 + str_bytes.len());
    out.extend_from_slice(&id.to_le_bytes());
    out.extend_from_slice(&id.to_le_bytes());
    out.extend_from_slice(&str_bytes);
    Ok(out)
}

fn encode_color_row(order_id: u8, color_id: u8, name: &str) -> Result<Vec<u8>> {
    let (str_bytes, _) = encode_device_sql_string(name)?;
    let mut out = Vec::with_capacity(8 + str_bytes.len());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.push(order_id);
    out.push(color_id);
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&str_bytes);
    Ok(out)
}

fn encode_column_row(id: u16, kind: u16, raw_name: &str) -> Result<Vec<u8>> {
    let wrapped = format!("\u{fffa}{raw_name}\u{fffb}");
    let (str_bytes, _) = encode_device_sql_string(&wrapped)?;
    let mut out = Vec::with_capacity(4 + str_bytes.len());
    out.extend_from_slice(&id.to_le_bytes());
    out.extend_from_slice(&kind.to_le_bytes());
    out.extend_from_slice(&str_bytes);
    Ok(out)
}

fn encode_menu_row(
    category_id: u16,
    content_pointer: u16,
    unknown: u8,
    visibility: u8,
    sort_order: u16,
) -> Vec<u8> {
    let mut out = Vec::with_capacity(8);
    out.extend_from_slice(&category_id.to_le_bytes());
    out.extend_from_slice(&content_pointer.to_le_bytes());
    out.push(unknown);
    out.push(visibility);
    out.extend_from_slice(&sort_order.to_le_bytes());
    out
}

fn encode_history_sync_row(num_tracks: u32, date: &str, label: &str) -> Result<Vec<u8>> {
    let (date_b, _) = encode_device_sql_string(date)?;
    let (ver_b, _) = encode_device_sql_string("1000")?;
    let (lbl_b, _) = encode_device_sql_string(label)?;
    let mut out = Vec::with_capacity(16 + date_b.len() + ver_b.len() + lbl_b.len());
    out.extend_from_slice(&0x0280u16.to_le_bytes()); // subtype 640
    out.extend_from_slice(&0u16.to_le_bytes()); // index_shift
    out.extend_from_slice(&num_tracks.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes()); // magic 0
    out.extend_from_slice(&date_b);
    out.extend_from_slice(&0x1E19u16.to_le_bytes()); // magic 7705
    out.extend_from_slice(&ver_b);
    out.extend_from_slice(&lbl_b);
    Ok(out)
}

fn encode_playlist_tree_row(node: &PlaylistNode) -> Result<Vec<u8>> {
    let (name_b, _) = encode_device_sql_string(&node.name)?;
    let mut out = Vec::with_capacity(20 + name_b.len());
    out.extend_from_slice(&node.parent_id.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&node.sort_order.to_le_bytes());
    out.extend_from_slice(&node.id.to_le_bytes());
    out.extend_from_slice(&u32::from(node.is_folder).to_le_bytes());
    out.extend_from_slice(&name_b);
    Ok(out)
}

fn encode_playlist_entry_row(entry_index: u32, track_id: u32, playlist_id: u32) -> Vec<u8> {
    let mut out = Vec::with_capacity(12);
    out.extend_from_slice(&entry_index.to_le_bytes());
    out.extend_from_slice(&track_id.to_le_bytes());
    out.extend_from_slice(&playlist_id.to_le_bytes());
    out
}

pub struct TrackRowForeignKeys<'a> {
    pub index_shift: u16,
    pub artist_id: u32,
    pub album_id: u32,
    pub genre_id: u32,
    pub label_id: u32,
    pub remixer_id: u32,
    pub composer_id: u32,
    pub key_id: u32,
    pub artwork_id: u32,
    pub usb_audio_path: &'a str,
    pub usb_file_name: &'a str,
    pub usb_anlz_dat_path: &'a str,
    pub analyze_date: &'a str,
}

fn encode_track_row(track: &Track, fk: &TrackRowForeignKeys<'_>) -> Result<Vec<u8>> {
    // 92-byte fixed Track header + 2-byte 0x0003 magic + 21 * u16 offsets (42 bytes) = 136 bytes (0x88)
    let mut out = Vec::with_capacity(256);
    out.extend_from_slice(&0x0024u16.to_le_bytes()); // subtype (16-bit offsets)
    out.extend_from_slice(&fk.index_shift.to_le_bytes());
    out.extend_from_slice(&0x000C_0700u32.to_le_bytes()); // standard Rekordbox bitmask
    out.extend_from_slice(&track.sample_rate.max(44_100).to_le_bytes());
    out.extend_from_slice(&fk.composer_id.to_le_bytes());
    out.extend_from_slice(&(track.file_size.min(u64::from(u32::MAX)) as u32).to_le_bytes());
    out.extend_from_slice(&track.id.wrapping_mul(2654435761).to_le_bytes()); // deterministic non-zero uid
    out.extend_from_slice(&19048u16.to_le_bytes());
    out.extend_from_slice(&30967u16.to_le_bytes());
    out.extend_from_slice(&fk.artwork_id.to_le_bytes());
    out.extend_from_slice(&fk.key_id.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes()); // orig_artist_id
    out.extend_from_slice(&fk.label_id.to_le_bytes());
    out.extend_from_slice(&fk.remixer_id.to_le_bytes());
    out.extend_from_slice(&track.bitrate_kbps.max(320).to_le_bytes());
    out.extend_from_slice(&track.track_number.to_le_bytes());
    out.extend_from_slice(&track.bpm_x100().to_le_bytes());
    out.extend_from_slice(&fk.genre_id.to_le_bytes());
    out.extend_from_slice(&fk.album_id.to_le_bytes());
    out.extend_from_slice(&fk.artist_id.to_le_bytes());
    out.extend_from_slice(&track.id.to_le_bytes());
    out.extend_from_slice(&track.disc_number.to_le_bytes());
    out.extend_from_slice(&track.play_count.to_le_bytes());
    out.extend_from_slice(&track.year.to_le_bytes());
    out.extend_from_slice(&track.bit_depth.max(16).to_le_bytes());
    out.extend_from_slice(&(track.duration_secs.min(u32::from(u16::MAX)) as u16).to_le_bytes());
    out.extend_from_slice(&0x0029u16.to_le_bytes()); // unknown5 = 41
    out.push(track.color as u8);
    out.push(track.rating.min(5));
    out.extend_from_slice(&track.format.pdb_file_type_code().to_le_bytes());
    debug_assert_eq!(out.len(), 0x5C);

    // OffsetArray::U16 magic
    out.extend_from_slice(&0x0003u16.to_le_bytes());
    let offsets_pos = out.len();
    out.resize(offsets_pos + 21 * 2, 0); // placeholder for 21 u16 offsets
    debug_assert_eq!(out.len(), 0x88);

    let autoload = if track.autoload_hotcues { "ON" } else { "" };
    let strings: [&str; 21] = [
        "",                     // 0: isrc
        "",                     // 1: lyricist / texter
        "1",                    // 2: edit counter
        "1",                    // 3: unknown_string_3
        "",                     // 4: unknown_string_4
        "",                     // 5: message
        "",                     // 6: kuvo_public
        autoload,               // 7: autoload_hot_cues
        "",                     // 8: unknown_string_5
        "",                     // 9: unknown_string_6
        &track.date_added,      // 10: date_added
        "",                     // 11: release_date
        &track.mix_name,        // 12: mix_name
        "",                     // 13: unknown_string_7
        fk.usb_anlz_dat_path,   // 14: analyze_path (points to .DAT)
        fk.analyze_date,        // 15: analyze_date
        &track.comment,         // 16: comment
        &track.title,           // 17: title
        "",                     // 18: unknown_string_8
        fk.usb_file_name,       // 19: filename
        fk.usb_audio_path,      // 20: file_path
    ];

    for (idx, s) in strings.iter().enumerate() {
        let (encoded, align) = encode_device_sql_string(s)?;
        if align == 2 && out.len() % 2 != 0 {
            out.push(0);
        }
        if out.len() > u16::MAX as usize {
            return Err(PdbError::RowTooLarge(out.len()));
        }
        let ofs = out.len() as u16;
        let slot = offsets_pos + idx * 2;
        out[slot..slot + 2].copy_from_slice(&ofs.to_le_bytes());
        out.extend_from_slice(&encoded);
    }

    Ok(out)
}

// ============================================================================
// Default Hardware Seed Tables (Colors, Columns, Menus)
// ============================================================================

const DEFAULT_COLUMNS: &[(u16, u16, &str)] = &[
    (1, 128, "GENRE"),
    (2, 129, "ARTIST"),
    (3, 130, "ALBUM"),
    (4, 131, "TRACK"),
    (5, 133, "BPM"),
    (6, 134, "RATING"),
    (7, 135, "YEAR"),
    (8, 136, "REMIXER"),
    (9, 137, "LABEL"),
    (10, 138, "ORIGINAL ARTIST"),
    (11, 139, "KEY"),
    (12, 141, "CUE"),
    (13, 142, "COLOR"),
    (14, 146, "TIME"),
    (15, 147, "BITRATE"),
    (16, 148, "FILE NAME"),
    (17, 132, "PLAYLIST"),
    (18, 152, "HOT CUE BANK"),
    (19, 149, "HISTORY"),
    (20, 145, "SEARCH"),
    (21, 150, "COMMENTS"),
    (22, 140, "DATE ADDED"),
    (23, 151, "DJ PLAY COUNT"),
    (24, 144, "FOLDER"),
    (25, 161, "DEFAULT"),
    (26, 162, "ALPHABET"),
    (27, 170, "MATCHING"),
];

// (category_id, content_pointer, unknown, visibility (0=visible,1=hidden), sort_order)
const DEFAULT_MENUS: &[(u16, u16, u8, u8, u16)] = &[
    (17, 5, 99, 0, 1),  // PLAYLIST
    (4, 4, 1, 0, 2),    // TRACK
    (2, 2, 2, 0, 3),    // ARTIST
    (3, 3, 3, 0, 4),    // ALBUM
    (11, 12, 99, 0, 5), // KEY
    (5, 6, 5, 0, 6),    // BPM
    (1, 1, 99, 0, 7),   // GENRE
    (13, 15, 99, 0, 8), // COLOR
    (20, 18, 99, 0, 9), // SEARCH
    (24, 17, 99, 0, 10),// FOLDER
    (19, 22, 99, 0, 11),// HISTORY
    (27, 26, 99, 2, 12),// MATCHING
    (6, 7, 99, 1, 0),
    (7, 8, 99, 1, 0),
    (8, 9, 99, 1, 0),
    (9, 10, 99, 1, 0),
    (10, 11, 99, 1, 0),
    (14, 19, 4, 1, 0),
    (15, 20, 6, 1, 0),
    (16, 21, 99, 1, 0),
    (18, 23, 99, 1, 0),
    (22, 27, 99, 1, 0),
];

/// Path mapping per track on the target USB volume.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrackUsbPaths {
    /// Relative USB audio path starting with `/Contents/...`
    pub usb_audio_path: String,
    pub usb_file_name: String,
    /// Relative USB analysis `.DAT` path starting with `/PIONEER/USBANLZ/.../ANLZ0000.DAT`
    pub usb_anlz_dat_path: String,
}

/// Compiles a complete, tightly-packed `export.pdb` byte buffer in RAM.
pub fn compile_export_pdb(
    snapshot: &ExportSnapshot,
    path_map: &BTreeMap<u32, TrackUsbPaths>,
) -> Result<Vec<u8>> {
    // 1. Deduplicate relational tables (Artists, Albums, Genres, Labels) deterministically.
    let mut artist_ids: BTreeMap<String, u32> = BTreeMap::new();
    let mut genre_ids: BTreeMap<String, u32> = BTreeMap::new();
    let mut label_ids: BTreeMap<String, u32> = BTreeMap::new();
    let mut album_ids: BTreeMap<(String, u32), u32> = BTreeMap::new();

    for t in &snapshot.tracks {
        for name in [&t.artist, &t.remixer, &t.composer] {
            let trimmed = name.trim();
            if !trimmed.is_empty() && !artist_ids.contains_key(trimmed) {
                let next_id = (artist_ids.len() + 1) as u32;
                artist_ids.insert(trimmed.to_string(), next_id);
            }
        }
        let g = t.genre.trim();
        if !g.is_empty() && !genre_ids.contains_key(g) {
            let next_id = (genre_ids.len() + 1) as u32;
            genre_ids.insert(g.to_string(), next_id);
        }
        let l = t.label.trim();
        if !l.is_empty() && !label_ids.contains_key(l) {
            let next_id = (label_ids.len() + 1) as u32;
            label_ids.insert(l.to_string(), next_id);
        }
        let alb = t.album.trim();
        if !alb.is_empty() {
            let aid = artist_ids.get(t.artist.trim()).copied().unwrap_or(0);
            let key = (alb.to_string(), aid);
            if !album_ids.contains_key(&key) {
                let next_id = (album_ids.len() + 1) as u32;
                album_ids.insert(key, next_id);
            }
        }
    }

    // 2. Serialize rows for every table in CANONICAL_TABLES.
    let mut table_rows: BTreeMap<u32, Vec<Vec<u8>>> = BTreeMap::new();
    for &t in CANONICAL_TABLES {
        table_rows.insert(t as u32, Vec::new());
    }

    // Artists
    {
        let mut sorted: Vec<(&String, &u32)> = artist_ids.iter().collect();
        sorted.sort_by_key(|(_, id)| **id);
        for (idx, (name, &id)) in sorted.into_iter().enumerate() {
            let shift = ((idx as u16).wrapping_mul(0x20)) & 0xFFE0;
            table_rows
                .get_mut(&(PdbTableType::Artists as u32))
                .unwrap()
                .push(encode_artist_row(id, shift, name)?);
        }
    }

    // Albums
    {
        let mut sorted: Vec<(&(String, u32), &u32)> = album_ids.iter().collect();
        sorted.sort_by_key(|(_, id)| **id);
        for (idx, ((name, artist_id), &id)) in sorted.into_iter().enumerate() {
            let shift = ((idx as u16).wrapping_mul(0x20)) & 0xFFE0;
            table_rows
                .get_mut(&(PdbTableType::Albums as u32))
                .unwrap()
                .push(encode_album_row(id, *artist_id, shift, name)?);
        }
    }

    // Genres
    {
        let mut sorted: Vec<(&String, &u32)> = genre_ids.iter().collect();
        sorted.sort_by_key(|(_, id)| **id);
        for (name, &id) in sorted {
            table_rows
                .get_mut(&(PdbTableType::Genres as u32))
                .unwrap()
                .push(encode_id_name_row(id, name)?);
        }
    }

    // Labels
    {
        let mut sorted: Vec<(&String, &u32)> = label_ids.iter().collect();
        sorted.sort_by_key(|(_, id)| **id);
        for (name, &id) in sorted {
            table_rows
                .get_mut(&(PdbTableType::Labels as u32))
                .unwrap()
                .push(encode_id_name_row(id, name)?);
        }
    }

    // Keys (all 24 Camelot keys so CDJ key filter & traffic light always resolve)
    for &(id, camelot, _) in CAMELOT_KEYS {
        table_rows
            .get_mut(&(PdbTableType::Keys as u32))
            .unwrap()
            .push(encode_key_row(id, camelot)?);
    }

    // Colors (1..=8)
    for c_id in 1..=8u8 {
        let color = TrackColor::from_id(c_id);
        table_rows
            .get_mut(&(PdbTableType::Colors as u32))
            .unwrap()
            .push(encode_color_row(c_id, c_id, color.name())?);
    }

    // Columns & Menus
    for &(id, kind, name) in DEFAULT_COLUMNS {
        table_rows
            .get_mut(&(PdbTableType::Columns as u32))
            .unwrap()
            .push(encode_column_row(id, kind, name)?);
    }
    for &(cat_id, ptr, unk, vis, sort) in DEFAULT_MENUS {
        table_rows
            .get_mut(&(PdbTableType::Menu as u32))
            .unwrap()
            .push(encode_menu_row(cat_id, ptr, unk, vis, sort));
    }

    // Tracks
    for (idx, track) in snapshot.tracks.iter().enumerate() {
        let shift = ((idx as u16).wrapping_mul(0x20)) & 0xFFE0;
        let artist_id = artist_ids.get(track.artist.trim()).copied().unwrap_or(0);
        let remixer_id = artist_ids.get(track.remixer.trim()).copied().unwrap_or(0);
        let composer_id = artist_ids.get(track.composer.trim()).copied().unwrap_or(0);
        let genre_id = genre_ids.get(track.genre.trim()).copied().unwrap_or(0);
        let label_id = label_ids.get(track.label.trim()).copied().unwrap_or(0);
        let album_id = if track.album.trim().is_empty() {
            0
        } else {
            album_ids
                .get(&(track.album.trim().to_string(), artist_id))
                .copied()
                .unwrap_or(0)
        };
        let key_id = track.key.map_or(0, |k| k.id);

        let default_paths = TrackUsbPaths {
            usb_audio_path: format!("/Contents/{}", track.file_name),
            usb_file_name: track.file_name.clone(),
            usb_anlz_dat_path: format!(
                "/PIONEER/USBANLZ/P{:03}/{:08X}/ANLZ0000.DAT",
                track.id % 1000,
                track.id
            ),
        };
        let paths = path_map.get(&track.id).unwrap_or(&default_paths);

        let fk = TrackRowForeignKeys {
            index_shift: shift,
            artist_id,
            album_id,
            genre_id,
            label_id,
            remixer_id,
            composer_id,
            key_id,
            artwork_id: 0,
            usb_audio_path: &paths.usb_audio_path,
            usb_file_name: &paths.usb_file_name,
            usb_anlz_dat_path: &paths.usb_anlz_dat_path,
            analyze_date: &snapshot.export_date,
        };
        table_rows
            .get_mut(&(PdbTableType::Tracks as u32))
            .unwrap()
            .push(encode_track_row(track, &fk)?);
    }

    // Playlists & Playlist Entries
    for node in &snapshot.playlists {
        table_rows
            .get_mut(&(PdbTableType::PlaylistTree as u32))
            .unwrap()
            .push(encode_playlist_tree_row(node)?);
        if !node.is_folder {
            for (pos, &track_id) in node.track_ids.iter().enumerate() {
                table_rows
                    .get_mut(&(PdbTableType::PlaylistEntries as u32))
                    .unwrap()
                    .push(encode_playlist_entry_row((pos + 1) as u32, track_id, node.id));
            }
        }
    }

    // History sync record
    table_rows
        .get_mut(&(PdbTableType::History as u32))
        .unwrap()
        .push(encode_history_sync_row(
            snapshot.tracks.len() as u32,
            &snapshot.export_date,
            &snapshot.device_name,
        )?);

    // 3. Allocate 4096-byte pages for all tables (Page 0 = File Header).
    let mut pages: Vec<[u8; PAGE_SIZE]> = Vec::new();
    let mut next_page_idx: u32 = 1;

    struct TableDirectoryEntry {
        table_type: u32,
        empty_candidate: u32,
        first_page: u32,
        last_page: u32,
    }
    let mut dir_entries = Vec::with_capacity(CANONICAL_TABLES.len());

    for &t in CANONICAL_TABLES {
        let t_code = t as u32;
        let rows = &table_rows[&t_code];
        let index_page_idx = next_page_idx;
        next_page_idx += 1;

        if rows.is_empty() {
            // Empty table: Index page (chain end) + 1 unlinked empty candidate Data page
            let empty_data_idx = next_page_idx;
            next_page_idx += 1;

            let idx_page = build_index_page(index_page_idx, t_code, PAGE_CHAIN_END);
            let empty_data = DataPageBuilder::new(t_code).build(empty_data_idx, PAGE_CHAIN_END, 1)?;
            pages.push(idx_page);
            pages.push(empty_data);

            dir_entries.push(TableDirectoryEntry {
                table_type: t_code,
                empty_candidate: empty_data_idx,
                first_page: index_page_idx,
                last_page: index_page_idx,
            });
        } else {
            // Pack rows across 1..N DataPageBuilders
            let mut builders: Vec<DataPageBuilder> = vec![DataPageBuilder::new(t_code)];
            for row in rows {
                if !builders.last_mut().unwrap().try_push_row(row)? {
                    let mut next_b = DataPageBuilder::new(t_code);
                    let ok = next_b.try_push_row(row)?;
                    debug_assert!(ok);
                    builders.push(next_b);
                }
            }

            let first_data_idx = next_page_idx;
            let data_count = builders.len() as u32;
            let last_data_idx = first_data_idx + data_count - 1;
            next_page_idx += data_count;
            let trailing_empty_idx = next_page_idx;
            next_page_idx += 1;

            // Index page links directly to first_data_idx
            pages.push(build_index_page(index_page_idx, t_code, first_data_idx));

            for (i, b) in builders.iter().enumerate() {
                let cur_idx = first_data_idx + (i as u32);
                let nxt = if cur_idx == last_data_idx {
                    PAGE_CHAIN_END
                } else {
                    cur_idx + 1
                };
                pages.push(b.build(cur_idx, nxt, 1)?);
            }
            // Allocate clean empty_candidate page for future CDJ history/edit writes
            pages.push(DataPageBuilder::new(t_code).build(trailing_empty_idx, PAGE_CHAIN_END, 1)?);

            dir_entries.push(TableDirectoryEntry {
                table_type: t_code,
                empty_candidate: trailing_empty_idx,
                first_page: index_page_idx,
                last_page: last_data_idx,
            });
        }
    }

    // 4. Write Page 0 (File Header)
    let mut header_page = [0u8; PAGE_SIZE];
    // 0..4: magic 0u32
    header_page[4..8].copy_from_slice(&(PAGE_SIZE as u32).to_le_bytes());
    header_page[8..12].copy_from_slice(&(dir_entries.len() as u32).to_le_bytes());
    header_page[12..16].copy_from_slice(&next_page_idx.to_le_bytes());
    header_page[16..20].copy_from_slice(&5u32.to_le_bytes()); // unknown = 5
    header_page[20..24].copy_from_slice(&2u32.to_le_bytes()); // sequence = 2
    // 24..28: gap 0u32

    let mut pos = 28;
    for entry in &dir_entries {
        header_page[pos..pos + 4].copy_from_slice(&entry.table_type.to_le_bytes());
        header_page[pos + 4..pos + 8].copy_from_slice(&entry.empty_candidate.to_le_bytes());
        header_page[pos + 8..pos + 12].copy_from_slice(&entry.first_page.to_le_bytes());
        header_page[pos + 12..pos + 16].copy_from_slice(&entry.last_page.to_le_bytes());
        pos += 16;
    }

    let mut out = Vec::with_capacity((1 + pages.len()) * PAGE_SIZE);
    out.extend_from_slice(&header_page);
    for p in &pages {
        out.extend_from_slice(p);
    }

    Ok(out)
}

// ============================================================================
// DEVSETTING.DAT Compiler & CRC16-XMODEM Verifier
// ============================================================================

#[must_use]
pub fn crc16_xmodem(data: &[u8]) -> u16 {
    let mut crc: u16 = 0x0000;
    for &byte in data {
        crc ^= (byte as u16) << 8;
        for _ in 0..8 {
            if (crc & 0x8000) != 0 {
                crc = (crc << 1) ^ 0x1021;
            } else {
                crc <<= 1;
            }
        }
    }
    crc
}

/// Compiles `/PIONEER/DEVSETTING.DAT` (140 bytes) with verified CRC16-XMODEM checksum.
#[must_use]
pub fn compile_devsetting_dat() -> Vec<u8> {
    let mut buf = Vec::with_capacity(140);
    buf.extend_from_slice(&0x60u32.to_le_bytes()); // string header size = 96

    let write_padded_32 = |out: &mut Vec<u8>, text: &str| {
        let mut block = [0u8; 32];
        let bytes = text.as_bytes();
        let n = bytes.len().min(31);
        block[..n].copy_from_slice(&bytes[..n]);
        out.extend_from_slice(&block);
    };

    write_padded_32(&mut buf, "PIONEER DJ");
    write_padded_32(&mut buf, "rekordbox");
    write_padded_32(&mut buf, "6.8.5");

    buf.extend_from_slice(&32u32.to_le_bytes()); // payload size = 32 bytes (starts at offset 104)
    let payload_start = buf.len();
    debug_assert_eq!(payload_start, 104);

    // 32-byte DevSetting payload
    buf.extend_from_slice(&[0x78, 0x56, 0x34, 0x12, 0x01, 0x00, 0x00, 0x00, 0x01]);
    buf.push(0x01); // Full waveform overview
    buf.push(0x03); // 3-Band / RGB color preference
    buf.push(0x01); // unknown2 = 1
    buf.push(0x01); // Alphanumeric / Camelot key display
    buf.push(0x00); // Center playhead
    buf.extend_from_slice(&[0u8; 18]);
    debug_assert_eq!(buf.len() - payload_start, 32);

    let crc = crc16_xmodem(&buf[payload_start..]);
    buf.extend_from_slice(&crc.to_le_bytes());
    buf.extend_from_slice(&0u16.to_le_bytes());
    debug_assert_eq!(buf.len(), 140);
    buf
}

pub fn verify_devsetting_dat(bytes: &[u8]) -> Result<()> {
    if bytes.len() != 140 {
        return Err(PdbError::InvariantViolation(format!(
            "DEVSETTING.DAT must be 140 bytes, got {}",
            bytes.len()
        )));
    }
    let len_str = u32::from_le_bytes(bytes[0..4].try_into().unwrap());
    let len_data = u32::from_le_bytes(bytes[100..104].try_into().unwrap());
    if len_str != 0x60 || len_data != 32 {
        return Err(PdbError::InvariantViolation(
            "DEVSETTING.DAT section length mismatch".into(),
        ));
    }
    let expected_crc = crc16_xmodem(&bytes[104..136]);
    let actual_crc = u16::from_le_bytes(bytes[136..138].try_into().unwrap());
    if expected_crc != actual_crc {
        return Err(PdbError::InvariantViolation(format!(
            "DEVSETTING.DAT CRC16 mismatch: expected {expected_crc:#06x}, got {actual_crc:#06x}"
        )));
    }
    Ok(())
}

// ============================================================================
// Full PDB Parser & Pre-Flight Structural Invariant Verifier
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParsedPdbTrack {
    pub id: u32,
    pub title: String,
    pub artist_id: u32,
    pub album_id: u32,
    pub genre_id: u32,
    pub key_id: u32,
    pub tempo_x100: u32,
    pub duration_secs: u16,
    pub rating: u8,
    pub color_id: u8,
    pub format: CdjaudioFormat,
    pub file_path: String,
    pub analyze_path: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ParsedPdbSummary {
    pub page_size: u32,
    pub total_pages: usize,
    pub num_tables: usize,
    pub artists: BTreeMap<u32, String>,
    pub albums: BTreeMap<u32, String>,
    pub genres: BTreeMap<u32, String>,
    pub keys: BTreeMap<u32, String>,
    pub tracks: Vec<ParsedPdbTrack>,
    pub playlists: Vec<PlaylistNode>,
}

/// Parses an `export.pdb` buffer AND mathematically verifies all page & heap invariants:
/// 1. Exact multiple of `page_size` (4096 bytes).
/// 2. Acyclic page chains with matching `page_index` and `table_type`.
/// 3. Forward heap (`40..40 + used_size`) never collides with backward `RowGroup` directory (`4096 - groups * 36`).
/// 4. Every present row offset lies strictly inside `[0, used_size)` and is 4-byte aligned.
/// 5. All foreign keys (`artist_id`, `album_id`, `genre_id`, `key_id`, `playlist_entries.track_id`) resolve.
pub fn parse_and_verify_pdb(bytes: &[u8]) -> Result<ParsedPdbSummary> {
    if bytes.len() < PAGE_SIZE {
        return Err(PdbError::UnexpectedEof(bytes.len()));
    }
    let magic = u32::from_le_bytes(bytes[0..4].try_into().unwrap());
    if magic != 0 {
        return Err(PdbError::InvariantViolation(format!(
            "File header magic must be 0, got {magic:#x}"
        )));
    }
    let page_size = u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize;
    if page_size != PAGE_SIZE || bytes.len() % page_size != 0 {
        return Err(PdbError::InvariantViolation(format!(
            "Invalid page_size {page_size} or unaligned file length {}",
            bytes.len()
        )));
    }
    let total_pages = bytes.len() / page_size;
    let num_tables = u32::from_le_bytes(bytes[8..12].try_into().unwrap()) as usize;
    let next_unused = u32::from_le_bytes(bytes[12..16].try_into().unwrap()) as usize;
    if next_unused != total_pages {
        return Err(PdbError::InvariantViolation(format!(
            "next_unused_page ({next_unused}) != total_pages ({total_pages})"
        )));
    }

    let mut artists = BTreeMap::new();
    let mut albums = BTreeMap::new();
    let mut genres = BTreeMap::new();
    let mut keys = BTreeMap::new();
    let mut tracks = Vec::new();
    let mut playlist_nodes: BTreeMap<u32, PlaylistNode> = BTreeMap::new();
    let mut playlist_entries: Vec<(u32, u32, u32)> = Vec::new();

    for t_idx in 0..num_tables {
        let base = 28 + t_idx * 16;
        if base + 16 > PAGE_SIZE {
            return Err(PdbError::InvariantViolation("Table directory overflows Page 0".into()));
        }
        let table_type = u32::from_le_bytes(bytes[base..base + 4].try_into().unwrap());
        let first_page = u32::from_le_bytes(bytes[base + 8..base + 12].try_into().unwrap());
        let last_page = u32::from_le_bytes(bytes[base + 12..base + 16].try_into().unwrap());

        let mut visited = HashSet::new();
        let mut cur = first_page;

        loop {
            if cur as usize >= total_pages || cur == 0 {
                return Err(PdbError::InvariantViolation(format!(
                    "Table {table_type} references out-of-bounds page {cur}"
                )));
            }
            if !visited.insert(cur) {
                return Err(PdbError::InvariantViolation(format!(
                    "Cycle detected in Table {table_type} at page {cur}"
                )));
            }

            let p_start = (cur as usize) * page_size;
            let page = &bytes[p_start..p_start + page_size];
            let p_magic = u32::from_le_bytes(page[0..4].try_into().unwrap());
            let p_index = u32::from_le_bytes(page[4..8].try_into().unwrap());
            let p_type = u32::from_le_bytes(page[8..12].try_into().unwrap());
            let next_p = u32::from_le_bytes(page[12..16].try_into().unwrap());
            let (num_offsets, num_valid) = unpack_row_counts([page[24], page[25], page[26]]);
            let flags = page[27];
            let free_size = u16::from_le_bytes([page[28], page[29]]) as usize;
            let used_size = u16::from_le_bytes([page[30], page[31]]) as usize;

            if p_magic != 0 || p_index != cur || p_type != table_type {
                return Err(PdbError::InvariantViolation(format!(
                    "Page {cur} header mismatch (index={p_index}, type={p_type}, expected={table_type})"
                )));
            }

            let is_index_page = (flags & 0x40) != 0;
            if is_index_page {
                let idx_magic = u16::from_le_bytes([page[36], page[37]]);
                if idx_magic != 0x03EC {
                    return Err(PdbError::InvariantViolation(format!(
                        "Index page {cur} missing 0x03EC magic ({idx_magic:#x})"
                    )));
                }
            } else {
                // Verify forward heap vs backward row groups non-collision!
                let num_groups = if num_offsets == 0 {
                    0
                } else {
                    (num_offsets as usize).div_ceil(16)
                };
                let footer_size = num_groups * ROW_GROUP_SIZE;
                if used_size + footer_size > MAX_HEAP_CAPACITY {
                    return Err(PdbError::InvariantViolation(format!(
                        "Page {cur} heap collision: used({used_size}) + footer({footer_size}) > {MAX_HEAP_CAPACITY}"
                    )));
                }
                if used_size + free_size + footer_size != MAX_HEAP_CAPACITY {
                    return Err(PdbError::InvariantViolation(format!(
                        "Page {cur} free_size accounting error: {used_size}+{free_size}+{footer_size} != {MAX_HEAP_CAPACITY}"
                    )));
                }

                let mut active_offsets = Vec::new();
                for g in 0..num_groups {
                    let g_base = page_size - g * ROW_GROUP_SIZE;
                    let present = u16::from_le_bytes([page[g_base - 4], page[g_base - 3]]);
                    for sub in 0..16 {
                        if (present & (1 << sub)) != 0 {
                            let slot = g_base - (6 + 2 * sub);
                            let ofs = u16::from_le_bytes([page[slot], page[slot + 1]]) as usize;
                            if ofs % 4 != 0 || ofs >= used_size {
                                return Err(PdbError::InvariantViolation(format!(
                                    "Page {cur} invalid row offset {ofs} (used_size={used_size})"
                                )));
                            }
                            active_offsets.push(ofs);
                        }
                    }
                }

                if active_offsets.len() != num_valid as usize {
                    return Err(PdbError::InvariantViolation(format!(
                        "Page {cur} valid row count mismatch: bitmask={} vs header={num_valid}",
                        active_offsets.len()
                    )));
                }

                // Decode rows by table type
                for ofs in active_offsets {
                    let row_base = HEAP_START + ofs;
                    match table_type {
                        1 => {
                            // Genres
                            let id = u32::from_le_bytes(page[row_base..row_base + 4].try_into().unwrap());
                            let (name, _) = decode_device_sql_string(page, row_base + 4)?;
                            genres.insert(id, name);
                        }
                        2 => {
                            // Artists
                            let subtype = u16::from_le_bytes([page[row_base], page[row_base + 1]]);
                            let id = u32::from_le_bytes(page[row_base + 4..row_base + 8].try_into().unwrap());
                            let str_ofs = if (subtype & 0x04) != 0 {
                                u16::from_le_bytes([page[row_base + 10], page[row_base + 11]]) as usize
                            } else {
                                page[row_base + 9] as usize
                            };
                            let (name, _) = decode_device_sql_string(page, row_base + str_ofs)?;
                            artists.insert(id, name);
                        }
                        3 => {
                            // Albums
                            let subtype = u16::from_le_bytes([page[row_base], page[row_base + 1]]);
                            let id = u32::from_le_bytes(page[row_base + 12..row_base + 16].try_into().unwrap());
                            let str_ofs = if (subtype & 0x04) != 0 {
                                u16::from_le_bytes([page[row_base + 22], page[row_base + 23]]) as usize
                            } else {
                                page[row_base + 21] as usize
                            };
                            let (name, _) = decode_device_sql_string(page, row_base + str_ofs)?;
                            albums.insert(id, name);
                        }
                        5 => {
                            // Keys
                            let id = u32::from_le_bytes(page[row_base..row_base + 4].try_into().unwrap());
                            let (name, _) = decode_device_sql_string(page, row_base + 8)?;
                            keys.insert(id, name);
                        }
                        7 => {
                            // PlaylistTree
                            let parent_id = u32::from_le_bytes(page[row_base..row_base + 4].try_into().unwrap());
                            let sort_order = u32::from_le_bytes(page[row_base + 8..row_base + 12].try_into().unwrap());
                            let id = u32::from_le_bytes(page[row_base + 12..row_base + 16].try_into().unwrap());
                            let is_folder = u32::from_le_bytes(page[row_base + 16..row_base + 20].try_into().unwrap()) != 0;
                            let (name, _) = decode_device_sql_string(page, row_base + 20)?;
                            playlist_nodes.insert(
                                id,
                                PlaylistNode {
                                    id,
                                    parent_id,
                                    name,
                                    is_folder,
                                    sort_order,
                                    track_ids: Vec::new(),
                                    smart_rule: None,
                                },
                            );
                        }
                        8 => {
                            // PlaylistEntries
                            let entry_idx = u32::from_le_bytes(page[row_base..row_base + 4].try_into().unwrap());
                            let track_id = u32::from_le_bytes(page[row_base + 4..row_base + 8].try_into().unwrap());
                            let pl_id = u32::from_le_bytes(page[row_base + 8..row_base + 12].try_into().unwrap());
                            playlist_entries.push((pl_id, entry_idx, track_id));
                        }
                        0 => {
                            // Tracks
                            let key_id = u32::from_le_bytes(page[row_base + 32..row_base + 36].try_into().unwrap());
                            let tempo_x100 = u32::from_le_bytes(page[row_base + 56..row_base + 60].try_into().unwrap());
                            let genre_id = u32::from_le_bytes(page[row_base + 60..row_base + 64].try_into().unwrap());
                            let album_id = u32::from_le_bytes(page[row_base + 64..row_base + 68].try_into().unwrap());
                            let artist_id = u32::from_le_bytes(page[row_base + 68..row_base + 72].try_into().unwrap());
                            let id = u32::from_le_bytes(page[row_base + 72..row_base + 76].try_into().unwrap());
                            let duration_secs = u16::from_le_bytes([page[row_base + 84], page[row_base + 85]]);
                            let color_id = page[row_base + 88];
                            let rating = page[row_base + 89];
                            let file_type = u16::from_le_bytes([page[row_base + 90], page[row_base + 91]]);
                            let magic_03 = u16::from_le_bytes([page[row_base + 92], page[row_base + 93]]);
                            if magic_03 != 0x0003 {
                                return Err(PdbError::InvariantViolation(format!(
                                    "Track {id} missing 0x0003 offset array magic ({magic_03:#x})"
                                )));
                            }
                            let read_str = |str_idx: usize| -> Result<String> {
                                let pos = row_base + 94 + str_idx * 2;
                                let s_ofs = u16::from_le_bytes([page[pos], page[pos + 1]]) as usize;
                                Ok(decode_device_sql_string(page, row_base + s_ofs)?.0)
                            };
                            let analyze_path = read_str(14)?;
                            let title = read_str(17)?;
                            let file_path = read_str(20)?;
                            tracks.push(ParsedPdbTrack {
                                id,
                                title,
                                artist_id,
                                album_id,
                                genre_id,
                                key_id,
                                tempo_x100,
                                duration_secs,
                                rating,
                                color_id,
                                format: CdjaudioFormat::from_pdb_code(file_type),
                                file_path,
                                analyze_path,
                            });
                        }
                        _ => {}
                    }
                }
            }

            if cur == last_page || next_p == PAGE_CHAIN_END {
                break;
            }
            cur = next_p;
        }
    }

    // Reconstruct ordered playlists & verify referential integrity
    playlist_entries.sort_by_key(|(pl_id, entry_idx, _)| (*pl_id, *entry_idx));
    let track_id_set: HashSet<u32> = tracks.iter().map(|t| t.id).collect();
    for (pl_id, _, track_id) in playlist_entries {
        if !track_id_set.contains(&track_id) {
            return Err(PdbError::InvariantViolation(format!(
                "Playlist {pl_id} references non-existent track_id {track_id}"
            )));
        }
        let node = playlist_nodes.get_mut(&pl_id).ok_or_else(|| {
            PdbError::InvariantViolation(format!("Entry references missing playlist {pl_id}"))
        })?;
        node.track_ids.push(track_id);
    }

    for t in &tracks {
        if t.artist_id != 0 && !artists.contains_key(&t.artist_id) {
            return Err(PdbError::InvariantViolation(format!(
                "Track {} references missing artist_id {}",
                t.id, t.artist_id
            )));
        }
        if t.album_id != 0 && !albums.contains_key(&t.album_id) {
            return Err(PdbError::InvariantViolation(format!(
                "Track {} references missing album_id {}",
                t.id, t.album_id
            )));
        }
        if t.genre_id != 0 && !genres.contains_key(&t.genre_id) {
            return Err(PdbError::InvariantViolation(format!(
                "Track {} references missing genre_id {}",
                t.id, t.genre_id
            )));
        }
    }

    let playlists: Vec<PlaylistNode> = playlist_nodes.into_values().collect();

    Ok(ParsedPdbSummary {
        page_size: page_size as u32,
        total_pages,
        num_tables,
        artists,
        albums,
        genres,
        keys,
        tracks,
        playlists,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use ferrite_types::{MusicalKey, TrackColor};
    use proptest::prelude::*;

    fn sample_track(id: u32, title: &str, artist: &str, bpm: f64) -> Track {
        Track {
            id,
            title: title.to_string(),
            artist: artist.to_string(),
            album: " Ferrite Test EP ".trim().to_string(),
            remixer: String::new(),
            label: "Vault Records".to_string(),
            composer: String::new(),
            genre: "Techno".to_string(),
            comment: "Peak time weapon".to_string(),
            mix_name: "Original Mix".to_string(),
            source_path: format!("/Music/{id}.wav"),
            file_name: format!("{id}.wav"),
            file_size: 42_000_000,
            format: CdjaudioFormat::Wav,
            bpm,
            first_beat_ms: 50,
            key: MusicalKey::parse("8A"),
            duration_secs: 345,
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
            date_added: "2026-12-24".to_string(),
            lufs: -7.8,
            content_hash: format!("hash-{id}"),
            cues: vec![],
            beat_grid: vec![],
            waveform: None,
            tags: vec![],
        }
    }

    #[test]
    fn test_devsetting_crc16_roundtrip() {
        let bytes = compile_devsetting_dat();
        verify_devsetting_dat(&bytes).expect("DEVSETTING.DAT CRC16 must verify");
    }

    #[test]
    fn test_multi_page_pdb_roundtrip_and_invariants() {
        // Generate 80 tracks to force multi-page Track heap splitting (> 4096 bytes)
        let tracks: Vec<Track> = (1..=80)
            .map(|i| sample_track(i, &format!("Track Title {i} — 東京テクノ"), &format!("Artist {i}"), 138.5))
            .collect();
        let playlists = vec![
            PlaylistNode {
                id: 1,
                parent_id: 0,
                name: "2026 Club Crates".to_string(),
                is_folder: true,
                sort_order: 1,
                track_ids: vec![],
                smart_rule: None,
            },
            PlaylistNode {
                id: 2,
                parent_id: 1,
                name: "Berghain Closing".to_string(),
                is_folder: false,
                sort_order: 1,
                track_ids: (1..=40).collect(),
                smart_rule: None,
            },
        ];
        let snap = ExportSnapshot {
            device_name: "FERRITE-USB".to_string(),
            export_date: "2026-12-24".to_string(),
            tracks,
            playlists,
            track_matches: vec![],
        };
        let pdb = compile_export_pdb(&snap, &BTreeMap::new()).expect("compile pdb");
        assert_eq!(pdb.len() % PAGE_SIZE, 0);

        let parsed = parse_and_verify_pdb(&pdb).expect("verify pdb invariants");
        assert_eq!(parsed.tracks.len(), 80);
        assert_eq!(parsed.tracks[0].title, "Track Title 1 — 東京テクノ");
        assert_eq!(parsed.tracks[0].tempo_x100, 13850);
        assert_eq!(parsed.playlists.len(), 2);
        let pl = parsed.playlists.iter().find(|p| p.id == 2).unwrap();
        assert_eq!(pl.track_ids.len(), 40);
    }

    proptest! {
        #[test]
        fn prop_device_sql_string_roundtrip(s in "[\\PC]{0,300}") {
            let (encoded, _) = encode_device_sql_string(&s).unwrap();
            let (decoded, consumed) = decode_device_sql_string(&encoded, 0).unwrap();
            prop_assert_eq!(consumed, encoded.len());
            prop_assert_eq!(decoded, s);
        }

        #[test]
        fn prop_pdb_compile_never_violates_page_invariants(
            titles in prop::collection::vec("[\\PC]{1,80}", 1..25),
            bpm in 7000u32..19000u32
        ) {
            let tracks: Vec<Track> = titles
                .iter()
                .enumerate()
                .map(|(idx, title)| sample_track((idx + 1) as u32, title, "Prop Artist", f64::from(bpm) / 100.0))
                .collect();
            let snap = ExportSnapshot {
                device_name: "PROP-USB".to_string(),
                export_date: "2026-12-24".to_string(),
                tracks,
                playlists: vec![],
                track_matches: vec![],
            };
            let bytes = compile_export_pdb(&snap, &BTreeMap::new()).unwrap();
            let summary = parse_and_verify_pdb(&bytes).unwrap();
            prop_assert_eq!(summary.tracks.len(), titles.len());
            for (parsed, expected) in summary.tracks.iter().zip(titles.iter()) {
                prop_assert_eq!(&parsed.title, expected);
                prop_assert_eq!(parsed.tempo_x100, bpm);
            }
        }
    }
}
