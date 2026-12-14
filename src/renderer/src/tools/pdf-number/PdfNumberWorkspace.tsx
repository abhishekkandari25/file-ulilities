import { CircleAlert, FileMinus, Hash, Lock } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  fillTokens,
  formatDate,
  lastNumber,
  MAX_DIGITS,
  MAX_START,
  NUMBER_RGB,
  NUMBER_TOKENS,
  numberTextProblem,
  pdfNumberManifest,
  tokensOf,
  type DateStyle,
  type NumberAlign,
  type NumberColor,
  type NumberSize,
  type PdfNumberOptions,
} from '@shared/tools/pdf-number';
import { plural, type BatchSituation, type NextStep } from '../../components/batch';
import { ToolWorkspace } from '../../components/ToolWorkspace';
import { Checkbox, cx, Field, NumberField, Select } from '../../components/ui';
import { countByCode, useQueueStore } from '../../store/queue';
import { useOutputRules, useToolOptions } from '../../store/settings';
import { registerPresenter } from '../look';
import { whereCopiesAre } from '../unlock/UnlockPage';

registerPresenter('pdf-number', (job) => {
  if (job.status === 'processing') return { label: 'Numbering' };
  // A signed PDF's copy is a warning, which keeps its own tone and icon.
  if (job.status === 'done') {
    return job.warning ? { label: 'Numbered' } : { label: 'Numbered', icon: Hash };
  }
  switch (job.code) {
    case 'password-protected':
      return { label: 'Locked', tone: 'needs-you', icon: Lock };
    case 'page-selection':
      return { label: 'Nothing to number', tone: 'nothing', icon: FileMinus };
    default:
      return undefined;
  }
});

type Line = 'header' | 'footer';

const ALIGNS: ReadonlyArray<{ value: NumberAlign; label: string }> = [
  { value: 'left', label: 'Left' },
  { value: 'center', label: 'Centre' },
  { value: 'right', label: 'Right' },
];

const SIZES: ReadonlyArray<{ value: NumberSize; label: string }> = [
  { value: 'small', label: 'Small' },
  { value: 'medium', label: 'Medium' },
  { value: 'large', label: 'Large' },
];

const COLORS: ReadonlyArray<{ value: NumberColor; label: string }> = [
  { value: 'black', label: 'Black' },
  { value: 'gray', label: 'Grey' },
  { value: 'red', label: 'Red' },
  { value: 'blue', label: 'Blue' },
  { value: 'white', label: 'White' },
];

const DATE_ORDER: readonly DateStyle[] = ['dmy', 'mdy', 'iso'];

/** Lines to start from. `digits` is how many digits the number has in them. */
const EXAMPLES: ReadonlyArray<{ label: string; text: string; digits: number }> = [
  { label: 'Page 1 of 12', text: 'Page {page} of {total}', digits: 1 },
  { label: '1 / 12', text: '{page} / {total}', digits: 1 },
  { label: '1', text: '{page}', digits: 1 },
  { label: 'Bates: DOC000001', text: 'DOC{page}', digits: 6 },
];

const TOKEN_MEANS: Record<(typeof NUMBER_TOKENS)[number], string> = {
  page: "the page's number",
  total: "the last page's number",
  date: "today's date",
  file: "the file's name",
};

/** Room for a pasted paragraph to be pointed out as too long, rather than cut. */
const MAX_TYPED = 1000;

/** The sample file the preview is of. */
const SAMPLE = { pages: 12, file: 'Report' };

const PREVIEW_TEXT: Record<NumberSize, string> = {
  small: 'text-[8px]',
  medium: 'text-[9.5px]',
  large: 'text-[11px]',
};

const PREVIEW_ALIGN: Record<NumberAlign, string> = {
  left: 'text-left',
  center: 'text-center',
  right: 'text-right',
};

const CHIP =
  'h-6 rounded-md border border-line-strong bg-panel px-2 text-[12px] text-fg transition-colors hover:bg-sunken ' +
  'outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent ' +
  'disabled:pointer-events-none disabled:opacity-45';

