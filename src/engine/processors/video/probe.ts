import type { JobContext } from '../../context';
import { INPUT_GUARDS, inputUrl } from './safety';

export interface VideoStream {
  /** Index among all streams of the file, as `-map 0:<index>` takes it. */
  index: number;
  codec: string;
  /** As stored, before any rotation. */
  width: number;
  height: number;
  /** Rotation to apply for display, in degrees counter-clockwise: 0, 90, 180 or 270. */
  rotation: number;
  /** Pixel shape; 1:1 for nearly everything. */
  sar: { num: number; den: number };
  pixFmt: string;
  /** Bits per colour sample: 8, 10, 12… */
  bitDepth: number;
  /** Frames per second, or null when the file does not say. */
  fps: number | null;
  /** Bits per second, or null when the file does not say (common in MKV). */
  bitRate: number | null;
  /** Colour description, as ffmpeg names it, or null when unset. */
  transfer: string | null;
  primaries: string | null;
  matrix: string | null;
  /**
   * A checksum of the codec's own settings (SPS/PPS for H.264), or null when
   * it has none. Clips joined without re-encoding must agree on it.
   */
  extradataHash: string | null;
}

export interface AudioStream {
  index: number;
  codec: string;
  channels: number;
  bitRate: number | null;
  /** ISO 639 language code from the file, or null. */
  language: string | null;
  /** Samples per second, or null when the file does not say. */
  sampleRate: number | null;
  /** ffmpeg's name for the channel layout ("stereo", "5.1"), or null. */
  layout: string | null;
  /** As for the picture: a checksum of the codec's own settings, or null. */
  extradataHash: string | null;
}

export interface SubtitleStream {
  index: number;
  codec: string;
  language: string | null;
}

export interface MediaInfo {
  /** ffmpeg's demuxer name, e.g. "mov,mp4,m4a,3gp,3g2,mj2". */
  formatName: string;
  /** Seconds, or null when it cannot be told. */
  duration: number | null;
  /** Bits per second for the whole file, or null. */
  bitRate: number | null;
  /** The main picture; null for a file with no video (only sound, or a cover image). */
  video: VideoStream | null;
  audio: AudioStream[];
  subtitles: SubtitleStream[];
}

/** HDR transfer functions: PQ (HDR10, Dolby Vision) and HLG (phones, broadcast). */
const HDR_TRANSFERS: ReadonlySet<string> = new Set(['smpte2084', 'arib-std-b67']);

export function isHdr(video: VideoStream): boolean {
  return video.transfer !== null && HDR_TRANSFERS.has(video.transfer);
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value !== 'unknown' ? value : null;
}

function count(value: unknown): number | null {
  const number =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(number) && number > 0 ? number : null;
}

/** "30000/1001" → 29.97; "0/0" → null. */
function ratio(value: unknown): number | null {
  const match = typeof value === 'string' ? /^(\d+)\/(\d+)$/.exec(value) : null;
  if (!match) return null;
  const num = Number(match[1]);
  const den = Number(match[2]);
  return num > 0 && den > 0 ? num / den : null;
}

function sampleAspect(value: unknown): { num: number; den: number } {
  const match = typeof value === 'string' ? /^(\d+):(\d+)$/.exec(value) : null;
  const num = Number(match?.[1]);
  const den = Number(match?.[2]);
  return num > 0 && den > 0 ? { num, den } : { num: 1, den: 1 };
}

/** ffprobe gives a display-matrix rotation in degrees, sometimes negative or fractional. */
function rotationOf(stream: Json): number {
  const sideData = Array.isArray(stream.side_data_list) ? stream.side_data_list : [];
  for (const entry of sideData) {
    if (!isObject(entry) || typeof entry.rotation !== 'number') continue;
    const quarter = Math.round(entry.rotation / 90);
    return (((quarter % 4) + 4) % 4) * 90;
  }
  // Older files written before the display matrix was read as side data.
  const tags = isObject(stream.tags) ? stream.tags : {};
  const rotate = Number(tags.rotate);
  if (Number.isFinite(rotate)) {
    // The old tag is clockwise; the display matrix is counter-clockwise.
    const quarter = Math.round(-rotate / 90);
    return (((quarter % 4) + 4) % 4) * 90;
  }
  return 0;
}

