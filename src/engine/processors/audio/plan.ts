import type { Outcome } from '@shared/engine-protocol';
import {
  AUDIO_BITRATE,
  AUDIO_ENCODER,
  AUDIO_FORMAT_LABEL,
  audioFormatUnavailable,
  LOUDNESS_TARGET,
  type AudioFormat,
  type AudioOptions,
} from '@shared/tools/audio';
import { formatClock } from '@shared/tools/video';
import { inputUrl, outputUrl } from '../video/safety';
import { SOUND_INPUT_GUARDS, type SoundInfo } from './probe';

export interface AudioPlan {
  format: AudioFormat;
  /** Bits per second; null for WAV, whose rate follows from the samples. */
  bitrate: number | null;
  /** The sound stream, as `-map 0:<index>` takes it. */
  soundIndex: number;
  /** The cover picture to carry over, or null (none, or WAV, which cannot hold one). */
  cover: number | null;
  /** Where the copy starts, in seconds; 0 for the beginning. */
  start: number;
  /** How long the copy is, in seconds; null for "to the end". */
  length: number | null;
  /** How long the copy will be, for the progress bar; null when not known. */
  duration: number | null;
  /** Mixed down to two channels: MP3 holds no more. */
  stereo: boolean;
  /** Samples per second of the copy, when it must be set; null to keep the file's. */
  sampleRate: number | null;
  tags: Record<string, string>;
  evenLoudness: boolean;
  summary: string;
}

export type PlanResult = { ok: true; plan: AudioPlan } | { ok: false; outcome: Outcome };

/** The highest sample rate each format's encoder takes. */
const MAX_RATE: Record<AudioFormat, number> = { mp3: 48_000, m4a: 96_000, wav: 384_000 };

/** The rate the loudness filter's 192 kHz is brought back to when the file does not say. */
const FALLBACK_RATE = 48_000;

const refuse = (outcome: Outcome): PlanResult => ({ ok: false, outcome });

const kilohertz = (rate: number): string => `${Number((rate / 1000).toFixed(1))} kHz`;

/**
 * Decides everything about one file's copy, or why there will be none.
 * `features`: what this copy of ffmpeg can do, or null when not known.
 */
export function planAudio(
  info: SoundInfo,
  options: AudioOptions,
  features: readonly string[] | null = null,
): PlanResult {
  const sound = info.sound;
  if (!sound) {
    return refuse({
      status: 'skipped',
      code: 'no-sound',
      detail: info.isVideo ? 'This video has no sound.' : 'There is no sound in this file.',
    });
  }
  const unavailable = audioFormatUnavailable(options.format, features);
  if (unavailable)
    return refuse({ status: 'failed', code: 'encoder-missing', detail: unavailable });

  // ── The cut ──
  const total = info.duration;
  const start = options.trimStart ?? 0;
  if (total !== null && start >= total) {
    return refuse({
      status: 'skipped',
      code: 'too-short',
      detail: `The cut starts at ${formatClock(start)}, but this file is only ${formatClock(total)} long.`,
    });
  }
  const end =
    options.trimEnd !== null && (total === null || options.trimEnd < total)
      ? options.trimEnd
      : null;
  const length = end !== null ? end - start : null;
  const duration = length ?? (total !== null ? total - start : null);

  // ── Samples: the file's rate where the format takes it ──
  const { format } = options;
  const source = sound.sampleRate;
  const fitted = source !== null ? Math.min(source, MAX_RATE[format]) : null;
  // The loudness filter works at 192 kHz, so its result is always brought back.
  const sampleRate = options.evenLoudness
    ? (fitted ?? FALLBACK_RATE)
    : fitted !== source
      ? fitted
      : null;
  const outRate = sampleRate ?? source;

  const bitrate = format === 'wav' ? null : AUDIO_BITRATE[format][options.quality];
  const summary =
    bitrate === null
      ? `WAV, 16-bit${outRate !== null ? `, ${kilohertz(outRate)}` : ''}.`
      : `${AUDIO_FORMAT_LABEL[format]}, ${bitrate / 1000} kbps.`;

  return {
    ok: true,
    plan: {
      format,
      bitrate,
      soundIndex: sound.index,
      cover: format === 'wav' ? null : info.cover,
      start,
      length,
      duration,
      stereo: format === 'mp3' && sound.channels > 2,
      sampleRate,
      tags: info.tags,
      evenLoudness: options.evenLoudness,
      summary,
    },
  };
}

