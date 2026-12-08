import { mkdir, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import type { AggregateTask, Outcome } from '@shared/engine-protocol';
import { formatBytes } from '@shared/format';
import { partialPathFor } from '@shared/output-rules';
import { VideoJoinOptionsSchema } from '@shared/tools/video-join';
import type { JobContext } from '../../context';
import { throwIfAborted } from '../../lib/errors';
import { ffmpegFeatures } from './features';
import {
  buildCopyArgs,
  buildFinalArgs,
  buildSegmentArgs,
  concatList,
  planJoin,
  segmentList,
  segmentName,
  type ClipInfo,
  type EncodeJoinPlan,
  type JoinClip,
  type JoinPlan,
} from './join-plan';
import { probeMedia } from './probe';
import { explainFailure, ProgressReader } from './run';
import { inputUrl } from './safety';

export interface JoinDeps {
  /** Bytes free for writing in a folder. */
  freeBytes(dir: string): Promise<number>;
}

const SYSTEM: JoinDeps = {
  async freeBytes(dir) {
    const info = await statfs(dir);
    return info.bavail * info.bsize;
  },
};

const ADDON_MISSING: Outcome = {
  status: 'failed',
  code: 'addon-missing',
  detail: 'Needs the ffmpeg add-on. Install it on the Add-Ons page, then try again.',
};

const DAMAGED = 'This file is damaged, or is not really a video.';

/** Said when an ffmpeg older than 5.0 cannot read the copy's list. */
const TOO_OLD = 'this copy of ffmpeg is too old to join clips without re-encoding';

/**
 * How far each row gets while its clip is re-encoded; the pass that joins
 * the segments, which copies the picture, takes it the rest of the way.
 */
const SEGMENT_SHARE = 0.95;

/**
 * The clip a failure names, by its path in ffmpeg's complaint, and what
 * happened. ffmpeg names a clip it could not open in full.
 */
function explainJoinFailure(stderr: string, clips: readonly JoinClip[]): Outcome {
  const byLength = [...clips].sort((a, b) => b.path.length - a.path.length);
  for (const line of stderr.split(/\r?\n/)) {
    if (!/Impossible to open|Error opening input/i.test(line)) continue;
    const clip = byLength.find(({ path }) => line.includes(path));
    if (clip) return { status: 'failed', code: 'read-error', jobId: clip.jobId, detail: DAMAGED };
  }
  return explainFailure(stderr);
}

/**
 * A failed segment: that clip's row says what happened, unless the cause is
 * not the clip's (a full disk, an encoder this ffmpeg lacks).
 */
function explainSegmentFailure(stderr: string, jobId: string): Outcome {
  const outcome = explainFailure(stderr);
  if (
    outcome.status !== 'failed' ||
    outcome.code === 'write-error' ||
    outcome.code === 'encoder-missing'
  ) {
    return outcome;
  }
  return { ...outcome, jobId };
}

/**
 * Joins the clips into one video, in the order of the list, with the ffmpeg
 * add-on: copied as they are when they match; otherwise re-encoded one clip
 * at a time and then joined, so that memory stays the same however many
 * clips there are. All of it happens in a folder beside the final name,
 * which is removed afterwards, or by the job manager when the join is
 * cancelled or fails.
 */
export async function joinClips(
  task: AggregateTask,
  ctx: JobContext,
  deps: JoinDeps = SYSTEM,
): Promise<Outcome> {
  const options = VideoJoinOptionsSchema.parse(task.options);
  const programs = ctx.addon('ffmpeg');
  const ffmpeg = programs?.ffmpeg;
  const ffprobe = programs?.ffprobe;
  if (!ffmpeg || !ffprobe) return ADDON_MISSING;
  if (task.inputs.length < 2) {
    return { status: 'failed', code: 'unsupported', detail: 'A join needs at least two clips.' };
  }

  // ── Read every clip first: a bad one is named before anything is written ──
  const clips: JoinClip[] = [];
  for (const input of task.inputs) {
    throwIfAborted(ctx.signal);
    const path = resolve(input.inputPath);
    let bytes: number;
    try {
      bytes = (await stat(path)).size;
    } catch {
      return {
        status: 'failed',
        code: 'read-error',
        jobId: input.jobId,
        detail: 'This file could not be read. It may have been moved or deleted.',
      };
    }
    const info = await probeMedia(ffprobe, path, ctx);
    if (!info) return { status: 'failed', code: 'read-error', jobId: input.jobId, detail: DAMAGED };
    if (!info.video) {
      return {
        status: 'failed',
        code: 'unsupported',
        jobId: input.jobId,
        detail: 'Has no picture, only sound.',
      };
    }
    clips.push({ jobId: input.jobId, path, bytes, info: info as ClipInfo });
  }

  const features = await ffmpegFeatures(ffmpeg, ctx);
  const planned = planJoin(clips, options, features);
  if (!planned.ok) return planned.outcome;
  throwIfAborted(ctx.signal);

  const outDir = dirname(task.outputPath);
  await mkdir(outDir, { recursive: true });
  const staging = partialPathFor(task.outputPath);
  const temp = join(staging, `joined${extname(task.outputPath)}`);

  /** Refuses a plan the disk cannot take; null when it can go ahead. */
  const check = async (plan: JoinPlan): Promise<Outcome | null> => {
    const free = await deps.freeBytes(outDir);
    if (free >= plan.neededBytes) return null;
    return {
      status: 'failed',
      code: 'write-error',
      detail:
        plan.mode === 'encode'
          ? `Needs about ${formatBytes(plan.neededBytes)} of free space while it works, but the disk has ${formatBytes(free)}.`
          : `Needs ${formatBytes(plan.neededBytes)} of free space, but the disk has ${formatBytes(free)}.`,
    };
  };

  // ── Progress: each row moves on its own; a value is sent once ──
  const shown = new Map<string, number>();
  const report = (jobId: string, raw: number): void => {
    const value = Math.round(Math.min(1, Math.max(0.01, raw)) * 100) / 100;
    if (shown.get(jobId) === value) return;
    shown.set(jobId, value);
    ctx.progress(jobId, value);
  };
  /** A pass through the whole joined video, moving each row from `from` to 1 as it passes its clip. */
  const throughClips =
    (plan: JoinPlan, from: number) =>
    (done: number): void => {
      for (const { jobId, start, end } of plan.spans) {
        const raw = end > start ? (done - start) / (end - start) : done >= start ? 1 : 0;
        report(jobId, from + (1 - from) * Math.min(1, Math.max(0, raw)));
      }
    };
  const run = (args: string[], onSeconds: (seconds: number) => void) => {
    const reader = new ProgressReader(onSeconds);
    return ctx.exec(ffmpeg, args, { onStdout: (chunk) => reader.push(chunk) });
  };

  /**
   * A checksum of the codec settings a segment's picture was written with,
   * or null when it cannot be read. Read here rather than by probeMedia,
   * which opens only the containers a user's clip may be in, not NUT.
   */
  const settingsOf = async (path: string): Promise<string | null> => {
    const result = await ctx.exec(
      ffprobe,
      [
        '-hide_banner',
        '-v',
        'error',
        '-format_whitelist',
        'nut',
        '-protocol_whitelist',
        'file',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=extradata_hash',
        '-show_data_hash',
        'CRC32',
        '-of',
        'csv=p=0',
        inputUrl(path),
      ],
      { maxOutputBytes: 64 * 1024 },
    );
    const hash = result.stdout.trim();
    return result.code === 0 && hash !== '' ? hash : null;
  };

  /**
   * The re-encode: each clip on its own into a segment in the staging
   * folder, then one pass that joins the segments. Null when it worked.
   */
  const encode = async (plan: EncodeJoinPlan): Promise<Outcome | null> => {
    const settings = new Set<string>();
    for (const [i, segment] of plan.segments.entries()) {
      throwIfAborted(ctx.signal);
      const { start, end } = plan.spans[i]!;
      const path = join(staging, segmentName(i));
      const result = await run(buildSegmentArgs(plan, i, path), (seconds) => {
        if (end > start) {
          report(segment.jobId, SEGMENT_SHARE * Math.min(1, seconds / (end - start)));
        }
      });
      if (result.code !== 0) return explainSegmentFailure(result.stderr, segment.jobId);
      report(segment.jobId, SEGMENT_SHARE);
      // The joined video keeps the first segment's codec settings only.
      settings.add((await settingsOf(path)) ?? `unread ${i}`);
    }
    throwIfAborted(ctx.signal);
    const listPath = join(staging, 'segments.ffconcat');
    await writeFile(listPath, segmentList(plan), 'utf8');
    // Encoded alike, the segments always agree; should they not, the picture
    // is encoded once more rather than copied into a video that cannot play.
    const args = buildFinalArgs(plan, listPath, temp, settings.size > 1);
    const result = await run(args, throughClips(plan, SEGMENT_SHARE));
    return result.code === 0 ? null : explainFailure(result.stderr);
  };

  const fail = async (outcome: Outcome): Promise<Outcome> => {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    return outcome;
  };

  let plan = planned.plan;
  const refused = await check(plan);
  if (refused) return refused;

  try {
    await rm(staging, { recursive: true, force: true });
    await mkdir(staging, { recursive: true });
    report(clips[0]!.jobId, 0.01);

    let failure: Outcome | null = null;
    if (plan.mode === 'copy') {
      // whyReencode sent every path a list cannot hold to the other route.
      const listPath = join(staging, 'clips.ffconcat');
      await writeFile(listPath, concatList(plan.paths)!, 'utf8');
      const result = await run(buildCopyArgs(plan, listPath, temp), throughClips(plan, 0));
      if (result.code !== 0) {
        if (/unknown keyword 'option'/i.test(result.stderr)) {
          // FFmpeg before 5.0 reads no per-clip options, so the clips could
          // not be held to video files: they are re-encoded instead.
          const again = planJoin(clips, options, features, TOO_OLD);
          if (!again.ok) return await fail(again.outcome);
          plan = again.plan;
          const refusedAgain = await check(plan);
          if (refusedAgain) return await fail(refusedAgain);
        } else {
          failure = explainJoinFailure(result.stderr, clips);
        }
      }
    }
    if (!failure && plan.mode === 'encode') failure = await encode(plan);
    if (failure) return await fail(failure);

    const outputBytes = (await stat(temp)).size;
    await rename(temp, task.outputPath);
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    for (const { jobId } of clips) ctx.progress(jobId, 1);
    return { status: 'done', outputBytes, detail: plan.summary, notes: plan.notes };
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}
