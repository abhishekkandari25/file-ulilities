import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Outcome } from '@shared/engine-protocol';
import { FFMPEG_FEATURES } from '@shared/tools/video';
import {
  JOIN_FORMATS,
  videoJoinManifest,
  VideoJoinOptionsSchema,
  type VideoJoinOptions,
} from '@shared/tools/video-join';
import {
  buildCopyArgs,
  buildFinalArgs,
  buildSegmentArgs,
  concatList,
  COPIED,
  escapeConcatPath,
  fitInto,
  outputRate,
  planJoin,
  rateFraction,
  segmentList,
  segmentName,
  whyReencode,
  type ClipInfo,
  type CopyJoinPlan,
  type EncodeJoinPlan,
  type JoinClip,
} from '../src/engine/processors/video/join-plan';
import type { AudioStream, VideoStream } from '../src/engine/processors/video/probe';
import { DEMUXER_WHITELIST, INPUT_GUARDS } from '../src/engine/processors/video/safety';

// Everything the Join tab decides before ffmpeg runs. No ffmpeg needed: the
// real joins are in video-join.test.ts and e2e/video-join.spec.ts.

const video = (over: Partial<VideoStream> = {}): VideoStream => ({
  index: 0,
  codec: 'h264',
  width: 1920,
  height: 1080,
  rotation: 0,
  sar: { num: 1, den: 1 },
  pixFmt: 'yuv420p',
  bitDepth: 8,
  fps: 30,
  bitRate: 8_000_000,
  transfer: null,
  primaries: null,
  matrix: null,
  extradataHash: 'CRC32:aaaa',
  ...over,
});

const sound = (over: Partial<AudioStream> = {}): AudioStream => ({
  index: 1,
  codec: 'aac',
  channels: 2,
  bitRate: 192_000,
  language: null,
  sampleRate: 48_000,
  layout: 'stereo',
  extradataHash: 'CRC32:bbbb',
  ...over,
});

let made = 0;

/** A clip; `info` overrides what ffprobe said about it. */
function clip(
  info: { video?: Partial<VideoStream>; audio?: AudioStream[] } & Partial<
    Omit<ClipInfo, 'video' | 'audio'>
  > = {},
  path?: string,
): JoinClip {
  made += 1;
  const { video: v, audio, ...rest } = info;
  return {
    jobId: `j${made}`,
    path: path ?? resolve(`C:\\clips\\clip ${made}.mp4`),
    bytes: 10 * 1024 * 1024,
    info: {
      formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
      duration: 10,
      bitRate: 8_200_000,
      video: video(v),
      audio: audio ?? [sound()],
      subtitles: [],
      ...rest,
    },
  };
}

const opts = (over: Partial<VideoJoinOptions> = {}): VideoJoinOptions => ({
  ...videoJoinManifest.defaults,
  ...over,
});

function plan(
  clips: JoinClip[],
  options: Partial<VideoJoinOptions> = {},
  features: readonly string[] | null = null,
  forced: string | null = null,
) {
  const result = planJoin(clips, opts(options), features, forced);
  if (!result.ok) throw new Error(`Refused: ${result.outcome.detail}`);
  return result.plan;
}

function copyPlan(clips: JoinClip[], options: Partial<VideoJoinOptions> = {}): CopyJoinPlan {
  const p = plan(clips, options);
  if (p.mode !== 'copy') throw new Error(`Re-encoded: ${p.summary}`);
  return p;
}

function encodePlan(
  clips: JoinClip[],
  options: Partial<VideoJoinOptions> = {},
  features: readonly string[] | null = null,
): EncodeJoinPlan {
  const p = plan(clips, options, features);
  if (p.mode !== 'encode') throw new Error('Copied');
  return p;
}

function refusal(
  clips: JoinClip[],
  options: Partial<VideoJoinOptions> = {},
  features: readonly string[] | null = null,
): Outcome {
  const result = planJoin(clips, opts(options), features);
  if (result.ok) throw new Error('Expected a refusal');
  return result.outcome;
}

/** A copy of ffmpeg with everything the tools use but `names`. */
const lacking = (...names: string[]): string[] =>
  FFMPEG_FEATURES.filter((name) => !names.includes(name));

/** The value after `flag`, or undefined. */
const after = (args: string[], flag: string): string | undefined => {
  const index = args.indexOf(flag);
  return index < 0 ? undefined : args[index + 1];
};

const HDR: Partial<VideoStream> = {
  codec: 'hevc',
  bitDepth: 10,
  pixFmt: 'yuv420p10le',
  transfer: 'smpte2084',
  primaries: 'bt2020',
  matrix: 'bt2020nc',
};

