import { z } from 'zod';
import type { Preset, ToolManifest } from './types';

/**
 * Files the Video tool takes. Not `.ts` (MPEG transport streams): in a dropped
 * folder that extension is far more often TypeScript. `.mts`/`.m2ts` are in.
 */
export const VIDEO_INPUT_EXTS = [
  '.mp4',
  '.m4v',
  '.mov',
  '.mkv',
  '.webm',
  '.avi',
  '.wmv',
  '.mts',
  '.m2ts',
  '.mpg',
  '.mpeg',
  '.3gp',
  '.flv',
] as const;

/** A container and, when the picture is encoded, the codec it is encoded with. */
export const VIDEO_FORMATS = [
  'keep',
  'mp4-h264',
  'mp4-h265',
  'mp4-av1',
  'mov-h264',
  'mov-h265',
  'mkv-h264',
  'mkv-h265',
  'mkv-av1',
  'mkv-vp9',
  'webm-vp9',
  'webm-av1',
] as const;
export type VideoFormat = (typeof VIDEO_FORMATS)[number];

/** Every format that encodes the picture: all but `keep`, which follows each file. */
export type VideoCodecFormat = Exclude<VideoFormat, 'keep'>;

export type VideoCodec = 'h264' | 'hevc' | 'av1' | 'vp9';
export type VideoContainer = 'mp4' | 'mov' | 'mkv' | 'webm';

/**
 * - `copy`: the streams are copied as they are, with no loss and no waiting;
 *   only the container changes (and the cut, and the metadata).
 * - `high` / `balanced` / `small`: constant quality, so each file gets the
 *   size its content needs.
 * - `size`: two passes aimed at a file size.
 */
export const VIDEO_QUALITIES = ['copy', 'high', 'balanced', 'small', 'size'] as const;
export type VideoQuality = (typeof VIDEO_QUALITIES)[number];

/** Caps on the shorter side of the picture: 1080 means 1920×1080 or 1080×1920. */
export const VIDEO_SIDE_CAPS = [2160, 1440, 1080, 720, 480, 360] as const;

export const VIDEO_CROPS = ['none', '16:9', '9:16', '1:1', '4:5'] as const;
export type VideoCrop = (typeof VIDEO_CROPS)[number];

/**
 * - `keep`: copied when the new container can hold it, otherwise encoded at
 *   a generous bitrate.
 * - `smaller`: encoded at a lower bitrate (unless it already is lower).
 * - `remove`: no sound in the copy.
 */
export const VIDEO_AUDIO = ['keep', 'smaller', 'remove'] as const;
export type VideoAudio = (typeof VIDEO_AUDIO)[number];

/** Longest cut point accepted, in seconds (a little over 11 days). */
const MAX_SECONDS = 1_000_000;

export const VideoOptionsSchema = z.strictObject({
  format: z.enum(VIDEO_FORMATS),
  quality: z.enum(VIDEO_QUALITIES),
  /** For `quality: 'size'`, in MB of 1024 × 1024 bytes, as sizes are shown in the app. */
  targetMB: z.number().min(1).max(100_000),
  /** Cap on the shorter side, in pixels, or null to keep it. Never enlarges. */
  maxSide: z.number().int().min(144).max(4320).nullable(),
  /** A centred crop to this shape, applied before the cap. */
  crop: z.enum(VIDEO_CROPS),
  /** Where every file's copy starts, in seconds from its beginning; null = the beginning. */
  trimStart: z.number().min(0).max(MAX_SECONDS).nullable(),
  /** Where every file's copy ends, in seconds from its beginning; null = the end. */
  trimEnd: z.number().positive().max(MAX_SECONDS).nullable(),
  audio: z.enum(VIDEO_AUDIO),
  /** Metadata (GPS location, dates, camera) is stripped unless this is true. */
  keepMetadata: z.boolean(),
});

export type VideoOptions = z.infer<typeof VideoOptionsSchema>;

export const VIDEO_CODEC_LABEL: Record<VideoCodec, string> = {
  h264: 'H.264',
  hevc: 'H.265',
  av1: 'AV1',
  vp9: 'VP9',
};

/** Extensions a kept format keeps as they are; anything else becomes MP4. */
const KEEP_EXT: Readonly<Record<string, string>> = {
  '.mp4': '.mp4',
  '.m4v': '.m4v',
  '.mov': '.mov',
  '.mkv': '.mkv',
  '.webm': '.webm',
};

const CONTAINER_OF_EXT: Readonly<Record<string, VideoContainer>> = {
  '.mp4': 'mp4',
  '.m4v': 'mp4',
  '.mov': 'mov',
  '.mkv': 'mkv',
  '.webm': 'webm',
};

