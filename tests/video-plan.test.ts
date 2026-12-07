import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Outcome } from '@shared/engine-protocol';
import {
  codecOfFormat,
  containerOfExt,
  containerOfFormat,
  describeFfmpegFeatures,
  FFMPEG_FEATURES,
  formatClock,
  formatUnavailable,
  missingFeatures,
  parseClock,
  parseFfmpegFeatures,
  preferredSound,
  soundCaveat,
  videoManifest,
  videoOutputExt,
  VIDEO_FEATURES,
  VIDEO_PRESETS,
  type VideoOptions,
} from '@shared/tools/video';
import {
  buildArgs,
  fitSideToBitrate,
  MIB,
  planGeometry,
  planVideo,
  tonemapFilters,
  type EncodePlan,
} from '../src/engine/processors/video/plan';
import {
  parseProbe,
  type AudioStream,
  type MediaInfo,
  type VideoStream,
} from '../src/engine/processors/video/probe';
import { explainFailure, ProgressReader } from '../src/engine/processors/video/run';
import { DEMUXER_WHITELIST } from '../src/engine/processors/video/safety';

// Everything the Video tool decides before ffmpeg runs. No ffmpeg needed:
// the real runs are in video.test.ts.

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
  extradataHash: null,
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
  extradataHash: null,
  ...over,
});

const media = (over: Partial<MediaInfo> = {}): MediaInfo => ({
  formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
  duration: 60,
  bitRate: 8_200_000,
  video: video(),
  audio: [sound()],
  subtitles: [],
  ...over,
});

const opts = (over: Partial<VideoOptions> = {}): VideoOptions => ({
  ...videoManifest.defaults,
  ...over,
});

function plan(
  info: MediaInfo,
  options: Partial<VideoOptions> = {},
  ext = '.mp4',
  bytes = 100 * MIB,
  features: readonly string[] | null = null,
): EncodePlan {
  const result = planVideo(info, opts(options), ext, bytes, features);
  if (!result.ok) throw new Error(`Refused: ${result.outcome.status} ${result.outcome.code}`);
  return result.plan;
}

function refusal(
  info: MediaInfo,
  options: Partial<VideoOptions> = {},
  ext = '.mp4',
  bytes = 100 * MIB,
  features: readonly string[] | null = null,
): Outcome {
  const result = planVideo(info, opts(options), ext, bytes, features);
  if (result.ok) throw new Error('Expected a refusal');
  return result.outcome;
}

/** A copy of ffmpeg with everything the tools use but `names`. */
const lacking = (...names: string[]): string[] =>
  FFMPEG_FEATURES.filter((name) => !names.includes(name));

const HDR_STREAM: Partial<VideoStream> = {
  codec: 'hevc',
  bitDepth: 10,
  pixFmt: 'yuv420p10le',
  transfer: 'smpte2084',
  primaries: 'bt2020',
  matrix: 'bt2020nc',
};

/** The value after `flag`, or undefined. */
const after = (args: string[], flag: string): string | undefined => {
  const index = args.indexOf(flag);
  return index < 0 ? undefined : args[index + 1];
};

describe('reading ffprobe', () => {
  const probeJson = (streams: object[], format: object = {}): string =>
    JSON.stringify({
      format: {
        format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
        duration: '12.5',
        bit_rate: '900000',
        ...format,
      },
      streams,
    });

  it('reads a phone video: picture, turn, sound and languages', () => {
    const info = parseProbe(
      probeJson([
        {
          index: 0,
          codec_type: 'video',
          codec_name: 'hevc',
          width: 3840,
          height: 2160,
          pix_fmt: 'yuv420p10le',
          avg_frame_rate: '30000/1001',
          bit_rate: '40000000',
          sample_aspect_ratio: '1:1',
          color_transfer: 'arib-std-b67',
          color_primaries: 'bt2020',
          color_space: 'bt2020nc',
          side_data_list: [{ side_data_type: 'Display Matrix', rotation: -90 }],
        },
        {
          index: 1,
          codec_type: 'audio',
          codec_name: 'aac',
          channels: 2,
          bit_rate: '192000',
          tags: { language: 'ENG' },
        },
        {
          index: 2,
          codec_type: 'audio',
          codec_name: 'aac',
          channels: 1,
          tags: { language: 'und' },
        },
        // GPS telemetry and timecode are data streams: never part of the copy.
        { index: 3, codec_type: 'data', codec_name: 'bin_data' },
        { index: 4, codec_type: 'subtitle', codec_name: 'mov_text', tags: { language: 'fra' } },
      ]),
    );
    expect(info).toMatchObject({
      duration: 12.5,
      bitRate: 900_000,
      video: {
        index: 0,
        codec: 'hevc',
        width: 3840,
        height: 2160,
        rotation: 270,
        bitDepth: 10,
        bitRate: 40_000_000,
        transfer: 'arib-std-b67',
      },
      audio: [
        { index: 1, channels: 2, bitRate: 192_000, language: 'eng' },
        { index: 2, channels: 1, bitRate: null, language: null },
      ],
      subtitles: [{ index: 4, language: 'fra' }],
    });
    expect(info!.video!.fps).toBeCloseTo(29.97, 2);
  });

  it('reads the sound’s rate and layout and each codec’s settings checksum', () => {
    const info = parseProbe(
      probeJson([
        {
          index: 0,
          codec_type: 'video',
          codec_name: 'h264',
          width: 640,
          height: 360,
          extradata_hash: 'CRC32:2605ec9a',
        },
        {
          index: 1,
          codec_type: 'audio',
          codec_name: 'aac',
          channels: 1,
          sample_rate: '44100',
          channel_layout: 'mono',
          extradata_hash: 'CRC32:528e4ebb',
        },
        { index: 2, codec_type: 'audio', codec_name: 'pcm_s16le', channels: 2 },
      ]),
    );
    expect(info!.video!.extradataHash).toBe('CRC32:2605ec9a');
    expect(info!.audio).toMatchObject([
      { sampleRate: 44_100, layout: 'mono', extradataHash: 'CRC32:528e4ebb' },
      { sampleRate: null, layout: null, extradataHash: null },
    ]);
  });

  it('skips a cover picture and takes the real video after it', () => {
    const info = parseProbe(
      probeJson([
        {
          index: 0,
          codec_type: 'video',
          codec_name: 'mjpeg',
          width: 600,
          height: 600,
          disposition: { attached_pic: 1 },
        },
        {
          index: 1,
          codec_type: 'video',
          codec_name: 'h264',
          width: 1280,
          height: 720,
          r_frame_rate: '25/1',
          avg_frame_rate: '0/0',
        },
      ]),
    );
    expect(info!.video).toMatchObject({ index: 1, codec: 'h264', fps: 25, rotation: 0 });
  });

  it('reads the old rotate tag, which turns the other way', () => {
    const info = parseProbe(
      probeJson([
        {
          index: 0,
          codec_type: 'video',
          codec_name: 'h264',
          width: 1920,
          height: 1080,
          tags: { rotate: '90' },
        },
      ]),
    );
    expect(info!.video!.rotation).toBe(270);
  });

  it('reads odd pixel shapes and leaves unknown colour unset', () => {
    const info = parseProbe(
      probeJson([
        {
          index: 0,
          codec_type: 'video',
          codec_name: 'dvvideo',
          width: 720,
          height: 480,
          sample_aspect_ratio: '32:27',
          color_transfer: 'unknown',
          bits_per_raw_sample: '8',
        },
      ]),
    );
    expect(info!.video).toMatchObject({ sar: { num: 32, den: 27 }, transfer: null, bitDepth: 8 });
    expect(
      parseProbe(
        probeJson([
          {
            index: 0,
            codec_type: 'video',
            codec_name: 'h264',
            width: 2,
            height: 2,
            sample_aspect_ratio: '0:1',
          },
        ]),
      )!.video!.sar,
    ).toEqual({ num: 1, den: 1 });
  });

  it('gives no picture for a sound-only file and no length when it is not said', () => {
    const info = parseProbe(
      probeJson([{ index: 0, codec_type: 'audio', codec_name: 'mp3', channels: 2 }], {
        duration: 'N/A',
      }),
    );
    expect(info).toMatchObject({ video: null, duration: null, audio: [{ codec: 'mp3' }] });
  });

  it('refuses anything that is not ffprobe output', () => {
    expect(parseProbe('not json')).toBeNull();
    expect(parseProbe('{}')).toBeNull();
    expect(parseProbe('[]')).toBeNull();
    expect(parseProbe(JSON.stringify({ format: {}, streams: 'x' }))).toBeNull();
  });
});

