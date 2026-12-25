import { invoke } from "@tauri-apps/api/core";
import type {
  BootstrapPayload,
  PlaylistNode,
  Track,
  TrackColorName,
  UsbExportOptions,
  UsbExportReport,
  UsbHealthReport,
  UsbVolumeCandidate,
  WaveformAnalysis,
} from "./types";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

// Deterministic fast PRNG for realistic audio transient micro-structure
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates an authentic mastered club track 3-band spectral profile (4800 frames)
 * with sharp 4/4 kick transients, rolling 16th-note bass groove, off-beat hats,
 * and real DJ arrangement sections (Intro -> Build -> Main Drop -> Breakdown -> Climax -> Outro).
 */
function makeMasteredWaveform(seed: number, bpm = 136, durationSecs = 24): WaveformAnalysis {
  const fps = 16;
  const frames = Math.max(2400, Math.min(5400, durationSecs * fps));
  const framesPerBeat = (60 / bpm) * (frames / durationSecs);
  const rand = mulberry32(seed * 7919 + 104729);

  const scroll: [number, number, number][] = new Array(frames);

  for (let i = 0; i < frames; i++) {
    const progress = i / frames;
    const beatFloat = i / framesPerBeat;
    const beatIdx = Math.floor(beatFloat);
    const beatPhase = beatFloat - beatIdx; // 0..1 within beat
    const sixteenthPhase = (beatFloat * 4) % 1;
    const sixteenthStep = Math.floor((beatFloat * 4) % 16);

    // Arrangement sections
    const isIntro = progress < 0.14;
    const isBreakdown = progress >= 0.48 && progress < 0.66;
    const isBuild = progress >= 0.60 && progress < 0.66;
    const isOutro = progress >= 0.88;

    const sectionGain = isIntro
      ? 0.62 + progress * 2.2
      : isOutro
        ? Math.max(0.35, 1 - (progress - 0.88) * 5.2)
        : 1.0;

    // 1. Sub / Kick Low Band (20-250 Hz): punchy transient spike + rolling sub tail
    const kickActive = !isBreakdown;
    const kickEnv = kickActive ? Math.exp(-beatPhase * 9.5) : 0;
    const subGroovePattern = [0.2, 0.55, 0.82, 0.68][(sixteenthStep + seed) % 4];
    const subRoll = kickActive
      ? subGroovePattern * Math.exp(-sixteenthPhase * 3.2) * (isIntro ? 0.5 : 0.86)
      : 0.22 * (0.5 + 0.5 * Math.sin(i * 0.02));
    const microJitterLow = 0.86 + rand() * 0.24;
    const lowNorm = Math.min(1, Math.max(kickEnv * 0.98, subRoll) * sectionGain * microJitterLow);

    // 2. Mid Band (250-2500 Hz): synth stabs, claps on beats 2 & 4, breakdown pads
    const isSnareBeat = beatIdx % 2 === 1;
    const clapEnv = !isIntro && !isBreakdown && isSnareBeat ? Math.exp(-beatPhase * 13) * 0.85 : 0;
    const stabStep = ((sixteenthStep * 3 + seed) % 8) === 0 || sixteenthStep === 6 || sixteenthStep === 12;
    const stabEnv = stabStep ? Math.exp(-sixteenthPhase * 4.5) * 0.76 : 0.28;
    const padSwell = isBreakdown
      ? 0.52 + 0.34 * Math.sin(((progress - 0.48) / 0.18) * Math.PI)
      : 0.18;
    const buildSnareRoll = isBuild ? Math.exp(-((beatFloat * 8) % 1) * 5) * 0.78 : 0;
    const microJitterMid = 0.78 + rand() * 0.36;
    const midNorm = Math.min(
      1,
      Math.max(clapEnv, stabEnv, padSwell, buildSnareRoll) * sectionGain * microJitterMid
    );

    // 3. High Band (2.5-20 kHz): crisp off-beat 909 open hi-hat + 16th shaker ticks
    const offbeatDist = beatPhase >= 0.48 ? beatPhase - 0.5 : 1;
    const openHat =
      !isBreakdown && offbeatDist >= -0.02 && offbeatDist < 0.32
        ? Math.exp(-Math.max(0, offbeatDist) * 10.5) * 0.92
        : 0;
    const closedHat = !isBreakdown ? Math.exp(-sixteenthPhase * 14) * (0.34 + 0.22 * (sixteenthStep % 2)) : 0.16;
    const riserNoise = isBuild ? ((progress - 0.6) / 0.06) * 0.85 : 0;
    const microJitterHigh = 0.72 + rand() * 0.45;
    const highNorm = Math.min(
      1,
      Math.max(openHat, closedHat, riserNoise) * sectionGain * microJitterHigh
    );

    scroll[i] = [
      Math.round(Math.max(10, lowNorm * 255)),
      Math.round(Math.max(8, midNorm * 245)),
      Math.round(Math.max(6, highNorm * 240)),
    ];
  }

  const previewCols = 240;
  const preview: [number, number, number][] = new Array(previewCols);
  for (let c = 0; c < previewCols; c++) {
    const start = Math.floor((c * frames) / previewCols);
    const end = Math.max(start + 1, Math.floor(((c + 1) * frames) / previewCols));
    let lSum = 0;
    let mSum = 0;
    let hSum = 0;
    let lPeak = 0;
    for (let k = start; k < end; k++) {
      lSum += scroll[k][0];
      mSum += scroll[k][1];
      hSum += scroll[k][2];
      if (scroll[k][0] > lPeak) lPeak = scroll[k][0];
    }
    const cnt = end - start;
    preview[c] = [
      Math.round(lPeak * 0.6 + (lSum / cnt) * 0.4),
      Math.round(mSum / cnt),
      Math.round(hSum / cnt),
    ];
  }

  return { preview_3band: preview, scroll_3band: scroll };
}

