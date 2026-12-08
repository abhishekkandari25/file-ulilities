import type { Outcome } from '@shared/engine-protocol';
import {
  chooseSound,
  codecOfFormat,
  containerOfFormat,
  formatUnavailable,
  missingFeatures,
  SOUND_ENCODER,
  SOUND_LABEL,
  TONEMAP_FILTERS,
  type VideoCodec,
  type VideoContainer,
  type VideoSoundCodec,
} from '@shared/tools/video';
import type { VideoJoinOptions } from '@shared/tools/video-join';
import {
  CONTAINER_LABEL,
  COPY_AUDIO,
  COPY_VIDEO,
  CRF,
  ENCODER_ARGS,
  MUXER,
  nameOf,
  planGeometry,
  rateFor,
  safeName,
  standInNote,
  tonemapFilters,
} from './plan';
import { isHdr, type MediaInfo, type VideoStream } from './probe';
import { DEMUXER_WHITELIST, INPUT_GUARDS, inputUrl, outputUrl } from './safety';

// Everything the Join tab decides before ffmpeg runs, from what ffprobe said
// about each clip. None of it touches the disk: the tests drive it directly.
//
// Two routes. Clips that match in every way a player cares about, and that
// the container can hold as they are, go through ffmpeg's concat demuxer
// with stream copy: no loss, no waiting. Anything else is re-encoded one clip
// at a time, each brought to the first one's frame, rate and sound, with its
// sound kept lossless; one last pass then joins those segments, copying the
// picture and encoding the sound once. One clip at a time keeps memory flat:
// a single ffmpeg run with every clip open grew by 6 to 30 MB a clip.

/** What a clip has, once it is known to have a picture. */
export type ClipInfo = MediaInfo & { video: VideoStream };

export interface JoinClip {
  jobId: string;
  /** Absolute path. */
  path: string;
  bytes: number;
  info: ClipInfo;
}

/** Where a clip lies in the joined video, in seconds, for progress. */
export interface ClipSpan {
  jobId: string;
  start: number;
  end: number;
}

export interface JoinSound {
  codec: VideoSoundCodec;
  sampleRate: number;
  layout: string;
  channels: number;
  bitrate: number;
}

interface PlanBase {
  container: VideoContainer;
  paths: string[];
  /** The result in plain words, e.g. "Joined without re-encoding." */
  summary: string;
  /** Notes for some clips' rows. */
  notes: { jobId: string; detail: string }[];
  spans: ClipSpan[];
  /** Seconds, when every clip's length is known. */
  duration: number | null;
  /** The language of the first sound, kept so players offer it right. */
  language: string | null;
  /** About how much the join takes on disk at its fullest, its own temporary files included. */
  neededBytes: number;
}

/** One clip of a re-encode, made on its own in the staging folder. */
export interface JoinSegment {
  jobId: string;
  /** The clip. */
  path: string;
  /** Its filter graph, from input 0 to `[vout]` and, with sound, `[aout]`. */
  graph: string;
  /** Exactly how many frames it has, or null when the clip's length is not known. */
  frames: number | null;
  /** Its exact length in seconds as the segment list gives it, e.g. "2.002000"; null when not known. */
  duration: string | null;
}

export interface CopyJoinPlan extends PlanBase {
  mode: 'copy';
  videoIndex: number;
  audioIndex: number | null;
  tag: 'hvc1' | null;
}

export interface EncodeJoinPlan extends PlanBase {
  mode: 'encode';
  codec: VideoCodec;
  width: number;
  height: number;
  /** Frames per second, as ffmpeg takes it: "25", "30000/1001". */
  rate: string;
  pixFmt: 'yuv420p' | 'yuv420p10le';
  /** Colour tags for the output, or none. */
  colour: string[];
  sound: JoinSound | null;
  /** One per clip, in order. */
  segments: JoinSegment[];
}

export type JoinPlan = CopyJoinPlan | EncodeJoinPlan;

export type JoinPlanResult = { ok: true; plan: JoinPlan } | { ok: false; outcome: Outcome };

export const COPIED = 'Joined without re-encoding.';

/** Frame rates closer than this count as the same, for a copy. */
const RATE_TOLERANCE = 0.01;

