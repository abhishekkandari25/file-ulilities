import { Undo2 } from 'lucide-react';
import type { ReactNode } from 'react';
import {
  HIGH_QUALITY,
  IMAGE_PRESETS,
  NO_ADJUSTMENTS,
  type ImageAdjustments,
  type ImageOptions,
} from '@shared/tools/images';
import type { Preset } from '@shared/tools/types';
import { Checkbox, Field, IconButton, NumberField, Select } from '../../components/ui';
import { deepEqual } from '../../lib/deep-equal';

type Format = ImageOptions['format'];
type ResizeMode = ImageOptions['resize']['mode'];

const FORMATS: ReadonlyArray<{ value: Format; label: string }> = [
  { value: 'keep', label: 'Same as original' },
  { value: 'jpeg', label: 'JPEG' },
  { value: 'png', label: 'PNG' },
  { value: 'webp', label: 'WebP' },
  { value: 'avif', label: 'AVIF' },
  { value: 'gif', label: 'GIF' },
  { value: 'tiff', label: 'TIFF' },
  { value: 'bmp', label: 'BMP' },
  { value: 'ico', label: 'ICO (icon)' },
];

/** Formats whose encoder has a quality setting. */
const LOSSY: ReadonlySet<Format> = new Set(['keep', 'jpeg', 'png', 'webp', 'avif']);

const RESIZE_MODES: ReadonlyArray<{ value: ResizeMode; label: string }> = [
  { value: 'none', label: 'Keep size' },
  { value: 'fit', label: 'Fit within' },
  { value: 'percent', label: 'Scale to' },
];

const RATIOS = [
  { value: 'none', label: 'No crop', w: 0, h: 0 },
  { value: '1:1', label: '1:1 square', w: 1, h: 1 },
  { value: '4:3', label: '4:3', w: 4, h: 3 },
  { value: '3:2', label: '3:2', w: 3, h: 2 },
  { value: '16:9', label: '16:9', w: 16, h: 9 },
  { value: '3:4', label: '3:4 portrait', w: 3, h: 4 },
  { value: '2:3', label: '2:3 portrait', w: 2, h: 3 },
  { value: '9:16', label: '9:16 portrait', w: 9, h: 16 },
] as const;
type RatioValue = (typeof RATIOS)[number]['value'];

const ANCHORS: ReadonlyArray<{ value: 'center' | 'attention'; label: string }> = [
  { value: 'center', label: 'Centre' },
  { value: 'attention', label: 'Subject (auto)' },
];

const TURNS: ReadonlyArray<{ value: ImageOptions['rotate']; label: string }> = [
  { value: 'none', label: 'No turn' },
  { value: 'right', label: '90° right' },
  { value: 'left', label: '90° left' },
  { value: 'upside-down', label: '180°' },
];

const CUSTOM = 'custom';

/** Turning and tones: no preset sets them, so choosing a preset keeps them. */
const adjustmentsOf = (value: ImageOptions): ImageAdjustments => ({
  rotate: value.rotate,
  flipHorizontal: value.flipHorizontal,
  flipVertical: value.flipVertical,
  brightness: value.brightness,
  contrast: value.contrast,
});

/**
 * The Convert preset is about not compressing; it stays selected whatever
 * format is picked. Turning and tones are left out of the comparison.
 */
function matches(preset: Preset<ImageOptions>, value: ImageOptions): boolean {
  const compared = { ...value, ...NO_ADJUSTMENTS };
  if (preset.id === 'convert') {
    return (
      compared.format !== 'keep' &&
      deepEqual({ ...preset.options, format: compared.format }, compared)
    );
  }
  return deepEqual(preset.options, compared);
}

