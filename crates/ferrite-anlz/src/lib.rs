//! Big-endian Pioneer DJ `USBANLZ` binary compiler, parser, and round-trip verifier.
//!
//! Generates and verifies all three hardware tiers per track:
//! 1. `ANLZ0000.DAT` (All CDJs/XDJs): `PMAI`, `PPTH`, `PVBR`, `PQTZ` (BeatGrid), `PWAV` (400B preview),
//!    `PWV2` (100B tiny preview), and `PCOB` (`PCPT` Hot Cues & Memory Cues/Loops).
//! 2. `ANLZ0000.EXT` (CDJ-2000NXS2 / XDJ-XZ / RX3): `PMAI`, `PPTH`, `PWV3` (high-res scroll),
//!    `PWV4` (1200x6B color preview), `PWV5` (high-res 2B RGB scroll), and `PCO2` (`PCP2` named/colored cues A..H).
//! 3. `ANLZ0000.2EX` (CDJ-3000 / XDJ-AZ / OPUS-QUAD): `PMAI`, `PPTH`, `PWV6` (1200x3B 3-Band preview),
//!    and `PWV7` (high-res 3B 3-Band scroll waveform).

use ferrite_types::{BeatGridEntry, CuePoint, Track, TrackColor, WaveformAnalysis};
use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum AnlzError {
    #[error("Invalid ANLZ file or tag header: {0}")]
    InvalidFormat(String),
    #[error("Unexpected EOF at byte offset {0}")]
    UnexpectedEof(usize),
}

