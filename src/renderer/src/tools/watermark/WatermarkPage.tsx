import { CircleAlert, Layers, Lock, Stamp } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { WatermarkPreview } from '@shared/api';
import {
  watermarkManifest,
  watermarkTextProblem,
  type WatermarkColor,
  type WatermarkOpacity,
  type WatermarkOptions,
  type WatermarkPosition,
  type WatermarkSize,
} from '@shared/tools/watermark';
import { PageHeader } from '../../app/PageHeader';
import { plural, type BatchSituation, type NextStep } from '../../components/batch';
import { ToolWorkspace } from '../../components/ToolWorkspace';
import { cx, Field, Select } from '../../components/ui';
import { countByCode, useQueueStore } from '../../store/queue';
import { useOutputRules, useToolOptions } from '../../store/settings';
import { registerPresenter } from '../look';
import { whereCopiesAre } from '../unlock/UnlockPage';

registerPresenter('watermark', (job) => {
  if (job.status === 'processing') return { label: 'Watermarking' };
  if (job.status === 'done') return { label: 'Watermarked', icon: Stamp };
  switch (job.code) {
    case 'password-protected':
      return { label: 'Locked', tone: 'needs-you', icon: Lock };
    case 'animated-unsupported':
      return { label: 'Several pages', tone: 'cannot', icon: Layers };
    default:
      return undefined;
  }
});

const POSITIONS: ReadonlyArray<{ value: WatermarkPosition; label: string }> = [
  { value: 'diagonal', label: 'Diagonal, across the middle' },
  { value: 'across', label: 'Straight, across the middle' },
  { value: 'repeated', label: 'Repeated over the page' },
  { value: 'top', label: 'Along the top' },
  { value: 'bottom', label: 'Along the bottom' },
];

const SIZES: ReadonlyArray<{ value: WatermarkSize; label: string }> = [
  { value: 'small', label: 'Small' },
  { value: 'medium', label: 'Medium' },
  { value: 'large', label: 'Large' },
];

const COLORS: ReadonlyArray<{ value: WatermarkColor; label: string }> = [
  { value: 'gray', label: 'Grey' },
  { value: 'black', label: 'Black' },
  { value: 'red', label: 'Red' },
  { value: 'blue', label: 'Blue' },
  { value: 'white', label: 'White' },
];

const OPACITIES: ReadonlyArray<{ value: WatermarkOpacity; label: string }> = [
  { value: 'faint', label: 'Faint' },
  { value: 'light', label: 'Light' },
  { value: 'medium', label: 'Medium' },
  { value: 'strong', label: 'Strong' },
];

/** Room for a pasted paragraph to be pointed out as too long, rather than cut. */
const MAX_TYPED = 1000;

const svgUrl = (svg: string): string =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

/** The watermark on sample pages, drawn by the same code that draws it on the files. */
function usePreview(options: WatermarkOptions): WatermarkPreview | null {
  const [preview, setPreview] = useState<WatermarkPreview | null>(null);
  useEffect(() => {
    // Answers can arrive out of order while typing; only the latest counts.
    let latest = true;
    window.api.watermark.preview(options).then(
      (result) => {
        if (latest) setPreview(result);
      },
      () => {
        if (latest) setPreview(null);
      },
    );
    return () => {
      latest = false;
    };
  }, [options]);
  return preview;
}

function Sample({ src, label, className }: { src?: string; label: string; className: string }) {
  return (
    <figure className="flex flex-col items-center gap-1">
      {src ? (
        <img
          src={src}
          alt={label}
          className={cx('rounded-sm border border-line-strong bg-panel shadow-sm', className)}
        />
      ) : (
        <div
          aria-label={label}
          className={cx('rounded-sm border border-dashed border-line-strong', className)}
        />
      )}
      <figcaption className="text-[11px] text-faint">{label}</figcaption>
    </figure>
  );
}