function formatHint(value: ImageOptions): string {
  switch (value.format) {
    case 'keep':
      return 'Each file keeps its format. HEIC is saved as JPEG and SVG as PNG, which can be written.';
    case 'jpeg':
      return 'Transparent areas become white.';
    case 'bmp':
      return 'Uncompressed and large. Transparent areas become white.';
    case 'ico':
      return 'One icon file holding sizes from 16 to 256 px.';
    case 'gif':
      return 'Limited to 256 colours. Animations are kept.';
    case 'tiff':
      return 'Lossless (LZW).';
    default:
      return 'Every file is converted, whatever size it comes out.';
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

/** A -100 to 100 slider with its value, and a way back to 0. */
function Level({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange(next: number): void;
}) {
  return (
    <Field label={label}>
      <input
        type="range"
        aria-label={label}
        min={-100}
        max={100}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        onDoubleClick={() => onChange(0)}
        className="w-28 accent-(--accent)"
      />
      <NumberField
        label={`${label} value`}
        value={value}
        min={-100}
        max={100}
        onCommit={(next) => onChange(next ?? 0)}
        className="w-12"
      />
      <IconButton
        label={`Reset ${label.toLowerCase()}`}
        disabled={value === 0}
        onClick={() => onChange(0)}
      >
        <Undo2 size={13} aria-hidden />
      </IconButton>
    </Field>
  );
}

interface Props {
  value: ImageOptions;
  onChange(next: ImageOptions): void;
}

/**
 * Convert, Compress and Resize are separate rows because they are separate
 * decisions: any one of them can be used without the others.
 */
export function ImageOptionsPanel({ value, onChange }: Props) {
  const preset = IMAGE_PRESETS.find((candidate) => matches(candidate, value));
  const patch = (changes: Partial<ImageOptions>): void => onChange({ ...value, ...changes });

  const targeting = value.targetBytes !== null;
  const hasQuality = LOSSY.has(value.format);
  const ratio: RatioValue =
    value.crop.mode === 'none'
      ? 'none'
      : (RATIOS.find((r) => r.w === ratioW(value) && r.h === ratioH(value))?.value ?? 'none');

  const choosePreset = (id: string): void => {
    const chosen = IMAGE_PRESETS.find((p) => p.id === id);
    if (!chosen) return;
    // Convert keeps a format the user has already picked.
    const keepFormat = chosen.id === 'convert' && value.format !== 'keep';
    onChange({
      ...chosen.options,
      ...(keepFormat ? { format: value.format } : {}),
      ...adjustmentsOf(value),
    });
  };

  const setResizeMode = (mode: ResizeMode): void => {
    if (mode === 'none') patch({ resize: { mode } });
    else if (mode === 'fit') patch({ resize: { mode, maxWidth: 1920, maxHeight: 1920 } });
    else patch({ resize: { mode, percent: 50 } });
  };

  const setRatio = (next: RatioValue): void => {
    const found = RATIOS.find((r) => r.value === next);
    if (!found || found.value === 'none') {
      patch({ crop: { mode: 'none' } });
      return;
    }
    const anchor = value.crop.mode === 'aspect' ? value.crop.anchor : 'center';
    patch({ crop: { mode: 'aspect', ratioW: found.w, ratioH: found.h, anchor } });
  };

  return (
    <div className="grid grid-cols-[72px_minmax(0,1fr)] items-start gap-x-3 gap-y-2">
      <Row label="Preset">
        <Select
          label="Preset"
          value={preset?.id ?? CUSTOM}
          options={[
            ...IMAGE_PRESETS.map((p) => ({ value: p.id, label: p.label })),
            ...(preset ? [] : [{ value: CUSTOM, label: 'Custom' }]),
          ]}
          onChange={choosePreset}
        />
        <Hint>{preset?.description ?? 'Custom settings.'}</Hint>
      </Row>

      <Row label="Convert">
        <Field label="Save as">
          <Select
            label="Output format"
            value={value.format}
            options={FORMATS}
            onChange={(format) => patch({ format })}
          />
        </Field>
        <Hint>{formatHint(value)}</Hint>
      </Row>

      <Row label="Compress">
        <Checkbox checked={value.compress} onChange={(compress) => patch({ compress })}>
          On
        </Checkbox>
        {value.compress ? (
          <>
            <Field label="Quality">
              <input
                type="range"
                aria-label="Quality"
                min={1}
                max={100}
                value={value.quality}
                disabled={!hasQuality || (value.lossless && !targeting)}
                onChange={(event) => patch({ quality: Number(event.target.value) })}
                className="w-28 accent-(--accent) disabled:opacity-45"
              />
              <NumberField
                label="Quality value"
                value={value.quality}
                min={1}
                max={100}
                disabled={!hasQuality || (value.lossless && !targeting)}
                onCommit={(quality) => patch({ quality: quality ?? 80 })}
                className="w-12"
              />
            </Field>
            <Checkbox
              checked={value.lossless}
              disabled={targeting || !hasQuality}
              onChange={(lossless) => patch({ lossless })}
            >
              Lossless
            </Checkbox>
            <Field label="Max file size">
              <Checkbox
                checked={targeting}
                onChange={(on) => patch({ targetBytes: on ? 100 * 1024 : null })}
              >
                <span className="sr-only">Limit file size</span>
              </Checkbox>
              <NumberField
                label="Maximum file size in kilobytes"
                value={targeting ? Math.round(value.targetBytes! / 1024) : null}
                allowEmpty={!targeting}
                placeholder="off"
                min={1}
                max={1024 * 1024}
                disabled={!targeting}
                onCommit={(kb) => patch({ targetBytes: kb === null ? null : kb * 1024 })}
                className="w-20"
              />
              <span className="text-[12px] text-muted">KB</span>
            </Field>
            <span title="Applies only when a file keeps its format and size. Converted, resized or cropped files are always saved.">
              <Checkbox
                checked={value.skipIfNotSmaller}
                onChange={(skipIfNotSmaller) => patch({ skipIfNotSmaller })}
              >
                Skip if not smaller (same format only)
              </Checkbox>
            </span>
          </>
        ) : (
          <Hint>
            Off: files are saved at high quality (JPEG {HIGH_QUALITY.jpeg}, WebP {HIGH_QUALITY.webp}
            , AVIF {HIGH_QUALITY.avif}; PNG lossless).
          </Hint>
        )}
      </Row>

      <Row label="Resize">
        <Field label="Size">
          <Select
            label="Resize"
            value={value.resize.mode}
            options={RESIZE_MODES}
            onChange={setResizeMode}
          />
          {value.resize.mode === 'fit' && (
            <>
              <NumberField
                label="Maximum width in pixels"
                value={value.resize.maxWidth}
                allowEmpty
                placeholder="any"
                min={1}
                max={100_000}
                onCommit={(maxWidth) => patch({ resize: { ...fit(value), maxWidth } })}
              />
              <span className="text-[12px] text-faint">×</span>
              <NumberField
                label="Maximum height in pixels"
                value={value.resize.maxHeight}
                allowEmpty
                placeholder="any"
                min={1}
                max={100_000}
                onCommit={(maxHeight) => patch({ resize: { ...fit(value), maxHeight } })}
              />
              <span className="text-[12px] text-muted">px</span>
            </>
          )}
          {value.resize.mode === 'percent' && (
            <>
              <NumberField
                label="Scale percentage"
                value={value.resize.percent}
                min={1}
                max={100}
                onCommit={(percent) =>
                  patch({ resize: { mode: 'percent', percent: percent ?? 50 } })
                }
                className="w-14"
              />
              <span className="text-[12px] text-muted">%</span>
            </>
          )}
        </Field>

        <Field label="Crop">
          <Select label="Crop to aspect ratio" value={ratio} options={RATIOS} onChange={setRatio} />
          {value.crop.mode === 'aspect' && (
            <Select
              label="Crop around"
              value={value.crop.anchor}
              options={ANCHORS}
              onChange={(anchor) => patch({ crop: { ...aspect(value), anchor } })}
            />
          )}
        </Field>

        <Checkbox
          checked={!value.keepMetadata}
          onChange={(strip) => patch({ keepMetadata: !strip })}
        >
          Remove metadata (EXIF, GPS)
        </Checkbox>
      </Row>

      <Row label="Rotate">
        <Field label="Turn">
          <Select
            label="Rotation"
            value={value.rotate}
            options={TURNS}
            onChange={(rotate) => patch({ rotate })}
          />
        </Field>
        <Checkbox
          checked={value.flipHorizontal}
          onChange={(flipHorizontal) => patch({ flipHorizontal })}
        >
          Mirror left to right
        </Checkbox>
        <Checkbox checked={value.flipVertical} onChange={(flipVertical) => patch({ flipVertical })}>
          Flip top to bottom
        </Checkbox>
        <Hint>As the picture is seen: photos are put upright first.</Hint>
      </Row>

      <Row label="Adjust">
        <Level
          label="Brightness"
          value={value.brightness}
          onChange={(brightness) => patch({ brightness })}
        />
        <Level
          label="Contrast"
          value={value.contrast}
          onChange={(contrast) => patch({ contrast })}
        />
      </Row>
    </div>
  );
}

// Narrowing helpers: the panel only calls these when the matching mode is active.
function fit(value: ImageOptions): Extract<ImageOptions['resize'], { mode: 'fit' }> {
  return value.resize.mode === 'fit'
    ? value.resize
    : { mode: 'fit', maxWidth: null, maxHeight: null };
}

function aspect(value: ImageOptions): Extract<ImageOptions['crop'], { mode: 'aspect' }> {
  return value.crop.mode === 'aspect'
    ? value.crop
    : { mode: 'aspect', ratioW: 1, ratioH: 1, anchor: 'center' };
}

const ratioW = (value: ImageOptions): number =>
  value.crop.mode === 'aspect' ? value.crop.ratioW : 0;
const ratioH = (value: ImageOptions): number =>
  value.crop.mode === 'aspect' ? value.crop.ratioH : 0;