describe('copy or re-encode', () => {
  it('copies clips that match in every way, and says so', () => {
    const p = copyPlan([clip(), clip(), clip()]);
    expect(p).toMatchObject({
      mode: 'copy',
      container: 'mp4',
      summary: COPIED,
      videoIndex: 0,
      audioIndex: 1,
      tag: null,
      duration: 30,
      neededBytes: 30 * 1024 * 1024,
    });
    expect(COPIED).toBe('Joined without re-encoding.');
    expect(p.spans.map(({ start, end }) => [start, end])).toEqual([
      [0, 10],
      [10, 20],
      [20, 30],
    ]);
  });

  it('copies whatever codec the clips have when the container holds it', () => {
    // The format's codec is for re-encoding only.
    const hevc = { video: { codec: 'hevc' } };
    expect(copyPlan([clip(hevc), clip(hevc)], { format: 'mov-h264' })).toMatchObject({
      container: 'mov',
      tag: 'hvc1',
      // Not what was picked, so the row says what it is.
      summary: 'Joined without re-encoding, so it keeps the clips’ H.265.',
    });
    expect(copyPlan([clip(hevc), clip(hevc)], { format: 'mov-h265' }).summary).toBe(COPIED);
    expect(copyPlan([clip(hevc), clip(hevc)], { format: 'mkv-h264' }).tag).toBeNull();
    // MKV holds anything.
    const old = { video: { codec: 'mpeg2video' }, audio: [sound({ codec: 'mp2' })] };
    expect(copyPlan([clip(old), clip(old)], { format: 'mkv-vp9' }).container).toBe('mkv');
  });

  it('treats frame rates within one per cent as the same', () => {
    expect(plan([clip({ video: { fps: 30 } }), clip({ video: { fps: 29.97 } })]).mode).toBe('copy');
    expect(plan([clip({ video: { fps: 30 } }), clip({ video: { fps: 25 } })]).mode).toBe('encode');
  });

  it('names every way the clips differ, in plain words', () => {
    const reason = (second: Parameters<typeof clip>[0]): string | null =>
      whyReencode([clip(), clip(second)], 'mp4');
    expect(reason({ video: { width: 1280, height: 720 } })).toBe('the clips differ in size');
    expect(reason({ video: { sar: { num: 4, den: 3 } } })).toBe('the clips differ in size');
    expect(reason({ video: { codec: 'hevc' } })).toBe('the clips differ in video codec');
    expect(reason({ video: { pixFmt: 'yuv422p' } })).toBe('the clips differ in colour format');
    expect(reason({ video: { matrix: 'bt709' } })).toBe('the clips differ in colour format');
    expect(reason({ video: { rotation: 90 } })).toBe('the clips differ in orientation');
    expect(reason({ audio: [sound({ sampleRate: 44_100 })] })).toBe(
      'the clips differ in sound format',
    );
    expect(reason({ audio: [sound({ codec: 'mp3' })] })).toBe('the clips differ in sound format');
    expect(reason({ audio: [sound({ channels: 1, layout: 'mono' })] })).toBe(
      'the clips differ in sound format',
    );
    expect(
      reason({
        video: { width: 1280, height: 720, fps: 60 },
        audio: [sound({ sampleRate: 44_100 })],
      }),
    ).toBe('the clips differ in size, frame rate and sound format');
  });

  it('notices clips encoded with other settings, but names them only alone', () => {
    const reason = (second: Parameters<typeof clip>[0]): string | null =>
      whyReencode([clip(), clip(second)], 'mp4');
    expect(reason({ video: { extradataHash: 'CRC32:cccc' } })).toBe(
      'the clips differ in encoding settings',
    );
    expect(reason({ video: { width: 640, height: 360, extradataHash: 'CRC32:cccc' } })).toBe(
      'the clips differ in size',
    );
    expect(
      reason({ video: { extradataHash: 'CRC32:cccc' }, audio: [sound({ sampleRate: 44_100 })] }),
    ).toBe('the clips differ in sound format and encoding settings');
  });

  it('re-encodes when some clips have no sound, or keep their tracks elsewhere', () => {
    expect(whyReencode([clip(), clip({ audio: [] })], 'mp4')).toBe('some clips have no sound');
    expect(whyReencode([clip({ audio: [] }), clip({ audio: [] })], 'mp4')).toBeNull();
    expect(
      whyReencode([clip(), clip({ video: { index: 1 }, audio: [sound({ index: 0 })] })], 'mp4'),
    ).toBe('the clips store their tracks in a different order');
  });

  it('re-encodes what the container cannot hold as it is', () => {
    const vp9 = { video: { codec: 'vp9' }, audio: [sound({ codec: 'opus' })] };
    expect(whyReencode([clip(vp9), clip(vp9)], 'mp4')).toBe(
      'their VP9 video cannot go into MP4 as it is',
    );
    expect(whyReencode([clip(vp9), clip(vp9)], 'webm')).toBeNull();
    const pcm = { audio: [sound({ codec: 'pcm_s16le' })] };
    expect(whyReencode([clip(pcm), clip(pcm)], 'mp4')).toBe(
      'their PCM sound cannot go into MP4 as it is',
    );
    expect(whyReencode([clip(pcm), clip(pcm)], 'mov')).toBeNull();
    expect(whyReencode([clip(), clip()], 'webm')).toBe(
      'their H.264 video cannot go into WebM as it is',
    );
  });

  it('re-encodes when a file name cannot go into the list, rather than write a broken one', () => {
    expect(whyReencode([clip(), clip({}, '/videos/two\nlines.mp4')], 'mp4')).toBe(
      'a file name has a line break in it',
    );
    expect(whyReencode([clip({}, '/videos/carriage\rreturn.mp4'), clip()], 'mp4')).toBe(
      'a file name has a line break in it',
    );
    const p = plan([clip(), clip({}, '/videos/two\nlines.mp4')]);
    expect(p.mode).toBe('encode');
    expect(p.summary).toBe('Re-encoded, because a file name has a line break in it.');
  });

  it('writes the reason as a sentence', () => {
    expect(plan([clip(), clip({ video: { width: 1280, height: 720 } })]).summary).toBe(
      'Re-encoded, because the clips differ in size.',
    );
    expect(plan([clip(), clip()], {}, null, 'this copy of ffmpeg is too old').summary).toBe(
      'Re-encoded, because this copy of ffmpeg is too old.',
    );
  });

  it('needs two clips', () => {
    expect(refusal([clip()])).toEqual({
      status: 'failed',
      code: 'unsupported',
      detail: 'A join needs at least two clips.',
    });
  });

  it('notes extra sound tracks and subtitles it leaves out', () => {
    const two = clip({ audio: [sound(), sound({ index: 2 })] });
    const subs = clip({ subtitles: [{ index: 2, codec: 'mov_text', language: 'eng' }] });
    expect(copyPlan([clip(), two, subs]).notes).toEqual([
      { jobId: two.jobId, detail: 'Only its first sound track was used.' },
      { jobId: subs.jobId, detail: 'Its subtitles were left out.' },
    ]);
  });
});

