import type { Outcome } from '@shared/engine-protocol';
import { formatBytes } from '@shared/format';
import {
  chooseSound,
  codecOfFormat,
  containerOfExt,
  formatClock,
  missingFeatures,
  SOUND_ENCODER,
  SOUND_LABEL,
  TONEMAP_FILTERS,
  VIDEO_CODEC_LABEL,
  VIDEO_ENCODER,
  videoOutputExt,
  type SoundChoice,
  type VideoCodec,
  type VideoContainer,
  type VideoCrop,
  type VideoOptions,
  type VideoSoundCodec,
} from '@shared/tools/video';
import {
  isHdr,
  type AudioStream,
  type MediaInfo,
  type SubtitleStream,
  type VideoStream,
} from './probe';
import { INPUT_GUARDS, inputUrl, outputUrl } from './safety';

// Everything here is decided before ffmpeg runs, from what ffprobe said and
// the options, and none of it touches the disk: the tests drive it directly.

export const MIB = 1024 * 1024;

export const MUXER: Record<VideoContainer, string> = {
  mp4: 'mp4',
  mov: 'mov',
  mkv: 'matroska',
  webm: 'webm',
};

export const CONTAINER_LABEL: Record<VideoContainer, string> = {
  mp4: 'MP4',
  mov: 'MOV',
  mkv: 'MKV',
  webm: 'WebM',
};

/** What each codec ffprobe may report is called, for sentences. */
const CODEC_NAME: Readonly<Record<string, string>> = {
  ...VIDEO_CODEC_LABEL,
  vp8: 'VP8',
  prores: 'ProRes',
  mpeg4: 'MPEG-4',
  mpeg2video: 'MPEG-2',
  mpeg1video: 'MPEG-1',
  mjpeg: 'Motion JPEG',
  wmv3: 'WMV',
  vc1: 'VC-1',
  dnxhd: 'DNxHD',
  h263: 'H.263',
  flv1: 'Flash video',
};

export const nameOf = (codec: string): string => CODEC_NAME[codec] ?? codec.toUpperCase();

/** Codecs that can be copied into a container as they are. Null: any. */
export const COPY_VIDEO: Record<VideoContainer, ReadonlySet<string> | null> = {
  mp4: new Set(['h264', 'hevc', 'av1', 'mpeg4']),
  mov: new Set(['h264', 'hevc', 'prores', 'mjpeg', 'mpeg4']),
  mkv: null,
  webm: new Set(['vp8', 'vp9', 'av1']),
};

export const COPY_AUDIO: Record<VideoContainer, ReadonlySet<string> | null> = {
  mp4: new Set(['aac', 'mp3', 'ac3', 'eac3', 'alac', 'opus', 'flac']),
  mov: new Set([
    'aac',
    'mp3',
    'ac3',
    'eac3',
    'alac',
    'pcm_s16le',
    'pcm_s16be',
    'pcm_s24le',
    'pcm_s24be',
    'pcm_f32le',
  ]),
  mkv: null,
  webm: new Set(['opus', 'vorbis']),
};

/** Codecs each container is written with when the picture is encoded. */
const ENCODABLE: Record<VideoContainer, readonly VideoCodec[]> = {
  mp4: ['h264', 'hevc', 'av1'],
  mov: ['h264', 'hevc'],
  mkv: ['h264', 'hevc', 'av1', 'vp9'],
  webm: ['vp9', 'av1'],
};

/** "Same as original" re-encodes in the same family; VP8 has moved on to VP9. */
const FAMILY: Readonly<Record<string, VideoCodec>> = {
  h264: 'h264',
  hevc: 'hevc',
  av1: 'av1',
  vp9: 'vp9',
  vp8: 'vp9',
};

/**
 * Constant-quality settings. Each codec's scale is its own; these are the
 * points where the three give about the same picture.
 */
export const CRF: Record<VideoCodec, Record<'high' | 'balanced' | 'small', number>> = {
  h264: { high: 20, balanced: 23, small: 28 },
  hevc: { high: 22, balanced: 26, small: 30 },
  av1: { high: 27, balanced: 34, small: 41 },
  vp9: { high: 27, balanced: 33, small: 39 },
};

