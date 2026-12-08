import type { Outcome } from '@shared/engine-protocol';
import {
  MP3_ENCODER,
  SOUND_ENCODER,
  SOUND_LABEL,
  TONEMAP_FILTERS,
  VIDEO_CODEC_LABEL,
  VIDEO_ENCODER,
  type VideoCodec,
  type VideoSoundCodec,
} from '@shared/tools/video';

/** What each encoder the tool uses writes, in the words the format menu uses. */
const WRITES: Readonly<Record<string, string>> = {
  ...Object.fromEntries(
    Object.entries(VIDEO_ENCODER).map(([codec, encoder]) => [
      encoder,
      VIDEO_CODEC_LABEL[codec as VideoCodec],
    ]),
  ),
  ...Object.fromEntries(
    Object.entries(SOUND_ENCODER).map(([codec, encoder]) => [
      encoder,
      `${SOUND_LABEL[codec as VideoSoundCodec]} sound`,
    ]),
  ),
  [MP3_ENCODER]: 'MP3',
};

/**
 * Reads ffmpeg's `-progress pipe:1` output, which arrives in arbitrary
 * pieces, and reports how far into the copy it has got, in seconds.
 */
export class ProgressReader {
  private rest = '';

  constructor(private readonly onSeconds: (seconds: number) => void) {}

  push(chunk: Buffer | string): void {
    const lines = (this.rest + chunk.toString()).split('\n');
    this.rest = lines.pop() ?? '';
    for (const line of lines) {
      // "out_time_us" is microseconds; it reads "N/A" until the first frame.
      const match = /^out_time_us=(\d+)\s*$/.exec(line);
      if (match) this.onSeconds(Number(match[1]) / 1_000_000);
    }
  }
}

/** The last line of ffmpeg's complaint that says something, kept short. */
function lastLine(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    // SVT-AV1 announces its settings on standard error whatever the log level.
    .filter((line) => line.length > 0 && !line.startsWith('Svt['));
  const line = lines.at(-1) ?? '';
  return line.length > 200 ? `${line.slice(0, 197)}…` : line;
}

/**
 * What a failed ffmpeg run means for the user. All wording for failures lives
 * here. A missing encoder or filter is normally caught before ffmpeg runs
 * (see `planVideo`); this is for a copy whose abilities could not be read.
 */
export function explainFailure(stderr: string): Outcome {
  if (/No space left on device/i.test(stderr)) {
    return { status: 'failed', code: 'write-error', detail: 'The disk is full.' };
  }
  const encoder = /Unknown encoder '([^']+)'|Encoder '?([\w-]+)'? not found/i.exec(stderr);
  if (encoder) {
    const name = encoder[1] ?? encoder[2] ?? 'an encoder';
    const writes = WRITES[name];
    return {
      status: 'failed',
      code: 'encoder-missing',
      detail: writes
        ? `This copy of ffmpeg cannot write ${writes} (it has no ${name}). Choose another format.`
        : `This copy of ffmpeg lacks the ${name} encoder these settings need. Choose another format.`,
    };
  }
  const filter = /No such filter: '([^']+)'/i.exec(stderr);
  if (filter) {
    const name = filter[1]!;
    return {
      status: 'failed',
      code: 'encoder-missing',
      detail: TONEMAP_FILTERS.includes(name)
        ? `This copy of ffmpeg cannot turn HDR into standard range (it has no ${name} filter). Choose H.265, AV1 or VP9, which keep it HDR.`
        : `This copy of ffmpeg lacks the "${name}" filter these settings need.`,
    };
  }
  if (
    /Invalid data found when processing input|moov atom not found|could not find codec parameters|EBML header parsing failed|not on whitelist|Error opening input/i.test(
      stderr,
    )
  ) {
    return {
      status: 'failed',
      code: 'read-error',
      detail: 'This file is damaged, or is not really a video.',
    };
  }
  if (/Permission denied/i.test(stderr)) {
    return {
      status: 'failed',
      code: 'write-error',
      detail: 'The copy could not be written: permission denied.',
    };
  }
  const line = lastLine(stderr);
  return {
    status: 'failed',
    code: 'engine-crashed',
    detail: line ? `ffmpeg stopped with an error: ${line}` : 'ffmpeg stopped with an error.',
  };
}
