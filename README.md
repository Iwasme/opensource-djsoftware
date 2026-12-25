# FERRITE // Open-Source DJ Track Manager & Dual-Format CDJ USB Compiler

**Ferrite** (`ferrite-dj`) is a zero-bloat, zero-cloud, high-speed open-source track preparation studio and CDJ/XDJ USB export compiler written in **Rust** + **Tauri v2** + **WebGPU**.

Built to eliminate everything DJs hate about Rekordbox: no subscriptions, no cloud telemetry daemons, no 4-deck bloated VJ/lighting bloatware, and **no corrupted USB sticks before a gig**.

---

## Hardware Compatibility (Dual-Library Day 1)

Every USB export compiles and **pre-flight verifies** all three Pioneer DJ / AlphaTheta hardware layers simultaneously before atomically swapping files onto the stick:

1. **Legacy DeviceSQL (`PIONEER/rekordbox/export.pdb` + `DEVSETTING.DAT`)**
   - Immutable 4096-byte page compiler in RAM with strict forward-heap vs. backward-row-group non-collision invariants (`used_heap + row_groups * 36 <= 4056`).
   - Seeds all mandatory CDJ browse categories (`Columns` wrapped in `\u{fffa}..\u{fffb}`, `Menu` visibility/sort order, 24 `Keys`, `Colors`, and `History` sync log) plus CRC16-XMODEM verified `DEVSETTING.DAT`.
   - Works on **CDJ-2000NXS2, CDJ-3000, CDJ-2000NXS, XDJ-XZ, XDJ-RX3, XDJ-1000MK2**.
2. **Multi-Tier Track Analysis (`PIONEER/USBANLZ/.../ANLZ0000.{DAT,EXT,2EX}`)**
   - Big-endian `PMAI` containers with `PPTH` UTF-16BE paths, `PVBR` seek tables, `PQTZ` beat grids, `PCOB`/`PCO2` Hot Cues (`A`–`H`) & Memory Cues/Quantized Loops with RGB pad colors and DJ comments, `PWAV`/`PWV2`/`PWV3`/`PWV4`/`PWV5` color waveforms, and **`PWV6`/`PWV7` 3-Band CDJ-3000 waveforms**.
3. **AlphaTheta OneLibrary (`PIONEER/rekordbox/exportLibrary.db`)**
   - SQLCipher-4 AES-256 encrypted SQLite database (`cipher_compatibility = 4`) matching modern hardware schemas (`content`, `cue`, `playlist`, `playlist_content`, `artist`, `album`, `genre`, `key`, `color`, `myTag`, `menuItem`, `category`, `sort`, `property`).
   - Works on **XDJ-AZ, OPUS-QUAD, OMNIS-DUO, CDJ-3000X**, and Rekordbox 7+ ecosystems.

---

## Workspace Architecture

```text
ferrite-dj/
├── crates/
│   ├── ferrite-types/     # Canonical Track, CuePoint, BeatGrid, 3-Band Waveform & 24-Key Camelot wheel
│   ├── ferrite-pdb/       # 4096-byte DeviceSQL export.pdb + DEVSETTING.DAT compiler, parser & proptest suite
│   ├── ferrite-anlz/      # Big-endian .DAT / .EXT / .2EX compiler, parser & proptest suite
│   ├── ferrite-onelib/    # SQLCipher-4 encrypted OneLibrary (exportLibrary.db) compiler & integrity verifier
│   ├── ferrite-dsp/       # Pure-Rust symphonia decoder, rayon + rustfft 3-band spectral/BPM/Key analyzer & 44.1/16 WAV transcoder
│   ├── ferrite-library/   # Local SQLite WAL + FTS5 instant collection, Camelot traffic-light filter & Rekordbox XML importer
│   ├── ferrite-sync/      # Incremental BLAKE3 content-addressed USB sync, auto-transcode guard & cold-disk USB health auditor
│   └── ferrite-cli/       # Headless `ferrite` CLI for library ops, USB compilation & pre-gig stick audits
├── src-tauri/             # Tauri v2 native desktop shell & IPC bridge
└── ui/                    # 120fps WebGPU WGSL 3-band spectral deck & dark hardware prep studio
```

---

## Quick Start

### 1. Run Verification & Property-Based Fuzz Tests
```bash
cargo test --workspace --exclude ferrite-app
```

### 2. CLI Workflow (Seed Playable Masters, Export & Audit a CDJ Stick)
```bash
# Synthesize & FFT-analyze 6 playable 44.1kHz/16-bit club tracks + crates + hot cues
cargo run -p ferrite-cli -- seed-demo

# List collection (supports --search and --harmonic-key 8A)
cargo run -p ferrite-cli -- list

# Import an existing Rekordbox collection.xml (tracks, beatgrids, hot cues, loops, folder tree)
cargo run -p ferrite-cli -- import-xml /path/to/collection.xml

# Compile a Dual-Library CDJ USB tree & run Cold-Disk Binary Health Audit
cargo run -p ferrite-cli -- export-usb ./ferrite-data/virtual-cdj-usb --device-name "FERRITE-CLUB"
cargo run -p ferrite-cli -- verify-usb ./ferrite-data/virtual-cdj-usb
```

### 3. Launch the 120fps WebGPU Prep Studio UI
```bash
# Preview UI directly at http://localhost:1420
cd ui && bun install && bun run dev

# Or run full native Tauri v2 desktop app (requires Rust 1.92+ or Tauri CLI)
cargo tauri dev
```
