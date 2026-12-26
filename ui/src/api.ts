import { invoke } from "@tauri-apps/api/core";
import {
  DEFAULT_STUDIO_SETTINGS,
  isHarmonicCamelotMatch,
  CAMELOT_MAP,
  type BootstrapPayload,
  type CuePoint,
  type LibraryMaintenanceReport,
  type PlaylistNode,
  type SmartPlaylistRule,
  type StudioSettings,
  type Track,
  type TrackColorName,
  type TrackMatch,
  type UsbExportOptions,
  type UsbExportReport,
  type UsbHealthReport,
  type UsbVolumeCandidate,
  type WaveformAnalysis,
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
 * Generates an authentic high-resolution club track 3-band spectral profile (75 Hz scroll +
 * 600-column RMS-balanced full-track preview, matching Pioneer Rekordbox / CDJ-3000 structure):
 * - Punchy DJ Intro -> Sub-bass & groove drop at Bar 3 ("Sub in") -> Mid-track Breakdown
 *   (bass filters out so emerald/amber synths & cyan highs dominate) -> Snare/Riser Build +
 *   2-beat pre-drop gap -> Climax Drop 2 -> Percussive DJ Mix-Out Outro.
 */
function makeMasteredWaveform(seed: number, bpm = 136, durationSecs = 300): WaveformAnalysis {
  const fps = 75;
  const frames = Math.max(6000, Math.min(28000, Math.round(durationSecs * fps)));
  const framesPerBeat = (60 / bpm) * (frames / Math.max(1, durationSecs));
  const rand = mulberry32(seed * 7919 + 104729);

  const subInBar = 2; // Bar 3 (0-indexed barIdx === 2, ~3.53s at 136 BPM -> Cue B "Sub in")
  const breakStart = 0.43 + ((seed % 3) - 1) * 0.025;
  const breakEnd = breakStart + 0.165;
  const buildEnd = breakEnd + 0.055;
  const gapStart = buildEnd - 0.007;

  const scroll: [number, number, number][] = new Array(frames);

  for (let i = 0; i < frames; i++) {
    const progress = i / frames;
    const beatFloat = i / framesPerBeat;
    const beatIdx = Math.floor(beatFloat);
    const barIdx = Math.floor(beatIdx / 4);
    const beatPhase = beatFloat - beatIdx; // 0..1 within beat
    const sixteenthFloat = beatFloat * 4;
    const sixteenthIdx = Math.floor(sixteenthFloat);
    const sixteenthPhase = sixteenthFloat - sixteenthIdx;
    const sixteenthStep = sixteenthIdx % 16;

    const isEarlyIntro = barIdx < subInBar;
    const isIntro = progress < 0.11;
    const isBreakdown = progress >= breakStart && progress < breakEnd;
    const isBuild = progress >= breakEnd && progress < gapStart;
    const isPreDropGap = progress >= gapStart && progress < buildEnd;
    const isClimax = progress >= buildEnd && progress < 0.86;
    const isOutro = progress >= 0.86;

    // Realistic PCM audio crest micro-texture so envelope edges look like real audio, never smooth curves
    const grainL = 0.84 + rand() * 0.2;
    const grainM = 0.72 + rand() * 0.36;
    const grainH = 0.66 + rand() * 0.42;

    if (isPreDropGap) {
      const tail = Math.max(0.06, 1 - (progress - gapStart) / Math.max(0.001, buildEnd - gapStart));
      scroll[i] = [
        Math.round(12 * tail),
        Math.round(118 * tail * grainM),
        Math.round(168 * tail * grainH),
      ];
      continue;
    }

    const sectionGain = isEarlyIntro
      ? 0.82
      : isIntro
        ? 0.9 + (progress / 0.11) * 0.06
        : isOutro
          ? Math.max(0.48, 0.94 - ((progress - 0.86) / 0.14) * 0.44)
          : isClimax
            ? 1.0
            : 0.95;

    // 1. LOW BAND (20-250 Hz — Meaty 909/Club Kick + Sidechained Rolling Sub-Bass -> Red in RGB / Blue in 3Band)
    let lowNorm = 0;
    if (!isBreakdown && !isBuild) {
      // Fat club kick body: holds solid chest for ~30% of beat before rounded decay
      const kickBody = Math.exp(-Math.pow(beatPhase * 2.75, 1.42));
      // Sidechained rolling techno/house sub-bass swells between kicks (ducks slightly at 0.52 for open hat)
      const sidechainEnv = Math.min(1, Math.pow(beatPhase, 0.65) * 1.45);
      const hatDuck = beatPhase >= 0.48 && beatPhase < 0.68 ? 0.56 : 1.0;
      const groovePattern = [0.64, 0.48, 0.72, 0.58][(sixteenthStep + seed) % 4];
      const subRumble = isEarlyIntro
        ? 0.16 * Math.exp(-beatPhase * 2.5)
        : groovePattern * sidechainEnv * hatDuck * (0.86 + 0.14 * Math.exp(-sixteenthPhase * 2.2));
      lowNorm = Math.min(1, Math.max(kickBody * 0.97, subRumble) * sectionGain * grainL);
    } else if (isBuild) {
      const buildProg = (progress - breakEnd) / Math.max(0.001, gapStart - breakEnd);
      lowNorm = (0.08 + 0.26 * buildProg * Math.exp(-((beatFloat * 2) % 1) * 4.5)) * grainL;
    } else {
      // Breakdown: bass filtered out so Emerald-Green mids & Cyan-Blue highs dominate
      lowNorm = (0.04 + 0.045 * Math.sin(progress * 95)) * grainL;
    }

    // 2. MID BAND (250-2500 Hz — Snares/Claps, Acid/Chord Stabs, Vocals & Pads -> Green in RGB / Amber in 3Band)
    const isSnareBeat = beatIdx % 2 === 1;
    const clapTransient =
      !isEarlyIntro && !isBreakdown && isSnareBeat
        ? Math.exp(-Math.pow(beatPhase * 4.6, 1.2)) * 0.86
        : 0;
    const phraseMod = 0.76 + 0.24 * Math.sin((barIdx / 8) * Math.PI);
    const stabActive =
      !isOutro &&
      !isEarlyIntro &&
      (((sixteenthStep * 3 + seed + (barIdx % 4)) % 5 === 0) ||
        sixteenthStep === 3 ||
        sixteenthStep === 11 ||
        sixteenthStep === 14);
    const synthStab = stabActive
      ? Math.exp(-sixteenthPhase * 2.8) * (isClimax ? 0.82 : isIntro ? 0.56 : 0.74) * phraseMod
      : 0.22 * phraseMod;
    const breakdownPad = isBreakdown
      ? (0.52 + 0.4 * Math.sin(((progress - breakStart) / (breakEnd - breakStart)) * Math.PI)) *
        (0.78 + 0.22 * Math.sin(beatFloat * 2.0 + sixteenthPhase))
      : 0;
    const buildProg = isBuild ? (progress - breakEnd) / Math.max(0.001, gapStart - breakEnd) : 0;
    const snareRollRate = buildProg < 0.45 ? 2 : buildProg < 0.78 ? 4 : 8;
    const buildSnare = isBuild
      ? Math.exp(-((beatFloat * snareRollRate) % 1) * 3.8) * (0.54 + 0.44 * buildProg)
      : 0;
    const midNorm = Math.min(
      1,
      Math.max(clapTransient, synthStab, breakdownPad, buildSnare) * sectionGain * grainM
    );

    // 3. HIGH BAND (2.5-20 kHz — Crisp Off-Beat 909 Open Hat, 16th Shakers & Risers -> Blue/Cyan in RGB / White in 3Band)
    const offbeatPhase = beatPhase >= 0.47 ? beatPhase - 0.47 : -1;
    const openHat =
      !isBreakdown && offbeatPhase >= 0 && offbeatPhase < 0.34
        ? Math.exp(-offbeatPhase * 6.8) * (isClimax ? 0.82 : 0.74)
        : 0;
    const sixteenthShaker = !isBreakdown
      ? Math.exp(-sixteenthPhase * 6.5) * (0.28 + 0.22 * ((sixteenthStep + 1) % 2))
      : 0.24 * Math.exp(-sixteenthPhase * 6.0);
    const crashOnPhrase =
      barIdx % 8 === 0 && beatIdx % 4 === 0 && !isBreakdown
        ? Math.exp(-beatPhase * 1.9) * 0.84
        : 0;
    const noiseRiser = isBuild ? (0.42 + 0.56 * buildProg) : 0;
    const breakdownAir = isBreakdown
      ? (0.3 + 0.42 * Math.abs(Math.sin(sixteenthFloat * 0.9))) * breakdownPad
      : 0;
    const highNorm = Math.min(
      1,
      Math.max(openHat, sixteenthShaker, crashOnPhrase, noiseRiser, breakdownAir) *
        sectionGain *
        grainH
    );

    scroll[i] = [
      Math.round(Math.max(4, Math.min(255, lowNorm * 255))),
      Math.round(Math.max(4, Math.min(255, midNorm * 252))),
      Math.round(Math.max(4, Math.min(255, highNorm * 248))),
    ];
  }

  // RMS-balanced peak-envelope 600-col preview so drops stay rich Red/Amber and breakdowns vivid Green/Cyan
  const previewCols = 600;
  const preview: [number, number, number][] = new Array(previewCols);
  for (let c = 0; c < previewCols; c++) {
    const start = Math.floor((c * frames) / previewCols);
    const end = Math.max(start + 1, Math.floor(((c + 1) * frames) / previewCols));
    let sqL = 0;
    let sqM = 0;
    let sqH = 0;
    let maxEnv = 0;
    for (let k = start; k < end; k++) {
      const [lv, mv, hv] = scroll[k];
      sqL += lv * lv;
      sqM += mv * mv;
      sqH += hv * hv;
      const env = Math.max(lv, mv * 0.94, hv * 0.88);
      if (env > maxEnv) maxEnv = env;
    }
    const cnt = end - start;
    const rL = Math.sqrt(sqL / cnt);
    const rM = Math.sqrt(sqM / cnt);
    const rH = Math.sqrt(sqH / cnt);
    const maxR = Math.max(1, rL, rM * 0.94, rH * 0.88);
    const gain = maxEnv / maxR;
    preview[c] = [
      Math.min(255, Math.round(rL * gain)),
      Math.min(255, Math.round(rM * gain)),
      Math.min(255, Math.round(rH * gain)),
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
  {
    id: 5,
    parent_id: 0,
    name: "Peak Time Weapons",
    is_folder: false,
    sort_order: 2,
    track_ids: [1, 2],
    smart_rule: {
      required_tags: ["Peak"],
      excluded_tags: [],
      bpm_min: 134,
      bpm_max: null,
      min_rating: null,
      harmonic_key: null,
    },
  },
];

let browserTrackMatches: TrackMatch[] = [
  { track_a_id: 1, track_b_id: 5, note: "Swap bass at bar 33" },
  { track_a_id: 1, track_b_id: 2, note: "Peak percussion lift" },
  { track_a_id: 4, track_b_id: 6, note: "Morning groove blend" },
];

const SETTINGS_STORAGE_KEY = "ferrite.studio.settings.v1";

function loadBrowserSettings(): StudioSettings {
  if (typeof window === "undefined") return DEFAULT_STUDIO_SETTINGS;
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StudioSettings>;
      return {
        ...DEFAULT_STUDIO_SETTINGS,
        ...parsed,
        tag_categories: Array.isArray(parsed.tag_categories)
          ? parsed.tag_categories
          : DEFAULT_STUDIO_SETTINGS.tag_categories,
      };
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_STUDIO_SETTINGS;
}

let browserSettings: StudioSettings = loadBrowserSettings();

function persistBrowserSettings(next: StudioSettings): StudioSettings {
  browserSettings = next;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }
  return browserSettings;
}

function evaluateBrowserSmartPlaylists(): PlaylistNode[] {
  return browserPlaylists.map((pl) => {
    if (!pl.smart_rule) return pl;
    const rule = pl.smart_rule;
    const targetKeyId = rule.harmonic_key
      ? Number(
          Object.entries(CAMELOT_MAP).find(
            ([, v]) => v.camelot.toUpperCase() === rule.harmonic_key?.toUpperCase()
          )?.[0] ?? 0
        ) || null
      : null;

    const matched = browserTracks
      .filter((tr) => {
        if (rule.min_rating !== null && tr.rating < rule.min_rating) return false;
        if (rule.bpm_min !== null && tr.bpm < rule.bpm_min) return false;
        if (rule.bpm_max !== null && tr.bpm > rule.bpm_max) return false;
        if (targetKeyId && !isHarmonicCamelotMatch(tr.key?.id, targetKeyId)) return false;
        for (const req of rule.required_tags) {
          if (!tr.tags.some((tg) => tg.toLowerCase() === req.toLowerCase())) return false;
        }
        for (const exc of rule.excluded_tags) {
          if (tr.tags.some((tg) => tg.toLowerCase() === exc.toLowerCase())) return false;
        }
        return true;
      })
      .sort((a, b) => a.bpm - b.bpm)
      .map((t) => t.id);

    return { ...pl, track_ids: matched };
  });
}

export const FerriteApi = {
  async bootstrap(): Promise<BootstrapPayload> {
    if (isTauriRuntime()) {
      return invoke<BootstrapPayload>("bootstrap_studio");
    }
    const evaluatedPlaylists = evaluateBrowserSmartPlaylists();
    return {
      stats: {
        total_tracks: browserTracks.length,
        total_playlists: evaluatedPlaylists.filter((p) => !p.is_folder).length,
        total_cues: browserTracks.reduce((a, t) => a + t.cues.length, 0),
        avg_bpm: 135.1,
        total_duration_secs: browserTracks.reduce((a, t) => a + t.duration_secs, 0),
      },
      settings: browserSettings,
      tracks: browserTracks,
      playlists: evaluatedPlaylists,
      track_matches: browserTrackMatches,
      usb_volumes: [
        {
          name: "Club Main A",
          path: "/Volumes/Club Main A",
          has_pioneer_folder: true,
        },
        {
          name: "Club Backup B",
          path: "/Volumes/Club Backup B",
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
    is_active_loop?: boolean;
  }): Promise<Track> {
    if (isTauriRuntime()) {
      return invoke<Track>("set_cue_point_cmd", {
        input: { ...input, is_active_loop: Boolean(input.is_active_loop) },
      });
    }
    browserTracks = browserTracks.map((t) => {
      if (t.id !== input.track_id) return t;
      const filtered =
        input.hot_cue >= 1
          ? t.cues.filter((c) => c.hot_cue !== input.hot_cue)
          : input.is_active_loop
            ? t.cues.filter((c) => !c.is_active_loop)
            : [...t.cues];
      filtered.push({
        id: Date.now(),
        hot_cue: input.hot_cue,
        is_loop: input.loop_end_ms !== null,
        is_active_loop: Boolean(input.is_active_loop && input.loop_end_ms !== null),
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

  async setTrackTags(trackId: number, tags: string[]): Promise<Track> {
    if (isTauriRuntime()) {
      return invoke<Track>("set_track_tags_cmd", { trackId, tags });
    }
    const clean: string[] = [];
    for (const raw of tags) {
      const trimmed = raw.trim();
      if (trimmed && !clean.some((e) => e.toLowerCase() === trimmed.toLowerCase())) {
        clean.push(trimmed);
      }
    }
    browserTracks = browserTracks.map((t) => (t.id === trackId ? { ...t, tags: clean } : t));
    return browserTracks.find((t) => t.id === trackId)!;
  },

  async saveStudioSettings(settings: StudioSettings): Promise<StudioSettings> {
    if (isTauriRuntime()) {
      return invoke<StudioSettings>("save_studio_settings_cmd", { settings });
    }
    return persistBrowserSettings(settings);
  },

  async renameOrDeleteTag(oldName: string, newName: string | null): Promise<StudioSettings> {
    if (isTauriRuntime()) {
      return invoke<StudioSettings>("rename_or_delete_tag_cmd", { oldName, newName });
    }
    const targetOld = oldName.trim().toLowerCase();
    const cleanNew = newName?.trim() || null;

    const nextCategories = browserSettings.tag_categories.map((cat) => {
      const out: string[] = [];
      for (const tg of cat.tags) {
        if (tg.toLowerCase() === targetOld) {
          if (cleanNew && !out.some((e) => e.toLowerCase() === cleanNew.toLowerCase())) {
            out.push(cleanNew);
          }
        } else if (!out.some((e) => e.toLowerCase() === tg.toLowerCase())) {
          out.push(tg);
        }
      }
      return { ...cat, tags: out };
    });

    browserTracks = browserTracks.map((tr) => {
      if (!tr.tags.some((t) => t.toLowerCase() === targetOld)) return tr;
      const nextTags: string[] = [];
      for (const t of tr.tags) {
        if (t.toLowerCase() === targetOld) {
          if (cleanNew && !nextTags.some((e) => e.toLowerCase() === cleanNew.toLowerCase())) {
            nextTags.push(cleanNew);
          }
        } else if (!nextTags.some((e) => e.toLowerCase() === t.toLowerCase())) {
          nextTags.push(t);
        }
      }
      return { ...tr, tags: nextTags };
    });

    return persistBrowserSettings({
      ...browserSettings,
      tag_categories: nextCategories,
    });
  },

  async deleteTracksBatch(trackIds: number[]): Promise<void> {
    if (isTauriRuntime()) {
      return invoke<void>("delete_tracks_batch_cmd", { trackIds });
    }
    const removeSet = new Set(trackIds);
    browserTracks = browserTracks.filter((t) => !removeSet.has(t.id));
    browserPlaylists = browserPlaylists.map((p) => ({
      ...p,
      track_ids: p.track_ids.filter((id) => !removeSet.has(id)),
    }));
    browserTrackMatches = browserTrackMatches.filter(
      (m) => !removeSet.has(m.track_a_id) && !removeSet.has(m.track_b_id)
    );
  },

  async toggleTrackMatch(
    trackAId: number,
    trackBId: number,
    note?: string
  ): Promise<TrackMatch[]> {
    if (isTauriRuntime()) {
      return invoke<TrackMatch[]>("toggle_track_match_cmd", {
        trackAId,
        trackBId,
        note: note ?? null,
      });
    }
    if (trackAId === trackBId) return browserTrackMatches;
    const lo = Math.min(trackAId, trackBId);
    const hi = Math.max(trackAId, trackBId);
    const exists = browserTrackMatches.some((m) => m.track_a_id === lo && m.track_b_id === hi);
    if (exists) {
      browserTrackMatches = browserTrackMatches.filter(
        (m) => !(m.track_a_id === lo && m.track_b_id === hi)
      );
    } else {
      browserTrackMatches = [
        ...browserTrackMatches,
        { track_a_id: lo, track_b_id: hi, note: (note ?? "").trim() },
      ];
    }
    return browserTrackMatches;
  },

  async createSmartCrate(
    name: string,
    parentId: number,
    rule: SmartPlaylistRule
  ): Promise<PlaylistNode[]> {
    if (isTauriRuntime()) {
      return invoke<PlaylistNode[]>("create_smart_crate_cmd", { name, parentId, rule });
    }
    browserPlaylists = [
      ...browserPlaylists,
      {
        id: Date.now() % 100000,
        parent_id: parentId,
        name,
        is_folder: false,
        sort_order: browserPlaylists.length + 1,
        track_ids: [],
        smart_rule: rule,
      },
    ];
    return evaluateBrowserSmartPlaylists();
  },

  async sortPlaylistByKeyBpm(playlistId: number): Promise<PlaylistNode[]> {
    if (isTauriRuntime()) {
      return invoke<PlaylistNode[]>("sort_playlist_key_bpm_cmd", { playlistId });
    }
    browserPlaylists = browserPlaylists.map((pl) => {
      if (pl.id !== playlistId || pl.is_folder || pl.smart_rule) return pl;
      const sortedIds = [...pl.track_ids].sort((idA, idB) => {
        const a = browserTracks.find((t) => t.id === idA);
        const b = browserTracks.find((t) => t.id === idB);
        if (!a || !b) return 0;
        const slot = (t: Track) => {
          if (!t.key) return 999;
          const num = ((t.key.id - 1) % 12) + 1;
          const maj = t.key.id > 12 ? 1 : 0;
          return num * 2 + maj;
        };
        return slot(a) - slot(b) || a.bpm - b.bpm;
      });
      return { ...pl, track_ids: sortedIds };
    });
    return evaluateBrowserSmartPlaylists();
  },

  async autoPhraseCues(trackId: number, includeActiveEndLoop = true): Promise<Track> {
    if (isTauriRuntime()) {
      return invoke<Track>("auto_phrase_cues_cmd", { trackId, includeActiveEndLoop });
    }
    browserTracks = browserTracks.map((tr) => {
      if (tr.id !== trackId) return tr;
      const beatMs = 60000 / Math.max(60, tr.bpm);
      const barMs = beatMs * 4;
      const totalMs = Math.max(4000, tr.duration_secs * 1000);
      const phraseMs = (tr.duration_secs < 90 ? 4 : 32) * barMs;
      const labels = ["INTRO", "PHRASE 2", "BUILD / BREAK", "MAIN DROP", "MIX OUT"];
      const keptHotCues = tr.cues.filter((c) => c.hot_cue >= 1);
      const memCues: CuePoint[] = labels
        .map((label, idx) => ({
          id: Date.now() + idx,
          hot_cue: 0,
          is_loop: false,
          is_active_loop: false,
          time_ms: Math.round(tr.first_beat_ms + idx * phraseMs),
          loop_end_ms: null,
          comment: label,
          color: (idx === labels.length - 1 ? "Orange" : "Aqua") as TrackColorName,
          loop_numerator: 0,
          loop_denominator: 0,
        }))
        .filter((c) => c.time_ms + barMs * 2 < totalMs);

      if (includeActiveEndLoop && totalMs > tr.first_beat_ms + beatMs * 16) {
        const totalBeats = Math.floor((totalMs - tr.first_beat_ms) / beatMs);
        const loopIn = Math.round(tr.first_beat_ms + Math.max(4, totalBeats - 16) * beatMs);
        memCues.push({
          id: Date.now() + 99,
          hot_cue: 0,
          is_loop: true,
          is_active_loop: true,
          time_ms: loopIn,
          loop_end_ms: Math.round(loopIn + beatMs * 4),
          comment: "SAFE END LOOP",
          color: "Red",
          loop_numerator: 4,
          loop_denominator: 1,
        });
      }
      return { ...tr, cues: [...memCues, ...keptHotCues] };
    });
    return browserTracks.find((t) => t.id === trackId)!;
  },

  async maintainLibrary(pickFolder = false): Promise<LibraryMaintenanceReport> {
    if (isTauriRuntime()) {
      return invoke<LibraryMaintenanceReport>("maintain_library_cmd", {
        searchFolder: null,
        pickFolder,
      });
    }
    const seen = new Set<string>();
    let duplicates = 0;
    const deduped: Track[] = [];
    for (const tr of browserTracks) {
      const key = tr.content_hash || `${tr.artist.toLowerCase()}::${tr.title.toLowerCase()}`;
      if (seen.has(key)) {
        duplicates++;
      } else {
        seen.add(key);
        deduped.push(tr);
      }
    }
    browserTracks = deduped;
    return {
      missing_before: 0,
      relocated_tracks: 0,
      duplicates_merged: duplicates,
      missing_remaining: 0,
    };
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
    return evaluateBrowserSmartPlaylists();
  },

  async addTrackToCrate(playlistId: number, trackId: number): Promise<PlaylistNode[]> {
    if (isTauriRuntime()) {
      return invoke<PlaylistNode[]>("add_track_to_crate_cmd", { playlistId, trackId });
    }
    browserPlaylists = browserPlaylists.map((p) =>
      p.id === playlistId && !p.smart_rule && !p.track_ids.includes(trackId)
        ? { ...p, track_ids: [...p.track_ids, trackId] }
        : p
    );
    return evaluateBrowserSmartPlaylists();
  },

  async removeTrackFromCrate(playlistId: number, trackId: number): Promise<PlaylistNode[]> {
    if (isTauriRuntime()) {
      return invoke<PlaylistNode[]>("remove_track_from_crate_cmd", { playlistId, trackId });
    }
    browserPlaylists = browserPlaylists.map((p) =>
      p.id === playlistId && !p.smart_rule
        ? { ...p, track_ids: p.track_ids.filter((id) => id !== trackId) }
        : p
    );
    return evaluateBrowserSmartPlaylists();
  },

  async importBrowserAudioFile(
    file: File,
    targetPlaylistId: number | null = null
  ): Promise<Track> {
    const rawStem = file.name.replace(/\.[^.]+$/, "").trim() || file.name;
    const dashSplit = rawStem.split(/\s+-\s+/);
    const parsedArtist = dashSplit.length >= 2 ? dashSplit[0].trim() : "Local import";
    const cleanTitle =
      dashSplit.length >= 2
        ? dashSplit.slice(1).join(" - ").trim()
        : rawStem.replace(/[_]+/g, " ").trim();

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
    browserBlobUrls.set(nextId, objectUrl);

    // Real client-side Web Audio PCM DSP analysis (BPM, Key, and 3-Band Spectral Waveform)
    let durationSecs = 312;
    let sampleRate = 44100;
    let detectedBpm = 132.0;
    let firstBeatMs = 0;
    let detectedKeyId = 8; // 8A Am fallback
    let waveform: WaveformAnalysis | null = null;

    try {
      const ab = await file.arrayBuffer();
      const ctx = new AudioContext();
      const audioBuf = await ctx.decodeAudioData(ab);
      void ctx.close();

      durationSecs = Math.max(1, Math.round(audioBuf.duration));
      sampleRate = audioBuf.sampleRate;
      const ch0 = audioBuf.getChannelData(0);
      const ch1 = audioBuf.numberOfChannels > 1 ? audioBuf.getChannelData(1) : ch0;
      const totalSamples = ch0.length;

      // 1. Real 3-Band Time-Domain Filter Bank Waveform (~60fps scroll frames + 600 preview cols)
      const targetFrames = Math.max(4800, Math.min(22000, durationSecs * 56));
      const hop = Math.max(1, Math.floor(totalSamples / targetFrames));
      const scroll: [number, number, number][] = new Array(targetFrames);
      let lp = 0;
      let bp = 0;
      let maxLow = 0.001;
      let maxMid = 0.001;
      let maxHigh = 0.001;
      const rawTriplets = new Float32Array(targetFrames * 3);

      for (let f = 0; f < targetFrames; f++) {
        const start = f * hop;
        const end = Math.min(totalSamples, start + hop);
        const step = Math.max(1, Math.floor((end - start) / 64));
        let lAcc = 0;
        let mAcc = 0;
        let hAcc = 0;
        let count = 0;
        for (let i = start; i < end; i += step) {
          const s = (ch0[i] + ch1[i]) * 0.5;
          lp += 0.035 * (s - lp);
          bp += 0.22 * (s - lp - bp);
          const hp = s - lp - bp;
          lAcc += Math.abs(lp);
          mAcc += Math.abs(bp);
          hAcc += Math.abs(hp);
          count++;
        }
        const inv = 1 / Math.max(1, count);
        const lv = lAcc * inv;
        const mv = mAcc * inv;
        const hv = hAcc * inv;
        if (lv > maxLow) maxLow = lv;
        if (mv > maxMid) maxMid = mv;
        if (hv > maxHigh) maxHigh = hv;
        rawTriplets[f * 3] = lv;
        rawTriplets[f * 3 + 1] = mv;
        rawTriplets[f * 3 + 2] = hv;
      }

      for (let f = 0; f < targetFrames; f++) {
        scroll[f] = [
          Math.min(255, Math.round(Math.pow(rawTriplets[f * 3] / maxLow, 0.85) * 255)),
          Math.min(255, Math.round(Math.pow(rawTriplets[f * 3 + 1] / maxMid, 0.85) * 245)),
          Math.min(255, Math.round(Math.pow(rawTriplets[f * 3 + 2] / maxHigh, 0.85) * 240)),
        ];
      }

      const previewCols = 600;
      const preview: [number, number, number][] = new Array(previewCols);
      for (let c = 0; c < previewCols; c++) {
        const s0 = Math.floor((c * targetFrames) / previewCols);
        const s1 = Math.max(s0 + 1, Math.floor(((c + 1) * targetFrames) / previewCols));
        let lP = 0;
        let mS = 0;
        let hS = 0;
        for (let k = s0; k < s1; k++) {
          if (scroll[k][0] > lP) lP = scroll[k][0];
          mS += scroll[k][1];
          hS += scroll[k][2];
        }
        preview[c] = [lP, Math.round(mS / (s1 - s0)), Math.round(hS / (s1 - s0))];
      }
      waveform = { preview_3band: preview, scroll_3band: scroll };

      // 2. Low-Band Onset Autocorrelation BPM & Downbeat Detector (80..170 BPM)
      const envHz = targetFrames / Math.max(1, audioBuf.duration);
      const onset = new Float32Array(targetFrames);
      for (let f = 1; f < targetFrames; f++) {
        onset[f] = Math.max(0, rawTriplets[f * 3] - rawTriplets[(f - 1) * 3]);
      }
      let bestScore = -1;
      let bestBpm = 128;
      for (let cand = 84; cand <= 168; cand += 0.5) {
        const lag = (60 / cand) * envHz;
        let corr = 0;
        const limit = Math.min(targetFrames, Math.floor(envHz * 45));
        for (let f = 0; f + lag * 2 < limit; f++) {
          const i1 = Math.round(f + lag);
          const i2 = Math.round(f + lag * 2);
          corr += onset[f] * (onset[i1] + 0.5 * onset[i2]);
        }
        if (corr > bestScore) {
          bestScore = corr;
          bestBpm = cand;
        }
      }
      detectedBpm = Number(bestBpm.toFixed(1));
      let peakOnset = 0;
      let peakFrame = 0;
      const scanFirstFrames = Math.min(targetFrames, Math.ceil(envHz * 4));
      for (let f = 0; f < scanFirstFrames; f++) {
        if (onset[f] > peakOnset) {
          peakOnset = onset[f];
          peakFrame = f;
        }
      }
      firstBeatMs = Math.round((peakFrame / envHz) * 1000);

      // 3. 12-Pitch-Class Goertzel Chromagram -> Krumhansl-Schmuckler Camelot Key (1A..12B)
      const chroma = new Float64Array(12);
      const sliceStart = Math.floor(totalSamples * 0.2);
      const winLen = Math.min(8192, totalSamples - sliceStart);
      if (winLen > 1024) {
        for (let oct = 2; oct <= 5; oct++) {
          for (let pc = 0; pc < 12; pc++) {
            const midi = (oct + 1) * 12 + pc;
            const freq = 440 * Math.pow(2, (midi - 69) / 12);
            const k = Math.round((winLen * freq) / sampleRate);
            const w = (2 * Math.PI * k) / winLen;
            const coeff = 2 * Math.cos(w);
            let s1 = 0;
            let s2 = 0;
            for (let n = 0; n < winLen; n += 2) {
              const sample = ch0[sliceStart + n];
              const s0 = sample + coeff * s1 - s2;
              s2 = s1;
              s1 = s0;
            }
            chroma[pc] += s1 * s1 + s2 * s2 - coeff * s1 * s2;
          }
        }
        const majorProfile = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
        const minorProfile = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
        // Pitch class 0=C .. 11=B -> Camelot IDs (1..12 = 1A..12A minor, 13..24 = 1B..12B major)
        const minorToCamelot = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10];
        const majorToCamelot = [20, 15, 22, 17, 24, 19, 14, 21, 16, 23, 18, 13];
        let bestKeyCorr = -Infinity;
        for (let root = 0; root < 12; root++) {
          let majSum = 0;
          let minSum = 0;
          for (let i = 0; i < 12; i++) {
            const c = chroma[(root + i) % 12];
            majSum += c * majorProfile[i];
            minSum += c * minorProfile[i];
          }
          if (minSum > bestKeyCorr) {
            bestKeyCorr = minSum;
            detectedKeyId = minorToCamelot[root];
          }
          if (majSum > bestKeyCorr) {
            bestKeyCorr = majSum;
            detectedKeyId = majorToCamelot[root];
          }
        }
      }
    } catch {
      waveform = makeMasteredWaveform(nextId, detectedBpm, durationSecs);
    }

    const created: Track = {
      id: nextId,
      title: cleanTitle,
      artist: parsedArtist,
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
      bpm: detectedBpm,
      first_beat_ms: firstBeatMs,
      key: { id: detectedKeyId },
      duration_secs: durationSecs,
      sample_rate: sampleRate,
      bit_depth: 16,
      bitrate_kbps: Math.max(128, Math.round((file.size * 8) / (durationSecs * 1000))),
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
          time_ms: firstBeatMs,
          loop_end_ms: null,
          comment: "Beat 1",
          color: "Green",
          loop_numerator: 0,
          loop_denominator: 0,
        },
      ],
      beat_grid: [],
      waveform: waveform ?? makeMasteredWaveform(nextId, detectedBpm, durationSecs),
      tags: [],
    };
    browserTracks = [created, ...browserTracks];
    if (targetPlaylistId !== null) {
      browserPlaylists = browserPlaylists.map((p) =>
        p.id === targetPlaylistId && !p.track_ids.includes(nextId)
          ? { ...p, track_ids: [...p.track_ids, nextId] }
          : p
      );
    }
    return created;
  },

  async importPathsBatch(
    paths: string[],
    targetPlaylistId: number | null = null
  ): Promise<[number, number]> {
    if (isTauriRuntime()) {
      return invoke<[number, number]>("import_paths_batch_cmd", {
        paths,
        targetPlaylistId,
      });
    }
    return [0, 0];
  },

  async pickAndImportAudio(targetPlaylistId: number | null = null): Promise<[number, number]> {
    if (isTauriRuntime()) {
      return invoke<[number, number]>("pick_and_import_audio_cmd", { targetPlaylistId });
    }
    return [0, 0];
  },

  async reanalyzeTrack(trackId: number, fluidBeatgrid = false): Promise<Track> {
    if (isTauriRuntime()) {
      return invoke<Track>("reanalyze_track_cmd", { trackId, fluidBeatgrid });
    }
    await new Promise((r) => setTimeout(r, 180));
    browserTracks = browserTracks.map((tr) => {
      if (tr.id !== trackId) return tr;
      if (!fluidBeatgrid) return { ...tr, beat_grid: [] };
      const beatMs = 60000 / Math.max(60, tr.bpm);
      const count = Math.min(512, Math.floor((tr.duration_secs * 1000) / beatMs));
      let curMs = tr.first_beat_ms;
      const grid = Array.from({ length: count }, (_, idx) => {
        // Subtle organic live-drummer micro-groove around base BPM
        const drift = Math.sin(idx / 8) * 0.45;
        const localBpm = tr.bpm + drift;
        const entry = {
          beat_number: (idx % 4) + 1,
          bpm_x100: Math.round(localBpm * 100),
          time_ms: Math.round(curMs),
        };
        curMs += 60000 / localBpm;
        return entry;
      });
      return { ...tr, beat_grid: grid };
    });
    return browserTracks.find((t) => t.id === trackId) ?? browserTracks[0];
  },

  async importCdjUsb(usbPath: string): Promise<[number, number]> {
    if (isTauriRuntime()) {
      return invoke<[number, number]>("import_cdj_usb_cmd", { usbPath });
    }
    await new Promise((r) => setTimeout(r, 260));
    const folderName = `USB · ${usbPath.split("/").pop() || "CLUB_USB"}`;
    if (!browserPlaylists.some((p) => p.is_folder && p.name === folderName)) {
      const fid = 950;
      browserPlaylists = [
        ...browserPlaylists,
        {
          id: fid,
          parent_id: 0,
          name: folderName,
          is_folder: true,
          sort_order: browserPlaylists.length + 1,
          track_ids: [],
        },
        {
          id: 951,
          parent_id: fid,
          name: "Recovered Club Set",
          is_folder: false,
          sort_order: 1,
          track_ids: [1, 2, 5],
        },
      ];
      return [3, 1];
    }
    return [browserTracks.length, 1];
  },

  async exportPortableBackup(): Promise<string> {
    if (isTauriRuntime()) {
      return invoke<string>("export_portable_backup_cmd", { targetPath: null });
    }
    const snapshot = {
      device_name: "FERRITE-PORTABLE-BACKUP",
      export_date: new Date().toISOString().slice(0, 10),
      tracks: browserTracks.map((t) => ({ ...t, waveform: null })),
      playlists: evaluateBrowserSmartPlaylists(),
      track_matches: browserTrackMatches,
    };
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "ferrite-library-backup.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return "~/Downloads/ferrite-library-backup.json";
  },

  async syncAppleMusic(): Promise<[number, number]> {
    if (isTauriRuntime()) {
      return invoke<[number, number]>("sync_apple_music_cmd");
    }
    await new Promise((r) => setTimeout(r, 320));
    const existingFolder = browserPlaylists.find(
      (p) => p.is_folder && p.name.toLowerCase() === "apple music"
    );
    const folderId = existingFolder ? existingFolder.id : 900;
    if (!existingFolder) {
      browserPlaylists = [
        ...browserPlaylists,
        {
          id: folderId,
          parent_id: 0,
          name: "Apple Music",
          is_folder: true,
          sort_order: browserPlaylists.length + 1,
          track_ids: [],
        },
        {
          id: 901,
          parent_id: folderId,
          name: "Club Favorites",
          is_folder: false,
          sort_order: browserPlaylists.length + 2,
          track_ids: [1, 4, 5],
        },
      ];
      return [3, 1];
    }
    return [3, 1];
  },

  async exportRekordboxXml(targetPath: string | null = null): Promise<string> {
    if (isTauriRuntime()) {
      return invoke<string>("export_rekordbox_xml_cmd", { targetPath });
    }
    return "~/Desktop/ferrite-rekordbox.xml";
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
        name: "Club Main A",
        path: "/Volumes/Club Main A",
        has_pioneer_folder: true,
      },
      {
        name: "Club Backup B",
        path: "/Volumes/Club Backup B",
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