describe('the concat list', () => {
  it('quotes each path as a plain file, quotes inside closed, escaped and reopened', () => {
    expect(escapeConcatPath('C:\\clips\\it’s fine.mp4')).toBe("'file:C:\\clips\\it’s fine.mp4'");
    expect(escapeConcatPath("C:\\clips\\it's.mp4")).toBe("'file:C:\\clips\\it'\\''s.mp4'");
    expect(escapeConcatPath("/v/'quoted'.mp4")).toBe("'file:/v/'\\''quoted'\\''.mp4'");
    expect(escapeConcatPath('/v/#1 $HOME `x` ; & 50%20.mp4')).toBe(
      "'file:/v/#1 $HOME `x` ; & 50%20.mp4'",
    );
    expect(escapeConcatPath('/v/données 文件.mkv')).toBe("'file:/v/données 文件.mkv'");
  });

  it('refuses a path no line can hold', () => {
    expect(escapeConcatPath('/v/a\nb.mp4')).toBeNull();
    expect(escapeConcatPath('/v/a\rb.mp4')).toBeNull();
    expect(escapeConcatPath('/v/a\0b.mp4')).toBeNull();
    expect(concatList(['/v/a.mp4', '/v/b\n.mp4'])).toBeNull();
  });

  it('holds every clip to a video file, never another list', () => {
    expect(concatList(['/v/a.mp4', "/v/b's.mov"])).toBe(
      [
        'ffconcat version 1.0',
        "file 'file:/v/a.mp4'",
        `option format_whitelist ${DEMUXER_WHITELIST}`,
        "file 'file:/v/b'\\''s.mov'",
        `option format_whitelist ${DEMUXER_WHITELIST}`,
        '',
      ].join('\n'),
    );
    expect(DEMUXER_WHITELIST).not.toContain('concat');
  });
});

