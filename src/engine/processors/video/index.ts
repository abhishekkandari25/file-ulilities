import { mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import type { Outcome, SingleTask } from '@shared/engine-protocol';
import { formatBytes } from '@shared/format';
import { partialPathFor } from '@shared/output-rules';
import { VideoOptionsSchema } from '@shared/tools/video';
import type { JobContext } from '../../context';
import { throwIfAborted } from '../../lib/errors';
import { ffmpegFeatures } from './features';
import { buildArgs, planVideo, type EncodePlan } from './plan';
import { probeMedia } from './probe';
import { explainFailure, ProgressReader } from './run';

const ADDON_MISSING: Outcome = {
  status: 'failed',
  code: 'addon-missing',
  detail: 'Needs the ffmpeg add-on. Install it on the Add-Ons page, then try again.',
};

const DAMAGED: Outcome = {
  status: 'failed',
  code: 'read-error',
  detail: 'This file is damaged, or is not really a video.',
};

/** Share of the bar given to the first of two passes, which runs faster. */
const FIRST_PASS_SHARE = 0.35;

/**
 * Writes a compressed or converted copy of one video with the ffmpeg add-on.
 * The copy is written beside its final name and renamed into place only when
 * it is complete; a re-compression that comes out no smaller is not kept.
 */
export async function processVideo(task: SingleTask, ctx: JobContext): Promise<Outcome> {
  const options = VideoOptionsSchema.parse(task.options);
  const programs = ctx.addon('ffmpeg');
  const ffmpeg = programs?.ffmpeg;
  const ffprobe = programs?.ffprobe;
  if (!ffmpeg || !ffprobe) return ADDON_MISSING;

  const inputBytes = (await stat(task.inputPath)).size;
  const info = await probeMedia(ffprobe, task.inputPath, ctx);
  if (!info) return DAMAGED;
  // Asked once per copy of ffmpeg, so a missing encoder is caught before any work.
  const features = await ffmpegFeatures(ffmpeg, ctx);
  const planned = planVideo(info, options, extname(task.inputPath), inputBytes, features);
  if (!planned.ok) return planned.outcome;
  const { plan } = planned;
  throwIfAborted(ctx.signal);
  ctx.progress(task.jobId, 0.01);

  const partial = partialPathFor(task.outputPath);
  await mkdir(dirname(task.outputPath), { recursive: true });
  let passDir: string | undefined;

  /** One ffmpeg run, its progress shown between `from` and `to`. Null when it worked. */
  const run = async (args: string[], from: number, to: number): Promise<Outcome | null> => {
    const reader = new ProgressReader((done) => {
      if (plan.duration) {
        ctx.progress(task.jobId, from + (to - from) * Math.min(1, done / plan.duration));
      }
    });
    const result = await ctx.exec(ffmpeg, args, { onStdout: (chunk) => reader.push(chunk) });
    return result.code === 0 ? null : explainFailure(result.stderr);
  };
  const fail = async (outcome: Outcome): Promise<Outcome> => {
    await rm(partial, { force: true }).catch(() => undefined);
    return outcome;
  };

  try {
    const notes = [...plan.notes];
    let warning = false;

    if (plan.video.mode === 'encode' && plan.video.bitrate !== null && plan.targetBytes !== null) {
      passDir = await mkdtemp(join(tmpdir(), 'fu-video-'));
      const logPrefix = join(passDir, 'pass');
      const target = plan.targetBytes;
      let bitrate = plan.video.bitrate;

      const first = await run(
        buildArgs(plan, task.inputPath, partial, { pass: 1, logPrefix, bitrate }),
        0.01,
        FIRST_PASS_SHARE,
      );
      if (first) return await fail(first);
      const second = await run(
        buildArgs(plan, task.inputPath, partial, { pass: 2, logPrefix, bitrate }),
        FIRST_PASS_SHARE,
        1,
      );
      if (second) return await fail(second);

      // Encoders land within a few per cent of the aim. When over, the
      // second pass runs once more, aimed lower by the overshoot; what the
      // first pass learned still holds.
      let bytes = (await stat(partial)).size;
      if (bytes > target) {
        bitrate = Math.floor(bitrate * (target / bytes) * 0.97);
        const again = await run(
          buildArgs(plan, task.inputPath, partial, { pass: 2, logPrefix, bitrate }),
          FIRST_PASS_SHARE,
          1,
        );
        if (again) return await fail(again);
        bytes = (await stat(partial)).size;
        if (bytes > target) {
          warning = true;
          notes.push(`Came out at ${formatBytes(bytes)}, a little over ${formatBytes(target)}.`);
        }
      }
    } else {
      const failure = await run(buildArgs(plan, task.inputPath, partial), 0.01, 1);
      if (failure) return await fail(failure);
    }

    const outputBytes = (await stat(partial)).size;
    if (plan.compressionOnly && outputBytes >= inputBytes) {
      return await fail(notSmaller(plan, options.quality));
    }
    await rename(partial, task.outputPath);
    ctx.progress(task.jobId, 1);
    return {
      status: 'done',
      outputBytes,
      detail: [plan.summary, ...notes].join(' '),
      ...(warning ? { code: 'best-effort' as const, warning: true } : {}),
    };
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    if (passDir) await rm(passDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function notSmaller(plan: EncodePlan, quality: string): Outcome {
  return {
    status: 'skipped',
    code: 'not-smaller',
    detail:
      quality === 'small' || plan.targetBytes !== null
        ? 'Could not be made smaller. No copy saved.'
        : 'Not smaller at this quality. No copy saved.',
  };
}
