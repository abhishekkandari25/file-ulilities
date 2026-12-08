import { z } from 'zod';
import { FILE_NAME_PART } from '../output-rules';
import type { ToolManifest } from './types';
import { VIDEO_FORMATS, VIDEO_INPUT_EXTS, videoOutputExt, type VideoCodecFormat } from './video';

/**
 * Every format of the Convert tab but "Same as original": the joined video is
 * named before any clip is read, and its clips may each have another format.
 */
export const JOIN_FORMATS = VIDEO_FORMATS.filter(
  (format): format is VideoCodecFormat => format !== 'keep',
) as [VideoCodecFormat, ...VideoCodecFormat[]];

export const VideoJoinOptionsSchema = z.strictObject({
  /**
   * The container, and the codec used when the clips have to be re-encoded.
   * Clips that already match each other and fit the container are joined as
   * they are, whatever codec they have.
   */
  format: z.enum(JOIN_FORMATS),
  /** Name of the joined video, without extension. */
  fileName: z.string().trim().min(1).max(120).regex(FILE_NAME_PART),
});

export type VideoJoinOptions = z.infer<typeof VideoJoinOptionsSchema>;

/** Many clips into one video, in the order of the list. Runs on the ffmpeg add-on. */
export const videoJoinManifest: ToolManifest<VideoJoinOptions> = {
  id: 'video-join',
  title: 'Join clips',
  mode: 'aggregate',
  accepts: VIDEO_INPUT_EXTS,
  optionsSchema: VideoJoinOptionsSchema,
  defaults: { format: 'mp4-h264', fileName: 'joined' },
  presets: [],
  outputExt: (_inputExt, options) => videoOutputExt('', options.format),
  outputBaseName: (options) => options.fileName,
  usesAddons: ['ffmpeg'],
  // A re-encode already uses every core.
  maxConcurrent: 1,
  // Nor beside a conversion: the two take turns.
  sharesSlot: 'video-encode',
  slotHolderName: 'the join',
};