/** The container a format writes; `keep` follows each file, so it has none. */
export function containerOfFormat(format: VideoCodecFormat): VideoContainer {
  return format.slice(0, format.indexOf('-')) as VideoContainer;
}

/** Extension (with dot) of the copy made from a file with `inputExt`. */
export function videoOutputExt(inputExt: string, format: VideoFormat): string {
  if (format === 'keep') return KEEP_EXT[inputExt.toLowerCase()] ?? '.mp4';
  return `.${containerOfFormat(format)}`;
}

/** The container behind an extension, or null for one the tool only reads. */
export function containerOfExt(ext: string): VideoContainer | null {
  return CONTAINER_OF_EXT[ext.toLowerCase()] ?? null;
}

/** The codec a format asks for, or null for `keep` (which follows each file). */
export function codecOfFormat(format: VideoFormat): VideoCodec | null {
  switch (format) {
    case 'keep':
      return null;
    case 'mp4-h264':
    case 'mov-h264':
    case 'mkv-h264':
      return 'h264';
    case 'mp4-h265':
    case 'mov-h265':
    case 'mkv-h265':
      return 'hevc';
    case 'mp4-av1':
    case 'mkv-av1':
    case 'webm-av1':
      return 'av1';
    case 'mkv-vp9':
    case 'webm-vp9':
      return 'vp9';
  }
}

// ── What a copy of ffmpeg can do ────────────────────────────────────────
//
// Not every ffmpeg is built with every encoder. Homebrew's has no zimg, so no
// `zscale` (HDR cannot become standard-range H.264), and a minimal build may
// lack AV1 or Opus. The add-on manager asks a copy once what it has; the
// window greys out what it lacks, and the engine refuses early, in words,
// rather than failing half-way through a file.

/** The software encoder behind each codec. */
export const VIDEO_ENCODER: Record<VideoCodec, string> = {
  h264: 'libx264',
  hevc: 'libx265',
  av1: 'libsvtav1',
  vp9: 'libvpx-vp9',
};

/** The two sounds the tool encodes: AAC everywhere but WebM, which takes Opus. */
export type VideoSoundCodec = 'aac' | 'opus';

export const SOUND_ENCODER: Record<VideoSoundCodec, string> = { aac: 'aac', opus: 'libopus' };

export const SOUND_LABEL: Record<VideoSoundCodec, string> = { aac: 'AAC', opus: 'Opus' };

/** Pictures that MKV pairs with Opus, as WebM would. */
const OPUS_PICTURES: ReadonlySet<string> = new Set(['vp9', 'av1', 'vp8']);

/**
 * The sound encoded beside a picture: Opus in WebM, and in MKV beside VP9 or
 * AV1; AAC everywhere else. `pictureCodec` is what the copy's picture will be.
 */
export function preferredSound(container: VideoContainer, pictureCodec: string): VideoSoundCodec {
  if (container === 'webm') return 'opus';
  return container === 'mkv' && OPUS_PICTURES.has(pictureCodec) ? 'opus' : 'aac';
}

export interface SoundChoice {
  codec: VideoSoundCodec;
  /** This ffmpeg lacks the preferred sound, so MKV, which holds both, gets the other. */
  standIn: boolean;
  /** This ffmpeg cannot write `codec` either: only sound that can be copied goes in. */
  missing: boolean;
}

/** The sound this copy of ffmpeg will encode for a container and picture. */
export function chooseSound(
  container: VideoContainer,
  pictureCodec: string,
  features: readonly string[] | null,
): SoundChoice {
  const lacks = (codec: VideoSoundCodec): boolean =>
    missingFeatures(features, [SOUND_ENCODER[codec]]).length > 0;
  const preferred = preferredSound(container, pictureCodec);
  if (!lacks(preferred)) return { codec: preferred, standIn: false, missing: false };
  const other: VideoSoundCodec = preferred === 'aac' ? 'opus' : 'aac';
  if (container === 'mkv' && !lacks(other)) return { codec: other, standIn: true, missing: false };
  return { codec: preferred, standIn: false, missing: true };
}

/** The filters that bring HDR down to the standard range H.264 is played in. */
export const TONEMAP_FILTERS: readonly string[] = ['zscale', 'tonemap'];

/** Everything the tool may need that not every build of ffmpeg has. */
export const VIDEO_FEATURES: readonly string[] = [
  ...Object.values(VIDEO_ENCODER),
  ...Object.values(SOUND_ENCODER),
  ...TONEMAP_FILTERS,
];