describe('the copy command line', () => {
  const list = 'D:\\out\\joined.mp4.partial\\clips.ffconcat';
  const output = 'D:\\out\\joined.mp4.partial\\joined.mp4';

  it('reads the list as plain files only, with -safe 0 just for its absolute paths', () => {
    const args = buildCopyArgs(copyPlan([clip(), clip()]), list, output);
    expect(after(args, '-f')).toBe('concat');
    expect(after(args, '-safe')).toBe('0');
    expect(after(args, '-format_whitelist')).toBe(`concat,${DEMUXER_WHITELIST}`);
    expect(after(args, '-protocol_whitelist')).toBe('file');
    expect(args.indexOf('-protocol_whitelist')).toBeLessThan(args.indexOf('-i'));
    expect(after(args, '-i')).toBe(`file:${resolve(list)}`);
    expect(args.slice(-3)).toEqual(['-f', 'mp4', `file:${resolve(output)}`]);
  });

  it('copies the picture and the first sound, and nothing else, without metadata', () => {
    const args = buildCopyArgs(
      copyPlan([
        clip({ video: { index: 1 }, audio: [sound({ index: 0, language: 'deu' })] }),
        clip({ video: { index: 1 }, audio: [sound({ index: 0 })] }),
      ]),
      list,
      output,
    );
    const maps = args.flatMap((arg, i) => (arg === '-map' ? [args[i + 1]] : []));
    expect(maps).toEqual(['0:1', '0:0']);
    expect(after(args, '-c')).toBe('copy');
    expect(after(args, '-map_metadata')).toBe('-1');
    expect(after(args, '-map_chapters')).toBe('-1');
    expect(after(args, '-metadata:s:a:0')).toBe('language=deu');
    expect(args).toContain('-dn');
    expect(args).toContain('-sn');
    expect(after(args, '-movflags')).toBe('+faststart');
  });

  it('writes MOV, MKV and WebM with their own muxers, and silent clips with no sound', () => {
    const silent = { audio: [] };
    const mkv = buildCopyArgs(
      copyPlan([clip(silent), clip(silent)], { format: 'mkv-h264' }),
      list,
      output,
    );
    expect(mkv.at(-2)).toBe('matroska');
    expect(mkv).toContain('-an');
    expect(mkv).not.toContain('-movflags');
    const hevc = { video: { codec: 'hevc' } };
    const mov = buildCopyArgs(
      copyPlan([clip(hevc), clip(hevc)], { format: 'mov-h265' }),
      list,
      output,
    );
    expect(mov.at(-2)).toBe('mov');
    expect(after(mov, '-tag:v')).toBe('hvc1');
    expect(after(mov, '-movflags')).toBe('+faststart');
  });
});