describe('picture geometry', () => {
  it('leaves a plain picture alone', () => {
    expect(planGeometry(video(), 'none', null)).toEqual({
      width: 1920,
      height: 1080,
      filters: [],
      cropped: false,
      scaled: false,
    });
  });

  it('measures a turned picture as it is shown', () => {
    expect(planGeometry(video({ rotation: 90 }), 'none', null)).toMatchObject({
      width: 1080,
      height: 1920,
    });
    expect(planGeometry(video({ rotation: 180 }), 'none', null)).toMatchObject({
      width: 1920,
      height: 1080,
    });
  });

  it('caps the shorter side, for landscape and portrait alike, and never enlarges', () => {
    expect(planGeometry(video(), 'none', 720)).toMatchObject({
      width: 1280,
      height: 720,
      filters: ['scale=1280:720'],
      scaled: true,
    });
    expect(planGeometry(video({ rotation: 270 }), 'none', 720)).toMatchObject({
      width: 720,
      height: 1280,
    });
    expect(planGeometry(video({ width: 1280, height: 720 }), 'none', 1080)).toMatchObject({
      width: 1280,
      height: 720,
      filters: [],
      scaled: false,
    });
  });

  it('crops a centred, even-sized window to the shape asked for', () => {
    expect(planGeometry(video(), '9:16', null)).toEqual({
      width: 606,
      height: 1080,
      filters: ['crop=606:1080:656:0'],
      cropped: true,
      scaled: false,
    });
    expect(planGeometry(video(), '1:1', null)).toMatchObject({
      width: 1080,
      height: 1080,
      filters: ['crop=1080:1080:420:0'],
    });
    expect(planGeometry(video({ rotation: 90 }), '16:9', null)).toMatchObject({
      width: 1080,
      height: 606,
      filters: ['crop=1080:606:0:656'],
    });
    // Already that shape: nothing to cut.
    expect(planGeometry(video(), '16:9', null)).toMatchObject({ cropped: false, filters: [] });
  });

  it('crops first, then caps', () => {
    expect(planGeometry(video(), '9:16', 360)).toMatchObject({
      width: 360,
      height: 642,
      filters: ['crop=606:1080:656:0', 'scale=360:642'],
    });
  });

  it('makes odd sides even and non-square pixels square', () => {
    expect(planGeometry(video({ width: 641, height: 361 }), 'none', null)).toMatchObject({
      width: 640,
      height: 360,
      filters: ['scale=640:360'],
    });
    expect(
      planGeometry(video({ width: 720, height: 480, sar: { num: 32, den: 27 } }), 'none', null),
    ).toMatchObject({
      width: 854,
      height: 480,
      filters: ['scale=854:480', 'setsar=1'],
    });
  });
});

describe('fitting the picture to a bitrate', () => {
  it('keeps the picture when the bits are enough', () => {
    expect(fitSideToBitrate({ width: 1920, height: 1080 }, 30, 10_000_000, 'h264')).toBeNull();
  });

  it('picks the largest step that still has enough bits per pixel', () => {
    expect(fitSideToBitrate({ width: 1920, height: 1080 }, 30, 300_000, 'h264')).toBe(360);
    // AV1 needs fewer bits for the same picture.
    expect(fitSideToBitrate({ width: 1920, height: 1080 }, 30, 300_000, 'av1')).toBe(540);
  });

  it('stops at the smallest step, and does nothing below it', () => {
    expect(fitSideToBitrate({ width: 1920, height: 1080 }, 30, 50_000, 'h264')).toBe(240);
    expect(fitSideToBitrate({ width: 426, height: 240 }, 30, 10_000, 'h264')).toBeNull();
  });

  it('assumes 30 frames a second when the file does not say', () => {
    expect(fitSideToBitrate({ width: 1920, height: 1080 }, null, 300_000, 'h264')).toBe(360);
  });
});

describe('HDR to standard range', () => {
  it('starts from the colour the file declares', () => {
    const filters = tonemapFilters(
      video({ transfer: 'arib-std-b67', primaries: 'bt2020', matrix: 'bt2020nc' }),
    );
    expect(filters[0]).toBe('zscale=tin=arib-std-b67:pin=bt2020:min=bt2020nc:t=linear:npl=100');
    expect(filters.at(-1)).toBe('format=yuv420p');
  });

  it('never puts a name from the file into the filter unless it is a plain name', () => {
    const filters = tonemapFilters(
      video({ transfer: 'smpte2084,drawtext=text=x', primaries: null, matrix: 'BT2020:x' }),
    );
    expect(filters[0]).toBe('zscale=tin=smpte2084:pin=bt2020:min=bt2020nc:t=linear:npl=100');
  });
});