const COLOR_FROM_ID: TrackColorName[] = [
  "None",
  "Pink",
  "Red",
  "Orange",
  "Yellow",
  "Green",
  "Aqua",
  "Blue",
  "Purple",
];

const browserBlobUrls = new Map<number, string>();

let browserTracks: Track[] = [
  {
    id: 1,
    title: "Subzero Valve (Original Mix)",
    artist: "Klockwerk & Ignez",
    album: "Ferrite Reference 001",
    remixer: "",
    label: "Ostgut Vault",
    composer: "",
    genre: "Hypnotic Techno",
    comment: "44.1 kHz / 16-bit master",
    mix_name: "Original Mix",
    source_path: "/Masters/01_ferrite_subzero_dub.wav",
    file_name: "01_ferrite_subzero_dub.wav",
    file_size: 42336044,
    format: "Wav",
    bpm: 136.0,
    first_beat_ms: 0,
    key: { id: 8 },
    duration_secs: 348,
    sample_rate: 44100,
    bit_depth: 16,
    bitrate_kbps: 1411,
    rating: 5,
    color: "Aqua",
    track_number: 1,
    disc_number: 1,
    year: 2026,
    play_count: 14,
    autoload_hotcues: true,
    date_added: "2026-12-24",
    lufs: -7.8,
    content_hash: "b3_8f91e04a",
    cues: [
      {
        id: 101,
        hot_cue: 1,
        is_loop: false,
        is_active_loop: false,
        time_ms: 0,
        loop_end_ms: null,
        comment: "Intro",
        color: "Green",
        loop_numerator: 0,
        loop_denominator: 0,
      },
      {
        id: 102,
        hot_cue: 2,
        is_loop: false,
        is_active_loop: false,
        time_ms: 3529,
        loop_end_ms: null,
        comment: "Sub in",
        color: "Red",
        loop_numerator: 0,
        loop_denominator: 0,
      },
      {
        id: 103,
        hot_cue: 3,
        is_loop: false,
        is_active_loop: false,
        time_ms: 49412,
        loop_end_ms: null,
        comment: "Groove",
        color: "Orange",
        loop_numerator: 0,
        loop_denominator: 0,
      },
      {
        id: 104,
        hot_cue: 4,
        is_loop: true,
        is_active_loop: false,
        time_ms: 169412,
        loop_end_ms: 171176,
        comment: "Break 4B",
        color: "Aqua",
        loop_numerator: 4,
        loop_denominator: 1,
      },
      {
        id: 105,
        hot_cue: 0,
        is_loop: false,
        is_active_loop: false,
        time_ms: 229412,
        loop_end_ms: null,
        comment: "Climax",
        color: "Blue",
        loop_numerator: 0,
        loop_denominator: 0,
      },
    ],
    beat_grid: [],
    waveform: makeMasteredWaveform(1, 136, 348),
    tags: ["Hypnotic", "Peak", "Vinyl"],
  },
  {
    id: 2,
    title: "Concrete Hardgroove",
    artist: "Alarico & Chlär",
    album: "Mutual Rhythm",
    remixer: "",
    label: "Vault Series",
    composer: "",
    genre: "Hardgroove",
    comment: "Punchy low-mid percussion",
    mix_name: "Original Mix",
    source_path: "/Masters/02_ferrite_marcel_groove.wav",
    file_name: "02_ferrite_marcel_groove.wav",
    file_size: 42336044,
    format: "Wav",
    bpm: 140.0,
    first_beat_ms: 0,
    key: { id: 9 },
    duration_secs: 326,
    sample_rate: 44100,
    bit_depth: 16,
    bitrate_kbps: 1411,
    rating: 5,
    color: "Red",
    track_number: 2,
    disc_number: 1,
    year: 2026,
    play_count: 22,
    autoload_hotcues: true,
    date_added: "2026-12-24",
    lufs: -7.2,
    content_hash: "b3_77a12c09",
    cues: [
      {
        id: 201,
        hot_cue: 1,
        is_loop: false,
        is_active_loop: false,
        time_ms: 0,
        loop_end_ms: null,
        comment: "Perc in",
        color: "Green",
        loop_numerator: 0,
        loop_denominator: 0,
      },
      {
        id: 202,
        hot_cue: 2,
        is_loop: false,
        is_active_loop: false,
        time_ms: 6857,
        loop_end_ms: null,
        comment: "Rumble",
        color: "Red",
        loop_numerator: 0,
        loop_denominator: 0,
      },
    ],
    beat_grid: [],
    waveform: makeMasteredWaveform(2, 140, 326),
    tags: ["Peak", "Percussive"],
  },
  {
    id: 3,
    title: "Phuture 303 Overdrive",
    artist: "Helena Hauff",
    album: "Return To Disorder",
    remixer: "",
    label: "Tresor",
    composer: "",
    genre: "Acid / Electro",
    comment: "96kHz/24b studio master — auto-converts on CDJ sync",
    mix_name: "Club Master",
    source_path: "/Masters/03_ferrite_acid_303_weapon.flac",
    file_name: "03_ferrite_acid_303_weapon.flac",
    file_size: 68400120,
    format: "Flac",
    bpm: 134.0,
    first_beat_ms: 0,
    key: { id: 7 },
    duration_secs: 374,
    sample_rate: 96000,
    bit_depth: 24,
    bitrate_kbps: 2650,
    rating: 4,
    color: "Yellow",
    track_number: 3,
    disc_number: 1,
    year: 2026,
    play_count: 9,
    autoload_hotcues: true,
    date_added: "2026-12-24",
    lufs: -8.1,
    content_hash: "b3_303ac1d",
    cues: [
      {
        id: 301,
        hot_cue: 1,
        is_loop: false,
        is_active_loop: false,
        time_ms: 0,
        loop_end_ms: null,
        comment: "303 line",
        color: "Yellow",
        loop_numerator: 0,
        loop_denominator: 0,
      },
    ],
    beat_grid: [],
    waveform: makeMasteredWaveform(3, 134, 374),
    tags: ["Acid", "303"],
  },
  {
    id: 4,
    title: "Panorama Glasshouse (08:00 Mix)",
    artist: "Palms Trax & Hunee",
    album: "Dekmantel Selectors",
    remixer: "",
    label: "Dekmantel",
    composer: "",
    genre: "Deep House",
    comment: "Morning closer",
    mix_name: "08:00 Mix",
    source_path: "/Masters/04_ferrite_panorama_sunrise.aiff",
    file_name: "04_ferrite_panorama_sunrise.aiff",
    file_size: 46200000,
    format: "Aiff",
    bpm: 126.0,
    first_beat_ms: 0,
    key: { id: 20 },
    duration_secs: 412,
    sample_rate: 48000,
    bit_depth: 24,
    bitrate_kbps: 2304,
    rating: 5,
    color: "Orange",
    track_number: 4,
    disc_number: 1,
    year: 2026,
    play_count: 18,
    autoload_hotcues: true,
    date_added: "2026-12-24",
    lufs: -9.1,
    content_hash: "b3_9911de",
    cues: [],
    beat_grid: [],
    waveform: makeMasteredWaveform(4, 126, 412),
    tags: ["Sunrise", "Warmup"],
  },
  {
    id: 5,
    title: "Iron Oxide Cathedral",
    artist: "DVS1",
    album: "HUSH",
    remixer: "",
    label: "HUSH",
    composer: "",
    genre: "Driving Techno",
    comment: "Sub-heavy room tool",
    mix_name: "Original Mix",
    source_path: "/Masters/05_ferrite_berghain_closing.wav",
    file_name: "05_ferrite_berghain_closing.wav",
    file_size: 42336044,
    format: "Wav",
    bpm: 138.0,
    first_beat_ms: 0,
    key: { id: 8 },
    duration_secs: 362,
    sample_rate: 44100,
    bit_depth: 16,
    bitrate_kbps: 1411,
    rating: 5,
    color: "Purple",
    track_number: 5,
    disc_number: 1,
    year: 2026,
    play_count: 31,
    autoload_hotcues: true,
    date_added: "2026-12-24",
    lufs: -7.5,
    content_hash: "b3_fe001",
    cues: [
      {
        id: 501,
        hot_cue: 1,
        is_loop: false,
        is_active_loop: false,
        time_ms: 0,
        loop_end_ms: null,
        comment: "Kick",
        color: "Green",
        loop_numerator: 0,
        loop_denominator: 0,
      },
      {
        id: 502,
        hot_cue: 2,
        is_loop: false,
        is_active_loop: false,
        time_ms: 6956,
        loop_end_ms: null,
        comment: "Chord",
        color: "Purple",
        loop_numerator: 0,
        loop_denominator: 0,
      },
    ],
    beat_grid: [],
    waveform: makeMasteredWaveform(5, 138, 362),
    tags: ["Closing", "Sub-Heavy"],
  },
  {
    id: 6,
    title: "Jefferson Ave Nightbus",
    artist: "Jeff Mills",
    album: "Purpose Maker",
    remixer: "",
    label: "Axis",
    composer: "",
    genre: "Detroit Techno",
    comment: "909 ride workout",
    mix_name: "Original Mix",
    source_path: "/Masters/06_ferrite_detroit_transit.wav",
    file_name: "06_ferrite_detroit_transit.wav",
    file_size: 42336044,
    format: "Wav",
    bpm: 135.0,
    first_beat_ms: 0,
    key: { id: 3 },
    duration_secs: 318,
    sample_rate: 44100,
    bit_depth: 16,
    bitrate_kbps: 1411,
    rating: 5,
    color: "Blue",
    track_number: 6,
    disc_number: 1,
    year: 2026,
    play_count: 27,
    autoload_hotcues: true,
    date_added: "2026-12-24",
    lufs: -8.0,
    content_hash: "b3_axis909",
    cues: [],
    beat_grid: [],
    waveform: makeMasteredWaveform(6, 135, 318),
    tags: ["Detroit", "909"],
  },
  {
    id: 7,
    title: "Vermilion Solenoid",
    artist: "Rødhåd & René Wise",
    album: "WSNWG 012",
    remixer: "",
    label: "WSNWG",
    composer: "",
    genre: "Dub Techno",
    comment: "Deep mental tool",
    mix_name: "Original Mix",
    source_path: "/Masters/07_vermilion_solenoid.flac",
    file_name: "07_vermilion_solenoid.flac",
    file_size: 59120400,
    format: "Flac",
    bpm: 137.0,
    first_beat_ms: 0,
    key: { id: 12 },
    duration_secs: 390,
    sample_rate: 88200,
    bit_depth: 24,
    bitrate_kbps: 2410,
    rating: 4,
    color: "Pink",
    track_number: 7,
    disc_number: 1,
    year: 2026,
    play_count: 11,
    autoload_hotcues: true,
    date_added: "2026-12-24",
    lufs: -8.3,
    content_hash: "b3_wsnwg12",
    cues: [],
    beat_grid: [],
    waveform: makeMasteredWaveform(7, 137, 390),
    tags: ["Dub", "Mental"],
  },
];