function bitDepthOf(stream: Json, pixFmt: string): number {
  const raw = count(stream.bits_per_raw_sample);
  if (raw !== null && raw >= 8 && raw <= 16) return raw;
  const match = /p(\d{2})(?:le|be)?$/.exec(pixFmt);
  return match ? Number(match[1]) : 8;
}

function language(stream: Json): string | null {
  const tags = isObject(stream.tags) ? stream.tags : {};
  const value = typeof tags.language === 'string' ? tags.language : '';
  return /^[a-z]{2,3}$/i.test(value) && value.toLowerCase() !== 'und' ? value.toLowerCase() : null;
}

/**
 * Reads `ffprobe -print_format json -show_format -show_streams` (with
 * `-show_data_hash`, for the codec settings' checksums). Null if it is not that.
 */
export function parseProbe(json: string): MediaInfo | null {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isObject(data) || !isObject(data.format) || !Array.isArray(data.streams)) return null;
  const format = data.format;
  const streams = data.streams.filter(isObject);

  let video: VideoStream | null = null;
  const audio: AudioStream[] = [];
  const subtitles: SubtitleStream[] = [];
  for (const stream of streams) {
    const index = typeof stream.index === 'number' ? stream.index : -1;
    const codec = text(stream.codec_name);
    if (index < 0 || !codec) continue;
    const disposition = isObject(stream.disposition) ? stream.disposition : {};
    switch (stream.codec_type) {
      case 'video': {
        // A cover picture in a music or video file is a video stream too.
        if (video || disposition.attached_pic === 1) break;
        const width = count(stream.width);
        const height = count(stream.height);
        if (!width || !height) break;
        const pixFmt = text(stream.pix_fmt) ?? 'yuv420p';
        video = {
          index,
          codec,
          width,
          height,
          rotation: rotationOf(stream),
          sar: sampleAspect(stream.sample_aspect_ratio),
          pixFmt,
          bitDepth: bitDepthOf(stream, pixFmt),
          fps: ratio(stream.avg_frame_rate) ?? ratio(stream.r_frame_rate),
          bitRate: count(stream.bit_rate),
          transfer: text(stream.color_transfer),
          primaries: text(stream.color_primaries),
          matrix: text(stream.color_space),
          extradataHash: text(stream.extradata_hash),
        };
        break;
      }
      case 'audio':
        audio.push({
          index,
          codec,
          channels: count(stream.channels) ?? 2,
          bitRate: count(stream.bit_rate),
          language: language(stream),
          sampleRate: count(stream.sample_rate),
          layout: text(stream.channel_layout),
          extradataHash: text(stream.extradata_hash),
        });
        break;
      case 'subtitle':
        subtitles.push({ index, codec, language: language(stream) });
        break;
      default:
        // Data streams (timecode, GoPro telemetry with GPS) are never copied.
        break;
    }
  }

  return {
    formatName: text(format.format_name) ?? '',
    duration: count(format.duration),
    bitRate: count(format.bit_rate),
    video,
    audio,
    subtitles,
  };
}

/** What is in a file, or null when ffprobe cannot read it as a video file at all. */
export async function probeMedia(
  ffprobe: string,
  inputPath: string,
  ctx: JobContext,
): Promise<MediaInfo | null> {
  const result = await ctx.exec(
    ffprobe,
    [
      '-hide_banner',
      '-v',
      'error',
      ...INPUT_GUARDS,
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      '-show_data_hash',
      'CRC32',
      inputUrl(inputPath),
    ],
    { maxOutputBytes: 4 * 1024 * 1024 },
  );
  return result.code === 0 ? parseProbe(result.stdout) : null;
}