describe('planning a copy', () => {
  it('refuses a file with no picture', () => {
    expect(refusal(media({ video: null }))).toEqual({
      status: 'skipped',
      code: 'unsupported',
      detail: 'Has no picture, only sound.',
    });
  });

  it('refuses a cut that starts after the end', () => {
    expect(refusal(media({ duration: 60 }), { trimStart: 90 })).toEqual({
      status: 'skipped',
      code: 'too-short',
      detail: 'The cut starts at 1:30, but this video is only 1:00 long.',
    });
  });

  it('keeps everything to the end when the cut ends after it', () => {
    const p = plan(media({ duration: 60 }), { trimStart: 10, trimEnd: 600 });
    expect(p).toMatchObject({ start: 10, length: null, duration: 50 });
    expect(plan(media(), { trimStart: 5, trimEnd: 20 })).toMatchObject({
      start: 5,
      length: 15,
      duration: 15,
    });
  });

  describe('without re-encoding', () => {
    it('re-wraps H.264 from MOV into MP4', () => {
      const p = plan(media(), { quality: 'copy' }, '.mov');
      expect(p).toMatchObject({
        container: 'mp4',
        video: { mode: 'copy', codec: 'h264', tag: null },
        audio: { mode: 'copy' },
        compressionOnly: false,
        summary: 'Copied without re-encoding.',
        notes: [],
      });
    });

    it('tags H.265 for Apple players in MP4, not in MKV', () => {
      const hevc = media({ video: video({ codec: 'hevc' }) });
      expect(plan(hevc, { quality: 'copy' }, '.mov').video).toMatchObject({
        mode: 'copy',
        tag: 'hvc1',
      });
      expect(plan(hevc, { quality: 'copy', format: 'keep' }, '.mkv').video).toMatchObject({
        tag: null,
      });
    });

    it('converts sound MP4 cannot hold, and says so', () => {
      const p = plan(
        media({ audio: [sound({ codec: 'pcm_s16le', bitRate: 1_536_000 })] }),
        { quality: 'copy' },
        '.mov',
      );
      expect(p.audio).toMatchObject({ mode: 'encode', codec: 'aac', bitrates: [192_000] });
      expect(p.summary).toBe('Picture copied without re-encoding; sound converted to AAC.');
    });

    it('warns that a copied cut lands on a keyframe', () => {
      expect(plan(media(), { quality: 'copy', trimStart: 3 }, '.mov').notes).toEqual([
        'Cut at the nearest keyframe, so it may start a moment early.',
      ]);
    });

    it('re-encodes at high quality when the codec cannot go into the new container', () => {
      const p = plan(
        media({
          video: video({ codec: 'vp9' }),
          audio: [sound({ codec: 'opus', bitRate: 128_000 })],
        }),
        { quality: 'copy' },
        '.webm',
      );
      expect(p.container).toBe('mp4');
      expect(p.video).toMatchObject({ mode: 'encode', codec: 'h264', crf: 20 });
      // Opus goes into MP4 as it is.
      expect(p.audio.mode).toBe('copy');
      expect(p.notes[0]).toBe(
        'Its VP9 video cannot go into MP4 as it is, so it was re-encoded at high quality.',
      );
    });

    it('keeps any codec when MKV stays MKV', () => {
      const p = plan(
        media({ video: video({ codec: 'mpeg2video' }) }),
        { quality: 'copy', format: 'keep' },
        '.mkv',
      );
      expect(p).toMatchObject({ container: 'mkv', video: { mode: 'copy', codec: 'mpeg2video' } });
    });
  });

  describe('with encoding', () => {
    it('uses the codec asked for at the quality asked for', () => {
      expect(plan(media(), { format: 'mp4-h265', quality: 'small' }).video).toMatchObject({
        codec: 'hevc',
        crf: 30,
      });
      expect(plan(media(), { format: 'webm-vp9', quality: 'high' })).toMatchObject({
        container: 'webm',
        video: { codec: 'vp9', crf: 27 },
      });
      expect(plan(media(), { format: 'webm-av1' }).video).toMatchObject({ codec: 'av1', crf: 34 });
    });

    it('keeps each file in its own family when the format is kept', () => {
      expect(
        plan(media({ video: video({ codec: 'hevc' }) }), { format: 'keep' }, '.mov'),
      ).toMatchObject({
        container: 'mov',
        video: { codec: 'hevc' },
      });
      expect(
        plan(media({ video: video({ codec: 'vp8' }) }), { format: 'keep' }, '.webm').video,
      ).toMatchObject({
        codec: 'vp9',
      });
      // AVI cannot stay AVI: it becomes H.264 MP4.
      expect(
        plan(media({ video: video({ codec: 'mpeg4' }) }), { format: 'keep' }, '.avi'),
      ).toMatchObject({
        container: 'mp4',
        video: { codec: 'h264' },
      });
    });

    it('marks a plain re-compression, so a copy no smaller can be dropped', () => {
      expect(plan(media(), { format: 'keep' }).compressionOnly).toBe(true);
      expect(plan(media(), { format: 'mp4-h264' }).compressionOnly).toBe(true);
      expect(plan(media(), { format: 'mp4-h265' }).compressionOnly).toBe(false);
      expect(plan(media(), { format: 'keep' }, '.mov').compressionOnly).toBe(true);
      expect(plan(media(), { maxSide: 720 }).compressionOnly).toBe(false);
      expect(plan(media(), { crop: '1:1' }).compressionOnly).toBe(false);
      expect(plan(media(), { trimStart: 1 }).compressionOnly).toBe(false);
      expect(plan(media(), { audio: 'remove' }).compressionOnly).toBe(false);
      expect(plan(media({ audio: [] }), { audio: 'remove' }).compressionOnly).toBe(true);
      expect(plan(media(), { format: 'keep' }, '.m4v').compressionOnly).toBe(true);
    });

    it('brings HDR down to standard range for H.264 only', () => {
      const hdr = media({
        video: video({
          codec: 'hevc',
          bitDepth: 10,
          pixFmt: 'yuv420p10le',
          transfer: 'smpte2084',
          primaries: 'bt2020',
          matrix: 'bt2020nc',
        }),
      });
      const h264 = plan(hdr);
      expect(h264.video).toMatchObject({ tonemap: true, pixFmt: 'yuv420p' });
      expect(h264.notes).toContain(
        'HDR was converted to standard range, which H.264 players expect.',
      );
      expect(h264.compressionOnly).toBe(false);
      for (const format of ['mp4-h265', 'mp4-av1', 'webm-vp9'] as const) {
        expect(plan(hdr, { format }).video).toMatchObject({
          tonemap: false,
          pixFmt: 'yuv420p10le',
        });
      }
    });

    it('writes 8 bits for an 8-bit source whatever the codec', () => {
      expect(plan(media(), { format: 'mp4-h265' }).video).toMatchObject({ pixFmt: 'yuv420p' });
    });

    it('sums up the result', () => {
      expect(plan(media(), { format: 'mp4-av1', maxSide: 720 }).summary).toBe('AV1, 1280×720.');
    });
  });

  describe('with a copy of ffmpeg that lacks something', () => {
    const missing = (detail: string): Outcome => ({
      status: 'failed',
      code: 'encoder-missing',
      detail,
    });

    it('refuses a format it cannot write before anything runs, naming the format', () => {
      expect(refusal(media(), { format: 'mp4-av1' }, '.mp4', MIB, lacking('libsvtav1'))).toEqual(
        missing(
          'This copy of ffmpeg cannot write AV1 (it has no libsvtav1). Choose another format.',
        ),
      );
      expect(refusal(media(), { format: 'mp4-h265' }, '.mp4', MIB, lacking('libx265')).detail).toBe(
        'This copy of ffmpeg cannot write H.265 (it has no libx265). Choose another format.',
      );
    });

    it('refuses HDR as H.264 without the filters that tone-map it, and only then', () => {
      const homebrew = lacking('zscale');
      expect(refusal(media({ video: video(HDR_STREAM) }), {}, '.mp4', MIB, homebrew)).toEqual(
        missing(
          'This video is HDR, and this copy of ffmpeg cannot turn HDR into the standard range H.264 needs (it has no zscale filter). Choose H.265, AV1 or VP9, which keep it HDR.',
        ),
      );
      expect(plan(media(), {}, '.mp4', MIB, homebrew).video).toMatchObject({ codec: 'h264' });
      expect(
        plan(media({ video: video(HDR_STREAM) }), { format: 'mp4-h265' }, '.mp4', MIB, homebrew)
          .video,
      ).toMatchObject({ codec: 'hevc', tonemap: false });
    });

    it('keeps the format with another codec when "Same as original" cannot use its own', () => {
      const p = plan(
        media({ video: video({ codec: 'hevc' }) }),
        { format: 'keep' },
        '.mov',
        MIB,
        lacking('libx265'),
      );
      expect(p).toMatchObject({ container: 'mov', video: { codec: 'h264' } });
      expect(p.notes).toContain(
        'Made as H.264: this copy of ffmpeg cannot write H.265 (it has no libx265).',
      );
      expect(p.compressionOnly).toBe(false);

      // An AVI becomes MP4, as H.264 if it can, else the next codec MP4 takes.
      expect(
        plan(
          media({ video: video({ codec: 'mpeg4' }) }),
          { format: 'keep' },
          '.avi',
          MIB,
          lacking('libx264'),
        ).video,
      ).toMatchObject({ codec: 'hevc' });
    });

    it('skips H.264 for HDR when it could not keep the colours right', () => {
      const p = plan(
        media({ video: video(HDR_STREAM) }),
        { format: 'keep' },
        '.mp4',
        MIB,
        lacking('libx265', 'zscale'),
      );
      expect(p.video).toMatchObject({ codec: 'av1', tonemap: false });
      expect(p.notes).toContain(
        'Made as AV1: this copy of ffmpeg cannot write H.265 (it has no libx265).',
      );
    });

    it('refuses "Same as original" when the container takes nothing it can write', () => {
      expect(
        refusal(
          media({ video: video({ codec: 'hevc' }) }),
          { format: 'keep' },
          '.mov',
          MIB,
          lacking('libx264', 'libx265'),
        ).detail,
      ).toBe('This copy of ffmpeg cannot write H.265 (it has no libx265). Choose another format.');
    });

    it('refuses sound it would have to encode without the encoder, and only then', () => {
      const noOpus = lacking('libopus');
      expect(refusal(media(), { format: 'webm-vp9' }, '.mp4', MIB, noOpus)).toEqual(
        missing(
          'This copy of ffmpeg cannot write Opus sound (it has no libopus), which WebM needs. Choose an MP4 format, or set Sound to Remove.',
        ),
      );
      expect(
        plan(media(), { format: 'webm-vp9', audio: 'remove' }, '.mp4', MIB, noOpus).audio,
      ).toEqual({ mode: 'none' });
      // Opus already: copied, so no encoder is needed.
      const opus = media({ audio: [sound({ codec: 'opus', bitRate: 128_000 })] });
      expect(plan(opus, { format: 'webm-vp9' }, '.webm', MIB, noOpus).audio.mode).toBe('copy');

      expect(refusal(media(), { audio: 'smaller' }, '.mp4', MIB, lacking('aac')).detail).toBe(
        'This copy of ffmpeg cannot write AAC sound (it has no aac encoder). Set Sound to Remove, or choose a WebM format.',
      );
    });

    it('needs no encoder at all to copy', () => {
      expect(plan(media(), { quality: 'copy' }, '.mov', MIB, []).video).toMatchObject({
        mode: 'copy',
      });
    });

    it('assumes everything when what the copy has is not known', () => {
      expect(plan(media({ video: video(HDR_STREAM) }), {}, '.mp4', MIB, null).video).toMatchObject({
        codec: 'h264',
        tonemap: true,
      });
    });
  });

  describe('sound', () => {
    it('copies sound that already fits', () => {
      expect(plan(media()).audio).toMatchObject({ mode: 'copy', bitrates: [192_000] });
    });

    it('makes it smaller only when it is not small already', () => {
      expect(plan(media(), { audio: 'smaller' }).audio).toMatchObject({
        mode: 'encode',
        codec: 'aac',
        bitrates: [128_000],
      });
      expect(
        plan(media({ audio: [sound({ bitRate: 96_000 })] }), { audio: 'smaller' }).audio.mode,
      ).toBe('copy');
      // A bitrate the file does not state is not known to be small.
      expect(
        plan(media({ audio: [sound({ bitRate: null })] }), { audio: 'smaller' }).audio.mode,
      ).toBe('encode');
    });

    it('uses Opus in WebM, in stereo at most', () => {
      const p = plan(
        media({
          audio: [sound({ channels: 6, bitRate: 448_000 }), sound({ index: 2, channels: 1 })],
        }),
        {
          format: 'webm-vp9',
        },
      );
      expect(p.audio).toEqual({
        mode: 'encode',
        codec: 'opus',
        streams: expect.any(Array),
        bitrates: [160_000, 64_000],
        downmix: [true, false],
      });
    });

    it('removes sound when asked, or when there is none', () => {
      expect(plan(media(), { audio: 'remove' }).audio).toEqual({ mode: 'none' });
      expect(plan(media({ audio: [] })).audio).toEqual({ mode: 'none' });
    });
  });

  describe('subtitles', () => {
    const withSubs = media({
      formatName: 'matroska,webm',
      subtitles: [
        { index: 2, codec: 'subrip', language: 'eng' },
        { index: 3, codec: 'ass', language: null },
      ],
    });

    it('carries them from MKV to MKV', () => {
      const p = plan(withSubs, { format: 'keep' }, '.mkv');
      expect(p.subtitles).toHaveLength(2);
      expect(p.notes).toEqual([]);
    });

    it('leaves them out, and says so, anywhere else', () => {
      const p = plan(withSubs, {}, '.mkv');
      expect(p.subtitles).toEqual([]);
      expect(p.notes).toContain('Subtitles were left out: only MKV to MKV keeps them.');
    });
  });

  describe('aiming at a size', () => {
    it('needs to know how long the video is', () => {
      expect(refusal(media({ duration: null }), { quality: 'size' })).toMatchObject({
        status: 'failed',
        code: 'unsupported',
      });
    });

    it('makes no copy of a file already under the size', () => {
      expect(refusal(media(), { quality: 'size', targetMB: 25 }, '.mp4', 10 * MIB)).toEqual({
        status: 'skipped',
        code: 'not-smaller',
        detail: 'Already under 25.0 MB. No copy saved.',
      });
      // A different codec is worth making even when the original is small.
      expect(
        planVideo(media(), opts({ quality: 'size', format: 'mp4-h265' }), '.mp4', 10 * MIB).ok,
      ).toBe(true);
    });

    it('says how large a size the video needs when the target is too small', () => {
      expect(refusal(media({ duration: 3600 }), { quality: 'size', targetMB: 1 })).toEqual({
        status: 'skipped',
        code: 'target-too-small',
        detail: '1.00 MB is too small for 1:00:00 of video. It needs at least 108 MB.',
      });
    });

    it('shares the size between sound and picture', () => {
      const p = plan(media({ duration: 100, video: video({ bitRate: null }), bitRate: null }), {
        quality: 'size',
        targetMB: 30,
        maxSide: 1080,
      });
      // 4% of the size is left to the container; the sound is copied at its 192 kb/s.
      const budget = Math.floor((30 * MIB * 8 * 0.96) / 100 - 192_000);
      expect(p).toMatchObject({
        targetBytes: 30 * MIB,
        audio: { mode: 'copy' },
        video: { crf: null, bitrate: budget },
      });
      expect(p.summary).toBe('H.264, 1920×1080, aimed at 30.0 MB.');
      expect(p.notes).toEqual([]);
    });

    it('never spends more bits than the original', () => {
      const p = plan(media({ duration: 100, video: video({ bitRate: 500_000 }) }), {
        quality: 'size',
        format: 'mp4-h265',
      });
      expect(p.video).toMatchObject({ bitrate: 500_000 });
      // Without a picture bitrate, the file's own minus its sound.
      const q = plan(
        media({ duration: 100, bitRate: 1_000_000, video: video({ bitRate: null }) }),
        {
          quality: 'size',
          format: 'mp4-h265',
        },
      );
      expect(q.video).toMatchObject({ bitrate: 808_000 });
    });

    it('scales a long video down so it stays sharp', () => {
      const p = plan(media({ duration: 600, video: video({ bitRate: null }), bitRate: null }), {
        quality: 'size',
        targetMB: 25,
        audio: 'remove',
      });
      expect(p.video).toMatchObject({ width: 640, height: 360 });
      expect(p.notes).toContain('Scaled down to stay sharp at this size.');
    });

    it('leaves a cap that is already small enough alone', () => {
      const p = plan(media({ duration: 1200, video: video({ bitRate: null }), bitRate: null }), {
        quality: 'size',
        targetMB: 25,
        audio: 'remove',
        maxSide: 240,
      });
      expect(p.video).toMatchObject({ width: 426, height: 240 });
      expect(p.notes).not.toContain('Scaled down to stay sharp at this size.');
    });
  });
});