let browserPlaylists: PlaylistNode[] = [
  { id: 1, parent_id: 0, name: "Winter Tour 2026", is_folder: true, sort_order: 1, track_ids: [] },
  {
    id: 2,
    parent_id: 1,
    name: "Berghain 04:00 Peak",
    is_folder: false,
    sort_order: 1,
    track_ids: [1, 2, 3, 5, 7],
  },
  {
    id: 3,
    parent_id: 1,
    name: "Panorama Sunrise",
    is_folder: false,
    sort_order: 2,
    track_ids: [4, 6, 1],
  },
  {
    id: 4,
    parent_id: 1,
    name: "Detroit & Acid Tools",
    is_folder: false,
    sort_order: 3,
    track_ids: [3, 6, 2],
  },
];

export const FerriteApi = {
  async bootstrap(): Promise<BootstrapPayload> {
    if (isTauriRuntime()) {
      return invoke<BootstrapPayload>("bootstrap_studio");
    }
    return {
      stats: {
        total_tracks: browserTracks.length,
        total_playlists: browserPlaylists.filter((p) => !p.is_folder).length,
        total_cues: browserTracks.reduce((a, t) => a + t.cues.length, 0),
        avg_bpm: 135.1,
        total_duration_secs: browserTracks.reduce((a, t) => a + t.duration_secs, 0),
      },
      tracks: browserTracks,
      playlists: browserPlaylists,
      usb_volumes: [
        {
          name: "CLUB_MAIN_A",
          path: "/Volumes/CLUB_MAIN_A",
          has_pioneer_folder: true,
        },
        {
          name: "CLUB_BACKUP_B",
          path: "/Volumes/CLUB_BACKUP_B",
          has_pioneer_folder: true,
        },
      ],
      active_track: browserTracks[0],
    };
  },

  async loadDeckTrack(trackId: number): Promise<Track> {
    if (isTauriRuntime()) {
      return invoke<Track>("load_deck_track", { trackId });
    }
    return browserTracks.find((t) => t.id === trackId) ?? browserTracks[0];
  },

  async loadTrackAudioDataUrl(trackId: number): Promise<string | null> {
    if (isTauriRuntime()) {
      return invoke<string>("load_track_audio_base64", { trackId });
    }
    return browserBlobUrls.get(trackId) ?? null;
  },

  async updateTrackPrep(input: {
    track_id: number;
    bpm?: number;
    first_beat_ms?: number;
    key_str?: string;
    rating?: number;
    color_id?: number;
    comment?: string;
  }): Promise<Track> {
    if (isTauriRuntime()) {
      return invoke<Track>("update_track_prep_cmd", { input });
    }
    browserTracks = browserTracks.map((t) => {
      if (t.id !== input.track_id) return t;
      return {
        ...t,
        bpm: input.bpm ?? t.bpm,
        first_beat_ms: input.first_beat_ms ?? t.first_beat_ms,
        rating: input.rating ?? t.rating,
        color: input.color_id !== undefined ? COLOR_FROM_ID[input.color_id] ?? t.color : t.color,
        comment: input.comment ?? t.comment,
      };
    });
    return browserTracks.find((t) => t.id === input.track_id)!;
  },

  async setCuePoint(input: {
    track_id: number;
    hot_cue: number;
    time_ms: number;
    loop_end_ms: number | null;
    comment: string;
    color_id: number;
    loop_beats: number;
  }): Promise<Track> {
    if (isTauriRuntime()) {
      return invoke<Track>("set_cue_point_cmd", { input });
    }
    browserTracks = browserTracks.map((t) => {
      if (t.id !== input.track_id) return t;
      const filtered =
        input.hot_cue >= 1 ? t.cues.filter((c) => c.hot_cue !== input.hot_cue) : [...t.cues];
      filtered.push({
        id: Date.now(),
        hot_cue: input.hot_cue,
        is_loop: input.loop_end_ms !== null,
        is_active_loop: false,
        time_ms: input.time_ms,
        loop_end_ms: input.loop_end_ms,
        comment: input.comment,
        color: COLOR_FROM_ID[input.color_id] ?? "Green",
        loop_numerator: input.loop_end_ms ? input.loop_beats : 0,
        loop_denominator: input.loop_end_ms ? 1 : 0,
      });
      filtered.sort((a, b) => a.hot_cue - b.hot_cue || a.time_ms - b.time_ms);
      return { ...t, cues: filtered };
    });
    return browserTracks.find((t) => t.id === input.track_id)!;
  },

  async deleteCuePoint(trackId: number, cueId: number): Promise<Track> {
    if (isTauriRuntime()) {
      return invoke<Track>("delete_cue_point_cmd", { trackId, cueId });
    }
    browserTracks = browserTracks.map((t) =>
      t.id === trackId ? { ...t, cues: t.cues.filter((c) => c.id !== cueId) } : t
    );
    return browserTracks.find((t) => t.id === trackId)!;
  },

  async createCrate(name: string, parentId: number, isFolder: boolean): Promise<PlaylistNode[]> {
    if (isTauriRuntime()) {
      return invoke<PlaylistNode[]>("create_crate_cmd", { name, parentId, isFolder });
    }
    browserPlaylists = [
      ...browserPlaylists,
      {
        id: Date.now() % 100000,
        parent_id: parentId,
        name,
        is_folder: isFolder,
        sort_order: browserPlaylists.length + 1,
        track_ids: [],
      },
    ];
    return browserPlaylists;
  },

  async addTrackToCrate(playlistId: number, trackId: number): Promise<PlaylistNode[]> {
    if (isTauriRuntime()) {
      return invoke<PlaylistNode[]>("add_track_to_crate_cmd", { playlistId, trackId });
    }
    browserPlaylists = browserPlaylists.map((p) =>
      p.id === playlistId && !p.track_ids.includes(trackId)
        ? { ...p, track_ids: [...p.track_ids, trackId] }
        : p
    );
    return browserPlaylists;
  },

  async removeTrackFromCrate(playlistId: number, trackId: number): Promise<PlaylistNode[]> {
    if (isTauriRuntime()) {
      return invoke<PlaylistNode[]>("remove_track_from_crate_cmd", { playlistId, trackId });
    }
    browserPlaylists = browserPlaylists.map((p) =>
      p.id === playlistId
        ? { ...p, track_ids: p.track_ids.filter((id) => id !== trackId) }
        : p
    );
    return browserPlaylists;
  },

  async importBrowserAudioFile(file: File): Promise<Track> {
    const cleanTitle = file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || file.name;
    const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
    const format: Track["format"] =
      ext === "wav"
        ? "Wav"
        : ext === "flac"
          ? "Flac"
          : ext === "aiff" || ext === "aif"
            ? "Aiff"
            : ext === "m4a"
              ? "M4a"
              : "Mp3";
    const nextId = Math.max(0, ...browserTracks.map((t) => t.id)) + 1;
    const objectUrl = URL.createObjectURL(file);
    let durationSecs = 312;
    try {
      durationSecs = await new Promise<number>((resolve) => {
        const probe = new Audio(objectUrl);
        probe.preload = "metadata";
        const done = (d: number) => resolve(Number.isFinite(d) && d > 1 ? Math.round(d) : 312);
        probe.onloadedmetadata = () => done(probe.duration);
        probe.onerror = () => done(312);
        setTimeout(() => done(312), 1200);
      });
    } catch {
      durationSecs = 312;
    }
    browserBlobUrls.set(nextId, objectUrl);
    const created: Track = {
      id: nextId,
      title: cleanTitle,
      artist: "Local import",
      album: "",
      remixer: "",
      label: "",
      composer: "",
      genre: "Electronic",
      comment: "",
      mix_name: "",
      source_path: file.name,
      file_name: file.name,
      file_size: file.size,
      format,
      bpm: 134.0,
      first_beat_ms: 0,
      key: { id: 8 },
      duration_secs: durationSecs,
      sample_rate: 44100,
      bit_depth: 16,
      bitrate_kbps: 1411,
      rating: 0,
      color: "Aqua",
      track_number: nextId,
      disc_number: 1,
      year: 2026,
      play_count: 0,
      autoload_hotcues: true,
      date_added: new Date().toISOString().slice(0, 10),
      lufs: -8.0,
      content_hash: `local_${nextId}`,
      cues: [
        {
          id: nextId * 100 + 1,
          hot_cue: 1,
          is_loop: false,
          is_active_loop: false,
          time_ms: 0,
          loop_end_ms: null,
          comment: "Start",
          color: "Green",
          loop_numerator: 0,
          loop_denominator: 0,
        },
      ],
      beat_grid: [],
      waveform: makeMasteredWaveform(nextId, 134, durationSecs),
      tags: [],
    };
    browserTracks = [created, ...browserTracks];
    return created;
  },

  async importAudioPath(path: string): Promise<Track> {
    if (isTauriRuntime()) {
      return invoke<Track>("import_audio_path_cmd", { path });
    }
    throw new Error("Filesystem audio decode runs in the native Tauri desktop window");
  },

  async importRekordboxXml(xmlPath: string): Promise<[number, number]> {
    if (isTauriRuntime()) {
      return invoke<[number, number]>("import_rekordbox_xml_cmd", { xmlPath });
    }
    throw new Error("Filesystem XML import runs in the native Tauri desktop window");
  },

  async listUsbTargets(): Promise<UsbVolumeCandidate[]> {
    if (isTauriRuntime()) {
      return invoke<UsbVolumeCandidate[]>("list_usb_targets_cmd");
    }
    return [
      {
        name: "CLUB_MAIN_A",
        path: "/Volumes/CLUB_MAIN_A",
        has_pioneer_folder: true,
      },
      {
        name: "CLUB_BACKUP_B",
        path: "/Volumes/CLUB_BACKUP_B",
        has_pioneer_folder: true,
      },
    ];
  },

  async exportCdjUsb(targetPath: string, options: UsbExportOptions): Promise<UsbExportReport> {
    if (isTauriRuntime()) {
      return invoke<UsbExportReport>("export_cdj_usb_cmd", { targetPath, options });
    }
    await new Promise((r) => setTimeout(r, 420));
    return {
      target_root: targetPath,
      elapsed_ms: 42,
      tracks_exported: browserTracks.length,
      playlists_exported: browserPlaylists.length,
      audio_files_copied: browserTracks.length,
      audio_files_skipped_incremental: 0,
      audio_files_transcoded_to_cdj_wav: 2,
      anlz_files_written: browserTracks.length * 3,
      pdb_size_bytes: 180224,
      pdb_pages_verified: 44,
      onelibrary_verified: options.include_onelibrary,
      devsetting_crc_verified: true,
      total_bytes_written: 294820192,
    };
  },

  async auditCdjUsb(targetPath: string): Promise<UsbHealthReport> {
    if (isTauriRuntime()) {
      return invoke<UsbHealthReport>("audit_cdj_usb_cmd", { targetPath });
    }
    await new Promise((r) => setTimeout(r, 260));
    return {
      target_root: targetPath,
      healthy: true,
      devsetting_ok: true,
      pdb_ok: true,
      pdb_tracks: browserTracks.length,
      pdb_playlists: browserPlaylists.length,
      pdb_pages: 44,
      onelibrary_present: true,
      onelibrary_encrypted_ok: true,
      onelibrary_tracks: browserTracks.length,
      anlz_verified_count: browserTracks.length * 3,
      audio_files_present: browserTracks.length,
      missing_audio_paths: [],
      issues: [],
    };
  },
};
