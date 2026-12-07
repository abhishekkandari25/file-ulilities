import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AddonPrograms } from '@shared/addons';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { audioFormatUnavailable, audioManifest, type AudioOptions } from '@shared/tools/audio';
import type { JobContext } from '../src/engine/context';
import { exec } from '../src/engine/lib/exec';
import {
  loudnessNote,
  parseLoudness,
  parseLoudnessResult,
  type Loudness,
} from '../src/engine/processors/audio/plan';
import { runTask } from '../src/engine/run-task';
import { testContext, type TestContext } from './helpers/context';
import { FFMPEG_FILE, installFfmpeg, makeClip, probe } from './helpers/ffmpeg';

// The real Audio processor, through the real ffmpeg add-on: skipped without
// the mirror file (see helpers/ffmpeg.ts). Every sound is made here with
// ffmpeg's own tone generator, so the whole file runs in seconds.

let dir: string;
let addons: AddonPrograms = {};
let ffmpeg = '';
let ffprobe = '';
let count = 0;

/**
 * 4 s of a quiet 440 Hz tone at 48 kHz that swells gently, tagged, with a
 * cover picture. The swell gives it a loudness range: a perfectly steady tone
 * has none, and ffmpeg 9 then evens it out as it plays rather than in one step.
 */
let song: string;
/** A 3 s video with sound and a location. */
let movie: string;

const defaults = audioManifest.defaults;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fu-audio-'));
  if (!FFMPEG_FILE) return;
  addons = await installFfmpeg();
  ffmpeg = addons.ffmpeg!.ffmpeg!;
  ffprobe = addons.ffmpeg!.ffprobe!;

  const sounds = join(dir, 'sons données 文件');
  await mkdir(sounds);
  const cover = join(sounds, 'cover.png');
  await ffmpegOk(['-f', 'lavfi', '-i', 'testsrc2=size=64x64:duration=1', '-frames:v', '1', cover]);
  song = join(sounds, 'quiet song.flac');
  await ffmpegOk([
    '-f',
    'lavfi',
    '-i',
    'aevalsrc=0.006*sin(2*PI*440*t)*(1+0.5*sin(2*PI*0.5*t)):s=48000:d=4',
    '-i',
    cover,
    '-map',
    '0:a',
    '-map',
    '1:v',
    '-c:v',
    'copy',
    '-disposition:v',
    'attached_pic',
    '-metadata',
    'title=Quiet Song',
    '-metadata',
    'artist=The Testers',
    '-metadata',
    'album=Tones',
    '-metadata',
    'location=+40.7128-074.0060/',
    song,
  ]);
  movie = join(sounds, 'holiday.mp4');
  await makeClip(ffmpeg, movie, {
    seconds: 3,
    extra: [
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-c:a',
      'aac',
      '-metadata',
      'title=Holiday',
      '-metadata',
      'location=+40.7128-074.0060/',
    ],
  });
}, 180_000);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

async function ffmpegOk(args: string[]): Promise<void> {
  const result = await exec(ffmpeg, ['-hide_banner', '-v', 'error', '-y', ...args]);
  expect(result.code, result.stderr).toBe(0);
}

interface Run {
  outcome: Outcome;
  outputPath: string;
  ctx: TestContext;
  /** Every command line the processor started, program first. */
  calls: string[][];
}

