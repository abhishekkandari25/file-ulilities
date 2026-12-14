import { FileText, Languages, Lock, Maximize2, ScanText } from 'lucide-react';
import { useMemo } from 'react';
import { extractTextManifest } from '@shared/tools/extract-text';
import { plural, type BatchSituation, type NextStep, type RunPlan } from '../../components/batch';
import { ToolWorkspace } from '../../components/ToolWorkspace';
import { useOcrData } from '../../store/data-packs';
import { countByCode } from '../../store/queue';
import { useToolOptions } from '../../store/settings';
import { registerPresenter } from '../look';
import { missingLanguagesText, missingOf, OcrOptionsPanel } from '../pdf-ocr/PdfOcrWorkspace';

registerPresenter('extract-text', (job) => {
  if (job.status === 'processing') return { label: 'Reading' };
  if (job.status === 'done') return { label: 'Text saved', icon: FileText };
  switch (job.code) {
    case 'no-text':
      return { label: 'No text found', tone: 'nothing', icon: ScanText };
    case 'addon-missing':
      return { label: 'Language missing', tone: 'needs-you', icon: Languages };
    case 'password-protected':
      return { label: 'Locked', tone: 'needs-you', icon: Lock };
    case 'restricted':
      return { label: 'Restricted', tone: 'needs-you', icon: Lock };
    case 'too-large':
      return { label: 'Too large', tone: 'cannot', icon: Maximize2 };
    default:
      return undefined;
  }
});

const startLabel = ({ startable, retrying }: BatchSituation): string => {
  if (startable === 0) return 'Save text';
  return retrying === startable
    ? `Try ${plural(startable, 'file')} again`
    : `Save the text of ${plural(startable, 'file')}`;
};

/** The To text tab of the PDF page: the text of PDFs, scans and photos as .txt files. */
export function ExtractTextWorkspace({ onOpenAddOns }: { onOpenAddOns(): void }) {
  const [options, setOptions] = useToolOptions(extractTextManifest);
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
      // there; one with no text found, once the languages change.
      retryable: (job) =>
        (job.code === 'addon-missing' && blocker === null) ||
        (job.code === 'no-text' && job.ranWith !== tag),
    };
  }, [options, blocker]);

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
        text: `${plural(restricted, 'PDF limits', 'PDFs limit')} copying, which a text file would not keep. Lift the limit with Unlock (on the left) first.`,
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
    return null;
  };

  return (
    <ToolWorkspace
      tool={extractTextManifest}
      options={options}
      optionsPanel={
        <OcrOptionsPanel
          value={options}
          onChange={setOptions}
          installed={installed}
          missing={missing}
          orientation={orientation}
          onOpenAddOns={onOpenAddOns}
          intro="Text a PDF already has is saved exactly as it is. Pages that are pictures, and scans and photos, are read; what is read is never perfect, so check what matters."
        />
      }
      startLabel={startLabel}
      dropHint="PDFs, images or folders"
      kinds="PDFs, and images: JPEG, PNG, TIFF, WebP, GIF, AVIF, HEIC and BMP."
      plan={plan}
      nextStep={nextStep}
      showSizes={false}
    />
  );
}
