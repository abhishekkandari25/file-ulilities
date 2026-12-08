import { z } from 'zod';
import type { ToolManifest } from './types';
import { missingFeatures, MP3_ENCODER, SOUND_ENCODER, VIDEO_INPUT_EXTS } from './video';

/** Sound files the Audio tool takes; videos are taken too, for their sound. */
export const SOUND_INPUT_EXTS = [
  '.mp3',
  '.wav',
  '.m4a',
  '.m4b',
  '.aac',
  '.flac',
  '.ogg',
  '.oga',
  '.opus',
  '.wma',
  '.aiff',
  '.aif',
  '.aifc',
  '.amr',
  '.mka',
  '.caf',
  '.ac3',
] as const;

export const AUDIO_INPUT_EXTS: readonly string[] = [...SOUND_INPUT_EXTS, ...VIDEO_INPUT_EXTS];

export const AUDIO_FORMATS = ['mp3', 'wav', 'm4a'] as const;
export type AudioFormat = (typeof AUDIO_FORMATS)[number];

/** For MP3 and M4A; WAV is always the same 16-bit PCM. */
export const AUDIO_QUALITIES = ['small', 'standard', 'high'] as const;
export type AudioQuality = (typeof AUDIO_QUALITIES)[number];

/** Bits per second for each format and quality. */
export const AUDIO_BITRATE: Record<'mp3' | 'm4a', Record<AudioQuality, number>> = {
  mp3: { small: 128_000, standard: 192_000, high: 320_000 },
  m4a: { small: 96_000, standard: 160_000, high: 256_000 },
};

/** The encoder each format is written with. */
export const AUDIO_ENCODER: Record<AudioFormat, string> = {
  mp3: MP3_ENCODER,
  wav: 'pcm_s16le',
  m4a: SOUND_ENCODER.aac,
};

export const AUDIO_FORMAT_LABEL: Record<AudioFormat, string> = {
  mp3: 'MP3',
  wav: 'WAV',
  m4a: 'M4A (AAC)',
};

/** Even loudness: EBU R128, as streaming services and podcasts aim for. */
export const LOUDNESS_TARGET = { integrated: -16, truePeak: -1.5, range: 11 } as const;

/** Longest cut point accepted, in seconds, as for the Video tool. */
const MAX_SECONDS = 1_000_000;

export const AudioOptionsSchema = z.strictObject({
  format: z.enum(AUDIO_FORMATS),
  quality: z.enum(AUDIO_QUALITIES),
  /** Where every file's copy starts, in seconds from its beginning; null = the beginning. */
  trimStart: z.number().min(0).max(MAX_SECONDS).nullable(),
  /** Where every file's copy ends, in seconds from its beginning; null = the end. */
  trimEnd: z.number().positive().max(MAX_SECONDS).nullable(),
  /** Measure each file, then bring it to `LOUDNESS_TARGET`. */
  evenLoudness: z.boolean(),
});

export type AudioOptions = z.infer<typeof AudioOptionsSchema>;

/**
 * Why this copy of ffmpeg cannot write a format; null when it can, or nobody
 * knows (`features` null). WAV needs nothing a build could lack.
 */
export function audioFormatUnavailable(
  format: AudioFormat,
  features: readonly string[] | null,
): string | null {
  if (format === 'wav') return null;
  const encoder = AUDIO_ENCODER[format];
  return missingFeatures(features, [encoder]).length > 0
    ? `This copy of ffmpeg cannot write ${format === 'mp3' ? 'MP3' : 'AAC'} (it has no ${encoder}). Choose another format.`
    : null;
}

const defaults: AudioOptions = {
  format: 'mp3',
  quality: 'standard',
  trimStart: null,
  trimEnd: null,
  evenLoudness: false,
};

export const audioManifest: ToolManifest<AudioOptions> = {
  id: 'audio',
  title: 'Audio',
  mode: 'per-file',
  accepts: AUDIO_INPUT_EXTS,
  optionsSchema: AudioOptionsSchema,
  defaults,
  presets: [],
  outputExt: (_inputExt, options) => `.${options.format}`,
  validate(options) {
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
};
