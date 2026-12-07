import type { ReactNode } from 'react';
import {
  formatClock,
  formatUnavailable,
  parseClock,
  soundCaveat,
  VIDEO_PRESETS,
  type VideoAudio,
  type VideoCodecFormat,
  type VideoCrop,
  type VideoFormat,
  type VideoOptions,
  type VideoQuality,
} from '@shared/tools/video';
import { Checkbox, Field, NumberField, Select, TextField } from '../../components/ui';
import { deepEqual } from '../../lib/deep-equal';

/** The formats that encode the picture, grouped by container, as the menus list them. */
export const CODEC_FORMATS: ReadonlyArray<{ value: VideoCodecFormat; label: string }> = [
  { value: 'mp4-h264', label: 'MP4 · H.264' },
  { value: 'mp4-h265', label: 'MP4 · H.265 (HEVC)' },
  { value: 'mp4-av1', label: 'MP4 · AV1' },
  { value: 'mov-h264', label: 'MOV · H.264' },
  { value: 'mov-h265', label: 'MOV · H.265 (HEVC)' },
  { value: 'mkv-h264', label: 'MKV · H.264' },
  { value: 'mkv-h265', label: 'MKV · H.265 (HEVC)' },
  { value: 'mkv-av1', label: 'MKV · AV1' },
  { value: 'mkv-vp9', label: 'MKV · VP9' },
  { value: 'webm-vp9', label: 'WebM · VP9' },
  { value: 'webm-av1', label: 'WebM · AV1' },
];

const FORMATS: ReadonlyArray<{ value: VideoFormat; label: string }> = [
  { value: 'keep', label: 'Same as original' },
  ...CODEC_FORMATS,
];

/** Added to a choice this copy of ffmpeg cannot carry out. */
export const NOT_HERE = ' (not in this ffmpeg)';

/** Menu entries for formats, with those this copy of ffmpeg cannot write greyed out. */
export function formatChoices<F extends VideoFormat>(
  list: ReadonlyArray<{ value: F; label: string }>,
  features: readonly string[] | null,
): Array<{ value: F; label: string; disabled: boolean }> {
  return list.map(({ value, label }) =>
    formatUnavailable(value, features) !== null
      ? { value, label: label + NOT_HERE, disabled: true }
      : { value, label, disabled: false },
  );
}

/** What each format that encodes the picture is good for. */
export function codecFormatHint(format: VideoCodecFormat): string {
  switch (format) {
    case 'mp4-h264':
      return 'Plays on every phone, browser and TV.';
    case 'mp4-h265':
      return 'About half the size of H.264. Newer phones and computers play it; slower to make.';
    case 'mp4-av1':
      return 'Smallest at this quality and slowest to make. Recent devices only.';
    case 'mov-h264':
      return 'For Apple devices and video editors. Plays on every Mac, iPhone and iPad.';
    case 'mov-h265':
      return 'About half the size of H.264, for Apple devices and video editors.';
    case 'mkv-h264':
      return 'Plays in VLC and most computer players. Fewer phones and TVs open MKV.';
    case 'mkv-h265':
      return 'About half the size of H.264, for computer players such as VLC.';
    case 'mkv-av1':
      return 'Smallest at this quality, with Opus sound. Recent players only.';
    case 'mkv-vp9':
      return 'VP9 with Opus sound, for computer players such as VLC.';
    case 'webm-vp9':
      return 'For websites. Every current browser plays it.';
    case 'webm-av1':
      return 'Smallest files for websites. Current browsers only.';
  }
}

const QUALITIES: ReadonlyArray<{ value: VideoQuality; label: string }> = [
  { value: 'high', label: 'High' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'small', label: 'Small' },
  { value: 'size', label: 'Fit a file size' },
  { value: 'copy', label: 'Copy as is (no re-encoding)' },
];

const KEEP = 'keep';
const SIDES = [
  { value: KEEP, label: 'Keep size' },
  { value: '2160', label: 'At most 2160 (4K)' },
  { value: '1440', label: 'At most 1440' },
  { value: '1080', label: 'At most 1080 (Full HD)' },
  { value: '720', label: 'At most 720 (HD)' },
  { value: '480', label: 'At most 480' },
  { value: '360', label: 'At most 360' },
] as const;
type Side = (typeof SIDES)[number]['value'];

const CROPS: ReadonlyArray<{ value: VideoCrop; label: string }> = [
  { value: 'none', label: 'No crop' },
  { value: '16:9', label: '16:9 landscape' },
  { value: '9:16', label: '9:16 vertical' },
  { value: '1:1', label: '1:1 square' },
  { value: '4:5', label: '4:5 portrait' },
];

const AUDIO: ReadonlyArray<{ value: VideoAudio; label: string }> = [
  { value: 'keep', label: 'Keep' },
  { value: 'smaller', label: 'Smaller' },
  { value: 'remove', label: 'Remove' },
];

const CUSTOM = 'custom';

function formatHint(value: VideoOptions): string {
  if (value.quality === 'copy') {
    return value.format === 'keep'
      ? 'Each file keeps its format. Nothing is re-encoded.'
      : 'Copied as it is when the new container can hold it; otherwise re-encoded with this codec.';
  }
  return value.format === 'keep'
    ? 'Each file keeps its format and codec. AVI, WMV and the like become H.264 MP4.'
    : codecFormatHint(value.format);
}

function qualityHint(quality: VideoQuality): string {
  switch (quality) {
    case 'high':
      return 'Hard to tell from the original.';
    case 'balanced':
      return 'Much smaller; fine for sharing and watching.';
    case 'small':
      return 'Smallest; fine detail is lost.';
    case 'size':
      return 'Two passes aimed at the size. Long videos are scaled down to stay watchable.';
    case 'copy':
      return 'Fast and lossless: only the container, the cut and the metadata change.';
  }
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <div className="pt-1 text-[11.5px] font-medium uppercase tracking-wide text-muted">
        {label}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">{children}</div>
    </>
  );
}