/** The rates cameras and editors use, as ffmpeg writes them exactly. */
const STANDARD_RATES: ReadonlyArray<readonly [number, number]> = [
  [12, 1],
  [15, 1],
  [24000, 1001],
  [24, 1],
  [25, 1],
  [30000, 1001],
  [30, 1],
  [48, 1],
  [50, 1],
  [60000, 1001],
  [60, 1],
  [90, 1],
  [100, 1],
  [120000, 1001],
  [120, 1],
];

/** Layouts each sound keeps as they are when every clip has one; others become stereo. */
const KEEPABLE_LAYOUTS: Record<VideoSoundCodec, readonly string[]> = {
  aac: ['mono', 'stereo', '5.1'],
  opus: ['mono', 'stereo'],
};

const LAYOUT_CHANNELS: Readonly<Record<string, number>> = { mono: 1, stereo: 2, '5.1': 6 };

/** Bits per pixel per frame a high-quality encode spends, about, for the space check. */
const BITS_PER_PIXEL: Record<VideoCodec, number> = { h264: 0.1, hevc: 0.06, av1: 0.06, vp9: 0.06 };

const SOUND_NAME: Readonly<Record<string, string>> = {
  aac: 'AAC',
  opus: 'Opus',
  mp3: 'MP3',
  mp2: 'MP2',
  vorbis: 'Vorbis',
  ac3: 'AC-3',
  eac3: 'E-AC-3',
  flac: 'FLAC',
  alac: 'ALAC',
  wmav2: 'WMA',
  dts: 'DTS',
  truehd: 'TrueHD',
};

const soundName = (codec: string): string =>
  SOUND_NAME[codec] ?? (codec.startsWith('pcm_') ? 'PCM' : codec.toUpperCase());

const even = (value: number): number => Math.max(2, Math.round(value / 2) * 2);

