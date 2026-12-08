import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AddonPrograms } from '@shared/addons';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { videoManifest, type VideoOptions } from '@shared/tools/video';
import type { JobContext } from '../src/engine/context';
import { runTask } from '../src/engine/run-task';
import { testContext, type TestContext } from './helpers/context';
import { FFMPEG_FILE, installFfmpeg, makeClip, probe, type ProbedStream } from './helpers/ffmpeg';

// The real Video processor, through the real ffmpeg add-on.
//
// ffmpeg is an add-on and not in the repository, so this needs the mirror
// file (see helpers/ffmpeg.ts) and is skipped without it. Every clip is made
// here with ffmpeg's own test pattern, small and short, so the whole file
// runs in well under a minute.

const MIB = 1024 * 1024;

let dir: string;
let addons: AddonPrograms = {};
let ffmpeg = '';
let ffprobe = '';
let count = 0;

/** A 3 s, 640×360 MOV shot "on a phone": turned, with a location, at a generous bitrate. */
let phone: string;
/** The same picture as a big-bitrate MP4 with nothing special about it. */
let plain: string;

const defaults = videoManifest.defaults;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-video-'));
  if (!FFMPEG_FILE) return;
  addons = await installFfmpeg();
  ffmpeg = addons.ffmpeg!.ffmpeg!;
  ffprobe = addons.ffmpeg!.ffprobe!;

  const clips = join(dir, 'clips données 文件');
  await mkdir(clips);
  plain = join(clips, 'plain.mp4');
  await makeClip(ffmpeg, plain, {
    seconds: 3,
    size: '640x360',
    extra: ['-c:v', 'libx264', '-crf', '12', '-pix_fmt', 'yuv420p', '-c:a', 'aac'],
  });
  const flat = join(clips, 'flat.mov');
  await makeClip(ffmpeg, flat, {
    seconds: 3,
    size: '640x360',
    extra: [
      '-c:v',
      'libx264',
      '-crf',
      '12',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-metadata',
      'location=+40.7128-074.0060/',
      '-metadata',
      'com.apple.quicktime.location.ISO6709=+40.7128-074.0060/',
      '-metadata',
      'creation_time=2025-01-02T03:04:05Z',
    ],
  });
  // A phone records sideways and says so; ffmpeg can only add that by copying.
  phone = join(clips, 'phone.mov');
  const { exec } = await import('../src/engine/lib/exec');
  const turned = await exec(ffmpeg, [
    '-v',
    'error',
    '-display_rotation',
    '90',
    '-i',
    flat,
    '-c',
    'copy',
    phone,
  ]);
  expect(turned.code, turned.stderr).toBe(0);
}, 180_000);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

interface Run {
  outcome: Outcome;
  outputPath: string;
  ctx: TestContext;
  /** Every command line ffmpeg and ffprobe were started with. */
  calls: string[][];
}

async function convert(
  inputPath: string,
  changes: Partial<VideoOptions> = {},
  options: {
    withoutAddon?: boolean;
    signal?: AbortSignal;
    wrap?(ctx: JobContext): JobContext;
  } = {},
): Promise<Run> {
  count += 1;
  const taskOptions: VideoOptions = { ...defaults, ...changes };
  expect(videoManifest.validate?.(taskOptions)).toBeNull();
  const ext = videoManifest.outputExt(extname(inputPath), taskOptions);
  const outputPath = join(dir, 'output', `${count} copie${ext}`);
  const task: SingleTask = {
    kind: 'single',
    taskId: `t${count}`,
    toolId: 'video',
    jobId: `j${count}`,
    inputPath,
    outputPath,
    options: taskOptions,
  };
  const ctx = testContext({
    signal: options.signal,
    addons: options.withoutAddon ? {} : addons,
  });
  const calls: string[][] = [];
  const watched: JobContext = {
    ...ctx,
    exec: (file, args, execOptions) => {
      calls.push([file, ...args]);
      return ctx.exec(file, args, execOptions);
    },
  };
  const outcome = await runTask(task, options.wrap ? options.wrap(watched) : watched);
  return { outcome, outputPath, ctx, calls };
}