/** The lines as they come out on the first numbered page of a sample file. */
function Preview({ value }: { value: PdfNumberOptions }) {
  const shown = value.skipFirst ? 2 : 1;
  const values = {
    page: value.start + shown - 1,
    total: lastNumber(value.start, SAMPLE.pages),
    date: formatDate(new Date(), value.dateStyle),
    file: SAMPLE.file,
  };
  const [r, g, b] = NUMBER_RGB[value.color];
  const line = (text: string, align: NumberAlign) => (
    <div
      className={cx(
        'truncate leading-none font-bold',
        PREVIEW_TEXT[value.size],
        PREVIEW_ALIGN[align],
      )}
      style={{ color: `rgb(${r} ${g} ${b})` }}
    >
      {/* A space keeps an empty line's height, so the page does not jump. */}
      {fillTokens(text, values, value.digits) || '\u00a0'}
    </div>
  );
  return (
    <figure className="flex shrink-0 flex-col items-center gap-1" aria-label="Preview">
      <div
        data-testid="number-preview"
        className={cx(
          'flex h-[150px] w-[212px] flex-col justify-between rounded-sm border border-line-strong px-3 py-2.5 shadow-sm',
          // White letters need something to be seen against.
          value.color === 'white' ? 'bg-neutral-500' : 'bg-white',
        )}
      >
        {line(value.header, value.headerAlign)}
        <div aria-hidden className="mx-2 flex flex-col gap-1.5 opacity-25">
          {[100, 92, 96, 70].map((width, index) => (
            <span
              key={index}
              className="h-1 rounded-full bg-neutral-400"
              style={{ width: `${width}%` }}
            />
          ))}
        </div>
        {line(value.footer, value.footerAlign)}
      </div>
      <figcaption className="text-[11px] text-faint">
        Page {shown} of a {SAMPLE.pages}-page file called {SAMPLE.file}
      </figcaption>
    </figure>
  );
}