pub type Result<T> = std::result::Result<T, AnlzError>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AnlzBundle {
    pub dat: Vec<u8>,
    pub ext: Vec<u8>,
    pub two_ex: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParsedAnlzFile {
    pub path: String,
    pub beat_grid: Vec<BeatGridEntry>,
    pub hot_cues: Vec<CuePoint>,
    pub memory_cues: Vec<CuePoint>,
    pub section_fourccs: Vec<String>,
}

// ============================================================================
// Big-Endian Section Builders
// ============================================================================

fn wrap_pmai(sections: &[Vec<u8>]) -> Vec<u8> {
    let header_len: u32 = 28;
    let body_len: usize = sections.iter().map(Vec::len).sum();
    let total_len = header_len + (body_len as u32);

    let mut out = Vec::with_capacity(total_len as usize);
    out.extend_from_slice(b"PMAI");
    out.extend_from_slice(&header_len.to_be_bytes());
    out.extend_from_slice(&total_len.to_be_bytes());
    out.extend_from_slice(&[0u8; 16]); // standard 16-byte zero padding in 28-byte PMAI header
    for sec in sections {
        out.extend_from_slice(sec);
    }
    debug_assert_eq!(out.len(), total_len as usize);
    out
}

fn build_ppth_tag(usb_audio_path: &str) -> Vec<u8> {
    let mut utf16_be = Vec::with_capacity((usb_audio_path.len() + 1) * 2);
    for unit in usb_audio_path.encode_utf16() {
        utf16_be.extend_from_slice(&unit.to_be_bytes());
    }
    utf16_be.extend_from_slice(&0u16.to_be_bytes()); // trailing UTF-16BE NUL

    let len_path = utf16_be.len() as u32;
    let len_header: u32 = 16;
    let len_tag: u32 = len_header + len_path;

    let mut out = Vec::with_capacity(len_tag as usize);
    out.extend_from_slice(b"PPTH");
    out.extend_from_slice(&len_header.to_be_bytes());
    out.extend_from_slice(&len_tag.to_be_bytes());
    out.extend_from_slice(&len_path.to_be_bytes());
    out.extend_from_slice(&utf16_be);
    out
}

fn build_pvbr_tag(file_size: u64) -> Vec<u8> {
    let len_header: u32 = 16;
    let len_tag: u32 = 16 + 400 * 4; // 1616 bytes (+4 unknown in header => header=16, body=1604 -> tag=1616)
    // Wait: in rekordbox_anlz.ksy: tagged_section header = 12 bytes (fourcc + len_header + len_tag),
    // body = len_tag - 12. In vbr_tag: u4 + 400 * u4 = 1604 bytes -> len_tag = 12 + 1604 = 1616, len_header = 16.
    let mut out = Vec::with_capacity(len_tag as usize);
    out.extend_from_slice(b"PVBR");
    out.extend_from_slice(&len_header.to_be_bytes());
    out.extend_from_slice(&len_tag.to_be_bytes());
    out.extend_from_slice(&0u32.to_be_bytes());
    for i in 0..400u64 {
        let seek_ofs = ((file_size * i) / 400).min(u64::from(u32::MAX)) as u32;
        out.extend_from_slice(&seek_ofs.to_be_bytes());
    }
    debug_assert_eq!(out.len(), len_tag as usize);
    out
}

fn build_pqtz_tag(beats: &[BeatGridEntry]) -> Vec<u8> {
    // tagged_section = 12B, beat_grid_tag prefix = u4(0) + u4(0x80000) + u4(num_beats) = 12B -> len_header = 24
    let len_header: u32 = 24;
    let len_tag: u32 = len_header + (beats.len() as u32) * 8;
    let mut out = Vec::with_capacity(len_tag as usize);
    out.extend_from_slice(b"PQTZ");
    out.extend_from_slice(&len_header.to_be_bytes());
    out.extend_from_slice(&len_tag.to_be_bytes());
    out.extend_from_slice(&0u32.to_be_bytes());
    out.extend_from_slice(&0x0008_0000u32.to_be_bytes());
    out.extend_from_slice(&(beats.len() as u32).to_be_bytes());
    for b in beats {
        out.extend_from_slice(&b.beat_number.clamp(1, 4).to_be_bytes());
        out.extend_from_slice(&b.bpm_x100.to_be_bytes());
        out.extend_from_slice(&b.time_ms.to_be_bytes());
    }
    debug_assert_eq!(out.len(), len_tag as usize);
    out
}

fn build_pwav_tag(fourcc: &[u8; 4], data: &[u8]) -> Vec<u8> {
    // wave_preview_tag: len_data(u4) + 0x10000(u4) + data => len_header = 20
    let len_header: u32 = 20;
    let len_data = data.len() as u32;
    let len_tag = len_header + len_data;
    let mut out = Vec::with_capacity(len_tag as usize);
    out.extend_from_slice(fourcc);
    out.extend_from_slice(&len_header.to_be_bytes());
    out.extend_from_slice(&len_tag.to_be_bytes());
    out.extend_from_slice(&len_data.to_be_bytes());
    out.extend_from_slice(&0x0001_0000u32.to_be_bytes());
    out.extend_from_slice(data);
    out
}

fn build_pcob_tag(is_hot_cues: bool, cues: &[&CuePoint]) -> Vec<u8> {
    // cue_tag: type(u4) + pad(u2) + num_cues(u2) + memory_count(u4) = 12B => len_header = 24
    // Each PCPT cue_entry = 56 bytes (len_header = 28, len_entry = 56)
    let len_header: u32 = 24;
    let entry_len: u32 = 56;
    let len_tag: u32 = len_header + (cues.len() as u32) * entry_len;

    let mut out = Vec::with_capacity(len_tag as usize);
    out.extend_from_slice(b"PCOB");
    out.extend_from_slice(&len_header.to_be_bytes());
    out.extend_from_slice(&len_tag.to_be_bytes());
    out.extend_from_slice(&(u32::from(is_hot_cues)).to_be_bytes());
    out.extend_from_slice(&0u16.to_be_bytes());
    out.extend_from_slice(&(cues.len() as u16).to_be_bytes());
    let mem_cnt = if cues.is_empty() {
        0xFFFF_FFFFu32
    } else {
        cues.len() as u32
    };
    out.extend_from_slice(&mem_cnt.to_be_bytes());

    let n = cues.len();
    for (idx, cue) in cues.iter().enumerate() {
        out.extend_from_slice(b"PCPT");
        out.extend_from_slice(&28u32.to_be_bytes()); // len_header
        out.extend_from_slice(&entry_len.to_be_bytes()); // len_entry = 56
        let hc = if is_hot_cues { u32::from(cue.hot_cue) } else { 0 };
        out.extend_from_slice(&hc.to_be_bytes());
        let status: u32 = if cue.is_loop && cue.is_active_loop { 4 } else { 1 };
        out.extend_from_slice(&status.to_be_bytes());
        out.extend_from_slice(&0x0001_0000u32.to_be_bytes());
        let order_first: u16 = if idx == 0 { 0xFFFF } else { (idx - 1) as u16 };
        let order_last: u16 = if idx + 1 == n { 0xFFFF } else { (idx + 1) as u16 };
        out.extend_from_slice(&order_first.to_be_bytes());
        out.extend_from_slice(&order_last.to_be_bytes());
        let entry_type: u8 = if cue.is_loop { 2 } else { 1 };
        out.push(entry_type);
        out.extend_from_slice(&[0x00, 0x03, 0xE8]); // 1000 BE in 3 bytes
        out.extend_from_slice(&cue.time_ms.to_be_bytes());
        let loop_end = if cue.is_loop {
            cue.loop_end_ms.unwrap_or(cue.time_ms + 2000)
        } else {
            0xFFFF_FFFF
        };
        out.extend_from_slice(&loop_end.to_be_bytes());
        out.extend_from_slice(&[0u8; 16]);
    }
    debug_assert_eq!(out.len(), len_tag as usize);
    out
}

fn build_pco2_tag(is_hot_cues: bool, cues: &[&CuePoint]) -> Vec<u8> {
    // cue_extended_tag: type(u4) + num_cues(u2) + pad(u2) = 8B => len_header = 20
    let mut entries_buf = Vec::new();
    for cue in cues {
        let mut comment_utf16 = Vec::new();
        if !cue.comment.is_empty() {
            for unit in cue.comment.encode_utf16() {
                comment_utf16.extend_from_slice(&unit.to_be_bytes());
            }
            comment_utf16.extend_from_slice(&0u16.to_be_bytes());
        }
        let len_comment = comment_utf16.len() as u32;
        // Fixed fields up to loop_denominator = 40 bytes + len_comment(4) + comment + color(4) + pad(4) = 52 + len_comment
        let len_entry: u32 = 52 + len_comment;
        let mut e = Vec::with_capacity(len_entry as usize);
        e.extend_from_slice(b"PCP2");
        e.extend_from_slice(&16u32.to_be_bytes()); // len_header
        e.extend_from_slice(&len_entry.to_be_bytes());
        let hc = if is_hot_cues { u32::from(cue.hot_cue) } else { 0 };
        e.extend_from_slice(&hc.to_be_bytes());
        let entry_type: u8 = if cue.is_loop { 2 } else { 1 };
        e.push(entry_type);
        e.extend_from_slice(&[0x00, 0x03, 0xE8]);
        e.extend_from_slice(&cue.time_ms.to_be_bytes());
        let loop_end = if cue.is_loop {
            cue.loop_end_ms.unwrap_or(cue.time_ms + 2000)
        } else {
            0xFFFF_FFFF
        };
        e.extend_from_slice(&loop_end.to_be_bytes());
        e.push(cue.color as u8);
        e.extend_from_slice(&[0u8; 7]);
        e.extend_from_slice(&cue.loop_numerator.to_be_bytes());
        e.extend_from_slice(&cue.loop_denominator.to_be_bytes());
        e.extend_from_slice(&len_comment.to_be_bytes());
        e.extend_from_slice(&comment_utf16);
        let (r, g, b) = cue.color.rgb();
        let color_code = if cue.color == TrackColor::None { 0 } else { cue.color as u8 };
        e.push(color_code);
        e.push(r);
        e.push(g);
        e.push(b);
        e.extend_from_slice(&[0u8; 4]);
        debug_assert_eq!(e.len(), len_entry as usize);
        entries_buf.extend_from_slice(&e);
    }

    let len_header: u32 = 20;
    let len_tag: u32 = len_header + (entries_buf.len() as u32);
    let mut out = Vec::with_capacity(len_tag as usize);
    out.extend_from_slice(b"PCO2");
    out.extend_from_slice(&len_header.to_be_bytes());
    out.extend_from_slice(&len_tag.to_be_bytes());
    out.extend_from_slice(&(u32::from(is_hot_cues)).to_be_bytes());
    out.extend_from_slice(&(cues.len() as u16).to_be_bytes());
    out.extend_from_slice(&0u16.to_be_bytes());
    out.extend_from_slice(&entries_buf);
    out
}

fn build_wave_grid_24_tag(
    fourcc: &[u8; 4],
    entry_bytes: u32,
    num_entries: u32,
    unknown: u32,
    payload: &[u8],
) -> Vec<u8> {
    let len_header: u32 = 24;
    let len_tag: u32 = len_header + (payload.len() as u32);
    let mut out = Vec::with_capacity(len_tag as usize);
    out.extend_from_slice(fourcc);
    out.extend_from_slice(&len_header.to_be_bytes());
    out.extend_from_slice(&len_tag.to_be_bytes());
    out.extend_from_slice(&entry_bytes.to_be_bytes());
    out.extend_from_slice(&num_entries.to_be_bytes());
    out.extend_from_slice(&unknown.to_be_bytes());
    out.extend_from_slice(payload);
    out
}

fn build_pwv6_tag(preview_3band_1200: &[[u8; 3]]) -> Vec<u8> {
    // wave_3band_preview_tag in .2EX has NO trailing u4 in header => len_header = 20!
    // Byte order on CDJ-3000: [mid, high, low]
    let len_header: u32 = 20;
    let mut payload = Vec::with_capacity(preview_3band_1200.len() * 3);
    for &[low, mid, high] in preview_3band_1200 {
        payload.push(mid);
        payload.push(high);
        payload.push(low);
    }
    let len_tag = len_header + (payload.len() as u32);
    let mut out = Vec::with_capacity(len_tag as usize);
    out.extend_from_slice(b"PWV6");
    out.extend_from_slice(&len_header.to_be_bytes());
    out.extend_from_slice(&len_tag.to_be_bytes());
    out.extend_from_slice(&3u32.to_be_bytes());
    out.extend_from_slice(&(preview_3band_1200.len() as u32).to_be_bytes());
    out.extend_from_slice(&payload);
    out
}

fn resample_3band(src: &[[u8; 3]], target_len: usize) -> Vec<[u8; 3]> {
    if target_len == 0 {
        return Vec::new();
    }
    if src.is_empty() {
        return vec![[90, 60, 40]; target_len];
    }
    (0..target_len)
        .map(|i| {
            let idx = (i * src.len()) / target_len;
            src[idx.min(src.len() - 1)]
        })
        .collect()
}

/// Compiles `ANLZ0000.DAT`, `ANLZ0000.EXT`, and `ANLZ0000.2EX` in RAM for a single track.
#[must_use]
pub fn compile_anlz_bundle(track: &Track, usb_audio_path: &str) -> AnlzBundle {
    let beats = track.effective_beat_grid();
    let wf = track.waveform.clone().unwrap_or_else(|| WaveformAnalysis {
        preview_3band: vec![[140, 95, 60]; 400],
        scroll_3band: vec![[150, 100, 65]; 1200],
    });

    let mut hot_cues: Vec<&CuePoint> = track
        .cues
        .iter()
        .filter(|c| c.hot_cue >= 1 && c.hot_cue <= 8)
        .collect();
    hot_cues.sort_by_key(|c| c.hot_cue);

    let mut mem_cues: Vec<&CuePoint> = track.cues.iter().filter(|c| c.hot_cue == 0).collect();
    mem_cues.sort_by_key(|c| c.time_ms);

    let ppth = build_ppth_tag(usb_audio_path);

    // 1. ANLZ0000.DAT
    let dat = wrap_pmai(&[
        ppth.clone(),
        build_pvbr_tag(track.file_size),
        build_pqtz_tag(&beats),
        build_pwav_tag(b"PWAV", &wf.to_legacy_pwav_400()),
        build_pwav_tag(b"PWV2", &wf.to_legacy_pwv2_100()),
        build_pcob_tag(true, &hot_cues),
        build_pcob_tag(false, &mem_cues),
    ]);

    // 2. ANLZ0000.EXT (NXS2 / XZ / RX3)
    let scroll_src = if wf.scroll_3band.is_empty() {
        resample_3band(&wf.preview_3band, 1200)
    } else {
        wf.scroll_3band.clone()
    };

    // PWV3: 1-byte monochrome scroll (5-bit height + 3-bit whiteness)
    let pwv3_bytes: Vec<u8> = scroll_src
        .iter()
        .map(|&[l, m, h]| {
            let peak = l.max(m).max(h);
            let height = ((u16::from(peak) * 31) / 255) as u8;
            let white = if peak == 0 {
                0
            } else {
                ((u16::from(h) * 7) / u16::from(peak)).min(7) as u8
            };
            (white << 5) | (height & 0x1F)
        })
        .collect();

    // PWV4: 1200 entries * 6 bytes color preview
    let preview_1200 = resample_3band(&wf.preview_3band, 1200);
    let mut pwv4_bytes = Vec::with_capacity(1200 * 6);
    for &[l, m, h] in &preview_1200 {
        let peak = ((u16::from(l.max(m).max(h)) * 31) / 255) as u8;
        pwv4_bytes.extend_from_slice(&[
            peak,
            (l >> 3),
            (l >> 3), // red / bass energy
            (m >> 3), // green / mid energy
            (h >> 3), // blue / high energy
            ((u16::from(m.max(h)) * 31) / 255) as u8,
        ]);
    }

    // PWV5: 2-byte RGB packed scroll: bits [15..13]=R, [12..10]=G, [9..7]=B, [6..2]=height(0..31)
    let mut pwv5_bytes = Vec::with_capacity(scroll_src.len() * 2);
    for &[l, m, h] in &scroll_src {
        let r = u16::from(l >> 5) & 0x07;
        let g = u16::from(m >> 5) & 0x07;
        let b = u16::from(h >> 5) & 0x07;
        let height = ((u16::from(l.max(m).max(h)) * 31) / 255) & 0x1F;
        let word: u16 = (r << 13) | (g << 10) | (b << 7) | (height << 2);
        pwv5_bytes.extend_from_slice(&word.to_be_bytes());
    }

    let ext = wrap_pmai(&[
        ppth.clone(),
        build_wave_grid_24_tag(b"PWV3", 1, pwv3_bytes.len() as u32, 0x0096_0000, &pwv3_bytes),
        build_wave_grid_24_tag(b"PWV4", 6, 1200, 0, &pwv4_bytes),
        build_wave_grid_24_tag(b"PWV5", 2, scroll_src.len() as u32, 0x0096_0000, &pwv5_bytes),
        build_pco2_tag(true, &hot_cues),
        build_pco2_tag(false, &mem_cues),
    ]);

    // 3. ANLZ0000.2EX (CDJ-3000 / XDJ-AZ / OPUS-QUAD 3-Band)
    let mut pwv7_bytes = Vec::with_capacity(scroll_src.len() * 3);
    for &[low, mid, high] in &scroll_src {
        pwv7_bytes.push(mid);
        pwv7_bytes.push(high);
        pwv7_bytes.push(low);
    }
    let two_ex = wrap_pmai(&[
        ppth,
        build_pwv6_tag(&preview_1200),
        build_wave_grid_24_tag(b"PWV7", 3, scroll_src.len() as u32, 0x0096_0000, &pwv7_bytes),
    ]);

    AnlzBundle { dat, ext, two_ex }
}

// ============================================================================
// ANLZ Parser & Pre-Flight Binary Verifier
// ============================================================================

pub fn parse_and_verify_anlz(bytes: &[u8]) -> Result<ParsedAnlzFile> {
    if bytes.len() < 28 {
        return Err(AnlzError::UnexpectedEof(bytes.len()));
    }
    if &bytes[0..4] != b"PMAI" {
        return Err(AnlzError::InvalidFormat("Missing PMAI magic".into()));
    }
    let len_header = u32::from_be_bytes(bytes[4..8].try_into().unwrap()) as usize;
    let len_file = u32::from_be_bytes(bytes[8..12].try_into().unwrap()) as usize;
    if len_file != bytes.len() || len_header < 12 || len_header > len_file {
        return Err(AnlzError::InvalidFormat(format!(
            "PMAI length mismatch: header={len_header}, file={len_file}, actual={}",
            bytes.len()
        )));
    }

    let mut pos = len_header;
    let mut path = String::new();
    let mut beat_grid = Vec::new();
    let mut hot_cues = Vec::new();
    let mut memory_cues = Vec::new();
    let mut section_fourccs = Vec::new();

    while pos < len_file {
        if pos + 12 > len_file {
            return Err(AnlzError::UnexpectedEof(pos + 12));
        }
        let fourcc_bytes = &bytes[pos..pos + 4];
        let fourcc = std::str::from_utf8(fourcc_bytes)
            .map_err(|_| AnlzError::InvalidFormat("Non-ASCII section FourCC".into()))?
            .to_string();
        let sec_hdr_len = u32::from_be_bytes(bytes[pos + 4..pos + 8].try_into().unwrap()) as usize;
        let sec_tag_len = u32::from_be_bytes(bytes[pos + 8..pos + 12].try_into().unwrap()) as usize;

        if sec_tag_len < 12 || sec_hdr_len > sec_tag_len || pos + sec_tag_len > len_file {
            return Err(AnlzError::InvalidFormat(format!(
                "Section {fourcc} at {pos} invalid bounds (hdr={sec_hdr_len}, tag={sec_tag_len})"
            )));
        }

        let sec = &bytes[pos..pos + sec_tag_len];
        match fourcc.as_str() {
            "PPTH" => {
                let len_path = u32::from_be_bytes(sec[12..16].try_into().unwrap()) as usize;
                if 16 + len_path != sec_tag_len || len_path % 2 != 0 {
                    return Err(AnlzError::InvalidFormat("PPTH path length mismatch".into()));
                }
                let str_bytes = if len_path >= 2 { &sec[16..16 + len_path - 2] } else { &[] };
                let units: Vec<u16> = str_bytes
                    .chunks_exact(2)
                    .map(|c| u16::from_be_bytes([c[0], c[1]]))
                    .collect();
                path = String::from_utf16(&units)
                    .map_err(|e| AnlzError::InvalidFormat(format!("PPTH UTF-16BE error: {e}")))?;
            }
            "PQTZ" => {
                let num_beats = u32::from_be_bytes(sec[20..24].try_into().unwrap()) as usize;
                if 24 + num_beats * 8 != sec_tag_len {
                    return Err(AnlzError::InvalidFormat("PQTZ beat grid size mismatch".into()));
                }
                for i in 0..num_beats {
                    let b_pos = 24 + i * 8;
                    beat_grid.push(BeatGridEntry {
                        beat_number: u16::from_be_bytes([sec[b_pos], sec[b_pos + 1]]),
                        bpm_x100: u16::from_be_bytes([sec[b_pos + 2], sec[b_pos + 3]]),
                        time_ms: u32::from_be_bytes(sec[b_pos + 4..b_pos + 8].try_into().unwrap()),
                    });
                }
            }
            "PCO2" => {
                let list_type = u32::from_be_bytes(sec[12..16].try_into().unwrap());
                let num_cues = u16::from_be_bytes([sec[16], sec[17]]) as usize;
                let mut e_pos = 20;
                for i in 0..num_cues {
                    if e_pos + 12 > sec.len() || &sec[e_pos..e_pos + 4] != b"PCP2" {
                        return Err(AnlzError::InvalidFormat("Missing PCP2 magic".into()));
                    }
                    let e_len = u32::from_be_bytes(sec[e_pos + 8..e_pos + 12].try_into().unwrap()) as usize;
                    if e_pos + e_len > sec.len() || e_len < 44 {
                        return Err(AnlzError::InvalidFormat("PCP2 entry bounds invalid".into()));
                    }
                    let e = &sec[e_pos..e_pos + e_len];
                    let hot_cue = u32::from_be_bytes(e[12..16].try_into().unwrap()) as u8;
                    let is_loop = e[16] == 2;
                    let time_ms = u32::from_be_bytes(e[20..24].try_into().unwrap());
                    let raw_loop_end = u32::from_be_bytes(e[24..28].try_into().unwrap());
                    let color = TrackColor::from_id(e[28]);
                    let loop_numerator = u16::from_be_bytes([e[36], e[37]]);
                    let loop_denominator = u16::from_be_bytes([e[38], e[39]]);
                    let len_comment = u32::from_be_bytes(e[40..44].try_into().unwrap()) as usize;
                    let comment = if len_comment >= 2 {
                        let units: Vec<u16> = e[44..44 + len_comment - 2]
                            .chunks_exact(2)
                            .map(|c| u16::from_be_bytes([c[0], c[1]]))
                            .collect();
                        String::from_utf16(&units).unwrap_or_default()
                    } else {
                        String::new()
                    };

                    let parsed_cue = CuePoint {
                        id: i as i64,
                        hot_cue,
                        is_loop,
                        is_active_loop: false,
                        time_ms,
                        loop_end_ms: if is_loop && raw_loop_end != 0xFFFF_FFFF {
                            Some(raw_loop_end)
                        } else {
                            None
                        },
                        comment,
                        color,
                        loop_numerator,
                        loop_denominator,
                    };
                    if list_type == 1 {
                        hot_cues.push(parsed_cue);
                    } else {
                        memory_cues.push(parsed_cue);
                    }
                    e_pos += e_len;
                }
            }
            "PCOB" => {
                let list_type = u32::from_be_bytes(sec[12..16].try_into().unwrap());
                let num_cues = u16::from_be_bytes([sec[18], sec[19]]) as usize;
                if 24 + num_cues * 56 != sec_tag_len {
                    return Err(AnlzError::InvalidFormat("PCOB length mismatch".into()));
                }
                for i in 0..num_cues {
                    let e_pos = 24 + i * 56;
                    if &sec[e_pos..e_pos + 4] != b"PCPT" {
                        return Err(AnlzError::InvalidFormat("Missing PCPT magic".into()));
                    }
                    let hot_cue = u32::from_be_bytes(sec[e_pos + 12..e_pos + 16].try_into().unwrap()) as u8;
                    let status = u32::from_be_bytes(sec[e_pos + 16..e_pos + 20].try_into().unwrap());
                    let is_loop = sec[e_pos + 28] == 2;
                    let time_ms = u32::from_be_bytes(sec[e_pos + 32..e_pos + 36].try_into().unwrap());
                    let raw_loop = u32::from_be_bytes(sec[e_pos + 36..e_pos + 40].try_into().unwrap());
                    let cue = CuePoint {
                        id: i as i64,
                        hot_cue,
                        is_loop,
                        is_active_loop: status == 4,
                        time_ms,
                        loop_end_ms: if is_loop && raw_loop != 0xFFFF_FFFF {
                            Some(raw_loop)
                        } else {
                            None
                        },
                        comment: String::new(),
                        color: TrackColor::None,
                        loop_numerator: 0,
                        loop_denominator: 0,
                    };
                    if list_type == 1 {
                        hot_cues.push(cue);
                    } else {
                        memory_cues.push(cue);
                    }
                }
            }
            _ => {}
        }

        section_fourccs.push(fourcc);
        pos += sec_tag_len;
    }

    Ok(ParsedAnlzFile {
        path,
        beat_grid,
        hot_cues,
        memory_cues,
        section_fourccs,
    })
}

pub fn verify_anlz_bundle(bundle: &AnlzBundle, expected_usb_path: &str) -> Result<()> {
    let dat = parse_and_verify_anlz(&bundle.dat)?;
    let ext = parse_and_verify_anlz(&bundle.ext)?;
    let two_ex = parse_and_verify_anlz(&bundle.two_ex)?;

    for (label, parsed) in [("DAT", &dat), ("EXT", &ext), ("2EX", &two_ex)] {
        if parsed.path != expected_usb_path {
            return Err(AnlzError::InvalidFormat(format!(
                "{label} PPTH mismatch: expected '{expected_usb_path}', got '{}'",
                parsed.path
            )));
        }
    }
    if !two_ex.section_fourccs.contains(&"PWV6".to_string())
        || !two_ex.section_fourccs.contains(&"PWV7".to_string())
    {
        return Err(AnlzError::InvalidFormat(
            ".2EX missing CDJ-3000 PWV6/PWV7 3-band sections".into(),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ferrite_types::{CdjaudioFormat, MusicalKey};
    use proptest::prelude::*;

    #[test]
    fn test_anlz_dat_ext_2ex_roundtrip() {
        let track = Track {
            id: 7,
            title: "Subzero".into(),
            artist: "Ben Klock".into(),
            album: "Ostgut".into(),
            remixer: String::new(),
            label: "Ostgut Ton".into(),
            composer: String::new(),
            genre: "Techno".into(),
            comment: String::new(),
            mix_name: String::new(),
            source_path: "/tmp/subzero.wav".into(),
            file_name: "subzero.wav".into(),
            file_size: 55_000_000,
            format: CdjaudioFormat::Wav,
            bpm: 130.0,
            first_beat_ms: 120,
            key: MusicalKey::parse("5A"),
            duration_secs: 180,
            sample_rate: 44_100,
            bit_depth: 16,
            bitrate_kbps: 1411,
            rating: 5,
            color: TrackColor::Aqua,
            track_number: 1,
            disc_number: 1,
            year: 2026,
            play_count: 0,
            autoload_hotcues: true,
            date_added: "2026-12-24".into(),
            lufs: -8.0,
            content_hash: "abc".into(),
            cues: vec![
                CuePoint {
                    id: 1,
                    hot_cue: 1, // Pad A
                    is_loop: false,
                    is_active_loop: false,
                    time_ms: 120,
                    loop_end_ms: None,
                    comment: "INTRO KICK".into(),
                    color: TrackColor::Green,
                    loop_numerator: 0,
                    loop_denominator: 0,
                },
                CuePoint {
                    id: 2,
                    hot_cue: 2, // Pad B loop
                    is_loop: true,
                    is_active_loop: true,
                    time_ms: 64_120,
                    loop_end_ms: Some(65_966),
                    comment: "DROP LOOP".into(),
                    color: TrackColor::Red,
                    loop_numerator: 4,
                    loop_denominator: 1,
                },
                CuePoint {
                    id: 3,
                    hot_cue: 0, // Memory cue
                    is_loop: false,
                    is_active_loop: false,
                    time_ms: 128_000,
                    loop_end_ms: None,
                    comment: "MIX OUT".into(),
                    color: TrackColor::Orange,
                    loop_numerator: 0,
                    loop_denominator: 0,
                },
            ],
            beat_grid: vec![],
            waveform: None,
            tags: vec![],
        };

        let usb_path = "/Contents/Ben Klock/Ostgut/subzero.wav";
        let bundle = compile_anlz_bundle(&track, usb_path);
        verify_anlz_bundle(&bundle, usb_path).expect("bundle must pass pre-flight verifier");

        let parsed_ext = parse_and_verify_anlz(&bundle.ext).unwrap();
        assert_eq!(parsed_ext.hot_cues.len(), 2);
        assert_eq!(parsed_ext.hot_cues[0].comment, "INTRO KICK");
        assert_eq!(parsed_ext.hot_cues[1].loop_end_ms, Some(65_966));
        assert_eq!(parsed_ext.memory_cues.len(), 1);
        assert_eq!(parsed_ext.memory_cues[0].comment, "MIX OUT");
    }

    proptest! {
        #[test]
        fn prop_anlz_bundle_roundtrip(
            path_name in "[a-zA-Z0-9_\\- ]{1,40}",
            cue_ms in 0u32..300_000u32,
            comment in "[\\PC]{0,40}"
        ) {
            let usb_path = format!("/Contents/{path_name}.wav");
            let mut track = Track {
                id: 1,
                title: "Prop".into(),
                artist: "Artist".into(),
                album: String::new(),
                remixer: String::new(),
                label: String::new(),
                composer: String::new(),
                genre: String::new(),
                comment: String::new(),
                mix_name: String::new(),
                source_path: "/tmp/a.wav".into(),
                file_name: "a.wav".into(),
                file_size: 10_000_000,
                format: CdjaudioFormat::Wav,
                bpm: 128.0,
                first_beat_ms: 0,
                key: None,
                duration_secs: 60,
                sample_rate: 44_100,
                bit_depth: 16,
                bitrate_kbps: 1411,
                rating: 0,
                color: TrackColor::None,
                track_number: 1,
                disc_number: 1,
                year: 2026,
                play_count: 0,
                autoload_hotcues: true,
                date_added: "2026-12-24".into(),
                lufs: -9.0,
                content_hash: "h".into(),
                cues: vec![CuePoint {
                    id: 1,
                    hot_cue: 1,
                    is_loop: false,
                    is_active_loop: false,
                    time_ms: cue_ms,
                    loop_end_ms: None,
                    comment: comment.clone(),
                    color: TrackColor::Blue,
                    loop_numerator: 0,
                    loop_denominator: 0,
                }],
                beat_grid: vec![],
                waveform: None,
                tags: vec![],
            };
            let bundle = compile_anlz_bundle(&mut track, &usb_path);
            verify_anlz_bundle(&bundle, &usb_path).unwrap();
            let ext = parse_and_verify_anlz(&bundle.ext).unwrap();
            prop_assert_eq!(&ext.hot_cues[0].comment, &comment);
            prop_assert_eq!(ext.hot_cues[0].time_ms, cue_ms);
        }
    }
}
