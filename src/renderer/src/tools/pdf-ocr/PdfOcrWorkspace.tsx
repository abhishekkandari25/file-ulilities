import {
  ChevronsLeft,
  FileCheck2,
  Languages,
  Lock,
  Maximize2,
  Puzzle,
  ScanText,
  Signature,
  X,
} from 'lucide-react';
import { useMemo } from 'react';
import type { DataItemState } from '@shared/data-packs';
import { BUNDLED_LANGUAGE, languageList, languageName } from '@shared/ocr-languages';
import { MAX_OCR_LANGUAGES, pdfOcrManifest, type PdfOcrOptions } from '@shared/tools/pdf-ocr';
import { plural, type BatchSituation, type NextStep, type RunPlan } from '../../components/batch';
import { ToolWorkspace } from '../../components/ToolWorkspace';
import { Button, cx, IconButton, Select } from '../../components/ui';
import { useOcrData } from '../../store/data-packs';
import { countByCode } from '../../store/queue';
import { useToolOptions } from '../../store/settings';
import { registerPresenter } from '../look';

registerPresenter('pdf-ocr', (job) => {
  if (job.status === 'processing') return { label: 'Reading' };
  // A page with nothing on it is a warning on a done row, which keeps its own tone and icon.
  if (job.status === 'done') return { label: 'Searchable' };
  switch (job.code) {
    case 'already-searchable':
      return { label: 'Already searchable', tone: 'nothing', icon: FileCheck2 };
    case 'no-text':
      return { label: 'No text found', tone: 'nothing', icon: ScanText };
    case 'addon-missing':
      return { label: 'Language missing', tone: 'needs-you', icon: Languages };
    case 'password-protected':
      return { label: 'Locked', tone: 'needs-you', icon: Lock };
    case 'restricted':
      return { label: 'Restricted', tone: 'needs-you', icon: Lock };
    case 'signed':
      return { label: 'Signed', tone: 'needs-you', icon: Signature };
    case 'too-large':
      return { label: 'Too large', tone: 'cannot', icon: Maximize2 };
    default:
      return undefined;
  }
});

/** The chosen languages that are not installed (any more), once that is known. */
export function missingOf(
  chosen: readonly string[],
  installed: readonly DataItemState[],
): string[] {
  const have = new Set(installed.map((item) => item.code));
  return chosen.filter((code) => !have.has(code));
}

/** "German is no longer installed. …", or null when every chosen language is there. */
export function missingLanguagesText(missing: readonly string[]): string | null {
  if (missing.length === 0) return null;
  const one = missing.length === 1;
  return `${languageList(missing)} ${one ? 'is' : 'are'} no longer installed. Add ${one ? 'it' : 'them'} again on the Add-Ons page, or remove ${one ? 'it' : 'them'} here.`;
}

interface PanelProps {
  value: PdfOcrOptions;
  onChange(next: PdfOcrOptions): void;
  installed: readonly DataItemState[];
  missing: readonly string[];
  orientation: boolean;
  onOpenAddOns(): void;
  /** Said before the languages, where they are not all there is to know. */
  intro?: string;
}

const NONE = '';

