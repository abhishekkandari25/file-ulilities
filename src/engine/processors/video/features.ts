import { stat } from 'node:fs/promises';
import { FFMPEG_FEATURE_QUERIES, parseFfmpegFeatures } from '@shared/tools/video';
import type { JobContext } from '../../context';

/** The lists are about 60 KB; this leaves room for a build with far more in it. */
const MAX_LIST_BYTES = 1024 * 1024;

/**
 * What each copy of ffmpeg this worker has asked can do. Keyed by the file as
 * well as its path, so a copy upgraded in place is asked again. Only answers
 * are kept: a question that failed is asked again next time.
 */
const known = new Map<string, readonly string[]>();

/**
 * The encoders and filters the Video tool may need that this copy of ffmpeg
 * has (see `parseFfmpegFeatures`), or null when that cannot be found out; the
 * plan then assumes everything, and a failure is explained after the fact.
 */
export async function ffmpegFeatures(
  ffmpeg: string,
  ctx: Pick<JobContext, 'exec' | 'signal'>,
): Promise<readonly string[] | null> {
  let key: string;
  try {
    const file = await stat(ffmpeg);
    key = `${ffmpeg}\0${file.size}\0${file.mtimeMs}`;
  } catch {
    return null;
  }
  const cached = known.get(key);
  if (cached) return cached;

  const outputs: string[] = [];
  for (const args of FFMPEG_FEATURE_QUERIES) {
    try {
      const result = await ctx.exec(ffmpeg, args, { maxOutputBytes: MAX_LIST_BYTES });
      if (result.code !== 0) return null;
      outputs.push(result.stdout);
    } catch (error) {
      if (ctx.signal.aborted) throw error;
      return null;
    }
  }
  const features = parseFfmpegFeatures(outputs);
  if (features) known.set(key, features);
  return features;
}