describe('re-encoding', () => {
  const first = { video: { width: 1280, height: 720, fps: 25 } };

  it('fits every clip into the first one’s frame with black bars, never stretched or cropped', () => {
    expect(fitInto(1280, 720, 1280, 720)).toEqual({ width: 1280, height: 720, x: 0, y: 0 });
    // Same shape, other size: scaled.
    expect(fitInto(1920, 1080, 1280, 720)).toEqual({ width: 1280, height: 720, x: 0, y: 0 });
    // Portrait in landscape: bars left and right.
    expect(fitInto(1080, 1920, 1280, 720)).toEqual({ width: 406, height: 720, x: 436, y: 0 });
    // 4:3 in 16:9, and 16:9 in 4:3.
    expect(fitInto(640, 480, 1280, 720)).toEqual({ width: 960, height: 720, x: 160, y: 0 });
    expect(fitInto(1280, 720, 640, 480)).toEqual({ width: 640, height: 360, x: 0, y: 60 });
  });

  it('makes each clip a segment of its own: the first clip’s frame and rate, exact lengths', () => {
    const a = clip(first);
    const b = clip({ video: { width: 1080, height: 1920, fps: 30 }, audio: [], duration: 2.5 });
    const c = clip({ video: { width: 1920, height: 1080, fps: 25.0001 } });
    const p = encodePlan([a, b, c]);
    const hold = 'fps=25:start_time=0,tpad=stop=-1:stop_mode=clone';
    const sound =
      'aresample=48000:first_pts=0,aformat=sample_rates=48000:channel_layouts=stereo,apad';
    expect(p.segments).toEqual([
      {
        jobId: a.jobId,
        path: a.path,
        graph: `[0:0]scale=1280:720,setsar=1,format=yuv420p,${hold},trim=end_frame=250[vout];[0:1]${sound},atrim=end_sample=480000[aout]`,
        frames: 250,
        duration: '10.000000',
      },
      {
        jobId: b.jobId,
        path: b.path,
        // 2.5 s is 62.5 frames: a whole frame more, and the silence to match.
        graph: `[0:0]scale=406:720,setsar=1,pad=1280:720:436:0:black,format=yuv420p,${hold},trim=end_frame=63[vout];anullsrc=r=48000:cl=stereo,atrim=end_sample=120960[aout]`,
        frames: 63,
        duration: '2.520000',
      },
      {
        jobId: c.jobId,
        path: c.path,
        graph: `[0:0]scale=1280:720,setsar=1,format=yuv420p,${hold},trim=end_frame=250[vout];[0:1]${sound},atrim=end_sample=480000[aout]`,
        frames: 250,
        duration: '10.000000',
      },
    ]);
    expect(p).toMatchObject({ width: 1280, height: 720, rate: '25', pixFmt: 'yuv420p' });
    expect(p.summary).toBe('Re-encoded, because the clips differ in size and frame rate.');
    expect(p.notes).toEqual([
      {
        jobId: b.jobId,
        detail:
          'Fitted to the first clip’s frame, with black bars. Changed to 25 frames a second. Has no sound, so silence was added.',
      },
      { jobId: c.jobId, detail: 'Scaled to the first clip’s size.' },
    ]);
    expect(p.duration).toBe(22.5);
  });

  it('runs a clip whose length is not known to its picture’s end', () => {
    const p = encodePlan([
      clip(first),
      clip({ duration: null }),
      clip({ duration: null, audio: [] }),
    ]);
    expect(p.segments[1]).toMatchObject({ frames: null, duration: null });
    expect(p.segments[1]!.graph).toBe(
      '[0:0]scale=1280:720,setsar=1,format=yuv420p,fps=25:start_time=0[vout];[0:1]aresample=48000:first_pts=0,aformat=sample_rates=48000:channel_layouts=stereo,apad[aout]',
    );
    expect(p.segments[2]!.graph).toMatch(/;anullsrc=r=48000:cl=stereo\[aout\]$/);
    // Sound padded for ever stops with the picture.
    expect(buildSegmentArgs(p, 0, '/stage/s.nut')).not.toContain('-shortest');
    expect(buildSegmentArgs(p, 1, '/stage/s.nut')).toContain('-shortest');
    expect(buildSegmentArgs(p, 2, '/stage/s.nut')).toContain('-shortest');
  });

  it('turns a clip upright and squares its pixels before fitting it', () => {
    const turned = clip({ video: { width: 1920, height: 1080, rotation: 90 } });
    const anamorphic = clip({ video: { width: 720, height: 576, sar: { num: 16, den: 15 } } });
    const p = encodePlan([clip(first), turned, anamorphic]);
    // Shown as 1080×1920, and as 768×576.
    expect(p.segments[1]!.graph).toContain('[0:0]scale=406:720,setsar=1,pad=1280:720:436:0:black');
    expect(p.segments[2]!.graph).toContain('[0:0]scale=960:720,setsar=1,pad=1280:720:160:0:black');
  });

  it('keeps a frame rate exact, and names a standard one as ffmpeg does', () => {
    expect(outputRate(29.97002997)).toEqual({ expr: '30000/1001', value: 30000 / 1001 });
    expect(outputRate(23.976)).toMatchObject({ expr: '24000/1001' });
    expect(outputRate(59.94)).toMatchObject({ expr: '60000/1001' });
    expect(outputRate(25)).toEqual({ expr: '25', value: 25 });
    expect(outputRate(12.3456)).toEqual({ expr: '12.346', value: 12.346 });
    expect(outputRate(null)).toEqual({ expr: '30', value: 30 });
    expect(outputRate(1000)).toEqual({ expr: '240', value: 240 });
    expect(rateFraction('30000/1001')).toEqual([30000, 1001]);
    expect(rateFraction('25')).toEqual([25_000, 1000]);
    expect(rateFraction('12.346')).toEqual([12_346, 1000]);
    const p = encodePlan([
      clip({ video: { fps: 29.97 } }),
      clip({ video: { width: 640, height: 360 } }),
    ]);
    expect(p.segments[0]!.graph).toContain('fps=30000/1001:start_time=0,');
    // 10 s is 299.7 frames: 300 of them, and the sound to the sample.
    expect(p.segments[0]).toMatchObject({ frames: 300, duration: '10.010000' });
    expect(p.segments[0]!.graph).toContain('atrim=end_sample=480480[aout]');
  });

  it('brings sound to one rate and layout', () => {
    const cd = (over: Partial<AudioStream> = {}) =>
      clip({ ...first, audio: [sound({ sampleRate: 44_100, ...over })] });
    // Shared by all: kept.
    expect(encodePlan([cd(), cd(), clip()]).sound).toMatchObject({ sampleRate: 48_000 });
    const shared = encodePlan([cd(), cd({ codec: 'mp3' })]);
    expect(shared.sound).toEqual({
      codec: 'aac',
      sampleRate: 44_100,
      layout: 'stereo',
      channels: 2,
      bitrate: 192_000,
    });
    // All mono stays mono; mixed becomes stereo.
    const mono = (over: Partial<AudioStream> = {}) =>
      clip({ ...first, audio: [sound({ channels: 1, layout: 'mono', ...over })] });
    expect(encodePlan([mono(), mono({ codec: 'mp3' })]).sound).toMatchObject({
      layout: 'mono',
      bitrate: 96_000,
    });
    expect(encodePlan([mono(), clip()]).sound).toMatchObject({ layout: 'stereo' });
    // Opus is always 48 kHz.
    expect(encodePlan([cd(), cd({ codec: 'mp3' })], { format: 'webm-vp9' }).sound).toMatchObject({
      codec: 'opus',
      sampleRate: 48_000,
    });
  });

  it('keeps 5.1 for AAC, and mixes it down for Opus, saying so', () => {
    const surround = () =>
      clip({ ...first, audio: [sound({ channels: 6, layout: '5.1', codec: 'ac3' })] });
    const aac = encodePlan([surround(), clip({ audio: [sound({ channels: 6, layout: '5.1' })] })]);
    expect(aac.sound).toMatchObject({ layout: '5.1', channels: 6, bitrate: 384_000 });
    const one = surround();
    const opus = encodePlan([one, clip({ audio: one.info.audio })], { format: 'mkv-vp9' });
    expect(opus.sound).toMatchObject({ codec: 'opus', layout: 'stereo', channels: 2 });
    expect(opus.notes).toContainEqual({
      jobId: one.jobId,
      detail: 'Its surround sound was mixed down to stereo.',
    });
  });

  it('writes no sound at all when no clip has any', () => {
    const p = encodePlan([clip({ ...first, audio: [] }), clip({ audio: [] })]);
    expect(p.sound).toBeNull();
    for (const { graph } of p.segments) expect(graph).not.toContain('[aout]');
    const segment = buildSegmentArgs(p, 0, '/stage/s.nut');
    expect(segment).not.toContain('[aout]');
    expect(segment).not.toContain('-c:a');
    const final = buildFinalArgs(p, '/stage/list.ffconcat', '/out/j.mp4');
    expect(final).not.toContain('0:a:0');
    expect(final).toContain('-an');
  });

  it('keeps HDR only when every clip is HDR and the codec can hold it', () => {
    const kept = encodePlan(
      [clip({ video: { ...HDR, fps: 25 } }), clip({ video: { ...HDR, fps: 50 } })],
      { format: 'mp4-h265' },
    );
    expect(kept).toMatchObject({ pixFmt: 'yuv420p10le' });
    expect(kept.colour).toEqual([
      '-color_primaries',
      'bt2020',
      '-color_trc',
      'smpte2084',
      '-colorspace',
      'bt2020nc',
    ]);
    for (const { graph } of kept.segments) expect(graph).not.toContain('tonemap');

    const sdr = clip(first);
    const hdr = clip({ video: HDR });
    const mixed = encodePlan([sdr, hdr], { format: 'mp4-h265' });
    expect(mixed.pixFmt).toBe('yuv420p');
    expect(mixed.segments[0]!.graph).not.toContain('zscale');
    expect(mixed.segments[1]!.graph).toContain('[0:0]scale=1280:720,zscale=');
    expect(mixed.colour).toContain('bt709');
    expect(mixed.notes).toContainEqual({
      jobId: hdr.jobId,
      detail: expect.stringContaining('HDR was converted to standard range.'),
    });

    const h264 = encodePlan([clip({ video: { ...HDR, fps: 25 } }), clip({ video: HDR })]);
    for (const { graph } of h264.segments) expect(graph).toContain('tonemap=tonemap');
    expect(h264.pixFmt).toBe('yuv420p');
  });

  it('refuses HDR it cannot bring down, naming the clip when only some are HDR', () => {
    const hdr = clip({ video: HDR });
    expect(refusal([clip(first), hdr], {}, lacking('zscale'))).toEqual({
      status: 'failed',
      code: 'encoder-missing',
      jobId: hdr.jobId,
      detail:
        'This clip is HDR and others are not, and this copy of ffmpeg cannot turn HDR into standard range to match them (it has no zscale filter).',
    });
    const all = refusal(
      [clip({ video: { ...HDR, fps: 25 } }), clip({ video: HDR })],
      {},
      lacking('zscale'),
    );
    expect(all).not.toHaveProperty('jobId');
    expect(all.detail).toMatch(/Choose H\.265, AV1 or VP9, which keep it HDR\.$/);
  });

  it('refuses a format this ffmpeg cannot write, and sound it cannot write', () => {
    const differ = [clip(first), clip()];
    expect(refusal(differ, { format: 'mkv-av1' }, lacking('libsvtav1'))).toEqual({
      status: 'failed',
      code: 'encoder-missing',
      detail: 'This copy of ffmpeg cannot write AV1 (it has no libsvtav1). Choose another format.',
    });
    expect(refusal(differ, {}, lacking('aac')).detail).toBe(
      'These clips’ sound has to be re-encoded, and this copy of ffmpeg cannot write AAC (it has no aac encoder). Choose a WebM or MKV format.',
    );
    expect(refusal(differ, { format: 'webm-av1' }, lacking('libopus')).detail).toMatch(
      /cannot write Opus \(it has no libopus\), which WebM needs/,
    );
    // MKV takes the other sound, and says so.
    expect(encodePlan(differ, { format: 'mkv-h264' }, lacking('aac')).summary).toBe(
      'Re-encoded, because the clips differ in size and frame rate. Sound made as Opus: this copy of ffmpeg cannot write AAC (it has no aac).',
    );
    // Copying needs no encoder at all.
    expect(plan([clip(), clip()], {}, lacking('libx264', 'aac')).mode).toBe('copy');
  });

  it('makes a segment from one clip, guarded, at high quality, with lossless sound', () => {
    const one = clip({ ...first, audio: [sound({ language: 'fra' })] });
    const two = clip({}, resolve("C:\\clips\\it's [two].mov"));
    const p = encodePlan([one, two], { format: 'mov-h265' });
    const args = buildSegmentArgs(p, 1, 'D:\\out\\j.mov.partial\\segment-0002.nut');
    const inputs = args.flatMap((arg, i) => (arg === '-i' ? [i] : []));
    expect(inputs).toHaveLength(1);
    expect(args.slice(inputs[0]! - INPUT_GUARDS.length, inputs[0])).toEqual([...INPUT_GUARDS]);
    expect(args[inputs[0]! + 1]).toBe(`file:${two.path}`);
    expect(after(args, '-filter_complex')).toBe(p.segments[1]!.graph);
    const maps = args.flatMap((arg, i) => (arg === '-map' ? [args[i + 1]] : []));
    expect(maps).toEqual(['[vout]', '[aout]']);
    expect(after(args, '-c:v')).toBe('libx265');
    expect(after(args, '-crf')).toBe('22');
    expect(after(args, '-pix_fmt')).toBe('yuv420p');
    // The sound is encoded once, in the last pass: no priming where clips meet.
    expect(after(args, '-c:a')).toBe('flac');
    expect(after(args, '-sample_fmt')).toBe('s32');
    expect(after(args, '-map_metadata')).toBe('-1');
    expect(args).not.toContain('-tag:v');
    expect(args).not.toContain('-shortest');
    expect(args.slice(-3)).toEqual([
      '-f',
      'nut',
      `file:${resolve('D:\\out\\j.mov.partial\\segment-0002.nut')}`,
    ]);

    const vp9 = buildSegmentArgs(encodePlan([one, two], { format: 'mkv-vp9' }), 0, '/s.nut');
    expect(after(vp9, '-c:v')).toBe('libvpx-vp9');
    expect(after(vp9, '-b:v')).toBe('0');
    expect(after(vp9, '-c:a')).toBe('flac');
  });

  it('lists the segments by plain names, with their exact lengths', () => {
    expect(segmentName(0)).toBe('segment-0001.nut');
    expect(segmentName(41)).toBe('segment-0042.nut');
    const p = encodePlan([clip({ ...first, duration: 2 }), clip({ duration: null })]);
    expect(segmentList(p)).toBe(
      [
        'ffconcat version 1.0',
        "file 'segment-0001.nut'",
        'duration 2.000000',
        "file 'segment-0002.nut'",
        '',
      ].join('\n'),
    );
    // Names only: a path with a line break or a quote never goes into it.
    expect(segmentList(encodePlan([clip(first), clip({}, '/clips/a\nb.mp4')]))).not.toContain(
      'a\nb',
    );
  });

  it('joins the segments as NUT files only, copying the picture and encoding the sound once', () => {
    const one = clip({ ...first, audio: [sound({ language: 'fra' })] });
    const p = encodePlan([one, clip()], { format: 'mov-h265' });
    const list = 'D:\\out\\j.mov.partial\\segments.ffconcat';
    const args = buildFinalArgs(p, list, 'D:\\out\\j.mov.partial\\joined.mov');
    expect(after(args, '-f')).toBe('concat');
    // Safe mode: the list names files next to it, nothing else.
    expect(args).not.toContain('-safe');
    expect(after(args, '-format_whitelist')).toBe('concat,nut');
    expect(after(args, '-protocol_whitelist')).toBe('file');
    expect(after(args, '-i')).toBe(`file:${resolve(list)}`);
    const maps = args.flatMap((arg, i) => (arg === '-map' ? [args[i + 1]] : []));
    expect(maps).toEqual(['0:v:0', '0:a:0']);
    expect(after(args, '-c:v')).toBe('copy');
    expect(after(args, '-tag:v')).toBe('hvc1');
    expect(after(args, '-c:a')).toBe('aac');
    expect(after(args, '-b:a')).toBe('192000');
    expect(after(args, '-map_metadata')).toBe('-1');
    expect(after(args, '-map_chapters')).toBe('-1');
    expect(after(args, '-metadata:s:a:0')).toBe('language=fra');
    expect(after(args, '-movflags')).toBe('+faststart');
    expect(args.slice(-3)).toEqual([
      '-f',
      'mov',
      `file:${resolve('D:\\out\\j.mov.partial\\joined.mov')}`,
    ]);

    // Segments that came out unlike each other: the picture is encoded once more.
    const again = buildFinalArgs(p, list, 'D:\\out\\j.mov', true);
    expect(after(again, '-c:v')).toBe('libx265');
    expect(after(again, '-crf')).toBe('22');
    expect(again).not.toContain('copy');

    const vp9 = buildFinalArgs(encodePlan([one, clip()], { format: 'mkv-vp9' }), list, '/j.mkv');
    expect(after(vp9, '-c:a')).toBe('libopus');
    expect(vp9).not.toContain('-movflags');
    expect(vp9).not.toContain('-tag:v');
  });

  it('counts the segments in the space a re-encode needs', () => {
    const p = encodePlan([clip(first), clip({ duration: null })]);
    // 1280×720 at 25 fps and 0.1 bits a pixel, twice (segments, then the
    // joined video); 24-bit stereo at 48 kHz, plus 192 kbit/s; for 10 s.
    // A clip of unknown length counts twice its own size.
    const video = (1280 * 720 * 25 * 0.1) / 8;
    const sound = 48_000 * 2 * 3 + 192_000 / 8;
    expect(p.neededBytes).toBe(Math.ceil(10 * (2 * video + sound) + 2 * 10 * 1024 * 1024));
    expect(p.duration).toBeNull();
  });
});