const Hint = ({ children }: { children: ReactNode }) => (
  <span className="text-[12px] text-faint">{children}</span>
);

const Caution = ({ children }: { children: ReactNode }) => (
  <span role="note" className="text-[12px] font-medium text-warn">
    {children}
  </span>
);

const clockText = (seconds: number | null): string =>
  seconds === null ? '' : formatClock(seconds);
const clockValid = (text: string): boolean => text.trim() === '' || parseClock(text) !== null;
const clockValue = (text: string): number | null => (text.trim() === '' ? null : parseClock(text));

interface Props {
  value: VideoOptions;
  onChange(next: VideoOptions): void;
  /**
   * What the installed ffmpeg can do (see `parseFfmpegFeatures`); null when
   * that is not known, and then every choice is offered.
   */
  features: readonly string[] | null;
}

/** Format, quality, picture, cut and sound: each can be changed without the others. */
export function VideoOptionsPanel({ value, onChange, features }: Props) {
  const preset = VIDEO_PRESETS.find((candidate) => deepEqual(candidate.options, value));
  const patch = (changes: Partial<VideoOptions>): void => onChange({ ...value, ...changes });
  const copying = value.quality === 'copy';
  const unavailable = (format: VideoFormat): boolean =>
    formatUnavailable(format, features) !== null;
  const formats = formatChoices(FORMATS, features);
  const greyed = formats.some((format) => format.disabled);
  const cannot = formatUnavailable(value.format, features);
  const sound = soundCaveat(value, features);

  const setQuality = (quality: VideoQuality): void =>
    // Copying cannot touch the picture, so a crop or cap set earlier goes.
    patch(quality === 'copy' ? { quality, crop: 'none', maxSide: null } : { quality });

  return (
    <div className="grid grid-cols-[72px_minmax(0,1fr)] items-start gap-x-3 gap-y-2">
      <Row label="Preset">
        <Select
          label="Preset"
          value={preset?.id ?? CUSTOM}
          options={[
            ...VIDEO_PRESETS.map((p) =>
              unavailable(p.options.format)
                ? { value: p.id, label: p.label + NOT_HERE, disabled: true }
                : { value: p.id, label: p.label },
            ),
            ...(preset ? [] : [{ value: CUSTOM, label: 'Custom' }]),
          ]}
          onChange={(id) => {
            const chosen = VIDEO_PRESETS.find((p) => p.id === id);
            if (chosen) onChange(chosen.options);
          }}
        />
        <Hint>{preset?.description ?? 'Custom settings.'}</Hint>
      </Row>

      <Row label="Format">
        <Field label="Save as">
          <Select
            label="Output format"
            value={value.format}
            options={formats}
            onChange={(format) => patch({ format })}
          />
        </Field>
        {cannot ? <Caution>{cannot}</Caution> : <Hint>{formatHint(value)}</Hint>}
        {greyed && !cannot && (
          <Hint>Formats marked “not in this ffmpeg” need a fuller copy; see Add-Ons.</Hint>
        )}
        {sound && <Caution>{sound}</Caution>}
      </Row>

      <Row label="Quality">
        <Select label="Quality" value={value.quality} options={QUALITIES} onChange={setQuality} />
        {value.quality === 'size' && (
          <Field label="At most">
            <NumberField
              label="Target size in megabytes"
              value={value.targetMB}
              min={1}
              max={100_000}
              onCommit={(targetMB) => patch({ targetMB: targetMB ?? 25 })}
              className="w-20"
            />
            <span className="text-[12px] text-muted">MB</span>
          </Field>
        )}
        <Hint>{qualityHint(value.quality)}</Hint>
      </Row>

      <Row label="Picture">
        <Field label="Size">
          <Select<Side>
            label="Largest size (shorter side, in pixels)"
            value={value.maxSide === null ? KEEP : (String(value.maxSide) as Side)}
            options={SIDES}
            disabled={copying}
            onChange={(side) => patch({ maxSide: side === KEEP ? null : Number(side) })}
          />
        </Field>
        <Field label="Crop">
          <Select
            label="Crop to aspect ratio"
            value={value.crop}
            options={CROPS}
            disabled={copying}
            onChange={(crop) => patch({ crop })}
          />
        </Field>
        <Hint>
          {copying
            ? 'Copying keeps the picture as it is.'
            : 'Measured on the shorter side, so 1080 suits landscape and portrait alike. Never enlarged.'}
        </Hint>
      </Row>

      <Row label="Cut">
        <Field label="From">
          <TextField
            label="Start every copy at"
            value={clockText(value.trimStart)}
            validate={clockValid}
            placeholder="start"
            onCommit={(text) => patch({ trimStart: clockValue(text) })}
            className="w-24"
          />
        </Field>
        <Field label="To">
          <TextField
            label="End every copy at"
            value={clockText(value.trimEnd)}
            validate={clockValid}
            placeholder="end"
            onCommit={(text) => patch({ trimEnd: clockValue(text) })}
            className="w-24"
          />
        </Field>
        <Hint>The same cut for every file, as 1:30 or 90 seconds. Leave empty for all of it.</Hint>
      </Row>

      <Row label="Extras">
        <Field label="Sound">
          <Select
            label="Audio"
            value={value.audio}
            options={AUDIO}
            onChange={(audio) => patch({ audio })}
          />
        </Field>
        <Checkbox
          checked={!value.keepMetadata}
          onChange={(strip) => patch({ keepMetadata: !strip })}
        >
          Remove metadata (location, dates, camera)
        </Checkbox>
      </Row>
    </div>
  );
}
