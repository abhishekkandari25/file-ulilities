import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AddonPrograms } from '@shared/addons';
import { CANCELLED, type AggregateTask, type Outcome } from '@shared/engine-protocol';
import { partialPathFor } from '@shared/output-rules';
import { videoJoinManifest, type VideoJoinOptions } from '@shared/tools/video-join';
import type { JobContext } from '../src/engine/context';
import { exec } from '../src/engine/lib/exec';
import { joinClips, type JoinDeps } from '../src/engine/processors/video/join';
import { runTask } from '../src/engine/run-task';
import { testContext } from './helpers/context';
import { FFMPEG_FILE, installFfmpeg, makeClip, probe, type ProbedStream } from './helpers/ffmpeg';

// The real Join clips processor, through the real ffmpeg add-on: skipped
// without the mirror file (see helpers/ffmpeg.ts). The clips are small and
// short, so the whole file runs in well under a minute.

let dir: string;
let addons: AddonPrograms = {};
let ffmpeg = '';
let ffprobe = '';
let count = 0;

/** 320×240, 25 fps, H.264 and AAC, with a location. */
let beach: string;
/** The same kind of clip, with a quote in its name. */
let quoted: string;
/** 640×360: wider than the first clip. */
let wide: string;
/** 320×240 with no sound. */
let silent: string;
/** 480×480 at 30 frames a second. */
let square30: string;
/** 30 s at 640×360: long enough to be stopped halfway. */
let long: string;

const H264 = ['-c:v', 'libx264', '-crf', '20', '-pix_fmt', 'yuv420p'];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-video-join-'));
  if (!FFMPEG_FILE) return;
  addons = await installFfmpeg();
  ffmpeg = addons.ffmpeg!.ffmpeg!;
  ffprobe = addons.ffmpeg!.ffprobe!;

  const clips = join(dir, 'clips données 文件');
  await mkdir(clips);
  beach = join(clips, 'beach.mp4');
  await makeClip(ffmpeg, beach, {
    extra: [...H264, '-c:a', 'aac', '-metadata', 'location=+40.7128-074.0060/'],
  });
  quoted = join(clips, "Tom's clip.mp4");
  await makeClip(ffmpeg, quoted, { extra: [...H264, '-c:a', 'aac'] });
  wide = join(clips, 'wide.mp4');
  await makeClip(ffmpeg, wide, { size: '640x360', extra: [...H264, '-c:a', 'aac'] });
  silent = join(clips, 'silent.mov');
  await makeClip(ffmpeg, silent, { audio: false, extra: H264 });
  square30 = join(clips, 'square.mp4');
  await makeClip(ffmpeg, square30, {
    size: '480x480',
    rate: 30,
    extra: [...H264, '-c:a', 'aac'],
  });
  long = join(clips, 'long.mp4');
  await makeClip(ffmpeg, long, {
    seconds: 30,
    size: '640x360',
    extra: [...H264, '-preset', 'ultrafast', '-c:a', 'aac'],
  });
}, 180_000);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

interface Run {
  outcome: Outcome;
  outputPath: string;
  /** Every command line ffmpeg and ffprobe were started with. */
  calls: string[][];
  /** Every progress value, by row. */
  progress: Map<string, number[]>;
}

function taskFor(paths: readonly string[], changes: Partial<VideoJoinOptions>) {
  count += 1;
  const options: VideoJoinOptions = { ...videoJoinManifest.defaults, ...changes };
  expect(videoJoinManifest.validate?.(options) ?? null).toBeNull();
  const outputPath = join(
    dir,
    'output',
    `${count} ${options.fileName}${videoJoinManifest.outputExt('', options)}`,
  );
  const task: AggregateTask = {
    kind: 'aggregate',
    taskId: `t${count}`,
    toolId: 'video-join',
    outputPath,
    options,
    inputs: paths.map((inputPath, i) => ({ jobId: `j${i + 1}`, inputPath })),
  };
  return task;
}