function WatermarkOptionsPanel({
  value,
  onChange,
  disabled,
}: {
  value: WatermarkOptions;
  onChange(next: WatermarkOptions): void;
  disabled: boolean;
}) {
  const preview = usePreview(value);
  // An empty box is said by the bar beside the main button; this is for
  // text that has been typed but cannot be drawn.
  const problem = value.text.trim() === '' ? null : watermarkTextProblem(value.text);

  return (
    <div className="flex items-start gap-5">
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        <input
          type="text"
          aria-label="Watermark text"
          placeholder="Text to show, e.g. CONFIDENTIAL"
          value={value.text}
          maxLength={MAX_TYPED}
          disabled={disabled}
          spellCheck={false}
          aria-invalid={problem ? true : undefined}
          onChange={(event) => onChange({ ...value, text: event.target.value })}
          className={cx(
            'h-8 w-full max-w-md rounded-md border border-line-strong bg-panel px-2.5 text-[13px] text-fg',
            'outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent',
            'placeholder:text-faint disabled:opacity-60',
            problem && 'border-bad',
          )}
        />
        {problem && (
          <p role="status" className="flex items-start gap-1.5 text-[12.5px] font-medium text-bad">
            <CircleAlert size={13} aria-hidden className="mt-[3px] shrink-0" />
            {problem}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Field label="Where">
            <Select
              label="Position"
              value={value.position}
              options={POSITIONS}
              disabled={disabled}
              onChange={(position) => onChange({ ...value, position })}
            />
          </Field>
          <Field label="Size">
            <Select
              label="Text size"
              value={value.size}
              options={SIZES}
              disabled={disabled}
              onChange={(size) => onChange({ ...value, size })}
            />
          </Field>
          <Field label="Colour">
            <Select
              label="Text colour"
              value={value.color}
              options={COLORS}
              disabled={disabled}
              onChange={(color) => onChange({ ...value, color })}
            />
          </Field>
          <Field label="Opacity">
            <Select
              label="Text opacity"
              value={value.opacity}
              options={OPACITIES}
              disabled={disabled}
              onChange={(opacity) => onChange({ ...value, opacity })}
            />
          </Field>
        </div>
        <p className="text-[12px] text-faint">
          Drawn as shapes, so it looks the same everywhere and cannot be selected or copied as text.
          PDFs keep their text, links and forms; pictures keep their format.
        </p>
      </div>
      <div role="group" aria-label="Preview" className="flex shrink-0 items-start gap-3">
        <Sample
          src={preview ? svgUrl(preview.document) : undefined}
          label="On a page"
          className="h-[104px] w-[74px]"
        />
        <Sample
          src={preview ? svgUrl(preview.picture) : undefined}
          label="On a photo"
          className="h-[104px] w-[156px]"
        />
      </div>
    </div>
  );
}

const startLabel = ({ startable, retrying }: BatchSituation): string => {
  if (startable === 0) return 'Watermark';
  return retrying === startable
    ? `Try ${plural(startable, 'file')} again`
    : `Watermark ${plural(startable, 'file')}`;
};

/** Watermark: copies of PDFs and pictures with a line of text drawn over them. */
export function WatermarkPage() {
  const [options, setOptions] = useToolOptions(watermarkManifest);
  const [rules] = useOutputRules();
  const running = useQueueStore((state) => state.tools.watermark.batch.phase !== 'idle');

  const nextStep = ({ stats, active, startable }: BatchSituation): NextStep | null => {
    if (stats.total === 0 || active) return null;
    const locked = countByCode(stats, 'password-protected');
    if (locked > 0) {
      return {
        tone: 'warn',
        text: `${plural(locked, 'PDF has', 'PDFs have')} a password. Remove it with Unlock (on the left), then watermark the unlocked copy.`,
      };
    }
    const several = countByCode(stats, 'animated-unsupported');
    if (several > 0) {
      return {
        tone: 'warn',
        text: `${plural(several, 'picture has', 'pictures have')} several pages or frames that ${several === 1 ? 'its' : 'their'} format cannot keep in a copy. ${several === 1 ? 'Its row says' : 'Their rows say'} more.`,
      };
    }
    if (startable === 0 && stats.done > 0 && stats.failed === 0) {
      const one = stats.done === 1;
      return {
        tone: 'info',
        text: `${one ? 'The copy is' : 'The copies are'} ${whereCopiesAre(rules, one)}.`,
      };
    }
    return null;
  };

  return (
    <>
      <PageHeader
        title="Watermark"
        tour="watermark"
        subtitle="Draws a line of text over every page of PDFs and over pictures, on copies. The originals are left as they are."
      />
      <ToolWorkspace
        tool={watermarkManifest}
        options={options}
        optionsPanel={
          <WatermarkOptionsPanel value={options} onChange={setOptions} disabled={running} />
        }
        startLabel={startLabel}
        dropHint="PDFs, pictures or folders"
        kinds="PDF, JPEG, PNG, WebP, HEIC and other pictures"
        nextStep={nextStep}
        showSizes={false}
      />
    </>
  );
}