const videoOf = (streams: ProbedStream[]): ProbedStream =>
  streams.find((stream) => stream.codec_type === 'video')!;
const audioOf = (streams: ProbedStream[]): ProbedStream[] =>
  streams.filter((stream) => stream.codec_type === 'audio');

function expectNothingWritten(outputPath: string): void {
  expect(existsSync(outputPath)).toBe(false);
  expect(existsSync(`${outputPath}.partial`)).toBe(false);
}

it('says the add-on is needed when ffmpeg is not installed, and writes nothing', async () => {
  const source = join(dir, 'any.mp4');
  await writeFile(source, 'not looked at');
  const { outcome, outputPath } = await convert(source, {}, { withoutAddon: true });
  expect(outcome).toEqual({
    status: 'failed',
    code: 'addon-missing',
    detail: 'Needs the ffmpeg add-on. Install it on the Add-Ons page, then try again.',
  });
  expectNothingWritten(outputPath);
});

describe.skipIf(!FFMPEG_FILE)('with the ffmpeg add-on', () => {
  it('makes a phone video into an upright H.264 MP4, without its location', async () => {
    const { outcome, outputPath, ctx } = await convert(phone);
    expect(outcome).toMatchObject({ status: 'done', detail: 'H.264, 360×640.' });
    const info = await probe(ffprobe, outputPath);
    expect(info.format.format_name).toContain('mp4');
    const video = videoOf(info.streams);
    expect(video).toMatchObject({
      codec_name: 'h264',
      width: 360,
      height: 640,
      pix_fmt: 'yuv420p',
    });
    // Turned for real, so no player needs to know it was ever sideways.
    expect(video.side_data_list ?? []).not.toContainEqual(
      expect.objectContaining({ rotation: expect.anything() }),
    );
    expect(audioOf(info.streams)).toHaveLength(1);
    expect(JSON.stringify(info.format.tags ?? {})).not.toMatch(/40\.7128|location|2025-01-02/);
    expect(Number(info.format.duration)).toBeCloseTo(3, 0);
    // Progress moved forward and finished.
    expect(ctx.values.at(-1)).toBe(1);
    expect(ctx.values.length).toBeGreaterThan(2);
    for (let i = 1; i < ctx.values.length; i += 1) {
      expect(ctx.values[i]).toBeGreaterThanOrEqual(ctx.values[i - 1]!);
    }
    expect(existsSync(`${outputPath}.partial`)).toBe(false);
  });

  it('keeps the location when asked to keep metadata', async () => {
    const { outcome, outputPath } = await convert(phone, { keepMetadata: true });
    expect(outcome.status).toBe('done');
    const info = await probe(ffprobe, outputPath);
    expect(JSON.stringify(info.format.tags)).toContain('+40.7128-074.0060/');
  });

  it('changes the container only: same streams, still turned, no location', async () => {
    const { outcome, outputPath, calls } = await convert(phone, { quality: 'copy' });
    expect(outcome).toMatchObject({ status: 'done', detail: 'Copied without re-encoding.' });
    const ffmpegCall = calls.find((call) => call[0] === ffmpeg)!;
    expect(ffmpegCall).toContain('copy');
    expect(ffmpegCall).not.toContain('libx264');
    const info = await probe(ffprobe, outputPath);
    const video = videoOf(info.streams);
    expect(video).toMatchObject({ codec_name: 'h264', width: 640, height: 360 });
    expect(video.side_data_list).toContainEqual(expect.objectContaining({ rotation: 90 }));
    expect(audioOf(info.streams)[0]).toMatchObject({ codec_name: 'aac' });
    expect(JSON.stringify(info.format.tags ?? {})).not.toMatch(/40\.7128|location/);
  });

  it('re-encodes a copy whose codec cannot go into the new container, and says so', async () => {
    const webm = join(dir, 'clip.webm');
    await makeClip(ffmpeg, webm, {
      seconds: 1,
      extra: ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-c:a', 'libopus'],
    });
    const { outcome, outputPath } = await convert(webm, { quality: 'copy', format: 'mp4-h264' });
    expect(outcome).toMatchObject({
      status: 'done',
      detail:
        'H.264, 320×240. Its VP9 video cannot go into MP4 as it is, so it was re-encoded at high quality.',
    });
    const info = await probe(ffprobe, outputPath);
    expect(videoOf(info.streams).codec_name).toBe('h264');
    // Opus fits in MP4, so the sound was copied as it was.
    expect(audioOf(info.streams)[0]!.codec_name).toBe('opus');
  });

  it.each([
    ['mp4-h265', '.mp4', 'hevc'],
    ['mp4-av1', '.mp4', 'av1'],
    ['webm-vp9', '.webm', 'vp9'],
    ['webm-av1', '.webm', 'av1'],
  ] as const)(
    'writes %s',
    async (format, ext, codec) => {
      const { outcome, outputPath } = await convert(plain, { format, maxSide: 240 });
      expect(outcome.status).toBe('done');
      expect(extname(outputPath)).toBe(ext);
      const info = await probe(ffprobe, outputPath);
      const video = videoOf(info.streams);
      expect(video).toMatchObject({ codec_name: codec, width: 426, height: 240 });
      if (codec === 'hevc') expect(video).toMatchObject({ codec_tag_string: 'hvc1' });
      expect(audioOf(info.streams)[0]!.codec_name).toBe(ext === '.webm' ? 'opus' : 'aac');
    },
    120_000,
  );

  it('caps the shorter side and never enlarges', async () => {
    const capped = await convert(plain, { maxSide: 240 });
    expect(capped.outcome).toMatchObject({ status: 'done', detail: 'H.264, 426×240.' });
    const kept = await convert(plain, { maxSide: 1080 });
    expect(kept.outcome).toMatchObject({ status: 'done', detail: 'H.264, 640×360.' });
    const video = videoOf((await probe(ffprobe, kept.outputPath)).streams);
    expect([video.width, video.height]).toEqual([640, 360]);
  });

  it.each([
    ['9:16', 202, 360],
    ['1:1', 360, 360],
    ['4:5', 288, 360],
  ] as const)('crops to %s around the centre', async (crop, width, height) => {
    const { outcome, outputPath } = await convert(plain, { crop });
    expect(outcome).toMatchObject({ status: 'done', detail: `H.264, ${width}×${height}.` });
    expect(videoOf((await probe(ffprobe, outputPath)).streams)).toMatchObject({ width, height });
  });

  it('cuts every file between two points in time', async () => {
    const { outcome, outputPath } = await convert(plain, { trimStart: 1, trimEnd: 2.5 });
    expect(outcome.status).toBe('done');
    const info = await probe(ffprobe, outputPath);
    expect(Number(info.format.duration)).toBeGreaterThan(1.3);
    expect(Number(info.format.duration)).toBeLessThan(1.7);
  });

  it('skips a file shorter than where the cut starts', async () => {
    const { outcome, outputPath } = await convert(plain, { trimStart: 10 });
    expect(outcome).toEqual({
      status: 'skipped',
      code: 'too-short',
      detail: 'The cut starts at 0:10, but this video is only 0:03 long.',
    });
    expectNothingWritten(outputPath);
  });

  it('drops the sound when asked', async () => {
    const { outcome, outputPath } = await convert(plain, { audio: 'remove' });
    expect(outcome.status).toBe('done');
    expect(audioOf((await probe(ffprobe, outputPath)).streams)).toEqual([]);
  });

  it('fits a size with two passes, scaling down to stay sharp, and leaves no pass logs', async () => {
    const big = join(dir, 'big.mp4');
    // 1 MB for 20 s leaves about 340 kbit/s for the picture: too few for 720p.
    await makeClip(ffmpeg, big, {
      seconds: 20,
      size: '1280x720',
      extra: ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-c:a', 'aac'],
    });
    expect((await stat(big)).size).toBeGreaterThan(3 * MIB);
    const { outcome, outputPath, calls } = await convert(big, {
      quality: 'size',
      targetMB: 1,
      audio: 'smaller',
    });
    expect(outcome).toMatchObject({ status: 'done' });
    expect(outcome.status === 'done' && outcome.outputBytes).toBeLessThanOrEqual(MIB);
    expect((await stat(outputPath)).size).toBeLessThanOrEqual(MIB);
    expect(outcome.status === 'done' && outcome.detail).toBe(
      'H.264, 854×480, aimed at 1.00 MB. Scaled down to stay sharp at this size.',
    );
    expect(videoOf((await probe(ffprobe, outputPath)).streams)).toMatchObject({
      width: 854,
      height: 480,
    });

    const passes = calls.filter((call) => call.includes('-pass'));
    expect(passes.map((call) => call[call.indexOf('-pass') + 1])).toEqual(
      expect.arrayContaining(['1', '2']),
    );
    const prefix = passes[0]![passes[0]!.indexOf('-passlogfile') + 1]!;
    expect(existsSync(join(prefix, '..'))).toBe(false);
  }, 120_000);

  it('refuses a size too small for the length of the video', async () => {
    const long = join(dir, 'long.mp4');
    await makeClip(ffmpeg, long, {
      seconds: 120,
      size: '160x120',
      rate: 5,
      extra: ['-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-b:a', '128k'],
    });
    const { outcome, outputPath } = await convert(long, { quality: 'size', targetMB: 1 });
    expect(outcome).toMatchObject({ status: 'skipped', code: 'target-too-small' });
    expect(outcome.status === 'skipped' && outcome.detail).toMatch(
      /^1\.00 MB is too small for 2:00 of video\. It needs at least \d+\.\d+ MB\.$/,
    );
    expectNothingWritten(outputPath);
  }, 60_000);

  it('saves no copy of a video already under the size', async () => {
    const { outcome, outputPath } = await convert(plain, { quality: 'size', targetMB: 50 });
    expect(outcome).toEqual({
      status: 'skipped',
      code: 'not-smaller',
      detail: 'Already under 50.0 MB. No copy saved.',
    });
    expectNothingWritten(outputPath);
  });

  it('saves no copy when a re-compression comes out no smaller', async () => {
    const tiny = join(dir, 'tiny.mp4');
    await makeClip(ffmpeg, tiny, {
      seconds: 2,
      extra: ['-c:v', 'libx264', '-crf', '45', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '32k'],
    });
    const { outcome, outputPath } = await convert(tiny, { format: 'keep', quality: 'high' });
    expect(outcome).toEqual({
      status: 'skipped',
      code: 'not-smaller',
      detail: 'Not smaller at this quality. No copy saved.',
    });
    expectNothingWritten(outputPath);
  });

  it('brings HDR down to standard range for H.264, and keeps it for H.265', async () => {
    const hdr = join(dir, 'hdr.mp4');
    await makeClip(ffmpeg, hdr, {
      seconds: 1,
      audio: false,
      extra: [
        '-vf',
        'format=yuv420p10le',
        '-c:v',
        'libx265',
        '-x265-params',
        'log-level=error:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc',
        '-color_primaries',
        'bt2020',
        '-color_trc',
        'smpte2084',
        '-colorspace',
        'bt2020nc',
      ],
    });
    const sdr = await convert(hdr);
    expect(sdr.outcome).toMatchObject({
      status: 'done',
      detail: 'H.264, 320×240. HDR was converted to standard range, which H.264 players expect.',
    });
    expect(videoOf((await probe(ffprobe, sdr.outputPath)).streams)).toMatchObject({
      pix_fmt: 'yuv420p',
      color_transfer: 'bt709',
    });

    const kept = await convert(hdr, { format: 'mp4-h265' });
    expect(kept.outcome).toMatchObject({ status: 'done', detail: 'H.265, 320×240.' });
    expect(videoOf((await probe(ffprobe, kept.outputPath)).streams)).toMatchObject({
      pix_fmt: 'yuv420p10le',
      color_transfer: 'smpte2084',
    });
  }, 60_000);

  it('keeps subtitles and track languages from MKV to MKV, and says when it cannot', async () => {
    const srt = join(dir, 'subs.srt');
    await writeFile(srt, '1\n00:00:00,000 --> 00:00:01,000\nHello\n');
    const mkv = join(dir, 'movie.mkv');
    const { exec } = await import('../src/engine/lib/exec');
    const made = await exec(ffmpeg, [
      '-v',
      'error',
      '-y',
      '-i',
      plain,
      '-i',
      srt,
      '-map',
      '0:v',
      '-map',
      '0:a',
      '-map',
      '0:a',
      '-map',
      '1:s',
      '-c',
      'copy',
      '-metadata:s:a:0',
      'language=eng',
      '-metadata:s:a:1',
      'language=fra',
      '-metadata:s:s:0',
      'language=deu',
      '-metadata',
      'title=Holiday',
      mkv,
    ]);
    expect(made.code, made.stderr).toBe(0);

    const kept = await convert(mkv, { format: 'keep', maxSide: 240 });
    expect(kept.outcome).toMatchObject({ status: 'done', detail: 'H.264, 426×240.' });
    expect(extname(kept.outputPath)).toBe('.mkv');
    const info = await probe(ffprobe, kept.outputPath);
    expect(info.streams.map((s) => [s.codec_type, s.tags?.language ?? s.tags?.LANGUAGE])).toEqual([
      ['video', undefined],
      ['audio', 'eng'],
      ['audio', 'fra'],
      ['subtitle', 'deu'],
    ]);
    expect(JSON.stringify(info.format.tags ?? {})).not.toContain('Holiday');

    const moved = await convert(mkv, { maxSide: 240 });
    expect(moved.outcome).toMatchObject({
      status: 'done',
      detail: 'H.264, 426×240. Subtitles were left out: only MKV to MKV keeps them.',
    });
  });

  it('refuses a damaged file, and a playlist dressed up as a video', async () => {
    const junk = join(dir, 'junk.mp4');
    await writeFile(junk, Buffer.alloc(4096, 7));
    const damaged = await convert(junk);
    expect(damaged.outcome).toEqual({
      status: 'failed',
      code: 'read-error',
      detail: 'This file is damaged, or is not really a video.',
    });
    expectNothingWritten(damaged.outputPath);

    // Read as HLS, this would make ffmpeg fetch the named file into the copy.
    const secret = join(dir, 'secret.txt');
    await writeFile(secret, 'not for anyone');
    const playlist = join(dir, 'playlist.mp4');
    await writeFile(
      playlist,
      `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nfile:${secret}\n#EXT-X-ENDLIST\n`,
    );
    const refused = await convert(playlist);
    expect(refused.outcome).toMatchObject({ status: 'failed', code: 'read-error' });
    expectNothingWritten(refused.outputPath);
    for (const call of refused.calls) {
      expect(call).toContain('-format_whitelist');
      expect(call[call.indexOf('-protocol_whitelist') + 1]).toBe('file');
    }
  });

  it('stops ffmpeg when cancelled, and leaves nothing half-written', async () => {
    const long = join(dir, 'to-cancel.mp4');
    await makeClip(ffmpeg, long, {
      seconds: 30,
      size: '640x360',
      extra: ['-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac'],
    });
    const controller = new AbortController();
    const { outcome, outputPath, ctx } = await convert(
      long,
      { format: 'mp4-h265', quality: 'high' },
      {
        signal: controller.signal,
        wrap: (inner) => ({
          ...inner,
          progress: (jobId, value) => {
            inner.progress(jobId, value);
            if (value > 0.05) controller.abort();
          },
        }),
      },
    );
    expect(outcome).toMatchObject({ status: 'failed', code: 'cancelled' });
    expect(ctx.values.at(-1)).toBeLessThan(1);
    expectNothingWritten(outputPath);
    expect(await readdir(join(dir, 'output'))).not.toContain(`${count} copie.mp4.partial`);
  }, 60_000);
});