describe('the Join manifest', () => {
  it('offers every format of the Convert tab but "Same as original"', () => {
    expect(JOIN_FORMATS).not.toContain('keep');
    expect(JOIN_FORMATS).toContain('mov-h265');
    expect(JOIN_FORMATS).toContain('mkv-vp9');
    expect(VideoJoinOptionsSchema.safeParse({ format: 'keep', fileName: 'x' }).success).toBe(false);
  });

  it('names the joined video after the file name and the format', () => {
    const { defaults } = videoJoinManifest;
    expect(VideoJoinOptionsSchema.parse(defaults)).toEqual(defaults);
    expect(videoJoinManifest.mode).toBe('aggregate');
    expect(videoJoinManifest.outputExt('', defaults)).toBe('.mp4');
    expect(videoJoinManifest.outputExt('', { ...defaults, format: 'mkv-av1' })).toBe('.mkv');
    expect(videoJoinManifest.outputExt('', { ...defaults, format: 'mov-h264' })).toBe('.mov');
    expect(videoJoinManifest.outputExt('', { ...defaults, format: 'webm-vp9' })).toBe('.webm');
    expect(videoJoinManifest.outputBaseName!({ ...defaults, fileName: 'holiday' })).toBe('holiday');
    expect(videoJoinManifest.usesAddons).toEqual(['ffmpeg']);
  });

  it('rejects a file name that is not one', () => {
    expect(VideoJoinOptionsSchema.safeParse({ format: 'mp4-h264', fileName: '' }).success).toBe(
      false,
    );
    expect(VideoJoinOptionsSchema.safeParse({ format: 'mp4-h264', fileName: 'a/b' }).success).toBe(
      false,
    );
  });
});