/** The Audio tool's MP3 encoder: LAME, which some builds leave out. */
export const MP3_ENCODER = 'libmp3lame';

/**
 * What a copy of ffmpeg is asked about: everything the Video and Audio tools
 * may need that not every build has. A record of the answer names this list,
 * so that an answer to a shorter one is asked again (see the add-on manager).
 */
export const FFMPEG_FEATURES: readonly string[] = [...VIDEO_FEATURES, MP3_ENCODER];

/** The two lists a copy of ffmpeg is asked for, in this order. */
export const FFMPEG_FEATURE_QUERIES: readonly (readonly string[])[] = [
  ['-hide_banner', '-encoders'],
  ['-hide_banner', '-filters'],
];

/**
 * One entry of either list: its flags, then its name. " V....D libx264  …" and
 * " .S zscale  V->V …"; the legend lines (" V..... = Video") have no name.
 */
const LISTED = /^\s*[A-Z.|]{2,6}\s+([\w-]+)\s/;

/**
 * Which of `FFMPEG_FEATURES` a copy has, from the answers to
 * `FFMPEG_FEATURE_QUERIES`. Null when an answer lists nothing at all: that is
 * an ffmpeg that did not understand the question, not one that has nothing.
 */
export function parseFfmpegFeatures(outputs: readonly string[]): string[] | null {
  if (outputs.length === 0) return null;
  const wanted = new Set(FFMPEG_FEATURES);
  const found = new Set<string>();
  for (const output of outputs) {
    let listed = 0;
    for (const line of output.split(/\r?\n/)) {
      const name = LISTED.exec(line)?.[1];
      if (!name) continue;
      listed += 1;
      if (wanted.has(name)) found.add(name);
    }
    if (listed === 0) return null;
  }
  return FFMPEG_FEATURES.filter((name) => found.has(name));
}

/** Which of `needs` a copy lacks. Nothing, when what it has is not known (null). */
export function missingFeatures(
  features: readonly string[] | null,
  needs: readonly string[],
): string[] {
  return features === null ? [] : needs.filter((name) => !features.includes(name));
}

/** Why this copy of ffmpeg cannot write a format at all; null when it can, or nobody knows. */
export function formatUnavailable(
  format: VideoFormat,
  features: readonly string[] | null,
): string | null {
  const codec = codecOfFormat(format);
  if (codec === null) return null;
  const encoder = VIDEO_ENCODER[codec];
  return missingFeatures(features, [encoder]).length > 0
    ? `This copy of ffmpeg cannot write ${VIDEO_CODEC_LABEL[codec]} (it has no ${encoder}). Choose another format.`
    : null;
}

/**
 * A caveat about the sound under these settings, when this copy of ffmpeg
 * cannot encode the sound the chosen container needs. Not a refusal: sound
 * that is already right is copied, and needs no encoder.
 */
export function soundCaveat(
  options: Pick<VideoOptions, 'format' | 'audio'>,
  features: readonly string[] | null,
): string | null {
  if (options.format === 'keep' || options.audio === 'remove') return null;
  const container = containerOfFormat(options.format);
  const sound = chooseSound(container, codecOfFormat(options.format)!, features);
  if (!sound.missing) return null;
  if (container === 'mkv') {
    return 'This copy of ffmpeg cannot write AAC or Opus sound, so MKV can only copy each video’s sound as it is. Where it has to be converted, set Sound to Remove.';
  }
  return sound.codec === 'opus'
    ? 'This copy of ffmpeg cannot write Opus sound, so only videos whose sound is already Opus or Vorbis can become WebM. For the others, set Sound to Remove.'
    : `This copy of ffmpeg cannot write AAC sound, so videos whose sound ${container === 'mov' ? 'MOV' : 'MP4'} cannot hold as it is need Sound set to Remove.`;
}

/** What the Add-Ons page says a copy of ffmpeg can and cannot do, in the tools' terms. */
const FFMPEG_ABILITIES: ReadonlyArray<{ label: string; needs: readonly string[] }> = [
  { label: 'H.264', needs: [VIDEO_ENCODER.h264] },
  { label: 'H.265', needs: [VIDEO_ENCODER.hevc] },
  { label: 'AV1', needs: [VIDEO_ENCODER.av1] },
  { label: 'VP9', needs: [VIDEO_ENCODER.vp9] },
  { label: 'AAC sound', needs: [SOUND_ENCODER.aac] },
  { label: 'Opus sound', needs: [SOUND_ENCODER.opus] },
  { label: 'HDR video as H.264', needs: TONEMAP_FILTERS },
  { label: 'MP3', needs: [MP3_ENCODER] },
];

