import { FileSearch, Lock } from 'lucide-react';
import { useMemo } from 'react';
import {
  needsPageSelection,
  PAGE_SELECTION_EXAMPLE,
  parsePageSelection,
  pdfPagesManifest,
  type PdfPageAction,
  type PdfPagesOptions,
  type PdfRotation,
} from '@shared/tools/pdf-pages';
import { plural, type BatchSituation, type NextStep, type RunPlan } from '../../components/batch';
import { ToolWorkspace } from '../../components/ToolWorkspace';
import { Field, NumberField, Segmented, Select, TextField } from '../../components/ui';
import { countByCode } from '../../store/queue';
import { useToolOptions } from '../../store/settings';
import { registerPresenter } from '../look';

registerPresenter('pdf-pages', (job) => {
  switch (job.code) {
    case 'page-selection':
      return { label: 'Check pages', tone: 'needs-you', icon: FileSearch };
    case 'password-protected':
      return { label: 'Locked', tone: 'needs-you', icon: Lock };
    case 'restricted':
      return { label: 'Restricted', tone: 'needs-you', icon: Lock };
    default:
      return undefined;
  }
});

const ACTIONS: ReadonlyArray<{ value: PdfPageAction; label: string }> = [
  { value: 'keep', label: 'Keep' },
  { value: 'remove', label: 'Remove' },
  { value: 'rotate', label: 'Rotate' },
  { value: 'split', label: 'Split' },
];

const ROTATIONS: ReadonlyArray<{ value: PdfRotation; label: string }> = [
  { value: 'right', label: 'To the right (clockwise)' },
  { value: 'left', label: 'To the left' },
  { value: 'upside-down', label: 'Upside down' },
];

const SPLITS: ReadonlyArray<{ value: PdfPagesOptions['splitBy']; label: string }> = [
  { value: 'every', label: 'Every' },
  { value: 'ranges', label: 'One per range typed' },
];

/** What the chosen action does to each PDF, in one sentence. */
function describe(options: PdfPagesOptions): string {
  switch (options.action) {
    case 'keep':
      return 'Each copy has only these pages, in the order typed.';
    case 'remove':
      return 'Each copy has every page but these.';
    case 'rotate':
      return 'Only these pages are turned; type all for every page.';
    case 'split':
      return options.splitBy === 'every'
        ? `Each PDF becomes a folder with one PDF for every ${options.every === 1 ? 'page' : `${options.every} pages`}.`
        : 'Each PDF becomes a folder with one PDF for each range typed.';
  }
}

const VERBS: Record<PdfPageAction, string> = {
  keep: 'Keep pages',
  remove: 'Remove pages',
  rotate: 'Rotate pages',
  split: 'Split',
};

interface PanelProps {
  value: PdfPagesOptions;
  onChange(next: PdfPagesOptions): void;
}

function PagesOptionsPanel({ value, onChange }: PanelProps) {
  const patch = (changes: Partial<PdfPagesOptions>): void => onChange({ ...value, ...changes });
  const asksForPages = needsPageSelection(value);
  // Any text is kept as typed, so a slip is corrected rather than lost; what
  // cannot be read is said here, and the main button waits until it can.
  const selection = parsePageSelection(value.pages);
  const error = value.pages.trim() !== '' && !selection.ok ? selection.error : null;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <Segmented<PdfPageAction>
          label="What to do with the pages"
          value={value.action}
          options={ACTIONS}
          onChange={(action) => patch({ action })}
        />

        {value.action === 'split' && (
          <Field label="Parts">
            <Select
              label="How to split"
              value={value.splitBy}
              options={SPLITS}
              onChange={(splitBy) => patch({ splitBy })}
            />
            {value.splitBy === 'every' && (
              <>
                <NumberField
                  label="Pages in each part"
                  value={value.every}
                  min={1}
                  max={10000}
                  onCommit={(every) => patch({ every: every ?? 1 })}
                  className="w-16"
                />
                <span className="text-[12px] text-muted">
                  {value.every === 1 ? 'page' : 'pages'}
                </span>
              </>
            )}
          </Field>
        )}

        {asksForPages && (
          <Field label="Pages">
            <TextField
              label="Pages"
              value={value.pages}
              placeholder={PAGE_SELECTION_EXAMPLE}
              onCommit={(pages) => patch({ pages })}
              className="w-56"
            />
          </Field>
        )}

        {value.action === 'rotate' && (
          <Field label="Turn">
            <Select
              label="Which way to turn"
              value={value.rotation}
              options={ROTATIONS}
              onChange={(rotation) => patch({ rotation })}
            />
          </Field>
        )}
      </div>
      {error ? (
        <p role="alert" className="text-[12px] font-medium text-bad">
          {error}
        </p>
      ) : (
        <p className="text-[12px] text-faint">
          {describe(value)}
          {asksForPages &&
            ' Type pages like 1-3, 5, 8-last; also odd, even and all. Each file gets its own copy; the original is left as it is.'}
        </p>
      )}
    </div>
  );
}

/** The Pages tab of the PDF page: keep, remove, turn or split pages. */
export function PdfPagesWorkspace() {
  const [options, setOptions] = useToolOptions(pdfPagesManifest);
  const { action } = options;

  const plan = useMemo<RunPlan>(() => {
    const tag = JSON.stringify(options);
    return {
      tag,
      // A file left out earlier gets another go once the reason may be gone.
      retryable: (job) => {
        switch (job.code) {
          case 'page-selection':
            return job.ranWith !== tag;
          case 'restricted':
            return options.action !== 'split';
          default:
            return false;
        }
      },
    };
  }, [options]);

  const startLabel = ({ startable }: BatchSituation): string =>
    startable === 0
      ? VERBS[action]
      : action === 'split'
        ? `Split ${plural(startable, 'file')}`
        : `${VERBS[action]} in ${plural(startable, 'file')}`;

  const nextStep = ({ stats, active, retrying }: BatchSituation): NextStep | null => {
    if (stats.total === 0 || active) return null;
    if (retrying > 0) {
      return {
        tone: 'info',
        text: `${plural(retrying, 'file')} left out earlier will be tried again with these settings.`,
      };
    }
    const unchanged = countByCode(stats, 'page-selection');
    if (unchanged > 0) {
      return {
        tone: 'warn',
        text: `${plural(unchanged, 'file was', 'files were')} left as ${unchanged === 1 ? 'it was' : 'they were'}: the pages typed leave nothing to do. Each row says why.`,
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
        text: `${plural(restricted, 'file is', 'files are')} restricted, so ${restricted === 1 ? 'it' : 'they'} could not be split. Remove the restriction with Unlock (on the left) first.`,
      };
    }
    return null;
  };

  return (
    <ToolWorkspace
      tool={pdfPagesManifest}
      options={options}
      optionsPanel={<PagesOptionsPanel value={options} onChange={setOptions} />}
      startLabel={startLabel}
      dropHint="PDFs or folders"
      plan={plan}
      nextStep={nextStep}
      showSizes={false}
    />
  );
}