describe('MOV and MKV', () => {
  const input = 'C:\\videos\\holiday clip.mp4';
  const output = 'D:\\out\\holiday clip.partial';

  it('writes MOV with H.264 or H.265 and AAC, the index at the front, H.265 tagged hvc1', () => {
    const h264 = plan(media({ audio: [sound({ bitRate: null })] }), {
      format: 'mov-h264',
      audio: 'smaller',
    });
    expect(h264).toMatchObject({
      container: 'mov',
      video: { mode: 'encode', codec: 'h264' },
      audio: { mode: 'encode', codec: 'aac' },
    });
    const args = buildArgs(h264, input, output);
    expect(after(args, '-c:v')).toBe('libx264');
    expect(after(args, '-c:a')).toBe('aac');
    expect(after(args, '-movflags')).toBe('+faststart');
    expect(args).not.toContain('-tag:v');
    expect(args.slice(-3)).toEqual(['-f', 'mov', `file:${resolve(output)}`]);

    const h265 = buildArgs(plan(media(), { format: 'mov-h265' }), input, output);
    expect(after(h265, '-c:v')).toBe('libx265');
    expect(after(h265, '-tag:v')).toBe('hvc1');
    expect(after(h265, '-movflags')).toBe('+faststart');
  });

  it('writes MKV with AAC beside H.264 and H.265, and Opus beside VP9 and AV1', () => {
    const surround = media({ audio: [sound({ channels: 6, bitRate: null, layout: '5.1' })] });
    const cases = [
      ['mkv-h264', 'h264', 'aac', 'libx264'],
      ['mkv-h265', 'hevc', 'aac', 'libx265'],
      ['mkv-av1', 'av1', 'opus', 'libsvtav1'],
      ['mkv-vp9', 'vp9', 'opus', 'libvpx-vp9'],
    ] as const;
    for (const [format, codec, soundCodec, encoder] of cases) {
      const p = plan(surround, { format, audio: 'smaller' });
      expect(p).toMatchObject({
        container: 'mkv',
        video: { codec },
        audio: { mode: 'encode', codec: soundCodec, downmix: [soundCodec === 'opus'] },
      });
      const args = buildArgs(p, input, output);
      expect(after(args, '-c:v')).toBe(encoder);
      expect(args).not.toContain('-movflags');
      expect(args).not.toContain('-tag:v');
      expect(args.at(-2)).toBe('matroska');
    }
  });

  it('strips location and the rest of the metadata from both', () => {
    for (const format of ['mov-h264', 'mkv-h265'] as const) {
      const args = buildArgs(
        plan(media({ audio: [sound({ language: 'eng' })] }), { format }),
        input,
        output,
      );
      expect(after(args, '-map_metadata')).toBe('-1');
      expect(after(args, '-metadata:s:a:0')).toBe('language=eng');
      expect(args).toContain('-dn');
    }
  });

  it('copies into MKV whatever the file has, and into MOV only what MOV holds', () => {
    const mpeg2 = media({
      video: video({ codec: 'mpeg2video' }),
      audio: [sound({ codec: 'mp2' })],
    });
    expect(plan(mpeg2, { format: 'mkv-h264', quality: 'copy' }, '.mpg')).toMatchObject({
      container: 'mkv',
      video: { mode: 'copy', codec: 'mpeg2video' },
      audio: { mode: 'copy' },
      summary: 'Copied without re-encoding.',
    });

    const vp9 = plan(
      media({ video: video({ codec: 'vp9' }), audio: [sound({ codec: 'opus' })] }),
      { format: 'mov-h264', quality: 'copy' },
      '.webm',
    );
    expect(vp9).toMatchObject({ video: { mode: 'encode', codec: 'h264' } });
    expect(vp9.notes[0]).toBe(
      'Its VP9 video cannot go into MOV as it is, so it was re-encoded at high quality.',
    );

    const hevc = plan(
      media({ video: video({ codec: 'hevc' }) }),
      { format: 'mov-h265', quality: 'copy' },
      '.mkv',
    );
    expect(hevc.video).toEqual({ mode: 'copy', codec: 'hevc', tag: 'hvc1' });
  });

  it('gives MKV the other sound when this ffmpeg lacks the usual one', () => {
    const noOpus = plan(
      media(),
      { format: 'mkv-vp9', audio: 'smaller' },
      '.mp4',
      MIB,
      lacking('libopus'),
    );
    expect(noOpus.audio).toMatchObject({ mode: 'encode', codec: 'aac' });
    expect(noOpus.notes).toContain(
      'Sound made as AAC: this copy of ffmpeg cannot write Opus (it has no libopus).',
    );

    const noAac = plan(
      media(),
      { format: 'mkv-h264', audio: 'smaller' },
      '.mp4',
      MIB,
      lacking('aac'),
    );
    expect(noAac.audio).toMatchObject({ mode: 'encode', codec: 'opus' });
    expect(noAac.notes).toContain(
      'Sound made as Opus: this copy of ffmpeg cannot write AAC (it has no aac).',
    );

    // Sound that is copied needs neither, and gets no note.
    const kept = plan(media(), { format: 'mkv-vp9' }, '.mp4', MIB, lacking('libopus'));
    expect(kept.audio.mode).toBe('copy');
    expect(kept.notes).toEqual([]);

    expect(
      refusal(
        media(),
        { format: 'mkv-h264', audio: 'smaller' },
        '.mp4',
        MIB,
        lacking('aac', 'libopus'),
      ),
    ).toEqual({
      status: 'failed',
      code: 'encoder-missing',
      detail:
        'This copy of ffmpeg cannot write AAC or Opus sound (it has neither aac nor libopus). Set Sound to Remove.',
    });
  });

  it('greys out a MOV or MKV format whose encoder is missing, and warns about sound', () => {
    expect(formatUnavailable('mov-h265', lacking('libx265'))).toBe(
      'This copy of ffmpeg cannot write H.265 (it has no libx265). Choose another format.',
    );
    expect(formatUnavailable('mkv-vp9', lacking('libvpx-vp9'))).toMatch(/cannot write VP9/);
    expect(formatUnavailable('mkv-av1', lacking('libx265'))).toBeNull();
    expect(formatUnavailable('mov-h264', null)).toBeNull();

    expect(soundCaveat({ format: 'mkv-vp9', audio: 'keep' }, lacking('libopus'))).toBeNull();
    expect(soundCaveat({ format: 'mkv-h264', audio: 'keep' }, lacking('aac'))).toBeNull();
    expect(soundCaveat({ format: 'mkv-h264', audio: 'keep' }, lacking('aac', 'libopus'))).toMatch(
      /cannot write AAC or Opus sound, so MKV can only copy/,
    );
    expect(soundCaveat({ format: 'mov-h264', audio: 'smaller' }, lacking('aac'))).toMatch(
      /sound MOV cannot hold/,
    );
  });

  it('names the copy .mov or .mkv and knows each format’s codec and container', () => {
    expect(videoOutputExt('.mp4', 'mov-h265')).toBe('.mov');
    expect(videoOutputExt('.avi', 'mkv-av1')).toBe('.mkv');
    expect(codecOfFormat('mov-h264')).toBe('h264');
    expect(codecOfFormat('mkv-h265')).toBe('hevc');
    expect(codecOfFormat('mkv-vp9')).toBe('vp9');
    expect(containerOfFormat('mkv-vp9')).toBe('mkv');
    expect(containerOfFormat('webm-av1')).toBe('webm');
    expect(preferredSound('mkv', 'vp8')).toBe('opus');
    expect(preferredSound('mov', 'h264')).toBe('aac');
  });
});