async function joined(
  paths: readonly string[],
  changes: Partial<VideoJoinOptions> = {},
  options: { withoutAddon?: boolean; signal?: AbortSignal; onCall?(args: string[]): void } = {},
): Promise<Run> {
  const task = taskFor(paths, changes);
  const ctx = testContext({ signal: options.signal, addons: options.withoutAddon ? {} : addons });
  const calls: string[][] = [];
  const progress = new Map<string, number[]>();
  const watched: JobContext = {
    ...ctx,
    progress: (jobId, value) => {
      progress.set(jobId, [...(progress.get(jobId) ?? []), value]);
    },
    exec: (file, args, execOptions) => {
      calls.push([file, ...args]);
      options.onCall?.([...args]);
      return ctx.exec(file, args, execOptions);
    },
  };
  const outcome = await runTask(task, watched);
  return { outcome, outputPath: task.outputPath, calls, progress };
}

const videoOf = (streams: ProbedStream[]): ProbedStream =>
  streams.find((stream) => stream.codec_type === 'video')!;
const kinds = (streams: ProbedStream[]) =>
  streams.map((stream) => [stream.codec_type, stream.codec_name]);
const durationOf = (stream: ProbedStream): number =>
  Number((stream as ProbedStream & { duration?: string }).duration);

function expectNothingWritten(outputPath: string): void {
  expect(existsSync(outputPath)).toBe(false);
  expect(existsSync(partialPathFor(outputPath))).toBe(false);
}

interface ToneWindow {
  amplitude: number;
  /** Radians, against a sine that starts at the file's first sample. */
  phase: number;
  /** The root mean square of what is left once the tone is taken out. */
  residual: number;
}

/**
 * A tone measured in windows of a whole number of its cycles: each window's
 * level and phase, and how much else it holds.
 */
function toneWindows(samples: readonly number[], rate: number, hz: number): ToneWindow[] {
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  // The fewest samples that hold a whole number of cycles: 50 ms at 44.1 kHz.
  const length = rate / gcd(rate, hz);
  const step = (2 * Math.PI * hz) / rate;
  const windows: ToneWindow[] = [];
  for (let from = 0; from + length <= samples.length; from += length) {
    let i = 0;
    let q = 0;
    for (let n = from; n < from + length; n += 1) {
      i += samples[n]! * Math.sin(step * n);
      q += samples[n]! * Math.cos(step * n);
    }
    let rest = 0;
    for (let n = from; n < from + length; n += 1) {
      const fit = (2 / length) * (i * Math.sin(step * n) + q * Math.cos(step * n));
      rest += (samples[n]! - fit) ** 2;
    }
    windows.push({
      amplitude: (2 / length) * Math.hypot(i, q),
      phase: Math.atan2(q, i),
      residual: Math.sqrt(rest / length),
    });
  }
  return windows;
}

/** The ffmpeg run that made the joined video (not ffprobe or the feature check). */
const joinCall = (calls: string[][]): string[] => calls.find((call) => call.includes('-progress'))!;

it('says the add-on is needed when ffmpeg is not installed, and writes nothing', async () => {
  const a = join(dir, 'a.mp4');
  const b = join(dir, 'b.mp4');
  await writeFile(a, 'not looked at');
  await writeFile(b, 'not looked at');
  const { outcome, outputPath } = await joined([a, b], {}, { withoutAddon: true });
  expect(outcome).toEqual({
    status: 'failed',
    code: 'addon-missing',
    detail: 'Needs the ffmpeg add-on. Install it on the Add-Ons page, then try again.',
  });
  expectNothingWritten(outputPath);
});