/** Software encoders only, at speeds that suit a batch on an ordinary computer. */
export const ENCODER_ARGS: Record<VideoCodec, readonly string[]> = {
  h264: ['-c:v', VIDEO_ENCODER.h264, '-preset', 'medium'],
  hevc: ['-c:v', VIDEO_ENCODER.hevc, '-preset', 'medium', '-x265-params', 'log-level=error'],
  av1: ['-c:v', VIDEO_ENCODER.av1, '-preset', '7'],
  vp9: ['-c:v', VIDEO_ENCODER.vp9, '-deadline', 'good', '-cpu-used', '3', '-row-mt', '1'],
};

/** Per stream, by channel count: mono, stereo, more. Opus gets stereo for more. */
const AUDIO_RATES: Record<VideoSoundCodec, Record<'keep' | 'smaller', readonly number[]>> = {
  aac: { keep: [96_000, 192_000, 384_000], smaller: [64_000, 128_000, 256_000] },
  opus: { keep: [64_000, 160_000, 160_000], smaller: [48_000, 96_000, 96_000] },
};

/**
 * Bits per pixel per frame below which a picture falls apart into blocks.
 * Aiming at a size, a smaller picture with enough bits beats a big one
 * without; newer codecs need fewer.
 */
const BITS_PER_PIXEL_FLOOR: Record<VideoCodec, number> = {
  h264: 0.03,
  hevc: 0.02,
  vp9: 0.02,
  av1: 0.017,
};

/** Shorter sides tried, largest first, when a size target needs a smaller picture. */
const FIT_STEPS = [2160, 1440, 1080, 720, 540, 480, 360, 240] as const;

/** Below this, there is no picture worth having. */
const MIN_VIDEO_BITRATE = 48_000;

/** The share of a target size given to the streams; the rest is container overhead. */
const CONTAINER_SHARE = 0.96;

const CROP_SHAPES: Record<Exclude<VideoCrop, 'none'>, readonly [number, number]> = {
  '16:9': [16, 9],
  '9:16': [9, 16],
  '1:1': [1, 1],
  '4:5': [4, 5],
};

export interface Geometry {
  width: number;
  height: number;
  /** Filters that get there, in order; empty when the picture is untouched. */
  filters: string[];
  cropped: boolean;
  scaled: boolean;
}

export type VideoPlan =
  | { mode: 'copy'; codec: string; tag: string | null }
  | {
      mode: 'encode';
      codec: VideoCodec;
      width: number;
      height: number;
      filters: string[];
      pixFmt: 'yuv420p' | 'yuv420p10le';
      /** HDR brought down to standard range, for a codec that is only played in 8 bits. */
      tonemap: boolean;
      /** Constant quality, or null when aiming at a size. */
      crf: number | null;
      /** Target bits per second for two passes, or null. */
      bitrate: number | null;
    };

export type AudioPlan =
  | { mode: 'none' }
  | { mode: 'copy'; streams: AudioStream[]; bitrates: number[] }
  | {
      mode: 'encode';
      codec: VideoSoundCodec;
      streams: AudioStream[];
      bitrates: number[];
      /** Per stream: mixed down to stereo (Opus beyond two channels). */
      downmix: boolean[];
    };

export interface EncodePlan {
  container: VideoContainer;
  videoIndex: number;
  video: VideoPlan;
  audio: AudioPlan;
  /** Subtitle tracks carried over (only MKV to MKV). */
  subtitles: SubtitleStream[];
  /** Seconds skipped at the start; 0 for none. */
  start: number;
  /** Seconds kept from `start`, or null for "to the end". */
  length: number | null;
  /** How long the copy will be, when known: for progress and the size budget. */
  duration: number | null;
  keepMetadata: boolean;
  /**
   * Nothing but a re-compression of the same thing: a copy that comes out no
   * smaller is pointless and is not kept.
   */
  compressionOnly: boolean;
  /** For two passes, in bytes. */
  targetBytes: number | null;
  /** First sentence of the result, e.g. "H.264, 1280×720." */
  summary: string;
  notes: string[];
}

export type PlanResult = { ok: true; plan: EncodePlan } | { ok: false; outcome: Outcome };

const even = (value: number): number => Math.max(2, Math.round(value / 2) * 2);
const evenDown = (value: number): number => Math.max(2, Math.floor(value / 2) * 2);