describe('the ffmpeg command line', () => {
  const input = 'C:\\videos\\holiday clip.mov';
  const output = 'D:\\out\\holiday clip.mp4.partial';

  it('guards the input before opening it and names both files as plain files', () => {
    const args = buildArgs(plan(media(), { trimStart: 2, trimEnd: 7 }, '.mov'), input, output);
    const ss = args.indexOf('-ss');
    const whitelist = args.indexOf('-format_whitelist');
    const i = args.indexOf('-i');
    expect(ss).toBeGreaterThan(-1);
    expect(ss).toBeLessThan(whitelist);
    expect(whitelist).toBeLessThan(i);
    expect(after(args, '-format_whitelist')).toBe(DEMUXER_WHITELIST);
    expect(after(args, '-protocol_whitelist')).toBe('file');
    expect(after(args, '-i')).toBe(`file:${resolve(input)}`);
    expect(args.indexOf('-t')).toBeGreaterThan(i);
    expect(after(args, '-ss')).toBe('2.000');
    expect(after(args, '-t')).toBe('5.000');
    expect(args.slice(-3)).toEqual(['-f', 'mp4', `file:${resolve(output)}`]);
    expect(args.slice(0, 8)).toEqual([
      '-hide_banner',
      '-nostdin',
      '-v',
      'error',
      '-nostats',
      '-progress',
      'pipe:1',
      '-y',
    ]);
  });

  it('maps the picture, then each sound track, and drops data streams', () => {
    const args = buildArgs(
      plan(
        media({ video: video({ index: 1 }), audio: [sound({ index: 0 }), sound({ index: 3 })] }),
      ),
      input,
      output,
    );
    const maps = args.flatMap((arg, i) => (arg === '-map' ? [args[i + 1]] : []));
    expect(maps).toEqual(['0:1', '0:0', '0:3']);
    expect(args).toContain('-dn');
    expect(args).toContain('-sn');
  });

  it('encodes at constant quality, with VP9 in its true constant-quality mode', () => {
    const h264 = buildArgs(plan(media()), input, output);
    expect(after(h264, '-c:v')).toBe('libx264');
    expect(after(h264, '-crf')).toBe('23');
    expect(h264).not.toContain('-b:v');

    const vp9 = buildArgs(plan(media(), { format: 'webm-vp9' }), input, output);
    expect(after(vp9, '-c:v')).toBe('libvpx-vp9');
    expect(after(vp9, '-b:v')).toBe('0');
    expect(vp9.at(-2)).toBe('webm');
    expect(vp9).not.toContain('-movflags');
  });

  it('tags H.265 in MP4 and MOV for Apple players', () => {
    expect(after(buildArgs(plan(media(), { format: 'mp4-h265' }), input, output), '-tag:v')).toBe(
      'hvc1',
    );
    const mkv = buildArgs(
      plan(media({ video: video({ codec: 'hevc' }) }), { format: 'keep' }, '.mkv'),
      input,
      output,
    );
    expect(mkv).not.toContain('-tag:v');
    expect(mkv.at(-2)).toBe('matroska');
  });

  it('filters, then sets the pixel format and, after tone mapping, the colour', () => {
    const hdr = plan(
      media({
        video: video({
          transfer: 'smpte2084',
          primaries: 'bt2020',
          matrix: 'bt2020nc',
          bitDepth: 10,
        }),
      }),
      { maxSide: 720 },
    );
    const a = buildArgs(hdr, input, output);
    expect(after(a, '-vf')).toMatch(/^scale=1280:720,zscale=tin=smpte2084:/);
    expect(after(a, '-pix_fmt')).toBe('yuv420p');
    expect(after(a, '-color_trc')).toBe('bt709');
  });

  it('runs pass 1 for the encoder only, with nothing written', () => {
    const p = plan(media({ duration: 100 }), { quality: 'size' });
    const first = buildArgs(p, input, output, {
      pass: 1,
      logPrefix: 'C:\\tmp\\fu-video-x\\pass',
      bitrate: 400_000,
    });
    expect(first.slice(-6)).toEqual(['-an', '-sn', '-dn', '-f', 'null', '-']);
    expect(after(first, '-pass')).toBe('1');
    expect(after(first, '-b:v')).toBe('400000');
    expect(after(first, '-passlogfile')).toBe('C:\\tmp\\fu-video-x\\pass');
    expect(first.filter((arg) => arg === '-map')).toHaveLength(1);
    expect(first).not.toContain('-crf');

    const second = buildArgs(p, input, output, {
      pass: 2,
      logPrefix: 'C:\\tmp\\fu-video-x\\pass',
      bitrate: 400_000,
    });
    expect(after(second, '-pass')).toBe('2');
    expect(second.filter((arg) => arg === '-map')).toHaveLength(2);
    expect(second.slice(-3)).toEqual(['-f', 'mp4', `file:${resolve(output)}`]);
  });

  it('strips metadata but keeps each track’s language', () => {
    const p = plan(
      media({
        audio: [
          sound({ language: 'eng' }),
          sound({ index: 2, language: null }),
          sound({ index: 3, language: 'deu' }),
        ],
      }),
    );
    const a = buildArgs(p, input, output);
    expect(after(a, '-map_metadata')).toBe('-1');
    expect(after(a, '-metadata:s:a:0')).toBe('language=eng');
    expect(a).not.toContain('-metadata:s:a:1');
    expect(after(a, '-metadata:s:a:2')).toBe('language=deu');
    expect(after(a, '-movflags')).toBe('+faststart');
  });

  it('keeps metadata when asked', () => {
    const a = buildArgs(plan(media(), { keepMetadata: true }), input, output);
    expect(a).not.toContain('-map_metadata');
    expect(after(a, '-movflags')).toBe('+faststart+use_metadata_tags');
  });

  it('copies streams, shifting a copied cut to start at zero', () => {
    const a = buildArgs(plan(media(), { quality: 'copy', trimStart: 4 }, '.mov'), input, output);
    expect(after(a, '-c:v')).toBe('copy');
    expect(after(a, '-c:a')).toBe('copy');
    expect(after(a, '-avoid_negative_ts')).toBe('make_zero');
    expect(buildArgs(plan(media(), { quality: 'copy' }, '.mov'), input, output)).not.toContain(
      '-avoid_negative_ts',
    );
  });

  it('sets each sound track’s bitrate and mixes Opus down to stereo', () => {
    const a = buildArgs(
      plan(media({ audio: [sound({ channels: 6 }), sound({ index: 2, channels: 2 })] }), {
        format: 'webm-av1',
      }),
      input,
      output,
    );
    expect(after(a, '-c:a')).toBe('libopus');
    expect(after(a, '-b:a:0')).toBe('160000');
    expect(after(a, '-b:a:1')).toBe('160000');
    expect(after(a, '-ac:a:0')).toBe('2');
    expect(a).not.toContain('-ac:a:1');
  });

  it('carries MKV subtitles and their fonts', () => {
    const p = plan(
      media({ subtitles: [{ index: 2, codec: 'ass', language: 'fra' }] }),
      { format: 'keep' },
      '.mkv',
    );
    const a = buildArgs(p, input, output);
    const maps = a.flatMap((arg, i) => (arg === '-map' ? [a[i + 1]] : []));
    expect(maps).toEqual(['0:0', '0:1', '0:2', '0:t?']);
    expect(after(a, '-c:s')).toBe('copy');
    expect(after(a, '-c:t')).toBe('copy');
    expect(after(a, '-metadata:s:s:0')).toBe('language=fra');
  });

  it('writes no sound when it is removed', () => {
    const a = buildArgs(plan(media(), { audio: 'remove' }), input, output);
    expect(a).toContain('-an');
    expect(a).not.toContain('-c:a');
  });
});