async function convert(
  inputPath: string,
  changes: Partial<AudioOptions> = {},
  options: {
    addons?: AddonPrograms;
    signal?: AbortSignal;
    wrap?(ctx: JobContext): JobContext;
  } = {},
): Promise<Run> {
  count += 1;
  const taskOptions: AudioOptions = { ...defaults, ...changes };
  expect(audioManifest.validate?.(taskOptions)).toBeNull();
  const ext = audioManifest.outputExt(extname(inputPath), taskOptions);
  const outputPath = join(dir, 'output', `${count} copie${ext}`);
  const task: SingleTask = {
    kind: 'single',
    taskId: `t${count}`,
    toolId: 'audio',
    jobId: `j${count}`,
    inputPath,
    outputPath,
    options: taskOptions,
  };
  const ctx = testContext({ signal: options.signal, addons: options.addons ?? addons });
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

function expectNothingWritten(outputPath: string): void {
  expect(existsSync(outputPath)).toBe(false);
  expect(existsSync(`${outputPath}.partial`)).toBe(false);
}

/** The integrated loudness of a file, in LUFS, as ffmpeg's EBU R128 meter reads it. */
async function loudnessOf(path: string): Promise<number> {
  const result = await exec(ffmpeg, [
    '-hide_banner',
    '-nostats',
    '-v',
    'info',
    '-i',
    path,
    '-map',
    '0:a:0',
    '-af',
    'ebur128=framelog=quiet',
    '-f',
    'null',
    '-',
  ]);
  const integrated = /I:\s+(-?[\d.]+) LUFS/.exec(result.stderr.split('Summary:').at(-1) ?? '');
  expect(integrated, result.stderr).not.toBeNull();
  return Number(integrated![1]);
}

it('says the add-on is needed when ffmpeg is not installed, and writes nothing', async () => {
  const source = join(dir, 'any.mp3');
  await writeFile(source, 'not looked at');
  const { outcome, outputPath } = await convert(source, {}, { addons: {} });
  expect(outcome).toEqual({
    status: 'failed',
    code: 'addon-missing',
    detail: 'Needs the ffmpeg add-on. Install it on the Add-Ons page, then try again.',
  });
  expectNothingWritten(outputPath);
});

describe('the Audio manifest', () => {
  it('names the copy after the format, and takes sound files and videos', () => {
    expect(audioManifest.outputExt('.flac', { ...defaults, format: 'm4a' })).toBe('.m4a');
    expect(audioManifest.outputExt('.mp4', defaults)).toBe('.mp3');
    const accepts = audioManifest.accepts as readonly string[];
    for (const ext of ['.mp3', '.wav', '.m4a', '.flac', '.ogg', '.opus', '.wma', '.aiff', '.mov']) {
      expect(accepts).toContain(ext);
    }
  });

  it('asks for a cut that ends after it starts', () => {
    expect(audioManifest.validate?.({ ...defaults, trimStart: 5, trimEnd: 5 })).toBe(
      'The end of the cut must come after its start.',
    );
  });

  it('greys out a format only when its encoder is known to be missing', () => {
    expect(audioFormatUnavailable('mp3', ['aac'])).toBe(
      'This copy of ffmpeg cannot write MP3 (it has no libmp3lame). Choose another format.',
    );
    expect(audioFormatUnavailable('m4a', ['libmp3lame'])).toBe(
      'This copy of ffmpeg cannot write AAC (it has no aac). Choose another format.',
    );
    expect(audioFormatUnavailable('wav', [])).toBeNull();
    expect(audioFormatUnavailable('mp3', null)).toBeNull();
  });
});

describe('reading the loudness report', () => {
  const report = (inputI: string): string =>
    [
      '[Parsed_loudnorm_0 @ 0000] ',
      '{',
      `\t"input_i" : "${inputI}",`,
      '\t"input_tp" : "-44.06",',
      '\t"input_lra" : "0.00",',
      '\t"input_thresh" : "-57.85",',
      '\t"output_i" : "-15.95",',
      '\t"normalization_type" : "dynamic",',
      '\t"target_offset" : "-0.05"',
      '}',
    ].join('\n');

  it('takes the measured values, and knows silence and a missing report', () => {
    expect(parseLoudness(`Input #0, wav\n${report('-47.85')}\nsize=N/A`)).toEqual({
      integrated: '-47.85',
      truePeak: '-44.06',
      range: '0.00',
      threshold: '-57.85',
      offset: '-0.05',
    });
    expect(parseLoudness(report('-inf'))).toBe('silent');
    expect(parseLoudness('Input #0, wav')).toBeNull();
  });

  it('reads which way the second pass went, and how loud the copy came out', () => {
    expect(parseLoudnessResult(`Output #0, mp3\n${report('-47.85')}\n`)).toEqual({
      mode: 'dynamic',
      output: -15.95,
    });
    const linear = report('-47.85').replace('"dynamic"', '"linear"');
    expect(parseLoudnessResult(linear)).toEqual({ mode: 'linear', output: -15.95 });
    // An older copy that does not say, and a report that is not one.
    expect(parseLoudnessResult(report('-47.85').replace(/.*normalization_type.*\n/, ''))).toBe(
      null,
    );
    expect(parseLoudnessResult('{"normalization_type" : "sideways"}')).toBeNull();
    expect(parseLoudnessResult('size=N/A')).toBeNull();
  });
});

describe('what the row says about loudness', () => {
  /** A file measured at `integrated` LUFS whose loudest peak is `truePeak` dBTP. */
  const measured = (integrated: string, truePeak: string): Loudness => ({
    integrated,
    truePeak,
    range: '3.00',
    threshold: '-40.00',
    offset: '0.10',
  });

  it('names the aim when the file was brought to it in one step', () => {
    expect(loudnessNote(measured('-30.00', '-20.00'), { mode: 'linear', output: -15.8 })).toBe(
      'Loudness evened out to -16 LUFS.',
    );
  });

  it('says it the same way when the filter did not report back', () => {
    expect(loudnessNote(measured('-30.00', '-20.00'), null)).toBe(
      'Loudness evened out to -16 LUFS.',
    );
  });

  it('says why when one even step would have pushed the peaks too high', () => {
    // 14 dB up from a peak of -3 would put it at +11.
    expect(loudnessNote(measured('-30.00', '-3.00'), { mode: 'dynamic', output: -16.2 })).toBe(
      'Loudness evened out to -16 LUFS by narrowing the gap between its loud and quiet parts: turning it up evenly would have pushed its peaks too high.',
    );
    // Too loud, with peaks over full scale: turning it down 2 dB is not enough.
    expect(loudnessNote(measured('-14.00', '1.20'), { mode: 'dynamic', output: -16 })).toBe(
      'Loudness evened out to -16 LUFS by narrowing the gap between its loud and quiet parts: turning it down evenly would have left its peaks too high.',
    );
  });

  it('counts a copy within 1 LU of the aim as at it, as short clips land there', () => {
    expect(loudnessNote(measured('-48.25', '-40.90'), { mode: 'linear', output: -15.32 })).toBe(
      'Loudness evened out to -16 LUFS.',
    );
    expect(loudnessNote(measured('-30.00', '-20.00'), { mode: 'linear', output: -17.2 })).toBe(
      'Loudness brought to -17.2 LUFS (the aim was -16).',
    );
  });

  it('says where the copy came out when it fell short of the aim', () => {
    expect(loudnessNote(measured('-20.00', '-0.90'), { mode: 'dynamic', output: -20.5 })).toBe(
      'Loudness brought to -20.5 LUFS (the aim was -16) by narrowing the gap between its loud and quiet parts: turning it up evenly would have pushed its peaks too high.',
    );
  });

  it('stays neutral when the filter went its own way for another reason', () => {
    expect(loudnessNote(measured('-47.85', '-44.06'), { mode: 'dynamic', output: -16.05 })).toBe(
      'Loudness evened out to -16 LUFS, adjusted as it plays rather than in one even step.',
    );
  });
});

describe.skipIf(!FFMPEG_FILE)('with the ffmpeg add-on', () => {
  it('makes an MP3 that keeps the tags and the cover, but not the location', async () => {
    const { outcome, outputPath } = await convert(song);
    expect(outcome).toMatchObject({ status: 'done', detail: 'MP3, 192 kbps.' });
    const info = await probe(ffprobe, outputPath);
    expect(info.format.format_name).toBe('mp3');
    expect(info.streams.map((s) => [s.codec_type, s.codec_name])).toEqual([
      ['audio', 'mp3'],
      ['video', 'png'],
    ]);
    expect(info.format.tags).toMatchObject({
      title: 'Quiet Song',
      artist: 'The Testers',
      album: 'Tones',
    });
    expect(JSON.stringify(info.format.tags)).not.toMatch(/40\.7128|location/);
    expect(Number(info.format.duration)).toBeCloseTo(4, 0);
  });

  it('makes a 16-bit WAV at the file’s own sample rate, with its tags', async () => {
    const { outcome, outputPath } = await convert(song, { format: 'wav' });
    expect(outcome).toMatchObject({ status: 'done', detail: 'WAV, 16-bit, 48 kHz.' });
    const info = await probe(ffprobe, outputPath);
    expect(info.format.format_name).toBe('wav');
    // WAV cannot hold a cover picture.
    expect(info.streams).toHaveLength(1);
    expect(info.streams[0]).toMatchObject({ codec_name: 'pcm_s16le' });
    expect((info.streams[0] as unknown as { sample_rate: string }).sample_rate).toBe('48000');
    expect(info.format.tags).toMatchObject({ title: 'Quiet Song', artist: 'The Testers' });
  });

  it('makes an M4A with AAC, the tags and the cover', async () => {
    const { outcome, outputPath } = await convert(song, { format: 'm4a', quality: 'high' });
    expect(outcome).toMatchObject({ status: 'done', detail: 'M4A (AAC), 256 kbps.' });
    const info = await probe(ffprobe, outputPath);
    expect(info.format.format_name).toContain('m4a');
    expect(info.format.tags).toMatchObject({ major_brand: 'M4A ', title: 'Quiet Song' });
    expect(info.streams.map((s) => [s.codec_type, s.codec_name])).toEqual([
      ['audio', 'aac'],
      ['video', 'png'],
    ]);
  });

  it('takes a video’s sound, in each format, without its picture or location', async () => {
    for (const format of ['mp3', 'wav', 'm4a'] as const) {
      const { outcome, outputPath } = await convert(movie, { format });
      expect(outcome, format).toMatchObject({ status: 'done' });
      const info = await probe(ffprobe, outputPath);
      expect(info.streams.map((s) => s.codec_type)).toEqual(['audio']);
      expect(info.format.tags?.title).toBe('Holiday');
      expect(JSON.stringify(info.format.tags ?? {})).not.toMatch(/40\.7128|location/);
      expect(Number(info.format.duration)).toBeCloseTo(3, 0);
    }
  });

  it('leaves out a video with no sound, and says why', async () => {
    const silentFilm = join(dir, 'silent film.mp4');
    await makeClip(ffmpeg, silentFilm, {
      audio: false,
      extra: ['-c:v', 'libx264', '-preset', 'ultrafast'],
    });
    const { outcome, outputPath } = await convert(silentFilm);
    expect(outcome).toEqual({
      status: 'skipped',
      code: 'no-sound',
      detail: 'This video has no sound.',
    });
    expectNothingWritten(outputPath);
  });

  it('cuts every copy where asked, and leaves out a file the cut starts after', async () => {
    // WAV, whose length is exact; MP3 and AAC frames round it.
    const middle = await convert(song, { format: 'wav', trimStart: 1, trimEnd: 2.5 });
    expect(Number((await probe(ffprobe, middle.outputPath)).format.duration)).toBeCloseTo(1.5, 1);
    const mp3 = await convert(song, { trimStart: 1, trimEnd: 2.5 });
    expect(Number((await probe(ffprobe, mp3.outputPath)).format.duration)).toBeCloseTo(1.5, 0);
    const tail = await convert(song, { format: 'wav', trimStart: 3 });
    expect(Number((await probe(ffprobe, tail.outputPath)).format.duration)).toBeCloseTo(1, 1);
    // An end past the end is the end.
    const whole = await convert(song, { format: 'wav', trimEnd: 60 });
    expect(Number((await probe(ffprobe, whole.outputPath)).format.duration)).toBeCloseTo(4, 1);

    const late = await convert(song, { trimStart: 10 });
    expect(late.outcome).toEqual({
      status: 'skipped',
      code: 'too-short',
      detail: 'The cut starts at 0:10, but this file is only 0:04 long.',
    });
    expectNothingWritten(late.outputPath);
  });

  it('evens out the loudness: measured first, then brought to -16 LUFS', async () => {
    expect(await loudnessOf(song)).toBeLessThan(-40);
    const { outcome, outputPath, calls } = await convert(song, { evenLoudness: true });
    expect(outcome).toMatchObject({
      status: 'done',
      detail: 'MP3, 192 kbps. Loudness evened out to -16 LUFS.',
    });
    const loudness = await loudnessOf(outputPath);
    expect(loudness).toBeGreaterThan(-17);
    expect(loudness).toBeLessThan(-15);

    // Two passes: the measure, and the copy with what it measured, applied in one go.
    const passes = calls.filter((call) => call[0] === ffmpeg && call.includes('-i'));
    expect(passes).toHaveLength(2);
    expect(passes[0]!.at(-2)).toBe('null');
    const applied = passes[1]![passes[1]!.indexOf('-af') + 1]!;
    expect(applied).toMatch(/measured_I=-\d+\.\d+/);
    expect(applied).toContain('linear=true');
    // Brought back from the filter's 192 kHz to the file's own rate.
    expect(passes[1]![passes[1]!.indexOf('-ar') + 1]).toBe('48000');
    const sound = (await probe(ffprobe, outputPath)).streams[0] as unknown as {
      sample_rate: string;
    };
    expect(sound.sample_rate).toBe('48000');
  });

  it('says when the peaks kept the loudness from being raised in one step, and where it came out', async () => {
    // Quiet hiss with a loud thump every second: raised evenly to -16 LUFS,
    // the thumps would clip, so ffmpeg narrows the gap instead and falls short.
    const thumps = join(dir, 'thumps.wav');
    await ffmpegOk([
      '-f',
      'lavfi',
      '-i',
      'aevalsrc=0.003*(random(0)-0.5)+if(lt(mod(t\\,1)\\,0.02)\\,0.9*sin(2*PI*80*t)\\,0):s=48000:d=4',
      thumps,
    ]);
    const { outcome, outputPath } = await convert(thumps, { format: 'wav', evenLoudness: true });
    expect(outcome.status).toBe('done');
    const detail = outcome.status === 'done' ? (outcome.detail ?? '') : '';
    const said =
      /^WAV, 16-bit, 48 kHz\. Loudness brought to (-\d+\.\d) LUFS \(the aim was -16\) by narrowing the gap between its loud and quiet parts: turning it up evenly would have pushed its peaks too high\.$/.exec(
        detail,
      );
    expect(said, detail).not.toBeNull();
    // The level the row gives is the level the copy really has.
    expect(Math.abs(Number(said![1]) - (await loudnessOf(outputPath)))).toBeLessThan(0.5);
  });

  it('leaves a silent file’s loudness as it is', async () => {
    const hush = join(dir, 'hush.wav');
    await ffmpegOk(['-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', '2', hush]);
    const { outcome } = await convert(hush, { format: 'wav', evenLoudness: true });
    expect(outcome).toMatchObject({
      status: 'done',
      detail: 'WAV, 16-bit, 44.1 kHz. Silent, so its loudness was left as it was.',
    });
  });

  it('refuses MP3 with a copy of ffmpeg that has no MP3 encoder, before any work', async () => {
    // A stand-in ffmpeg that lists every encoder but LAME; the real ffprobe.
    const stub = join(dir, 'stub-ffmpeg', 'ffmpeg.exe');
    await mkdir(join(dir, 'stub-ffmpeg'), { recursive: true });
    await writeFile(stub, 'not a program');
    const lists = (
      await Promise.all(
        [
          ['-hide_banner', '-encoders'],
          ['-hide_banner', '-filters'],
        ].map((args) => exec(ffmpeg, args)),
      )
    ).map((result) => result.stdout.replace(/^.* libmp3lame .*$/m, ''));
    const run = await convert(
      song,
      {},
      {
        addons: { ffmpeg: { ffmpeg: stub, ffprobe } },
        wrap: (inner) => ({
          ...inner,
          exec: (file, args, options) => {
            if (file !== stub) return inner.exec(file, args, options);
            const answer = args.includes('-encoders')
              ? lists[0]
              : args.includes('-filters')
                ? lists[1]
                : undefined;
            if (answer === undefined) throw new Error('the stand-in was asked to convert');
            return Promise.resolve({ code: 0, stdout: answer, stderr: '' });
          },
        }),
      },
    );
    expect(run.outcome).toEqual({
      status: 'failed',
      code: 'encoder-missing',
      detail: 'This copy of ffmpeg cannot write MP3 (it has no libmp3lame). Choose another format.',
    });
    expectNothingWritten(run.outputPath);
  });

  it('says so too when a copy whose encoders could not be read turns out to lack it', async () => {
    const stub = join(dir, 'stub-ffmpeg-2', 'ffmpeg.exe');
    await mkdir(join(dir, 'stub-ffmpeg-2'), { recursive: true });
    await writeFile(stub, 'not a program');
    const run = await convert(
      song,
      {},
      {
        addons: { ffmpeg: { ffmpeg: stub, ffprobe } },
        wrap: (inner) => ({
          ...inner,
          exec: (file, args, options) =>
            file !== stub
              ? inner.exec(file, args, options)
              : Promise.resolve(
                  args.includes('-encoders') || args.includes('-filters')
                    ? { code: 1, stdout: '', stderr: "Unrecognized option 'encoders'." }
                    : { code: 1, stdout: '', stderr: "Unknown encoder 'libmp3lame'" },
                ),
        }),
      },
    );
    expect(run.outcome).toEqual({
      status: 'failed',
      code: 'encoder-missing',
      detail: 'This copy of ffmpeg cannot write MP3 (it has no libmp3lame). Choose another format.',
    });
    expectNothingWritten(run.outputPath);
  });

  it('refuses a damaged file, and a playlist dressed up as a song', async () => {
    const junk = join(dir, 'junk.mp3');
    await writeFile(junk, Buffer.alloc(4096, 7));
    const damaged = await convert(junk);
    expect(damaged.outcome).toEqual({
      status: 'failed',
      code: 'read-error',
      detail: 'This file is damaged, or is not really a sound or video file.',
    });
    expectNothingWritten(damaged.outputPath);

    // Read as HLS, this would make ffmpeg fetch the named file into the copy.
    const secret = join(dir, 'secret.txt');
    await writeFile(secret, 'not for anyone');
    const playlist = join(dir, 'playlist.mp3');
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
    // Long enough that the measuring pass is still running when it is stopped.
    const long = join(dir, 'to-cancel.flac');
    await ffmpegOk([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=330:duration=600:sample_rate=22050',
      long,
    ]);
    const controller = new AbortController();
    const { outcome, outputPath, ctx } = await convert(
      long,
      { format: 'm4a', evenLoudness: true },
      {
        signal: controller.signal,
        wrap: (inner) => ({
          ...inner,
          progress: (jobId, value) => {
            inner.progress(jobId, value);
            if (value > 0.01) controller.abort();
          },
        }),
      },
    );
    expect(outcome).toMatchObject({ status: 'failed', code: 'cancelled' });
    expect(ctx.values.at(-1)).toBeLessThan(1);
    expectNothingWritten(outputPath);
    expect(await readdir(join(dir, 'output'))).not.toContain(`${count} copie.m4a.partial`);
  }, 60_000);
});
