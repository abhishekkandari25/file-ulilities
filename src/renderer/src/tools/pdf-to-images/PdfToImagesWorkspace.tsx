import { FileSearch, Lock, Maximize2 } from 'lucide-react';
import { useMemo } from 'react';
import { PAGE_SELECTION_EXAMPLE, parsePageSelection } from '@shared/tools/pdf-pages';
import {
  PDF_IMAGE_DPIS,
  pdfToImagesManifest,
  type PdfImageDpi,
  type PdfImageFormat,
  type PdfToImagesOptions,
} from '@shared/tools/pdf-to-images';
import { plural, type BatchSituation, type NextStep, type RunPlan } from '../../components/batch';
import { ToolWorkspace } from '../../components/ToolWorkspace';
import { Field, NumberField, Segmented, TextField } from '../../components/ui';
import { countByCode } from '../../store/queue';
import { useToolOptions } from '../../store/settings';
import { registerPresenter } from '../look';

registerPresenter('pdf-to-images', (job) => {
  switch (job.code) {
    case 'page-selection':
      return { label: 'Check pages', tone: 'needs-you', icon: FileSearch };
    case 'password-protected':
      return { label: 'Locked', tone: 'needs-you', icon: Lock };
    case 'restricted':
      return { label: 'Restricted', tone: 'needs-you', icon: Lock };
    case 'too-large':
      return {
        label: 'Too large',
        tone: job.status === 'failed' ? 'cannot' : 'needs-you',
        icon: Maximize2,
      };
    default:
      return undefined;
  }
});

const FORMATS: ReadonlyArray<{ value: PdfImageFormat; label: string }> = [
  { value: 'png', label: 'PNG' },
  { value: 'jpeg', label: 'JPEG' },
];

type DpiChoice = `${PdfImageDpi}`;
const DPIS: ReadonlyArray<{ value: DpiChoice; label: string }> = PDF_IMAGE_DPIS.map((dpi) => ({
  value: `${dpi}`,
  label: `${dpi} DPI`,
}));

interface PanelProps {
  value: PdfToImagesOptions;
  onChange(next: PdfToImagesOptions): void;
}

function ToImagesOptionsPanel({ value, onChange }: PanelProps) {
  const patch = (changes: Partial<PdfToImagesOptions>): void => onChange({ ...value, ...changes });
  // Any text is kept as typed, so a slip is corrected rather than lost; what
  // cannot be read is said here, and the main button waits until it can.
  const selection = parsePageSelection(value.pages);
  const error = value.pages.trim() !== '' && !selection.ok ? selection.error : null;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <Segmented<PdfImageFormat>
          label="Image format"
          value={value.format}
          options={FORMATS}
          onChange={(format) => patch({ format })}
        />

        {value.format === 'jpeg' && (
          <Field label="Quality">
            <input
              type="range"
              aria-label="Quality"
              min={1}
              max={100}
              value={value.quality}
              onChange={(event) => patch({ quality: Number(event.target.value) })}
              className="w-28 accent-(--accent)"
            />
            <NumberField
              label="Quality value"
              value={value.quality}
              min={1}
              max={100}
              onCommit={(quality) => patch({ quality: quality ?? 85 })}
              className="w-12"
            />
          </Field>
        )}

        <Field label="Resolution">
          <Segmented<DpiChoice>
            label="Resolution"
            value={`${value.dpi}`}
            options={DPIS}
            onChange={(dpi) => patch({ dpi: Number(dpi) as PdfImageDpi })}
          />
        </Field>

        <Field label="Pages">
          <TextField
            label="Pages"
            value={value.pages}
            placeholder="all"
            onCommit={(pages) => patch({ pages })}
            className="w-56"
          />
        </Field>
      </div>
      {error ? (
        <p role="alert" className="text-[12px] font-medium text-bad">
          {error}
        </p>
      ) : (
        <p className="text-[12px] text-faint">
          {`One page gives one image named after the PDF; more give a folder of images. Leave Pages empty for every page, or type pages like ${PAGE_SELECTION_EXAMPLE}.`}
        </p>
      )}
    </div>
  );
}

/** The To images tab of the PDF page: each page drawn as a PNG or JPEG image. */
export function PdfToImagesWorkspace() {
  const [options, setOptions] = useToolOptions(pdfToImagesManifest);

  const plan = useMemo<RunPlan>(() => {
    const tag = JSON.stringify(options);
    return {
      tag,
      // A file left out for its pages gets another go once they are changed.
      retryable: (job) => job.code === 'page-selection' && job.ranWith !== tag,
    };
  }, [options]);

  const startLabel = ({ startable }: BatchSituation): string =>
    startable === 0 ? 'Convert' : `Convert ${plural(startable, 'file')}`;

  const nextStep = ({ stats, active, retrying }: BatchSituation): NextStep | null => {
    if (stats.total === 0 || active) return null;
    if (retrying > 0) {
      return {
        tone: 'info',
        text: `${plural(retrying, 'file')} left out earlier will be tried again with these pages.`,
      };
    }
    const unchanged = countByCode(stats, 'page-selection');
    if (unchanged > 0) {
      return {
        tone: 'warn',
        text: `${plural(unchanged, 'file was', 'files were')} left out: the pages typed leave nothing to draw. Each row says why.`,
      };
    }
    const locked = countByCode(stats, 'password-protected');
    if (locked > 0) {
      return {
        tone: 'warn',
        text: `${plural(locked, 'file has', 'files have')} a password. Remove it with Unlock (on the left), then use the unlocked copy.`,
      };
    }
    const restricted = countByCode(stats, 'restricted');
    if (restricted > 0) {
      return {
        tone: 'warn',
        text: `${plural(restricted, 'file is', 'files are')} restricted, so ${restricted === 1 ? 'it' : 'they'} could not be turned into images. Remove the restriction with Unlock (on the left) first.`,
      };
    }
    const tooLarge = countByCode(stats, 'too-large');
    if (tooLarge > 0) {
      return {
        tone: 'warn',
        text: `${plural(tooLarge, 'file is', 'files are')} too large to turn into images. Each row says why.`,
      };
    }
    return null;
  };

  return (
    <ToolWorkspace
      tool={pdfToImagesManifest}
      options={options}
      optionsPanel={<ToImagesOptionsPanel value={options} onChange={setOptions} />}
      startLabel={startLabel}
      dropHint="PDFs or folders"
      plan={plan}
      nextStep={nextStep}
      showSizes={false}
    />
  );
}
