import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { partialPathFor } from '@shared/output-rules';
import { AudioOptionsSchema } from '@shared/tools/audio';
import type { JobContext } from '../../context';
import { throwIfAborted } from '../../lib/errors';
import { ffmpegFeatures } from '../video/features';
import { explainFailure, ProgressReader } from '../video/run';
import {
  encodeArgs,
  loudnessNote,
  measureArgs,
  parseLoudness,
  parseLoudnessResult,
  planAudio,
  type Loudness,
} from './plan';
import { probeSound } from './probe';

const ADDON_MISSING: Outcome = {
  status: 'failed',
  code: 'addon-missing',
  detail: 'Needs the ffmpeg add-on. Install it on the Add-Ons page, then try again.',
};

const DAMAGED: Outcome = {
  status: 'failed',
  code: 'read-error',
  detail: 'This file is damaged, or is not really a sound or video file.',
};

/** Share of the bar given to measuring the loudness, which only decodes. */
const MEASURE_SHARE = 0.3;

/**
 * The loudness filter reports last, after whatever ffmpeg had to say about the
 * file, in both passes; and only the beginning of a long log is kept.
 */
const LOUDNESS_LOG_BYTES = 8 * 1024 * 1024;

/** What a failed ffmpeg run means, in the Audio tool's words. */
function explain(stderr: string): Outcome {
  if (/No such filter: 'loudnorm'/i.test(stderr)) {
    return {
      status: 'failed',
      code: 'encoder-missing',
      detail:
        'This copy of ffmpeg cannot even out loudness (it has no loudnorm filter). Turn that off, or use a fuller copy.',
    };
  }
  const outcome = explainFailure(stderr);
  return outcome.status === 'failed' && outcome.code === 'read-error' ? DAMAGED : outcome;
}

/**
 * Writes an MP3, WAV or M4A copy of one file's sound with the ffmpeg add-on:
 * a sound file's, or a video's. With even loudness, the sound is measured
 * first and the measured values are applied as the copy is written. The copy
 * is written beside its final name and renamed into place only when complete.
 */
export async function processAudio(task: SingleTask, ctx: JobContext): Promise<Outcome> {
  const options = AudioOptionsSchema.parse(task.options);
  const programs = ctx.addon('ffmpeg');
  const ffmpeg = programs?.ffmpeg;
  const ffprobe = programs?.ffprobe;
  if (!ffmpeg || !ffprobe) return ADDON_MISSING;

  const info = await probeSound(ffprobe, task.inputPath, ctx);
  if (!info) return DAMAGED;
  // Asked once per copy of ffmpeg, so a missing encoder is caught before any work.
  const features = await ffmpegFeatures(ffmpeg, ctx);
  const planned = planAudio(info, options, features);
  if (!planned.ok) return planned.outcome;
  const { plan } = planned;
  throwIfAborted(ctx.signal);
  ctx.progress(task.jobId, 0.01);

  const partial = partialPathFor(task.outputPath);
  await mkdir(dirname(task.outputPath), { recursive: true });

  /** One ffmpeg run, its progress shown between `from` and `to`. */
  const run = (args: string[], from: number, to: number, maxOutputBytes?: number) => {
    const reader = new ProgressReader((done) => {
      if (plan.duration) {
        ctx.progress(task.jobId, from + (to - from) * Math.min(1, done / plan.duration));
      }
    });
    return ctx.exec(ffmpeg, args, { onStdout: (chunk) => reader.push(chunk), maxOutputBytes });
  };
  const fail = async (outcome: Outcome): Promise<Outcome> => {
    await rm(partial, { force: true }).catch(() => undefined);
    return outcome;
  };

  try {
    const notes: string[] = [];
    let loudness: Loudness | null = null;
    let from = 0.01;
    if (plan.evenLoudness) {
      const measuring = await run(
        measureArgs(plan, task.inputPath),
        from,
        MEASURE_SHARE,
        LOUDNESS_LOG_BYTES,
      );
      if (measuring.code !== 0) return await fail(explain(measuring.stderr));
      const measured = parseLoudness(measuring.stderr);
      if (measured === null) {
        return await fail({
          status: 'failed',
          code: 'engine-crashed',
          detail:
            'ffmpeg did not say how loud this file is, so its loudness could not be evened out.',
        });
      }
      if (measured === 'silent') notes.push('Silent, so its loudness was left as it was.');
      else loudness = measured;
      from = MEASURE_SHARE;
    }

    const encoding = await run(
      encodeArgs(plan, task.inputPath, partial, loudness),
      from,
      1,
      loudness ? LOUDNESS_LOG_BYTES : undefined,
    );
    if (encoding.code !== 0) return await fail(explain(encoding.stderr));
    // Said from what the filter reports it did, which is not always what was asked.
    if (loudness) notes.push(loudnessNote(loudness, parseLoudnessResult(encoding.stderr)));

    const outputBytes = (await stat(partial)).size;
    await rename(partial, task.outputPath);
    ctx.progress(task.jobId, 1);
    return { status: 'done', outputBytes, detail: [plan.summary, ...notes].join(' ') };
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined);
    throw error;
  }
}