/** The languages to read in. Shared with Extract text, which reads the same way. */
export function OcrOptionsPanel({
  value,
  onChange,
  installed,
  missing,
  orientation,
  onOpenAddOns,
  intro,
}: PanelProps) {
  const chosen = value.languages;
  const setLanguages = (languages: string[]): void => onChange({ ...value, languages });
  const full = chosen.length >= MAX_OCR_LANGUAGES;
  const addable = installed.filter((item) => !chosen.includes(item.code));
  const options = [
    {
      value: NONE,
      label: full
        ? `Up to ${MAX_OCR_LANGUAGES} languages at once`
        : addable.length === 0
          ? 'No other languages installed'
          : 'Add a language…',
      disabled: true,
    },
    ...addable.map((item) => ({ value: item.code, label: item.name })),
  ];

  return (
    <div className="flex flex-col gap-2.5" data-testid="ocr-options">
      {intro && <p className="text-[13px] text-fg">{intro}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[12px] text-muted">Languages</span>
        <ul aria-label="Chosen languages" className="flex flex-wrap items-center gap-1.5">
          {chosen.map((code, index) => {
            const gone = missing.includes(code);
            const name = languageName(code);
            return (
              <li
                key={code}
                data-testid={`ocr-language-${code}`}
                className={cx(
                  'inline-flex h-7 items-center gap-1 rounded-md border pr-0.5 pl-2.5 text-[13px]',
                  gone
                    ? 'border-warn bg-warn-soft text-warn'
                    : 'border-line-strong bg-panel text-fg',
                  chosen.length === 1 && !gone && 'pr-2.5',
                )}
              >
                <span className={cx(gone && 'line-through')}>{name}</span>
                {gone ? (
                  <span className="text-[11.5px] font-medium">not installed</span>
                ) : (
                  index === 0 &&
                  chosen.length > 1 && <span className="text-[11.5px] text-muted">main</span>
                )}
                {index > 0 && !gone && (
                  <IconButton
                    label={`Make ${name} the main language`}
                    onClick={() => setLanguages([code, ...chosen.filter((c) => c !== code)])}
                  >
                    <ChevronsLeft size={13} />
                  </IconButton>
                )}
                {/* A missing language can always go; the last one left gives way to English. */}
                {(chosen.length > 1 || gone) && (
                  <IconButton
                    label={`Remove ${name}`}
                    onClick={() => {
                      const rest = chosen.filter((c) => c !== code);
                      setLanguages(rest.length > 0 ? rest : [BUNDLED_LANGUAGE]);
                    }}
                  >
                    <X size={13} />
                  </IconButton>
                )}
              </li>
            );
          })}
        </ul>
        <Select<string>
          label="Add a language"
          value={NONE}
          options={options}
          disabled={full || addable.length === 0}
          onChange={(code) => code !== NONE && setLanguages([...chosen, code])}
          className="max-w-56"
        />
      </div>
      <p className="text-[12px] text-faint">
        {`Choose the languages the files are written in, up to ${MAX_OCR_LANGUAGES}. The first is read best; each one more makes reading slower. `}
        {orientation
          ? 'Pages that are sideways or upside down are turned the right way before they are read.'
          : 'Scans should be the right way up.'}
      </p>
      <div
        role="note"
        data-testid="ocr-addons-note"
        className={cx(
          'flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md px-3 py-2 text-[13px]',
          missing.length > 0 ? 'bg-warn-soft' : 'bg-sunken',
        )}
      >
        <Puzzle
          size={15}
          className={cx('shrink-0', missing.length > 0 ? 'text-warn' : 'text-muted')}
          aria-hidden
        />
        <span className="min-w-0 flex-1">
          {missing.length > 0
            ? missingLanguagesText(missing)
            : `Add languages on the Add-Ons page. ${languageName(BUNDLED_LANGUAGE)} comes with the app; the others are free downloads of a few megabytes each.`}
          {!orientation &&
            ' Page orientation, also there, turns pages that are sideways or upside down before reading.'}
        </span>
        <Button onClick={onOpenAddOns}>Open Add-Ons</Button>
      </div>
    </div>
  );
}

/** The Make searchable tab of the PDF page: adds an invisible layer of text to scans and images. */
export function PdfOcrWorkspace({ onOpenAddOns }: { onOpenAddOns(): void }) {
  const [options, setOptions] = useToolOptions(pdfOcrManifest);
  const { loaded, installed, orientation } = useOcrData();
  // Until the main process has said what is installed, nothing is missing.
  const missing = useMemo(
    () => (loaded ? missingOf(options.languages, installed) : []),
    [loaded, options.languages, installed],
  );
  const blocker = missingLanguagesText(missing);

  const plan = useMemo<RunPlan>(() => {
    const tag = JSON.stringify(options);
    return {
      tag,
      blocker,
      // A file left out for a missing language gets another go once it is
      // there (or another is chosen); one with no text found, once the
      // languages change.
      retryable: (job) =>
        (job.code === 'addon-missing' && blocker === null) ||
        (job.code === 'no-text' && job.ranWith !== tag),
    };
  }, [options, blocker]);

  const startLabel = ({ startable, retrying }: BatchSituation): string => {
    if (startable === 0) return 'Make searchable';
    return retrying === startable
      ? `Try ${plural(startable, 'file')} again`
      : `Make ${plural(startable, 'file')} searchable`;
  };

  const nextStep = ({ stats, active, retrying }: BatchSituation): NextStep | null => {
    if (stats.total === 0 || active) return null;
    if (retrying > 0) {
      return {
        tone: 'info',
        text: `${plural(retrying, 'file')} left out earlier will be tried again with these languages.`,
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
        text: `${plural(restricted, 'file is', 'files are')} restricted against changes. Remove the restriction with Unlock (on the left) first.`,
      };
    }
    const signed = countByCode(stats, 'signed');
    if (signed > 0) {
      return {
        tone: 'info',
        text: `${plural(signed, 'file is', 'files are')} digitally signed, and adding text would break the signature, so ${signed === 1 ? 'it was' : 'they were'} left as ${signed === 1 ? 'it is' : 'they are'}.`,
      };
    }
    const tooLarge = countByCode(stats, 'too-large');
    if (tooLarge > 0) {
      return {
        tone: 'warn',
        text: `${plural(tooLarge, 'file is', 'files are')} too large to read. Each row says why.`,
      };
    }
    const none = countByCode(stats, 'no-text');
    if (none > 0) {
      return {
        tone: 'info',
        text: `No text was found in ${plural(none, 'file')}. If ${none === 1 ? 'it is' : 'they are'} in another language, choose it and try again.`,
      };
    }
    const already = countByCode(stats, 'already-searchable');
    if (already > 0) {
      return {
        tone: 'info',
        text: `${plural(already, 'file')} already had text on every page, so no copy was made.`,
      };
    }
    return null;
  };

  return (
    <ToolWorkspace
      tool={pdfOcrManifest}
      options={options}
      optionsPanel={
        <OcrOptionsPanel
          value={options}
          onChange={setOptions}
          installed={installed}
          missing={missing}
          orientation={orientation}
          onOpenAddOns={onOpenAddOns}
        />
      }
      startLabel={startLabel}
      dropHint="PDFs, images or folders"
      kinds="PDFs, and images: JPEG, PNG, TIFF, WebP, GIF, AVIF, HEIC and BMP."
      plan={plan}
      nextStep={nextStep}
    />
  );
}