export function describeFfmpegFeatures(features: readonly string[]): {
  can: string[];
  /** Each with what it lacks, e.g. "AV1 (no libsvtav1)". */
  cannot: string[];
} {
  const can: string[] = [];
  const cannot: string[] = [];
  for (const { label, needs } of FFMPEG_ABILITIES) {
    const missing = missingFeatures(features, needs);
    if (missing.length === 0) can.push(label);
    else cannot.push(`${label} (no ${missing.join(' or ')})`);
  }
  return { can, cannot };
}

/** 90 → "1:30", 3725.5 → "1:02:05.5". Tenths only when there are some. */
export function formatClock(seconds: number): string {
  const tenths = Math.round(seconds * 10);
  const whole = Math.floor(tenths / 10);
  const fraction = tenths % 10;
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const ss = `${String(s).padStart(2, '0')}${fraction ? `.${fraction}` : ''}`;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/**
 * Reads a point in time as people type it: "90", "1:30", "1:02:05", "12.5".
 * Null for anything else, including a minutes or seconds part of 60 or more
 * after a colon.
 */
export function parseClock(text: string): number | null {
  const trimmed = text.trim();
  const match = /^(?:(?:(\d+):)?(\d+):)?(\d+(?:[.,]\d+)?)$/.exec(trimmed);
  if (!match) return null;
  const [, hours, minutes, seconds] = match;
  const s = Number(seconds!.replace(',', '.'));
  const m = minutes === undefined ? 0 : Number(minutes);
  const h = hours === undefined ? 0 : Number(hours);
  if (minutes !== undefined && s >= 60) return null;
  if (hours !== undefined && m >= 60) return null;
  const total = h * 3600 + m * 60 + s;
  return Number.isFinite(total) && total <= MAX_SECONDS ? total : null;
}

const base: VideoOptions = {
  format: 'mp4-h264',
  quality: 'balanced',
  targetMB: 25,
  maxSide: null,
  crop: 'none',
  trimStart: null,
  trimEnd: null,
  audio: 'keep',
  keepMetadata: false,
};

export const VIDEO_PRESETS: readonly Preset<VideoOptions>[] = [
  {
    id: 'smaller',
    label: 'Smaller MP4',
    description: 'H.264 MP4 at balanced quality. Plays on everything.',
    options: base,
  },
  {
    id: 'max-25mb',
    label: '≤ 25 MB',
    description:
      'MP4 no larger than 25 MB, for chat apps and email. Long videos are scaled down to stay watchable.',
    options: { ...base, quality: 'size', maxSide: 1080, audio: 'smaller' },
  },
  {
    id: 'vertical',
    label: 'Vertical 9:16',
    description: 'Centre crop for Reels, Shorts and TikTok, at most 1080 pixels wide.',
    options: { ...base, crop: '9:16', maxSide: 1080 },
  },
  {
    id: 'archive',
    label: 'H.265 archive',
    description:
      'High quality in about half the space of H.264. Slower, and older devices may not play it.',
    options: { ...base, format: 'mp4-h265', quality: 'high' },
  },
  {
    id: 'web-av1',
    label: 'AV1 for websites',
    description: 'WebM with AV1: the smallest files at this quality. Modern browsers only.',
    options: { ...base, format: 'webm-av1' },
  },
  {
    id: 'container',
    label: 'Change container only',
    description:
      'Re-wraps MOV or MKV as MP4 without re-encoding, when the video fits. Fast and lossless.',
    options: { ...base, quality: 'copy' },
  },
];

export const videoManifest: ToolManifest<VideoOptions> = {
  id: 'video',
  title: 'Video',
  mode: 'per-file',
  accepts: VIDEO_INPUT_EXTS,
  optionsSchema: VideoOptionsSchema,
  defaults: base,
  presets: VIDEO_PRESETS,
  outputExt: (inputExt, options) => videoOutputExt(inputExt, options.format),
  validate(options) {
    if (options.quality === 'copy' && (options.crop !== 'none' || options.maxSide !== null)) {
      return 'Copying keeps the picture as it is, so it cannot crop or resize. Choose a quality instead.';
    }
    if (
      options.trimStart !== null &&
      options.trimEnd !== null &&
      options.trimEnd <= options.trimStart
    ) {
      return 'The end of the cut must come after its start.';
    }
    return null;
  },
  usesAddons: ['ffmpeg'],
  // Each encode already uses every core; two at once only finish later.
  maxConcurrent: 1,
  // Nor beside a join: the two take turns.
  sharesSlot: 'video-encode',
  slotHolderName: 'the video being converted',
};
