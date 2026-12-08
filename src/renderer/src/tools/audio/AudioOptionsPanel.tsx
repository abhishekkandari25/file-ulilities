import type { ReactNode } from 'react';
import {
  AUDIO_BITRATE,
  AUDIO_FORMAT_LABEL,
  AUDIO_FORMATS,
  audioFormatUnavailable,
  LOUDNESS_TARGET,
  type AudioFormat,
  type AudioOptions,
  type AudioQuality,
} from '@shared/tools/audio';
import { formatClock, parseClock } from '@shared/tools/video';
import { Checkbox, Field, Select, TextField } from '../../components/ui';

const QUALITY_WORD: Record<AudioQuality, string> = {
  small: 'Small',
  standard: 'Standard',
  high: 'High',
};

function formatHint(format: AudioFormat): string {
  switch (format) {
    case 'mp3':
      return 'Plays on everything.';
    case 'wav':
      return 'Uncompressed 16-bit, for editing. About ten times the size of an MP3.';
    case 'm4a':
      return 'AAC: a little smaller than MP3 at the same quality. Plays on phones and most players.';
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

/** Added to a choice this copy of ffmpeg cannot carry out. */
const NOT_HERE = ' (not in this ffmpeg)';

const clockText = (seconds: number | null): string =>
  seconds === null ? '' : formatClock(seconds);
const clockValid = (text: string): boolean => text.trim() === '' || parseClock(text) !== null;
const clockValue = (text: string): number | null => (text.trim() === '' ? null : parseClock(text));

interface Props {
  value: AudioOptions;
  onChange(next: AudioOptions): void;
  /** What the installed ffmpeg can do; null when not known, and then every format is offered. */
  features: readonly string[] | null;
}

/** Format, quality, cut and loudness: each can be changed without the others. */
export function AudioOptionsPanel({ value, onChange, features }: Props) {
  const patch = (changes: Partial<AudioOptions>): void => onChange({ ...value, ...changes });
  const formats = AUDIO_FORMATS.map((format) =>
    audioFormatUnavailable(format, features) !== null
      ? { value: format, label: AUDIO_FORMAT_LABEL[format] + NOT_HERE, disabled: true }
      : { value: format, label: AUDIO_FORMAT_LABEL[format], disabled: false },
  );
  const greyed = formats.some((format) => format.disabled);
  const cannot = audioFormatUnavailable(value.format, features);
  const wav = value.format === 'wav';
  const rates = value.format === 'wav' ? null : AUDIO_BITRATE[value.format];

  return (
    <div className="grid grid-cols-[72px_minmax(0,1fr)] items-start gap-x-3 gap-y-2">
      <Row label="Format">
        <Field label="Save as">
          <Select
            label="Output format"
            value={value.format}
            options={formats}
            onChange={(format) => patch({ format })}
          />
        </Field>
        {cannot ? <Caution>{cannot}</Caution> : <Hint>{formatHint(value.format)}</Hint>}
        {greyed && !cannot && (
          <Hint>Formats marked “not in this ffmpeg” need a fuller copy; see Add-Ons.</Hint>
        )}
      </Row>

      <Row label="Quality">
        <Select<AudioQuality>
          label="Quality"
          value={value.quality}
          disabled={wav}
          options={(['small', 'standard', 'high'] as const).map((quality) => ({
            value: quality,
            label: rates
              ? `${QUALITY_WORD[quality]} (${rates[quality] / 1000} kbps)`
              : QUALITY_WORD[quality],
          }))}
          onChange={(quality) => patch({ quality })}
        />
        <Hint>
          {wav
            ? 'WAV keeps every sample, at the file’s own sample rate.'
            : 'Standard suits music; Small is fine for speech.'}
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

      <Row label="Loudness">
        <Checkbox checked={value.evenLoudness} onChange={(evenLoudness) => patch({ evenLoudness })}>
          Even out loudness
        </Checkbox>
        <Hint>
          Each file is measured, then brought to {LOUDNESS_TARGET.integrated} LUFS, as streaming
          services do, so a playlist plays at one level. Takes about twice as long.
        </Hint>
      </Row>
    </div>
  );
}