function NumberOptionsPanel({
  value,
  onChange,
  disabled,
}: {
  value: PdfNumberOptions;
  onChange(next: PdfNumberOptions): void;
  disabled: boolean;
}) {
  // The line the examples and the words in braces go into: the one last typed in.
  const [line, setLine] = useState<Line>('footer');
  const today = useMemo(() => new Date(), []);
  const dates = DATE_ORDER.map((style) => ({ value: style, label: formatDate(today, style) }));

  const empty = value.header.trim() === '' && value.footer.trim() === '';
  // Empty lines are said by the bar beside the main button; this is for
  // something typed that cannot be drawn.
  const problem = empty ? null : numberTextProblem(value);
  const bad = (which: Line): boolean =>
    value[which].trim() !== '' &&
    numberTextProblem({ ...value, [which === 'header' ? 'footer' : 'header']: '' }) !== null;
  const usesDate = [value.header, value.footer].some((text) => tokensOf(text).includes('date'));
  const usesPage = [value.header, value.footer].some((text) => tokensOf(text).includes('page'));

  const row = (which: Line, label: string, placeholder: string) => {
    const alignKey = which === 'header' ? 'headerAlign' : 'footerAlign';
    return (
      <div className="flex items-center gap-2">
        <span className="w-14 shrink-0 text-[12px] text-muted">{label}</span>
        <input
          type="text"
          aria-label={which === 'header' ? 'Top of the page' : 'Bottom of the page'}
          placeholder={placeholder}
          value={value[which]}
          maxLength={MAX_TYPED}
          disabled={disabled}
          spellCheck={false}
          aria-invalid={bad(which) ? true : undefined}
          onFocus={() => setLine(which)}
          onChange={(event) => onChange({ ...value, [which]: event.target.value })}
          className={cx(
            'h-8 min-w-0 flex-1 rounded-md border bg-panel px-2.5 text-[13px] text-fg',
            'outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent',
            'placeholder:text-faint disabled:opacity-60',
            bad(which) ? 'border-bad' : line === which ? 'border-accent' : 'border-line-strong',
          )}
        />
        <Select
          label={which === 'header' ? 'Side of the top line' : 'Side of the bottom line'}
          value={value[alignKey]}
          options={ALIGNS}
          disabled={disabled}
          onChange={(align) => onChange({ ...value, [alignKey]: align })}
        />
      </div>
    );
  };

  const where = line === 'header' ? 'top' : 'bottom';

  return (
    <div className="flex items-start gap-5" data-testid="number-options">
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        {row('header', 'Top', 'Nothing along the top')}
        {row('footer', 'Bottom', 'Nothing along the bottom')}
        {problem && (
          <p role="status" className="flex items-start gap-1.5 text-[12.5px] font-medium text-bad">
            <CircleAlert size={13} aria-hidden className="mt-[3px] shrink-0" />
            {problem}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div role="group" aria-label="Examples" className="flex flex-wrap items-center gap-1.5">
            <span className="text-[12px] text-muted">Use at the {where}</span>
            {EXAMPLES.map((example) => (
              <button
                key={example.label}
                type="button"
                disabled={disabled}
                className={CHIP}
                onClick={() => onChange({ ...value, [line]: example.text, digits: example.digits })}
              >
                {example.label}
              </button>
            ))}
          </div>
          <div role="group" aria-label="Fill in" className="flex flex-wrap items-center gap-1.5">
            <span className="text-[12px] text-muted">Add</span>
            {NUMBER_TOKENS.map((token) => (
              <button
                key={token}
                type="button"
                disabled={disabled}
                title={`Filled in with ${TOKEN_MEANS[token]}`}
                className={cx(CHIP, 'font-mono')}
                onClick={() => onChange({ ...value, [line]: `${value[line]}{${token}}` })}
              >
                {`{${token}}`}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Field label="Start at">
            <NumberField
              label="Number of the first page"
              value={value.start}
              min={0}
              max={MAX_START}
              disabled={disabled}
              onCommit={(start) => onChange({ ...value, start: start ?? 1 })}
              className="w-24"
            />
          </Field>
          <Field label="Digits">
            <NumberField
              label="Digits of the page number"
              value={value.digits}
              min={1}
              max={MAX_DIGITS}
              disabled={disabled || !usesPage}
              onCommit={(digits) => onChange({ ...value, digits: digits ?? 1 })}
              className="w-12"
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
          {usesDate && (
            <Field label="Date">
              <Select
                label="How the date is written"
                value={value.dateStyle}
                options={dates}
                disabled={disabled}
                onChange={(dateStyle) => onChange({ ...value, dateStyle })}
              />
            </Field>
          )}
          <Checkbox
            checked={value.skipFirst}
            disabled={disabled}
            onChange={(skipFirst) => onChange({ ...value, skipFirst })}
          >
            Not on the first page
          </Checkbox>
        </div>
        <p className="text-[12px] text-faint">
          {
            '{page}, {total}, {date} and {file} are filled in on every page; more digits put zeros in front, as in 000001. '
          }
          The lines are drawn over whatever is already at the edge of a page, and every file starts
          again at the first number.
        </p>
      </div>
      <Preview value={value} />
    </div>
  );
}

const startLabel = ({ startable, retrying }: BatchSituation): string => {
  if (startable === 0) return 'Add page numbers';
  return retrying === startable
    ? `Try ${plural(startable, 'PDF')} again`
    : `Number ${plural(startable, 'PDF')}`;
};

/** The Page numbers tab of the PDF page: a line along the top or bottom of every page. */
export function PdfNumberWorkspace() {
  const [options, setOptions] = useToolOptions(pdfNumberManifest);
  const [rules] = useOutputRules();
  const running = useQueueStore((state) => state.tools['pdf-number'].batch.phase !== 'idle');
  // Copies of signed PDFs: made, but their signature no longer stands.
  const signed = useQueueStore((state) => {
    const queue = state.tools['pdf-number'];
    let count = 0;
    for (const id of queue.order) {
      const job = queue.jobs[id];
      if (job?.status === 'done' && job.warning) count += 1;
    }
    return count;
  });

  const nextStep = ({ stats, active, startable }: BatchSituation): NextStep | null => {
    if (stats.total === 0 || active) return null;
    const locked = countByCode(stats, 'password-protected');
    if (locked > 0) {
      return {
        tone: 'warn',
        text: `${plural(locked, 'PDF has', 'PDFs have')} a password. Remove it with Unlock (on the left), then number the unlocked copy.`,
      };
    }
    if (signed > 0) {
      return {
        tone: 'warn',
        text: `${plural(signed, 'PDF was', 'PDFs were')} digitally signed. The signature is not valid in the numbered ${signed === 1 ? 'copy' : 'copies'}; the ${signed === 1 ? 'original keeps its' : 'originals keep theirs'}.`,
      };
    }
    const none = countByCode(stats, 'page-selection');
    if (none > 0) {
      return {
        tone: 'info',
        text: `${plural(none, 'PDF has', 'PDFs have')} no page to draw on once the first is left out, so no copy was made.`,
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
    <ToolWorkspace
      tool={pdfNumberManifest}
      options={options}
      optionsPanel={<NumberOptionsPanel value={options} onChange={setOptions} disabled={running} />}
      startLabel={startLabel}
      dropHint="PDFs or folders"
      nextStep={nextStep}
      showSizes={false}
    />
  );
}