// ── Even loudness: measured first, then applied ─────────────────────────

/** What the first pass of the loudness filter measured. */
export interface Loudness {
  integrated: string;
  truePeak: string;
  range: string;
  threshold: string;
  offset: string;
}

const target = (range: number): string =>
  `I=${LOUDNESS_TARGET.integrated}:TP=${LOUDNESS_TARGET.truePeak}:LRA=${range}`;

/** The filter of the measuring pass. */
export const MEASURE_FILTER = `loudnorm=${target(LOUDNESS_TARGET.range)}:print_format=json`;

/**
 * The filter of the second pass: the measured values, so that the whole file
 * is raised or lowered by one amount (`linear`) rather than squeezed as it
 * plays. A file whose range is wider than the aim keeps it: aiming lower would
 * make the filter fall back to squeezing. (20 is the most older copies take.)
 * The filter reports what it really did, which `parseLoudnessResult` reads.
 */
export function applyFilter(measured: Loudness): string {
  const range = Math.min(20, Math.max(LOUDNESS_TARGET.range, Math.ceil(Number(measured.range))));
  return [
    `loudnorm=${target(range)}`,
    `measured_I=${measured.integrated}`,
    `measured_TP=${measured.truePeak}`,
    `measured_LRA=${measured.range}`,
    `measured_thresh=${measured.threshold}`,
    `offset=${measured.offset}`,
    'linear=true',
    'print_format=json',
  ].join(':');
}

const NUMBER = /^-?\d+(?:\.\d+)?$/;

/**
 * Reads the measuring pass's report from ffmpeg's standard error: the last
 * block that has the input's loudness. `silent` for a file with no sound
 * loud enough to measure ("-inf"), which is left as it is; null when there is
 * no report to read.
 */
export function parseLoudness(stderr: string): Loudness | 'silent' | null {
  const blocks = stderr.match(/\{[^{}]*"input_i"[^{}]*\}/g);
  const last = blocks?.at(-1);
  if (!last) return null;
  let report: unknown;
  try {
    report = JSON.parse(last);
  } catch {
    return null;
  }
  if (typeof report !== 'object' || report === null) return null;
  const field = (name: string): string => {
    const value = (report as Record<string, unknown>)[name];
    return typeof value === 'string' ? value.trim() : '';
  };
  const measured: Loudness = {
    integrated: field('input_i'),
    truePeak: field('input_tp'),
    range: field('input_lra'),
    threshold: field('input_thresh'),
    offset: field('target_offset'),
  };
  if (/inf/i.test(measured.integrated)) return 'silent';
  return Object.values(measured).every((value) => NUMBER.test(value)) ? measured : null;
}

/** What the second pass of the loudness filter says it did. */
export interface LoudnessResult {
  /**
   * `linear`: the whole file raised or lowered by one amount, as asked.
   * `dynamic`: adjusted as it plays instead, which the filter falls back to
   * when one amount would push the peaks too high, and by its own rules in
   * some other cases (a file with no loudness range at all, in ffmpeg 9).
   */
  mode: 'linear' | 'dynamic';
  /** How loud the copy came out, in LUFS, when the filter said. */
  output: number | null;
}

/**
 * Reads the second pass's report from ffmpeg's standard error. Null when there
 * is none to read, as with a copy of ffmpeg too old to say which way it went.
 */
export function parseLoudnessResult(stderr: string): LoudnessResult | null {
  const last = stderr.match(/\{[^{}]*"normalization_type"[^{}]*\}/g)?.at(-1);
  if (!last) return null;
  let report: unknown;
  try {
    report = JSON.parse(last);
  } catch {
    return null;
  }
  if (typeof report !== 'object' || report === null) return null;
  const field = (name: string): string => {
    const value = (report as Record<string, unknown>)[name];
    return typeof value === 'string' ? value.trim() : '';
  };
  const mode = field('normalization_type');
  if (mode !== 'linear' && mode !== 'dynamic') return null;
  const output = field('output_i');
  return { mode, output: NUMBER.test(output) ? Number(output) : null };
}