/**
 * The picture's size after rotation, pixel shape, crop and cap, and the
 * filters that make it. Sizes are of the picture as it is shown: ffmpeg
 * turns a portrait phone video upright before any filter sees it.
 */
export function planGeometry(
  video: VideoStream,
  crop: VideoCrop,
  maxSide: number | null,
): Geometry {
  const turned = video.rotation === 90 || video.rotation === 270;
  let width = turned ? video.height : video.width;
  let height = turned ? video.width : video.height;
  const sar = turned ? { num: video.sar.den, den: video.sar.num } : video.sar;
  const filters: string[] = [];

  // Non-square pixels (old DV, some broadcast) become square first, so the
  // crop's shape and the cap mean what they say.
  if (sar.num !== sar.den) {
    width = even((width * sar.num) / sar.den);
    filters.push(`scale=${width}:${height}`, 'setsar=1');
  }

  let cropped = false;
  if (crop !== 'none') {
    const [rw, rh] = CROP_SHAPES[crop];
    let cw = width;
    let ch = (width * rh) / rw;
    if (ch > height) {
      ch = height;
      cw = (height * rw) / rh;
    }
    cw = evenDown(cw);
    ch = evenDown(ch);
    if (cw !== width || ch !== height) {
      const x = Math.floor((width - cw) / 4) * 2;
      const y = Math.floor((height - ch) / 4) * 2;
      filters.push(`crop=${cw}:${ch}:${x}:${y}`);
      width = cw;
      height = ch;
      cropped = true;
    }
  }

  let targetWidth: number;
  let targetHeight: number;
  let scaled = false;
  const shorter = Math.min(width, height);
  if (maxSide !== null && shorter > maxSide) {
    // Never enlarged: only a picture bigger than the cap is scaled.
    const factor = maxSide / shorter;
    targetWidth = even(width * factor);
    targetHeight = even(height * factor);
    scaled = true;
  } else {
    // 4:2:0 video needs even sides; an odd one loses a single line.
    targetWidth = evenDown(width);
    targetHeight = evenDown(height);
  }
  if (targetWidth !== width || targetHeight !== height) {
    filters.push(`scale=${targetWidth}:${targetHeight}`);
  }
  return { width: targetWidth, height: targetHeight, filters, cropped, scaled };
}

/**
 * The shorter side to scale down to so that `bitrate` still gives a decent
 * picture, or null when the picture can stay as it is.
 */
export function fitSideToBitrate(
  geometry: Pick<Geometry, 'width' | 'height'>,
  fps: number | null,
  bitrate: number,
  codec: VideoCodec,
): number | null {
  const { width, height } = geometry;
  const shorter = Math.min(width, height);
  const rate = Math.min(Math.max(fps ?? 30, 1), 120);
  const floor = BITS_PER_PIXEL_FLOOR[codec];
  const bitsPerPixel = (side: number): number => {
    const scale = side / shorter;
    return bitrate / (width * scale * height * scale * rate);
  };
  if (bitsPerPixel(shorter) >= floor) return null;
  const smaller = FIT_STEPS.filter((side) => side < shorter);
  if (smaller.length === 0) return null;
  return smaller.find((side) => bitsPerPixel(side) >= floor) ?? smaller.at(-1)!;
}

/** Only names ffmpeg itself uses for colour (letters, digits, dashes) reach a filter. */
export const safeName = (value: string | null, fallback: string): string =>
  value !== null && /^[a-z0-9-]+$/.test(value) ? value : fallback;

/** HDR (PQ or HLG) down to standard-range BT.709, for players that only know 8 bits. */
export function tonemapFilters(video: VideoStream): string[] {
  const transfer = safeName(video.transfer, 'smpte2084');
  const primaries = safeName(video.primaries, 'bt2020');
  const matrix = safeName(video.matrix, 'bt2020nc');
  return [
    `zscale=tin=${transfer}:pin=${primaries}:min=${matrix}:t=linear:npl=100`,
    'format=gbrpf32le',
    'zscale=p=bt709',
    'tonemap=tonemap=hable:desat=0',
    'zscale=t=bt709:m=bt709:r=tv',
    'format=yuv420p',
  ];
}