describe.skipIf(!FFMPEG_FILE)('with the ffmpeg add-on', () => {
  it('joins matching clips without re-encoding, through a list in its own staging folder', async () => {
    const { outcome, outputPath, calls, progress } = await joined([beach, quoted, beach]);
    expect(outcome).toEqual({
      status: 'done',
      outputBytes: expect.any(Number),
      detail: 'Joined without re-encoding.',
      notes: [],
    });

    const info = await probe(ffprobe, outputPath);
    expect(info.format.format_name).toContain('mp4');
    expect(kinds(info.streams)).toEqual([
      ['video', 'h264'],
      ['audio', 'aac'],
    ]);
    expect(videoOf(info.streams)).toMatchObject({ width: 320, height: 240 });
    expect(Number(info.format.duration)).toBeCloseTo(6, 0);
    expect(JSON.stringify(info.format.tags ?? {})).not.toMatch(/40\.7128|location/);

    // The list was read from the join's own staging folder, as a plain file only.
    const args = joinCall(calls);
    const list = args[args.indexOf('-i') + 1];
    expect(list).toBe(`file:${join(partialPathFor(outputPath), 'clips.ffconcat')}`);
    expect(args).toEqual(expect.arrayContaining(['-safe', '0', '-protocol_whitelist', 'file']));
    expect(args).toEqual(expect.arrayContaining(['-c', 'copy']));
    expect(args).not.toContain('-filter_complex');

    // Every row moved forward and finished; nothing is left beside the output.
    for (const jobId of ['j1', 'j2', 'j3']) {
      const values = progress.get(jobId)!;
      expect(values.at(-1)).toBe(1);
      for (let i = 1; i < values.length; i += 1) {
        expect(values[i]).toBeGreaterThanOrEqual(values[i - 1]!);
      }
    }
    expect(existsSync(partialPathFor(outputPath))).toBe(false);
  });

  it('copies into MKV and MOV too, keeping the clips’ own codec', async () => {
    const mkv = await joined([beach, quoted], { format: 'mkv-h264' });
    expect(mkv.outcome).toMatchObject({ status: 'done', detail: 'Joined without re-encoding.' });
    expect(mkv.outputPath.endsWith('.mkv')).toBe(true);
    const mkvInfo = await probe(ffprobe, mkv.outputPath);
    expect(mkvInfo.format.format_name).toContain('matroska');
    expect(kinds(mkvInfo.streams)).toEqual([
      ['video', 'h264'],
      ['audio', 'aac'],
    ]);

    // The format's codec is for a re-encode; matching H.264 clips stay H.264,
    // and the row says so, since H.265 was picked.
    const mov = await joined([beach, quoted], { format: 'mov-h265' });
    expect(mov.outcome).toMatchObject({
      status: 'done',
      detail: 'Joined without re-encoding, so it keeps the clips’ H.264.',
    });
    expect(mov.outputPath.endsWith('.mov')).toBe(true);
    const movInfo = await probe(ffprobe, mov.outputPath);
    expect(movInfo.format.format_name).toContain('mov');
    expect(kinds(movInfo.streams)).toEqual([
      ['video', 'h264'],
      ['audio', 'aac'],
    ]);
    expect(Number(movInfo.format.duration)).toBeCloseTo(4, 0);
  });

  it('re-encodes clips of another size with black bars, and gives a silent clip silence', async () => {
    const { outcome, outputPath, calls } = await joined([beach, wide, silent]);
    expect(outcome).toEqual({
      status: 'done',
      outputBytes: expect.any(Number),
      detail: 'Re-encoded, because the clips differ in size.',
      notes: [
        { jobId: 'j2', detail: 'Fitted to the first clip’s frame, with black bars.' },
        { jobId: 'j3', detail: 'Has no sound, so silence was added.' },
      ],
    });
    // One run per clip, each opening only its own clip, then one that joins
    // the segments and copies their picture.
    const runs = calls.filter((call) => call.includes('-progress'));
    expect(runs).toHaveLength(4);
    for (const [i, run] of runs.slice(0, 3).entries()) {
      expect(run.filter((arg) => arg === '-i')).toHaveLength(1);
      expect(run).toContain('-filter_complex');
      expect(run[run.indexOf('-i') + 1]).toBe(`file:${[beach, wide, silent][i]}`);
      expect(run.at(-1)).toBe(
        `file:${join(partialPathFor(outputPath), `segment-000${i + 1}.nut`)}`,
      );
    }
    const last = runs[3]!;
    expect(last[last.indexOf('-f') + 1]).toBe('concat');
    expect(last[last.indexOf('-c:v') + 1]).toBe('copy');
    expect(existsSync(partialPathFor(outputPath))).toBe(false);

    const info = await probe(ffprobe, outputPath);
    expect(kinds(info.streams)).toEqual([
      ['video', 'h264'],
      ['audio', 'aac'],
    ]);
    expect(videoOf(info.streams)).toMatchObject({ width: 320, height: 240, pix_fmt: 'yuv420p' });
    expect(Number(info.format.duration)).toBeCloseTo(6, 0);
    // The sound runs the whole length, the silent clip included.
    const audio = info.streams.find((stream) => stream.codec_type === 'audio')!;
    expect(durationOf(audio)).toBeGreaterThan(5.8);
    expect(JSON.stringify(info.format.tags ?? {})).not.toMatch(/40\.7128|location/);

    // During the wide clip: black above the picture, the pattern in the middle.
    const rows = async (y: number): Promise<number[]> => {
      const chunks: Buffer[] = [];
      const frame = await exec(
        ffmpeg,
        [
          '-v',
          'error',
          '-ss',
          '3',
          '-i',
          outputPath,
          '-frames:v',
          '1',
          '-vf',
          `crop=320:20:0:${y},format=gray`,
          '-f',
          'rawvideo',
          '-',
        ],
        { onStdout: (chunk) => chunks.push(chunk) },
      );
      expect(frame.code, frame.stderr).toBe(0);
      return [...Buffer.concat(chunks)];
    };
    const top = await rows(0);
    expect(top.length).toBeGreaterThan(0);
    expect(Math.max(...top)).toBeLessThanOrEqual(24);
    expect(Math.max(...(await rows(110)))).toBeGreaterThan(40);
  });

  it('re-encodes into WebM, whose codecs the clips do not have', async () => {
    const { outcome, outputPath } = await joined([beach, quoted], { format: 'webm-vp9' });
    expect(outcome).toMatchObject({
      status: 'done',
      detail: 'Re-encoded, because their H.264 video cannot go into WebM as it is.',
    });
    expect(outputPath.endsWith('.webm')).toBe(true);
    const info = await probe(ffprobe, outputPath);
    expect(kinds(info.streams)).toEqual([
      ['video', 'vp9'],
      ['audio', 'opus'],
    ]);
    expect(Number(info.format.duration)).toBeCloseTo(4, 0);
  }, 60_000);

  it('keeps one tone unbroken where re-encoded clips meet, at the exact length', async () => {
    // Every clip carries a 440 Hz tone exactly 880 cycles long, so end to end
    // they make one unbroken tone: a gap, an overlap or a click where two
    // clips meet would show in it. Sizes and frame rates differ, so each clip
    // is re-encoded on its own. The clips' own sound is uncompressed: an AAC
    // clip carries its encoder's noise in its last few milliseconds, which
    // would be measured too.
    const tones = await Promise.all(
      [
        { size: '320x240', rate: 25 },
        { size: '640x360', rate: 25 },
        { size: '480x480', rate: 30 },
        { size: '320x240', rate: 25 },
      ].map(async (shape, i) => {
        const path = join(dir, `tone ${i + 1}.mov`);
        await makeClip(ffmpeg, path, { ...shape, extra: [...H264, '-c:a', 'pcm_s16le'] });
        return path;
      }),
    );
    const { outcome, outputPath } = await joined(tones);
    expect(outcome).toMatchObject({
      status: 'done',
      detail: 'Re-encoded, because the clips differ in size and frame rate.',
    });
    const info = await probe(ffprobe, outputPath);
    const video = videoOf(info.streams) as ProbedStream & { nb_frames?: string };
    // Four clips of 2 s at the first clip's 25 frames a second.
    expect(Number(video.nb_frames)).toBe(200);
    const audio = info.streams.find((stream) => stream.codec_type === 'audio') as ProbedStream & {
      sample_rate?: string;
    };
    const rate = Number(audio.sample_rate);

    const chunks: Buffer[] = [];
    const decoded = await exec(
      ffmpeg,
      ['-v', 'error', '-i', outputPath, '-map', '0:a:0', '-ac', '1', '-f', 'f32le', '-'],
      { onStdout: (chunk) => chunks.push(chunk) },
    );
    expect(decoded.code, decoded.stderr).toBe(0);
    const raw = Buffer.concat(chunks);
    const samples = Array.from({ length: raw.length / 4 }, (_, i) => raw.readFloatLE(i * 4));
    // 8 s of sound, to the millisecond (here, to the sample).
    expect(Math.abs(samples.length - 8 * rate)).toBeLessThanOrEqual(rate / 1000);

    const windows = toneWindows(samples, rate, 440);
    // Leave out the very first and last, where the encoder starts and stops.
    const inner = windows.slice(1, -1);
    expect(inner.length).toBeGreaterThan(100);
    const level = inner.map((w) => w.amplitude).sort((a, b) => a - b)[inner.length >> 1]!;
    // ffmpeg's sine source is an eighth of full scale.
    expect(level).toBeCloseTo(0.125, 2);
    const start = inner[0]!.phase;
    // Measured: level within 0.15%, phase within 0.003 rad, and 0.2% of
    // anything else, the same in every window. The window that ends where an
    // AAC clip ends reads about 2% (its encoder's noise), so 1% tells them apart.
    for (const w of inner) {
      // No drop in level: no silence crept in.
      expect(Math.abs(w.amplitude - level) / level).toBeLessThan(0.01);
      // The same phase throughout: not one sample gained or lost (one sample is 0.06 rad).
      const drift = Math.atan2(Math.sin(w.phase - start), Math.cos(w.phase - start));
      expect(Math.abs(drift)).toBeLessThan(0.03);
      // Nothing but the tone: no click.
      expect(w.residual / level).toBeLessThan(0.01);
    }
  }, 60_000);

  it('names the clip that is not a video, and writes nothing', async () => {
    const fake = join(dir, 'not a video.mp4');
    await writeFile(fake, 'just text');
    const { outcome, outputPath } = await joined([beach, fake]);
    expect(outcome).toEqual({
      status: 'failed',
      code: 'read-error',
      jobId: 'j2',
      detail: 'This file is damaged, or is not really a video.',
    });
    expectNothingWritten(outputPath);
  });

  it('refuses before writing when the disk is too full', async () => {
    const task = taskFor([beach, quoted], {});
    const deps: JoinDeps = { freeBytes: async () => 1000 };
    const outcome = await joinClips(task, testContext({ addons }), deps);
    expect(outcome).toMatchObject({ status: 'failed', code: 'write-error' });
    expect(outcome.status === 'failed' && outcome.detail).toMatch(
      /^Needs .+ of free space, but the disk has 1000 B\.$/,
    );
    expectNothingWritten(task.outputPath);
  });

  it('leaves nothing behind when cancelled halfway', async () => {
    const controller = new AbortController();
    const { outcome, outputPath } = await joined(
      [wide, long],
      {},
      {
        signal: controller.signal,
        onCall: (args) => {
          if (args.includes('-progress')) setTimeout(() => controller.abort(), 300);
        },
      },
    );
    expect(outcome).toEqual(CANCELLED);
    expectNothingWritten(outputPath);
  }, 60_000);
});
