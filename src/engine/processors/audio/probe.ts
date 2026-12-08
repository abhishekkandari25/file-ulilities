import type { JobContext } from '../../context';
import { DEMUXER_WHITELIST, inputUrl } from '../video/safety';

/**
 * Demuxers a dropped file may be read with: the Video tool's, and the sound
 * formats. As there, nothing outside this list is ever opened, so a "song"
 * that is really a playlist cannot make ffmpeg read other files or go online.
 */
export const SOUND_DEMUXERS = `${DEMUXER_WHITELIST},mp3,wav,aac,flac,ogg,aiff,amr,caf,ac3`;

/** Placed before every input: the demuxers above, and plain local files only. */
export const SOUND_INPUT_GUARDS: readonly string[] = [
  '-format_whitelist',
  SOUND_DEMUXERS,
  '-protocol_whitelist',
  'file',
];

/** Tags a copy keeps: what a music player shows. Location, dates and software go. */
const KEPT_TAGS = [
  'title',
  'artist',
  'album',
  'album_artist',
  'composer',
  'genre',
  'date',
  'track',
  'disc',
  'copyright',
] as const;

/** Longer values are cut: they travel on ffmpeg's command line. */
const MAX_TAG_CHARS = 500;

export interface SoundInfo {
  /** Seconds, or null when it cannot be told. */
  duration: number | null;
  /** The first sound stream, as `-map 0:<index>` takes it; null when there is none. */
  sound: { index: number; codec: string; channels: number; sampleRate: number | null } | null;
  /** A cover picture a copy can carry as it is (JPEG or PNG), or null. */
  cover: number | null;
  /** True for a video: moving pictures, not just a cover. */
  isVideo: boolean;
  /** The tags of `KEPT_TAGS` the file has, by their lower-case names. */
  tags: Record<string, string>;
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function positive(value: unknown): number | null {
  const number =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(number) && number > 0 ? number : null;
}

/** The kept tags of a tag list. Vorbis comments come in capitals; others not. */
function keptTags(tags: unknown, into: Record<string, string>): void {
  if (!isObject(tags)) return;
  for (const [key, value] of Object.entries(tags)) {
    const name = key.toLowerCase();
    if (typeof value !== 'string' || name in into) continue;
    if (!(KEPT_TAGS as readonly string[]).includes(name)) continue;
    // One line, no control characters, and not endless.
    // eslint-disable-next-line no-control-regex
    const clean = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
    if (clean) into[name] = clean.slice(0, MAX_TAG_CHARS);
  }
}

/** Reads `ffprobe -print_format json -show_format -show_streams`. Null if it is not that. */
export function parseSoundProbe(json: string): SoundInfo | null {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isObject(data) || !isObject(data.format) || !Array.isArray(data.streams)) return null;

  let sound: SoundInfo['sound'] = null;
  let soundTags: unknown;
  let cover: number | null = null;
  let isVideo = false;
  for (const stream of data.streams.filter(isObject)) {
    const index = typeof stream.index === 'number' ? stream.index : -1;
    const codec = typeof stream.codec_name === 'string' ? stream.codec_name : '';
    if (index < 0 || !codec) continue;
    const disposition = isObject(stream.disposition) ? stream.disposition : {};
    if (stream.codec_type === 'audio' && !sound) {
      sound = {
        index,
        codec,
        channels: positive(stream.channels) ?? 2,
        sampleRate: positive(stream.sample_rate),
      };
      soundTags = stream.tags;
    } else if (stream.codec_type === 'video') {
      if (disposition.attached_pic !== 1) isVideo = true;
      else if (cover === null && (codec === 'mjpeg' || codec === 'png')) cover = index;
    }
  }

  // The file's own tags first; an Ogg or Opus file keeps them on its stream.
  const tags: Record<string, string> = {};
  keptTags(data.format.tags, tags);
  keptTags(soundTags, tags);

  return { duration: positive(data.format.duration), sound, cover, isVideo, tags };
}

/** What is in a file, or null when ffprobe cannot read it at all. */
export async function probeSound(
  ffprobe: string,
  inputPath: string,
  ctx: JobContext,
): Promise<SoundInfo | null> {
  const result = await ctx.exec(
    ffprobe,
    [
      '-hide_banner',
      '-v',
      'error',
      ...SOUND_INPUT_GUARDS,
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      inputUrl(inputPath),
    ],
    { maxOutputBytes: 4 * 1024 * 1024 },
  );
  return result.code === 0 ? parseSoundProbe(result.stdout) : null;
}