/** Why a codec cannot be written by this copy of ffmpeg, as the end of a sentence. */
function lackPhrase(codec: VideoCodec, missing: readonly string[]): string {
  return missing.includes(VIDEO_ENCODER[codec])
    ? `cannot write ${VIDEO_CODEC_LABEL[codec]} (it has no ${VIDEO_ENCODER[codec]})`
    : `cannot turn HDR into the standard range H.264 needs (it has no ${missing.join(' or ')} filter)`;
}

function lacking(codec: VideoCodec, missing: readonly string[]): Outcome {
  return {
    status: 'failed',
    code: 'encoder-missing',
    detail: missing.includes(VIDEO_ENCODER[codec])
      ? `This copy of ffmpeg ${lackPhrase(codec, missing)}. Choose another format.`
      : `This video is HDR, and this copy of ffmpeg ${lackPhrase(codec, missing)}. Choose H.265, AV1 or VP9, which keep it HDR.`,
  };
}

type CodecChoice =
  { ok: true; codec: VideoCodec; note: string | null } | { ok: false; outcome: Outcome };

/**
 * The codec the picture is encoded with. A format that names one gets it, or
 * a refusal when this copy of ffmpeg cannot write it. "Same as original"
 * stays in the file's own family, and otherwise moves to another codec the
 * container takes rather than fail. `features` null: not known, so assumed.
 */
function chooseCodec(
  options: VideoOptions,
  container: VideoContainer,
  video: VideoStream,
  features: readonly string[] | null,
): CodecChoice {
  const hdr = isHdr(video);
  const lacks = (codec: VideoCodec): string[] =>
    missingFeatures(features, [
      VIDEO_ENCODER[codec],
      ...(hdr && codec === 'h264' ? TONEMAP_FILTERS : []),
    ]);

  const asked = codecOfFormat(options.format);
  if (asked) {
    const missing = lacks(asked);
    return missing.length === 0
      ? { ok: true, codec: asked, note: null }
      : { ok: false, outcome: lacking(asked, missing) };
  }

  const family = FAMILY[video.codec];
  const preferred: VideoCodec =
    family && ENCODABLE[container].includes(family)
      ? family
      : container === 'webm'
        ? 'vp9'
        : 'h264';
  const missing = lacks(preferred);
  if (missing.length === 0) return { ok: true, codec: preferred, note: null };
  const instead = ENCODABLE[container].find(
    (codec) => codec !== preferred && lacks(codec).length === 0,
  );
  if (!instead) return { ok: false, outcome: lacking(preferred, missing) };
  return {
    ok: true,
    codec: instead,
    note: `Made as ${VIDEO_CODEC_LABEL[instead]}: this copy of ffmpeg ${lackPhrase(preferred, missing)}.`,
  };
}

export function rateFor(
  codec: VideoSoundCodec,
  level: 'keep' | 'smaller',
  channels: number,
): number {
  const rates = AUDIO_RATES[codec][level];
  return rates[channels <= 1 ? 0 : channels === 2 ? 1 : 2]!;
}

function planAudio(
  info: MediaInfo,
  options: VideoOptions,
  container: VideoContainer,
  sameContainer: boolean,
  sizeMode: boolean,
  codec: VideoSoundCodec,
): AudioPlan {
  const streams = info.audio;
  if (options.audio === 'remove' || streams.length === 0) return { mode: 'none' };
  const level = options.audio === 'smaller' ? 'smaller' : 'keep';
  const allowed = COPY_AUDIO[container];
  const copyable = streams.every((stream) => {
    if (!sameContainer && allowed !== null && !allowed.has(stream.codec)) return false;
    if (level === 'keep' && !sizeMode) return true;
    // Asked to be smaller, or counted against a size: copied only when it
    // is known to be small already.
    return (
      stream.bitRate !== null && stream.bitRate <= rateFor(codec, level, stream.channels) * 1.1
    );
  });
  if (copyable) {
    return {
      mode: 'copy',
      streams,
      bitrates: streams.map((s) => s.bitRate ?? rateFor(codec, level, s.channels)),
    };
  }
  return {
    mode: 'encode',
    codec,
    streams,
    bitrates: streams.map((s) => rateFor(codec, level, s.channels)),
    downmix: streams.map((s) => codec === 'opus' && s.channels > 2),
  };
}