describe('reading progress', () => {
  it('reads microseconds from lines split across chunks, and ignores the rest', () => {
    const seen: number[] = [];
    const reader = new ProgressReader((seconds) => seen.push(seconds));
    reader.push('frame=10\nout_time_us=N/A\nout_time_us=1500');
    reader.push(Buffer.from('000\r\nprogress=continue\nout_time_us=3000000\nout_time_us=4'));
    expect(seen).toEqual([1.5, 3]);
    reader.push('000000\n');
    expect(seen).toEqual([1.5, 3, 4]);
  });
});

describe('explaining a failure', () => {
  it.each([
    ['av_interleaved_write_frame(): No space left on device', 'write-error', 'The disk is full.'],
    [
      "Unknown encoder 'libsvtav1'\nError opening output files: Encoder not found",
      'encoder-missing',
      'This copy of ffmpeg cannot write AV1 (it has no libsvtav1). Choose another format.',
    ],
    [
      "Unknown encoder 'libopus'",
      'encoder-missing',
      'This copy of ffmpeg cannot write Opus sound (it has no libopus). Choose another format.',
    ],
    [
      "Unknown encoder 'libfancy'",
      'encoder-missing',
      'This copy of ffmpeg lacks the libfancy encoder these settings need. Choose another format.',
    ],
    [
      "No such filter: 'zscale'",
      'encoder-missing',
      'This copy of ffmpeg cannot turn HDR into standard range (it has no zscale filter). Choose H.265, AV1 or VP9, which keep it HDR.',
    ],
    [
      "No such filter: 'setsar'",
      'encoder-missing',
      'This copy of ffmpeg lacks the "setsar" filter these settings need.',
    ],
    [
      'file:C:\\a.mp4: Invalid data found when processing input',
      'read-error',
      'This file is damaged, or is not really a video.',
    ],
    [
      '[mov,mp4] moov atom not found',
      'read-error',
      'This file is damaged, or is not really a video.',
    ],
    [
      "Format hls is not on whitelist 'mov,matroska'",
      'read-error',
      'This file is damaged, or is not really a video.',
    ],
    [
      'D:\\out\\a.mp4: Permission denied',
      'write-error',
      'The copy could not be written: permission denied.',
    ],
  ])('%s', (stderr, code, detail) => {
    expect(explainFailure(stderr)).toEqual({ status: 'failed', code, detail });
  });

  it('quotes the last real line otherwise, without the AV1 encoder’s chatter', () => {
    expect(explainFailure('Something broke\nSvt[info]: SVT [config]: preset 7\n\n')).toEqual({
      status: 'failed',
      code: 'engine-crashed',
      detail: 'ffmpeg stopped with an error: Something broke',
    });
    expect(explainFailure('')).toMatchObject({ detail: 'ffmpeg stopped with an error.' });
    expect(explainFailure('x'.repeat(500)).detail).toHaveLength(
      'ffmpeg stopped with an error: '.length + 198,
    );
  });
});