/** "a", "a and b", "a, b and c". */
function listed(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

function sameRate(a: number | null, b: number | null): boolean {
  if (a === null || b === null) return a === b;
  return Math.abs(a - b) <= RATE_TOLERANCE * Math.max(a, b);
}

/** Characters a line of a concat list cannot hold, however it is quoted. */
const UNLISTABLE = /[\r\n\0]/;

/**
 * Why these clips cannot be joined as they are, as the end of "Re-encoded,
 * because …", or null when they can. Checked in the order a person would
 * name the difference.
 */
export function whyReencode(clips: readonly JoinClip[], container: VideoContainer): string | null {
  const first = clips[0]!.info;
  const differs = new Set<string>();
  let settings = false;
  for (const { info } of clips.slice(1)) {
    const v = info.video;
    const f = first.video;
    if (v.codec !== f.codec) differs.add('video codec');
    if (
      v.width !== f.width ||
      v.height !== f.height ||
      v.sar.num * f.sar.den !== f.sar.num * v.sar.den
    ) {
      differs.add('size');
    }
    if (!sameRate(v.fps, f.fps)) differs.add('frame rate');
    if (
      v.pixFmt !== f.pixFmt ||
      v.transfer !== f.transfer ||
      v.primaries !== f.primaries ||
      v.matrix !== f.matrix
    ) {
      differs.add('colour format');
    }
    if (v.rotation !== f.rotation) differs.add('orientation');
    // An MP4, MOV or MKV keeps only the first clip's codec settings: a clip
    // encoded otherwise would not decode after it.
    if (v.extradataHash !== f.extradataHash) settings = true;
    const a = info.audio[0];
    const fa = first.audio[0];
    if (
      a &&
      fa &&
      (a.codec !== fa.codec ||
        a.sampleRate !== fa.sampleRate ||
        a.channels !== fa.channels ||
        a.layout !== fa.layout ||
        a.extradataHash !== fa.extradataHash)
    ) {
      differs.add('sound format');
    }
  }
  const video = ['video codec', 'size', 'frame rate', 'colour format', 'orientation'];
  const aspects = [...video, 'sound format'].filter((aspect) => differs.has(aspect));
  if (settings && !video.some((aspect) => differs.has(aspect))) aspects.push('encoding settings');
  if (aspects.length > 0) return `the clips differ in ${listed(aspects)}`;

  const voiced = clips.filter(({ info }) => info.audio.length > 0).length;
  if (voiced > 0 && voiced < clips.length) return 'some clips have no sound';

  // The concat demuxer matches tracks by their place in each file.
  if (
    clips.some(
      ({ info }) =>
        info.video.index !== first.video.index || info.audio[0]?.index !== first.audio[0]?.index,
    )
  ) {
    return 'the clips store their tracks in a different order';
  }

  const pictures = COPY_VIDEO[container];
  if (pictures !== null && !pictures.has(first.video.codec)) {
    return `their ${nameOf(first.video.codec)} video cannot go into ${CONTAINER_LABEL[container]} as it is`;
  }
  const sounds = COPY_AUDIO[container];
  const sound = first.audio[0];
  if (sound && sounds !== null && !sounds.has(sound.codec)) {
    return `their ${soundName(sound.codec)} sound cannot go into ${CONTAINER_LABEL[container]} as it is`;
  }

  if (clips.some(({ path }) => UNLISTABLE.test(path))) return 'a file name has a line break in it';
  return null;
}

/**
 * One path as a concat list writes it: quoted, with each quote closed,
 * escaped and reopened, and marked as a plain file so that nothing in its
 * name is read as a protocol. Null for a path no line can hold.
 */
export function escapeConcatPath(path: string): string | null {
  if (UNLISTABLE.test(path)) return null;
  return `'${`file:${path}`.replaceAll("'", "'\\''")}'`;
}

/**
 * The concat list for these clips, or null when one of them cannot be
 * written safely. Each clip may only be opened as a video file, never as
 * another list: the outer whitelist has to allow `concat`, and the clips
 * would otherwise inherit it.
 */
export function concatList(paths: readonly string[]): string | null {
  const lines = ['ffconcat version 1.0'];
  for (const path of paths) {
    const quoted = escapeConcatPath(path);
    if (quoted === null) return null;
    lines.push(`file ${quoted}`, `option format_whitelist ${DEMUXER_WHITELIST}`);
  }
  return `${lines.join('\n')}\n`;
}

/** The output rate for a source rate: a standard one when it is that, else as it is. */
export function outputRate(fps: number | null): { expr: string; value: number } {
  if (fps === null || !Number.isFinite(fps) || fps <= 0) return { expr: '30', value: 30 };
  for (const [num, den] of STANDARD_RATES) {
    const value = num / den;
    if (Math.abs(fps - value) <= 0.0005 * value) {
      return { expr: den === 1 ? String(num) : `${num}/${den}`, value };
    }
  }
  const value = Math.min(240, Math.max(1, Math.round(fps * 1000) / 1000));
  return { expr: String(value), value };
}

/** A rate as `outputRate` writes it, as a fraction: "30000/1001" → [30000, 1001]. */
export function rateFraction(expr: string): [number, number] {
  const [num, den] = expr.split('/');
  if (den !== undefined) return [Number(num), Number(den)];
  // A rate that is not a standard one has three decimals at most.
  return [Math.round(Number(num) * 1000), 1000];
}

/** 29.97002997 → "29.97", 25 → "25". */
const rateLabel = (value: number): string => String(Math.round(value * 100) / 100);

/**
 * The size a picture of `width`×`height` takes inside the frame, never
 * stretched or cropped, and where it sits.
 */
export function fitInto(
  width: number,
  height: number,
  frameWidth: number,
  frameHeight: number,
): { width: number; height: number; x: number; y: number } {
  if (width * frameHeight === height * frameWidth) {
    return { width: frameWidth, height: frameHeight, x: 0, y: 0 };
  }
  const scale = Math.min(frameWidth / width, frameHeight / height);
  const w = Math.min(frameWidth, even(width * scale));
  const h = Math.min(frameHeight, even(height * scale));
  return {
    width: w,
    height: h,
    x: Math.floor((frameWidth - w) / 4) * 2,
    y: Math.floor((frameHeight - h) / 4) * 2,
  };
}

/** Sound that has to be re-encoded, by a copy of ffmpeg that cannot. */
function soundMissing(container: VideoContainer, codec: VideoSoundCodec): Outcome {
  const encoder = SOUND_ENCODER[codec];
  return {
    status: 'failed',
    code: 'encoder-missing',
    detail:
      container === 'mkv'
        ? `These clips’ sound has to be re-encoded, and this copy of ffmpeg cannot write AAC or Opus (it has neither ${SOUND_ENCODER.aac} nor ${SOUND_ENCODER.opus}).`
        : codec === 'opus'
          ? `These clips’ sound has to be re-encoded, and this copy of ffmpeg cannot write Opus (it has no ${encoder}), which WebM needs. Choose an MP4 or MOV format.`
          : `These clips’ sound has to be re-encoded, and this copy of ffmpeg cannot write ${SOUND_LABEL[codec]} (it has no ${encoder} encoder). Choose a WebM or MKV format.`,
  };
}

const refuse = (outcome: Outcome): JoinPlanResult => ({ ok: false, outcome });

/** Clip notes, in clip order, several to a row when need be. */
class Notes {
  private readonly byClip = new Map<string, string[]>();

  add(jobId: string, detail: string): void {
    const list = this.byClip.get(jobId) ?? [];
    list.push(detail);
    this.byClip.set(jobId, list);
  }

  list(): { jobId: string; detail: string }[] {
    return [...this.byClip].map(([jobId, details]) => ({ jobId, detail: details.join(' ') }));
  }
}

function spansOf(clips: readonly JoinClip[]): { spans: ClipSpan[]; duration: number | null } {
  let at = 0;
  let known = true;
  const spans = clips.map(({ jobId, info }) => {
    const start = at;
    if (info.duration === null) known = false;
    else at += info.duration;
    return { jobId, start, end: at };
  });
  return { spans, duration: known ? at : null };
}

/**
 * Decides how these clips become one video, in this order, or why they will
 * not. `features`: what this copy of ffmpeg can do, or null when that is not
 * known (then everything is assumed). `forced`: a reason to re-encode even
 * clips that could be copied (an ffmpeg too old for the copy's list).
 */
export function planJoin(
  clips: readonly JoinClip[],
  options: VideoJoinOptions,
  features: readonly string[] | null = null,
  forced: string | null = null,
): JoinPlanResult {
  if (clips.length < 2) {
    return refuse({
      status: 'failed',
      code: 'unsupported',
      detail: 'A join needs at least two clips.',
    });
  }
  const container = containerOfFormat(options.format);
  const notes = new Notes();
  for (const { jobId, info } of clips) {
    if (info.audio.length > 1) notes.add(jobId, 'Only its first sound track was used.');
    if (info.subtitles.length > 0) notes.add(jobId, 'Its subtitles were left out.');
  }
  const { spans, duration } = spansOf(clips);
  const paths = clips.map(({ path }) => path);
  const language = clips.find(({ info }) => info.audio.length > 0)?.info.audio[0]?.language ?? null;
  const first = clips[0]!.info;

  const why = forced ?? whyReencode(clips, container);
  if (why === null) {
    // The format's codec is for re-encoding; a copy keeps the clips' own. Said
    // when the two differ, so the file is not taken for what was picked.
    const picked = codecOfFormat(options.format);
    const kept = first.video.codec;
    return {
      ok: true,
      plan: {
        mode: 'copy',
        container,
        paths,
        summary:
          picked !== null && kept !== picked
            ? `Joined without re-encoding, so it keeps the clips’ ${nameOf(kept)}.`
            : COPIED,
        notes: notes.list(),
        spans,
        duration,
        language,
        neededBytes: clips.reduce((sum, clip) => sum + clip.bytes, 0),
        videoIndex: first.video.index,
        audioIndex: first.audio[0]?.index ?? null,
        tag:
          first.video.codec === 'hevc' && (container === 'mp4' || container === 'mov')
            ? 'hvc1'
            : null,
      },
    };
  }

  // ── Re-encode ──
  const unavailable = formatUnavailable(options.format, features);
  if (unavailable)
    return refuse({ status: 'failed', code: 'encoder-missing', detail: unavailable });
  const codec = codecOfFormat(options.format)!;
  const extra: string[] = [];

  // HDR stays HDR only when every clip is HDR alike and the codec is played
  // in more than 8 bits; otherwise the HDR clips come down to standard range.
  const lead = first.video;
  const allHdr = clips.every(
    ({ info }) =>
      isHdr(info.video) &&
      info.video.transfer === lead.transfer &&
      info.video.primaries === lead.primaries,
  );
  const keepHdr = allHdr && codec !== 'h264';
  const toneMapped = new Set(
    keepHdr ? [] : clips.filter(({ info }) => isHdr(info.video)).map(({ jobId }) => jobId),
  );
  if (toneMapped.size > 0) {
    const missing = missingFeatures(features, TONEMAP_FILTERS);
    if (missing.length > 0) {
      const filters = `it has no ${missing.join(' or ')} filter`;
      return refuse(
        allHdr
          ? {
              status: 'failed',
              code: 'encoder-missing',
              detail: `These clips are HDR, and this copy of ffmpeg cannot turn HDR into the standard range H.264 needs (${filters}). Choose H.265, AV1 or VP9, which keep it HDR.`,
            }
          : {
              status: 'failed',
              code: 'encoder-missing',
              jobId: [...toneMapped][0]!,
              detail: `This clip is HDR and others are not, and this copy of ffmpeg cannot turn HDR into standard range to match them (${filters}).`,
            },
      );
    }
  }
  const pixFmt =
    codec === 'h264'
      ? 'yuv420p'
      : keepHdr ||
          clips.some(({ jobId, info }) => !toneMapped.has(jobId) && info.video.bitDepth > 8)
        ? 'yuv420p10le'
        : 'yuv420p';
  const colour = keepHdr
    ? [
        '-color_primaries',
        safeName(lead.primaries, 'bt2020'),
        '-color_trc',
        safeName(lead.transfer, 'smpte2084'),
        '-colorspace',
        safeName(lead.matrix, 'bt2020nc'),
      ]
    : toneMapped.size > 0
      ? ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709']
      : [];

  // ── Sound: one rate and layout for all, silence for a clip with none ──
  const voiced = clips.filter(({ info }) => info.audio.length > 0);
  let sound: JoinSound | null = null;
  if (voiced.length > 0) {
    const choice = chooseSound(container, codec, features);
    if (choice.missing) return refuse(soundMissing(container, choice.codec));
    if (choice.standIn) extra.push(standInNote(choice));
    const rates = new Set(voiced.map(({ info }) => info.audio[0]!.sampleRate));
    const shared = rates.size === 1 ? [...rates][0]! : null;
    const sampleRate =
      choice.codec === 'aac' && shared !== null && shared >= 8_000 && shared <= 96_000
        ? shared
        : 48_000;
    const layouts = new Set(voiced.map(({ info }) => info.audio[0]!.layout));
    const sharedLayout = layouts.size === 1 ? [...layouts][0]! : null;
    const layout =
      sharedLayout !== null && KEEPABLE_LAYOUTS[choice.codec].includes(sharedLayout)
        ? sharedLayout
        : voiced.every(({ info }) => info.audio[0]!.channels === 1)
          ? 'mono'
          : 'stereo';
    const channels = LAYOUT_CHANNELS[layout]!;
    sound = {
      codec: choice.codec,
      sampleRate,
      layout,
      channels,
      bitrate: rateFor(choice.codec, 'keep', channels),
    };
  }

  // ── Each clip on its own: the first clip's frame and rate, one sound ──
  const canvas = planGeometry(lead, 'none', null);
  const rate = outputRate(lead.fps);
  const [rateNum, rateDen] = rateFraction(rate.expr);
  const segments = clips.map(({ jobId, path, info }, i): JoinSegment => {
    const v = info.video;
    const shown = planGeometry(v, 'none', null);
    const fit = fitInto(shown.width, shown.height, canvas.width, canvas.height);
    const boxed = fit.width !== canvas.width || fit.height !== canvas.height;
    // Exactly as many frames, and sound samples, as the clip lasts: each
    // clip then ends where the next begins, with no gap or overlap.
    const frames =
      info.duration === null ? null : Math.max(1, Math.round((info.duration * rateNum) / rateDen));
    const filters = [`scale=${fit.width}:${fit.height}`];
    if (toneMapped.has(jobId)) filters.push(...tonemapFilters(v));
    filters.push('setsar=1');
    if (boxed) filters.push(`pad=${canvas.width}:${canvas.height}:${fit.x}:${fit.y}:black`);
    // From the clip's start, with its last frame held to the end if the sound runs longer.
    filters.push(`format=${pixFmt}`, `fps=${rate.expr}:start_time=0`);
    if (frames !== null) filters.push('tpad=stop=-1:stop_mode=clone', `trim=end_frame=${frames}`);
    const parts = [`[0:${v.index}]${filters.join(',')}[vout]`];

    if (i > 0) {
      if (boxed) notes.add(jobId, 'Fitted to the first clip’s frame, with black bars.');
      else if (shown.width !== canvas.width || shown.height !== canvas.height) {
        notes.add(jobId, 'Scaled to the first clip’s size.');
      }
      if (v.fps !== null && Math.abs(v.fps - rate.value) > RATE_TOLERANCE * rate.value) {
        notes.add(jobId, `Changed to ${rateLabel(rate.value)} frames a second.`);
      }
    }
    if (toneMapped.has(jobId)) notes.add(jobId, 'HDR was converted to standard range.');

    if (sound) {
      // Sound padded with silence, then cut, to the picture's exact length.
      // A clip whose length is not known runs to its picture's end (-shortest).
      const end =
        frames === null
          ? ''
          : `,atrim=end_sample=${Math.round((frames * rateDen * sound.sampleRate) / rateNum)}`;
      const a = info.audio[0];
      if (a) {
        // first_pts=0: sound that starts after the picture gets silence before it.
        parts.push(
          `[0:${a.index}]aresample=${sound.sampleRate}:first_pts=0,aformat=sample_rates=${sound.sampleRate}:channel_layouts=${sound.layout},apad${end}[aout]`,
        );
        if (a.channels > sound.channels && sound.channels === 2) {
          notes.add(jobId, 'Its surround sound was mixed down to stereo.');
        }
      } else {
        parts.push(`anullsrc=r=${sound.sampleRate}:cl=${sound.layout}${end}[aout]`);
        notes.add(jobId, 'Has no sound, so silence was added.');
      }
    }
    return {
      jobId,
      path,
      graph: parts.join(';'),
      frames,
      duration: frames === null ? null : ((frames * rateDen) / rateNum).toFixed(6),
    };
  });

  // The segments and the joined video are on the disk together at the end.
  // A segment's sound is FLAC, never larger than 24-bit PCM.
  const videoPerSecond = (canvas.width * canvas.height * rate.value * BITS_PER_PIXEL[codec]) / 8;
  const soundPerSecond = sound ? sound.sampleRate * sound.channels * 3 + sound.bitrate / 8 : 0;
  const neededBytes = Math.ceil(
    clips.reduce(
      (sum, { info, bytes }) =>
        sum +
        (info.duration !== null
          ? info.duration * (2 * videoPerSecond + soundPerSecond)
          : 2 * bytes),
      0,
    ),
  );

  return {
    ok: true,
    plan: {
      mode: 'encode',
      container,
      paths,
      summary: [`Re-encoded, because ${why}.`, ...extra].join(' '),
      notes: notes.list(),
      spans,
      duration,
      language,
      neededBytes,
      codec,
      width: canvas.width,
      height: canvas.height,
      rate: rate.expr,
      pixFmt,
      colour,
      sound,
      segments,
    },
  };
}

const COMMON = ['-hide_banner', '-nostdin', '-v', 'error', '-nostats', '-progress', 'pipe:1', '-y'];

/** What every joined video gets: no metadata but the sound's language, the right muxer. */
function outputArgs(plan: JoinPlan, outputPath: string): string[] {
  const args = ['-map_metadata', '-1', '-map_chapters', '-1'];
  // Location, dates, camera and software go; the language stays, since
  // players need it to offer the right sound.
  const voiced = plan.mode === 'copy' ? plan.audioIndex !== null : plan.sound !== null;
  if (voiced && plan.language) args.push('-metadata:s:a:0', `language=${plan.language}`);
  if (!voiced) args.push('-an');
  args.push('-sn', '-dn');
  if (plan.container === 'mp4' || plan.container === 'mov') {
    // The index at the front, so the video starts playing before it has all arrived.
    args.push('-movflags', '+faststart');
  }
  args.push('-f', MUXER[plan.container], outputUrl(outputPath));
  return args;
}

/**
 * The command line for a copy: the concat demuxer reads `listPath` (written
 * from `concatList`). `-safe 0` lets the list name absolute paths; the
 * protocol whitelist keeps every one of them a plain file.
 */
export function buildCopyArgs(plan: CopyJoinPlan, listPath: string, outputPath: string): string[] {
  const args = [
    ...COMMON,
    '-f',
    'concat',
    '-safe',
    '0',
    '-format_whitelist',
    `concat,${DEMUXER_WHITELIST}`,
    '-protocol_whitelist',
    'file',
    '-i',
    inputUrl(listPath),
    '-map',
    `0:${plan.videoIndex}`,
  ];
  if (plan.audioIndex !== null) args.push('-map', `0:${plan.audioIndex}`);
  args.push('-c', 'copy');
  if (plan.tag) args.push('-tag:v', plan.tag);
  args.push(...outputArgs(plan, outputPath));
  return args;
}

/** The video encoder's settings: the same for every segment, so that they join as they are. */
function videoEncoderArgs(plan: EncodeJoinPlan): string[] {
  const args = [...ENCODER_ARGS[plan.codec], '-crf', String(CRF[plan.codec].high)];
  // VP9 is only in constant-quality mode with no bitrate at all.
  if (plan.codec === 'vp9') args.push('-b:v', '0');
  args.push('-pix_fmt', plan.pixFmt, ...plan.colour);
  return args;
}

/**
 * The file name of segment `index` in the staging folder. NUT keeps every
 * frame's exact time (Matroska would round it to the millisecond) and takes
 * every codec and lossless sound; plain names keep the list in safe mode.
 */
export function segmentName(index: number): string {
  return `segment-${String(index + 1).padStart(4, '0')}.nut`;
}

/**
 * The command line that makes one segment: the clip guarded as an input and
 * brought to the joined video's frame, rate and sound. The picture is encoded
 * as the joined video's will be; the sound is kept lossless (24-bit FLAC), so
 * it is encoded only once, in the last pass, with no gap where clips meet.
 */
export function buildSegmentArgs(
  plan: EncodeJoinPlan,
  index: number,
  segmentPath: string,
): string[] {
  const segment = plan.segments[index]!;
  const args = [
    ...COMMON,
    ...INPUT_GUARDS,
    '-i',
    inputUrl(segment.path),
    '-filter_complex',
    segment.graph,
    '-map',
    '[vout]',
  ];
  if (plan.sound) args.push('-map', '[aout]');
  args.push(...videoEncoderArgs(plan));
  if (plan.sound) {
    args.push('-c:a', 'flac', '-sample_fmt', 's32');
    // Sound padded with silence for ever stops where the picture does.
    if (segment.frames === null) args.push('-shortest');
  }
  args.push('-map_metadata', '-1', '-map_chapters', '-1', '-sn', '-dn');
  args.push('-f', 'nut', outputUrl(segmentPath));
  return args;
}

/**
 * The list the last pass reads: each segment by its name next to the list,
 * with its exact length, so that each starts where the one before it ends.
 * No per-file options, so an ffmpeg older than 5.0 reads it too.
 */
export function segmentList(plan: EncodeJoinPlan): string {
  const lines = ['ffconcat version 1.0'];
  plan.segments.forEach((segment, i) => {
    lines.push(`file '${segmentName(i)}'`);
    if (segment.duration !== null) lines.push(`duration ${segment.duration}`);
  });
  return `${lines.join('\n')}\n`;
}

/**
 * The command line that joins the segments: the list (from `segmentList`)
 * read in safe mode, as NUT files only. The picture is copied, unless the
 * segments came out with different encoder settings (`reencode`); the sound
 * is encoded once.
 */
export function buildFinalArgs(
  plan: EncodeJoinPlan,
  listPath: string,
  outputPath: string,
  reencode = false,
): string[] {
  const args = [
    ...COMMON,
    '-f',
    'concat',
    '-format_whitelist',
    'concat,nut',
    '-protocol_whitelist',
    'file',
    '-i',
    inputUrl(listPath),
    '-map',
    '0:v:0',
  ];
  if (plan.sound) args.push('-map', '0:a:0');
  if (reencode) args.push(...videoEncoderArgs(plan));
  else args.push('-c:v', 'copy');
  if (plan.codec === 'hevc' && (plan.container === 'mp4' || plan.container === 'mov')) {
    args.push('-tag:v', 'hvc1');
  }
  if (plan.sound) {
    args.push('-c:a', SOUND_ENCODER[plan.sound.codec], '-b:a', String(plan.sound.bitrate));
  }
  args.push(...outputArgs(plan, outputPath));
  return args;
}