/** Sound that has to be encoded, by a copy of ffmpeg that cannot. */
export function soundMissing(container: VideoContainer, codec: VideoSoundCodec): Outcome {
  const encoder = SOUND_ENCODER[codec];
  const label = SOUND_LABEL[codec];
  return {
    status: 'failed',
    code: 'encoder-missing',
    detail:
      container === 'mkv'
        ? `This copy of ffmpeg cannot write AAC or Opus sound (it has neither ${SOUND_ENCODER.aac} nor ${SOUND_ENCODER.opus}). Set Sound to Remove.`
        : codec === 'opus'
          ? `This copy of ffmpeg cannot write ${label} sound (it has no ${encoder}), which WebM needs. Choose an MP4 format, or set Sound to Remove.`
          : `This copy of ffmpeg cannot write ${label} sound (it has no ${encoder} encoder). Set Sound to Remove, or choose a WebM format.`,
  };
}

/** Why an MKV's sound is not the one it would normally get. */
export function standInNote(sound: SoundChoice): string {
  const missing: VideoSoundCodec = sound.codec === 'aac' ? 'opus' : 'aac';
  return `Sound made as ${SOUND_LABEL[sound.codec]}: this copy of ffmpeg cannot write ${SOUND_LABEL[missing]} (it has no ${SOUND_ENCODER[missing]}).`;
}

const refuse = (outcome: Outcome): PlanResult => ({ ok: false, outcome });

/**
 * Decides everything about one file's copy, or why there will be none.
 * `features`: what this copy of ffmpeg can do (see `parseFfmpegFeatures`), or
 * null when that is not known, in which case everything is assumed.
 */