describe('what a copy of ffmpeg can do', () => {
  // As ffmpeg 9.1 prints them, cut short: the header, the legend, some entries.
  const ENCODERS = [
    'Encoders:',
    ' V..... = Video',
    ' A..... = Audio',
    ' ..X... = Codec is experimental',
    ' ------',
    ' V..... libsvtav1            SVT-AV1(Scalable Video Technology for AV1) encoder (codec av1)',
    ' V....D libx264rgb           libx264 H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10 RGB (codec h264)',
    ' V....D libx265              libx265 H.265 / HEVC (codec hevc)',
    ' V....D libvpx-vp9           libvpx VP9 (codec vp9)',
    ' A....D aac                  AAC (Advanced Audio Coding)',
    ' A....D libopus              libopus Opus (codec opus)',
    ' A....D libmp3lame           libmp3lame MP3 (MPEG audio layer 3) (codec mp3)',
  ].join('\r\n');
  const FILTERS = [
    'Filters:',
    '  T.. = Timeline support',
    '  A = Audio input/output',
    '  | = Source or sink filter',
    '  ------',
    ' TS aap               AA->A      Apply Affine Projection algorithm to first audio stream.',
    ' .S tonemap           V->V       Conversion to/from different dynamic ranges.',
    // An older ffmpeg's three flags.
    ' ..C zscale            V->V       Apply resizing, colorspace and bit depth conversion.',
  ].join('\n');

  it('reads the encoders and filters the tools use, and nothing else', () => {
    // libx264rgb is not libx264.
    expect(parseFfmpegFeatures([ENCODERS, FILTERS])).toEqual([
      'libx265',
      'libsvtav1',
      'libvpx-vp9',
      'aac',
      'libopus',
      'zscale',
      'tonemap',
      'libmp3lame',
    ]);
    expect(parseFfmpegFeatures([ENCODERS, 'Filters:\n ... nullsink   V->|  Do nothing.'])).toEqual([
      'libx265',
      'libsvtav1',
      'libvpx-vp9',
      'aac',
      'libopus',
      'libmp3lame',
    ]);
  });

  it('knows nothing from an answer that lists nothing', () => {
    expect(parseFfmpegFeatures([])).toBeNull();
    expect(parseFfmpegFeatures([ENCODERS, "Unrecognized option 'filters'."])).toBeNull();
    expect(parseFfmpegFeatures(['Encoders:\n ------\n', FILTERS])).toBeNull();
  });

  it('says what is missing, and nothing when it is not known', () => {
    expect(missingFeatures(['libx264'], ['libx264', 'zscale'])).toEqual(['zscale']);
    expect(missingFeatures(null, ['libx264'])).toEqual([]);
  });

  it('greys out a format only when its encoder is known to be missing', () => {
    expect(formatUnavailable('webm-av1', lacking('libsvtav1'))).toBe(
      'This copy of ffmpeg cannot write AV1 (it has no libsvtav1). Choose another format.',
    );
    expect(formatUnavailable('mp4-h264', lacking('libsvtav1'))).toBeNull();
    expect(formatUnavailable('keep', [])).toBeNull();
    expect(formatUnavailable('mp4-av1', null)).toBeNull();
  });

  it('warns about sound it could only copy', () => {
    expect(soundCaveat({ format: 'webm-vp9', audio: 'keep' }, lacking('libopus'))).toMatch(
      /cannot write Opus sound/,
    );
    expect(soundCaveat({ format: 'webm-vp9', audio: 'remove' }, lacking('libopus'))).toBeNull();
    expect(soundCaveat({ format: 'mp4-h264', audio: 'smaller' }, lacking('aac'))).toMatch(
      /cannot write AAC sound/,
    );
    expect(soundCaveat({ format: 'keep', audio: 'keep' }, [])).toBeNull();
    expect(soundCaveat({ format: 'webm-av1', audio: 'keep' }, null)).toBeNull();
  });

  it('describes a copy in the tool’s terms', () => {
    expect(describeFfmpegFeatures(FFMPEG_FEATURES)).toEqual({
      can: ['H.264', 'H.265', 'AV1', 'VP9', 'AAC sound', 'Opus sound', 'HDR video as H.264', 'MP3'],
      cannot: [],
    });
    expect(describeFfmpegFeatures(VIDEO_FEATURES).cannot).toEqual(['MP3 (no libmp3lame)']);
    // Homebrew's plain ffmpeg.
    expect(describeFfmpegFeatures(lacking('zscale')).cannot).toEqual([
      'HDR video as H.264 (no zscale)',
    ]);
    expect(describeFfmpegFeatures([]).cannot).toContain(
      'HDR video as H.264 (no zscale or tonemap)',
    );
  });
});