/**
 * How far from the aim a copy may come out and still be said to be at it, in
 * LU: about the smallest change in loudness anyone notices, and EBU R128's
 * leeway where an exact aim is not practical. A clip of a few seconds lands
 * up to this far off even when raised in one step, as its measure is short.
 */
const ON_TARGET = 1;

/**
 * What the row says about evening out one file's loudness: where it came out,
 * and, when the filter could not do it in one even step, how it did it and why.
 */
export function loudnessNote(measured: Loudness, result: LoudnessResult | null): string {
  const aim = LOUDNESS_TARGET.integrated;
  const reached = result?.output ?? null;
  const where =
    reached !== null && Math.abs(reached - aim) > ON_TARGET
      ? `brought to ${reached.toFixed(1)} LUFS (the aim was ${aim})`
      : `evened out to ${aim} LUFS`;
  if (result?.mode !== 'dynamic') return `Loudness ${where}.`;

  const change = aim - Number(measured.integrated);
  if (Number(measured.truePeak) + change > LOUDNESS_TARGET.truePeak) {
    const why =
      change > 0
        ? 'turning it up evenly would have pushed its peaks too high'
        : 'turning it down evenly would have left its peaks too high';
    return `Loudness ${where} by narrowing the gap between its loud and quiet parts: ${why}.`;
  }
  return `Loudness ${where}, adjusted as it plays rather than in one even step.`;
}

// ── Command lines ───────────────────────────────────────────────────────

const MUXER: Record<AudioFormat, string> = { mp3: 'mp3', wav: 'wav', m4a: 'ipod' };

const seconds = (value: number): string => value.toFixed(3);

/** Everything up to and including the input, with the cut. */
function inputArgs(plan: AudioPlan, inputPath: string, level: 'error' | 'info'): string[] {
  const args = ['-hide_banner', '-nostdin', '-v', level, '-nostats', '-progress', 'pipe:1', '-y'];
  if (plan.start > 0) args.push('-ss', seconds(plan.start));
  args.push(...SOUND_INPUT_GUARDS, '-i', inputUrl(inputPath));
  if (plan.length !== null) args.push('-t', seconds(plan.length));
  return args;
}

/**
 * The measuring pass: the sound is decoded and measured, and nothing is
 * written. The report is logged at the "info" level, so that is asked for.
 */
export function measureArgs(plan: AudioPlan, inputPath: string): string[] {
  return [
    ...inputArgs(plan, inputPath, 'info'),
    '-map',
    `0:${plan.soundIndex}`,
    '-af',
    MEASURE_FILTER,
    '-f',
    'null',
    '-',
  ];
}

/**
 * The pass that writes the copy, with `loudness` applied when it was measured.
 * The filter's report of what it did is logged at the "info" level, so that is
 * asked for then.
 */
export function encodeArgs(
  plan: AudioPlan,
  inputPath: string,
  outputPath: string,
  loudness: Loudness | null = null,
): string[] {
  const args = inputArgs(plan, inputPath, loudness ? 'info' : 'error');
  args.push('-map', `0:${plan.soundIndex}`);
  if (plan.cover !== null) args.push('-map', `0:${plan.cover}`);

  args.push('-c:a', AUDIO_ENCODER[plan.format]);
  if (plan.bitrate !== null) args.push('-b:a', String(plan.bitrate));
  if (plan.stereo) args.push('-ac', '2');
  if (loudness) args.push('-af', applyFilter(loudness));
  if (plan.sampleRate !== null) args.push('-ar', String(plan.sampleRate));
  if (plan.cover !== null) args.push('-c:v', 'copy', '-disposition:v:0', 'attached_pic');
  args.push('-sn', '-dn');

  // Only the tags a music player shows: never a video's location or dates.
  args.push('-map_metadata', '-1', '-map_chapters', '-1');
  for (const [key, value] of Object.entries(plan.tags)) args.push('-metadata', `${key}=${value}`);

  if (plan.format === 'mp3') args.push('-id3v2_version', '3');
  if (plan.format === 'm4a') args.push('-movflags', '+faststart');
  // Past 4 GB a plain WAV cannot say how long it is; RF64 can.
  if (plan.format === 'wav') args.push('-rf64', 'auto');
  args.push('-f', MUXER[plan.format], outputUrl(outputPath));
  return args;
}