export function planVideo(
  info: MediaInfo,
  options: VideoOptions,
  inputExt: string,
  inputBytes: number,
  features: readonly string[] | null = null,
): PlanResult {
  const video = info.video;
  if (!video) {
    return refuse({
      status: 'skipped',
      code: 'unsupported',
      detail: 'Has no picture, only sound.',
    });
  }

  const container = containerOfExt(videoOutputExt(inputExt, options.format)) ?? 'mp4';
  const sameContainer = containerOfExt(inputExt) === container;
  const notes: string[] = [];

  // ── The cut ──
  const total = info.duration;
  const start = options.trimStart ?? 0;
  if (total !== null && start >= total) {
    return refuse({
      status: 'skipped',
      code: 'too-short',
      detail: `The cut starts at ${formatClock(start)}, but this video is only ${formatClock(total)} long.`,
    });
  }
  const end =
    options.trimEnd !== null && (total === null || options.trimEnd < total)
      ? options.trimEnd
      : null;
  const length = end !== null ? end - start : null;
  const duration = length ?? (total !== null ? total - start : null);
  const trimmed = start > 0 || length !== null;

  // ── Subtitles: Matroska takes whatever it gave; other moves would break them ──
  const subtitles = container === 'mkv' && sameContainer ? info.subtitles : [];
  if (info.subtitles.length > subtitles.length) {
    notes.push('Subtitles were left out: only MKV to MKV keeps them.');
  }

  const sizeMode = options.quality === 'size';

  // ── The picture: copied as it is when asked and when it fits, else encoded ──
  const copyAllowed = COPY_VIDEO[container];
  const fits = sameContainer || copyAllowed === null || copyAllowed.has(video.codec);
  const copyPicture = options.quality === 'copy' && fits;
  const choice = copyPicture ? null : chooseCodec(options, container, video, features);
  if (choice !== null && !choice.ok) return refuse(choice.outcome);

  // The sound follows the picture: MKV pairs VP9 and AV1 with Opus.
  const sound = chooseSound(container, choice?.codec ?? video.codec, features);
  const audio = planAudio(info, options, container, sameContainer, sizeMode, sound.codec);
  if (audio.mode === 'encode') {
    if (sound.missing) return refuse(soundMissing(container, sound.codec));
    if (sound.standIn) notes.push(standInNote(sound));
  }
  const base = {
    container,
    videoIndex: video.index,
    audio,
    subtitles,
    start,
    length,
    duration,
    keepMetadata: options.keepMetadata,
  };

  // ── Copy the picture as it is ──
  if (choice === null) {
    if (trimmed) notes.push('Cut at the nearest keyframe, so it may start a moment early.');
    return {
      ok: true,
      plan: {
        ...base,
        video: {
          mode: 'copy',
          codec: video.codec,
          // Apple's players only open H.265 in MP4/MOV under this name.
          tag:
            video.codec === 'hevc' && container !== 'mkv' && container !== 'webm' ? 'hvc1' : null,
        },
        compressionOnly: false,
        targetBytes: null,
        summary:
          audio.mode === 'encode'
            ? `Picture copied without re-encoding; sound converted to ${SOUND_LABEL[audio.codec]}.`
            : 'Copied without re-encoding.',
        notes,
      },
    };
  }

  // ── Encode the picture ──
  const { codec } = choice;
  if (options.quality === 'copy') {
    notes.unshift(
      `Its ${nameOf(video.codec)} video cannot go into ${CONTAINER_LABEL[container]} as it is, so it was re-encoded at high quality.`,
    );
  }
  if (choice.note) notes.push(choice.note);
  const tonemap = isHdr(video) && codec === 'h264';
  if (tonemap) notes.push('HDR was converted to standard range, which H.264 players expect.');
  let geometry = planGeometry(video, options.crop, options.maxSide);

  const compressionOnly =
    options.quality !== 'copy' &&
    sameContainer &&
    FAMILY[video.codec] === codec &&
    video.codec !== 'vp8' &&
    !trimmed &&
    !geometry.cropped &&
    !geometry.scaled &&
    !tonemap &&
    !(options.audio === 'remove' && info.audio.length > 0);

  let crf: number | null = null;
  let bitrate: number | null = null;
  let targetBytes: number | null = null;

  if (sizeMode) {
    targetBytes = Math.floor(options.targetMB * MIB);
    if (duration === null || duration <= 0) {
      return refuse({
        status: 'failed',
        code: 'unsupported',
        detail: 'Its length cannot be read, so it cannot be fitted to a size.',
      });
    }
    if (compressionOnly && inputBytes <= targetBytes) {
      return refuse({
        status: 'skipped',
        code: 'not-smaller',
        detail: `Already under ${formatBytes(targetBytes)}. No copy saved.`,
      });
    }
    const audioRate = audio.mode === 'none' ? 0 : audio.bitrates.reduce((a, b) => a + b, 0);
    const budget = (targetBytes * 8 * CONTAINER_SHARE) / duration - audioRate;
    if (budget < MIN_VIDEO_BITRATE) {
      const needed = ((MIN_VIDEO_BITRATE + audioRate) * duration) / 8 / CONTAINER_SHARE;
      return refuse({
        status: 'skipped',
        code: 'target-too-small',
        detail: `${formatBytes(targetBytes)} is too small for ${formatClock(duration)} of video. It needs at least ${formatBytes(Math.ceil(needed / MIB) * MIB)}.`,
      });
    }
    // Never more bits than the original spends: that only makes a bigger file.
    const sourceAudio = info.audio.reduce((sum, s) => sum + (s.bitRate ?? 0), 0);
    const sourceRate = video.bitRate ?? (info.bitRate !== null ? info.bitRate - sourceAudio : null);
    bitrate = Math.floor(
      sourceRate !== null && sourceRate > MIN_VIDEO_BITRATE ? Math.min(budget, sourceRate) : budget,
    );
    const side = fitSideToBitrate(geometry, video.fps, bitrate, codec);
    if (side !== null && (options.maxSide === null || side < options.maxSide)) {
      geometry = planGeometry(video, options.crop, side);
      notes.push('Scaled down to stay sharp at this size.');
    }
  } else {
    const level =
      options.quality === 'copy' || options.quality === 'size' ? 'high' : options.quality;
    crf = CRF[codec][level];
  }

  return {
    ok: true,
    plan: {
      ...base,
      video: {
        mode: 'encode',
        codec,
        width: geometry.width,
        height: geometry.height,
        filters: tonemap ? [...geometry.filters, ...tonemapFilters(video)] : geometry.filters,
        pixFmt: codec === 'h264' || video.bitDepth <= 8 ? 'yuv420p' : 'yuv420p10le',
        tonemap,
        crf,
        bitrate,
      },
      compressionOnly,
      targetBytes,
      summary: `${VIDEO_CODEC_LABEL[codec]}, ${geometry.width}×${geometry.height}${
        targetBytes !== null ? `, aimed at ${formatBytes(targetBytes)}` : ''
      }.`,
      notes,
    },
  };
}