describe('the Video manifest', () => {
  it('names the copy after the format', () => {
    expect(videoOutputExt('.MOV', 'keep')).toBe('.mov');
    expect(videoOutputExt('.m4v', 'keep')).toBe('.m4v');
    expect(videoOutputExt('.avi', 'keep')).toBe('.mp4');
    expect(videoOutputExt('.mkv', 'mp4-av1')).toBe('.mp4');
    expect(videoOutputExt('.mp4', 'webm-av1')).toBe('.webm');
    expect(videoOutputExt('.mov', 'webm-vp9')).toBe('.webm');
    expect(videoManifest.outputExt('.wmv', videoManifest.defaults)).toBe('.mp4');
  });

  it('knows which containers it writes and which codec each format means', () => {
    expect(containerOfExt('.M4V')).toBe('mp4');
    expect(containerOfExt('.avi')).toBeNull();
    expect(codecOfFormat('keep')).toBeNull();
    expect(codecOfFormat('mp4-h265')).toBe('hevc');
    expect(codecOfFormat('webm-av1')).toBe('av1');
  });

  it('takes no TypeScript files', () => {
    expect(videoManifest.accepts).not.toContain('.ts');
    expect(videoManifest.accepts).toContain('.mts');
  });

  it('writes and reads points in time', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(90)).toBe('1:30');
    expect(formatClock(3725.5)).toBe('1:02:05.5');
    expect(formatClock(59.96)).toBe('1:00');
    expect(parseClock('90')).toBe(90);
    expect(parseClock(' 1:30 ')).toBe(90);
    expect(parseClock('1:02:05')).toBe(3725);
    expect(parseClock('12,5')).toBe(12.5);
    for (const bad of ['', 'abc', '-5', '1:60', '1:60:00', '1:2:3:4', '2000000']) {
      expect(parseClock(bad)).toBeNull();
    }
    for (const value of [0, 7.5, 90, 3725.5]) expect(parseClock(formatClock(value))).toBe(value);
  });

  it('refuses settings that contradict each other', () => {
    const validate = (over: Partial<VideoOptions>) => videoManifest.validate?.(opts(over)) ?? null;
    expect(validate({ quality: 'copy', crop: '9:16' })).toMatch(/cannot crop or resize/);
    expect(validate({ quality: 'copy', maxSide: 720 })).toMatch(/cannot crop or resize/);
    expect(validate({ trimStart: 10, trimEnd: 10 })).toBe(
      'The end of the cut must come after its start.',
    );
    expect(validate({ trimStart: 10, trimEnd: 20 })).toBeNull();
    expect(validate({ trimEnd: 5 })).toBeNull();
  });

  it('offers presets that are all valid', () => {
    expect(VIDEO_PRESETS.map((preset) => preset.id)).toEqual([
      'smaller',
      'max-25mb',
      'vertical',
      'archive',
      'web-av1',
      'container',
    ]);
    for (const preset of VIDEO_PRESETS) {
      expect(videoManifest.optionsSchema.safeParse(preset.options).success, preset.id).toBe(true);
      expect(videoManifest.validate?.(preset.options) ?? null, preset.id).toBeNull();
    }
    expect(videoManifest.defaults).toEqual(VIDEO_PRESETS[0]!.options);
  });

  it('rejects options outside their ranges', () => {
    const parse = (over: object) =>
      videoManifest.optionsSchema.safeParse({ ...videoManifest.defaults, ...over }).success;
    expect(parse({ maxSide: 100 })).toBe(false);
    expect(parse({ maxSide: 721.5 })).toBe(false);
    expect(parse({ targetMB: 0 })).toBe(false);
    expect(parse({ trimStart: -1 })).toBe(false);
    expect(parse({ trimEnd: 0 })).toBe(false);
    expect(parse({ format: 'avi-xvid' })).toBe(false);
    expect(parse({ extra: true })).toBe(false);
  });
});