/** One of two passes aimed at a size. */
export interface PassSpec {
  pass: 1 | 2;
  /** Where the encoder keeps what pass 1 learned; a path without extension. */
  logPrefix: string;
  bitrate: number;
}

const seconds = (value: number): string => value.toFixed(3);

/**
 * The ffmpeg command line for a plan. With pass 1, nothing is written but
 * the encoder's notes; otherwise the copy goes to `outputPath`.
 */
export function buildArgs(
  plan: EncodePlan,
  inputPath: string,
  outputPath: string,
  pass?: PassSpec,
): string[] {
  const args = ['-hide_banner', '-nostdin', '-v', 'error', '-nostats', '-progress', 'pipe:1'];
  args.push('-y');
  if (plan.start > 0) args.push('-ss', seconds(plan.start));
  args.push(...INPUT_GUARDS, '-i', inputUrl(inputPath));
  if (plan.length !== null) args.push('-t', seconds(plan.length));

  const firstPass = pass?.pass === 1;
  const { video, audio } = plan;

  // Streams, in the order they will appear: picture, sound, subtitles.
  args.push('-map', `0:${plan.videoIndex}`);
  if (!firstPass) {
    if (audio.mode !== 'none') for (const s of audio.streams) args.push('-map', `0:${s.index}`);
    for (const s of plan.subtitles) args.push('-map', `0:${s.index}`);
    // Fonts that MKV subtitles are drawn with.
    if (plan.subtitles.length > 0) args.push('-map', '0:t?');
  }

  if (video.mode === 'copy') {
    args.push('-c:v', 'copy');
    if (video.tag) args.push('-tag:v', video.tag);
  } else {
    args.push(...ENCODER_ARGS[video.codec]);
    if (video.filters.length > 0) args.push('-vf', video.filters.join(','));
    args.push('-pix_fmt', video.pixFmt);
    if (video.tonemap) {
      args.push('-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709');
    }
    if (pass) {
      args.push(
        '-b:v',
        String(pass.bitrate),
        '-pass',
        String(pass.pass),
        '-passlogfile',
        pass.logPrefix,
      );
    } else {
      args.push('-crf', String(video.crf));
      // VP9 is only in constant-quality mode with no bitrate at all.
      if (video.codec === 'vp9') args.push('-b:v', '0');
    }
    if (video.codec === 'hevc' && (plan.container === 'mp4' || plan.container === 'mov')) {
      args.push('-tag:v', 'hvc1');
    }
  }

  if (firstPass) {
    args.push('-an', '-sn', '-dn', '-f', 'null', '-');
    return args;
  }

  if (audio.mode === 'copy') {
    args.push('-c:a', 'copy');
  } else if (audio.mode === 'encode') {
    args.push('-c:a', SOUND_ENCODER[audio.codec]);
    audio.bitrates.forEach((rate, i) => args.push(`-b:a:${i}`, String(rate)));
    audio.downmix.forEach((down, i) => {
      if (down) args.push(`-ac:a:${i}`, '2');
    });
  } else {
    args.push('-an');
  }
  if (plan.subtitles.length > 0) args.push('-c:s', 'copy', '-c:t', 'copy');
  else args.push('-sn');
  args.push('-dn');

  if (!plan.keepMetadata) {
    // Location, dates, camera and software go; the language of each track
    // stays, since players need it to offer the right one.
    args.push('-map_metadata', '-1');
    if (audio.mode !== 'none') {
      audio.streams.forEach((s, i) => {
        if (s.language) args.push(`-metadata:s:a:${i}`, `language=${s.language}`);
      });
    }
    plan.subtitles.forEach((s, i) => {
      if (s.language) args.push(`-metadata:s:s:${i}`, `language=${s.language}`);
    });
  }
  if (plan.container === 'mp4' || plan.container === 'mov') {
    // The index at the front, so the copy starts playing before it has all arrived.
    args.push('-movflags', plan.keepMetadata ? '+faststart+use_metadata_tags' : '+faststart');
  }
  if (video.mode === 'copy' && plan.start > 0) args.push('-avoid_negative_ts', 'make_zero');

  args.push('-f', MUXER[plan.container], outputUrl(outputPath));
  return args;
}
