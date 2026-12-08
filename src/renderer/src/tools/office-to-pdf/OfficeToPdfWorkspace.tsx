import { Ban, FileCheck, FileX, Lock, Maximize2, Puzzle, ShieldAlert } from 'lucide-react';
import { useMemo } from 'react';
import { officeToPdfManifest } from '@shared/tools/office-to-pdf';
import { plural, type BatchSituation, type NextStep, type RunPlan } from '../../components/batch';
import { ToolWorkspace } from '../../components/ToolWorkspace';
import { useAddonsStore } from '../../store/addons';
import { countByCode } from '../../store/queue';
import { useToolOptions } from '../../store/settings';
import { registerPresenter } from '../look';
import { AddonNotice } from '../video/AddonNotice';
import { engineKey, fingerprint } from '../video/run-tags';

registerPresenter('office-to-pdf', (job) => {
  // LibreOffice says nothing while it works, so no percentage is made up.
  if (job.status === 'processing') return { label: 'Converting', indeterminate: true };
  if (job.status === 'done') return { label: 'Converted', icon: FileCheck };
  switch (job.code) {
    case 'addon-missing':
      return { label: 'Needs add-on', tone: 'needs-you', icon: Puzzle };
    case 'password-protected':
      return { label: 'Locked', tone: 'needs-you', icon: Lock };
    case 'unsafe':
      return { label: 'Not safe to open', icon: ShieldAlert };
    case 'unsupported':
      return { label: 'Not supported', icon: Ban };
    case 'read-error':
      return { label: 'Cannot read', icon: FileX };
    case 'too-large':
      return { label: 'Too large', icon: Maximize2 };
    default:
      return undefined;
  }
});

/** Left out because of the LibreOffice used: worth another go with another one. */
const SETTLED_BY_ENGINE = new Set(['addon-missing', 'engine-crashed']);

const startLabel = ({ startable, retrying }: BatchSituation): string => {
  if (startable === 0) return 'Convert';
  return retrying === startable
    ? `Try ${plural(startable, 'file')} again`
    : `Convert ${plural(startable, 'file')}`;
};

/** The Office → PDF tab of the PDF page: Word and PowerPoint files made into PDFs by LibreOffice. */
export function OfficeToPdfWorkspace({ onOpenAddOns }: { onOpenAddOns(): void }) {
  const [options] = useToolOptions(officeToPdfManifest);
  const libreoffice = useAddonsStore((state) => state.states.libreoffice);
  const hasEngine = Boolean(libreoffice?.installed);
  // Which LibreOffice a run used: a row it could not do gets another go once
  // another is chosen (or the same one, upgraded).
  const tag = fingerprint(engineKey(libreoffice));

  const plan = useMemo<RunPlan>(
    () => ({
      tag,
      retryable: (job) =>
        hasEngine &&
        job.code !== undefined &&
        SETTLED_BY_ENGINE.has(job.code) &&
        job.ranWith !== tag,
    }),
    [tag, hasEngine],
  );

  const nextStep = ({ stats, active, retrying }: BatchSituation): NextStep | null => {
    if (stats.total === 0 || active) return null;
    if (retrying > 0) {
      return {
        tone: 'info',
        text: `${plural(retrying, 'file')} left out earlier will be tried again with this LibreOffice.`,
      };
    }
    const needAddon = countByCode(stats, 'addon-missing');
    if (needAddon > 0) {
      return {
        tone: 'warn',
        text: hasEngine
          ? 'LibreOffice could not be started. Check it on the Add-Ons page, then come back and try again.'
          : `${plural(needAddon, 'file needs', 'files need')} LibreOffice. Install it, choose it on the Add-Ons page, then come back and try again.`,
      };
    }
    const locked = countByCode(stats, 'password-protected');
    if (locked > 0) {
      return {
        tone: 'warn',
        text: `${plural(locked, 'file has', 'files have')} a password. Remove it with Unlock (on the left), or in Word or LibreOffice, then convert the copy without it.`,
      };
    }
    const unsafe = countByCode(stats, 'unsafe');
    if (unsafe > 0) {
      return {
        tone: 'warn',
        text: `${plural(unsafe, 'file was', 'files were')} not opened, to keep this computer safe. Each row says why.`,
      };
    }
    const failed = countByCode(stats, 'engine-crashed', 'read-error', 'error');
    if (failed > 0) {
      return {
        tone: 'warn',
        text: `${plural(failed, 'file')} could not be converted. Each row says why.`,
      };
    }
    return null;
  };

  return (
    <ToolWorkspace
      tool={officeToPdfManifest}
      options={options}
      optionsPanel={
        <div className="flex flex-col gap-2">
          {libreoffice && !hasEngine && (
            <AddonNotice
              onOpenAddOns={onOpenAddOns}
              needs="Office → PDF runs on LibreOffice, which you install yourself; this app does not download it."
              later="Files can be added now and converted once it is chosen on the Add-Ons page."
              testId="office-addon-notice"
            />
          )}
          <p className="text-[12px] text-faint">
            Each file becomes a PDF of the same name. LibreOffice lays the pages out, so a page may
            differ a little from Word or PowerPoint, most of all where a font is not on this
            computer and a similar one is used. Macros are never run, and nothing is fetched from
            the internet.
          </p>
        </div>
      }
      startLabel={startLabel}
      dropHint="documents, presentations or folders"
      kinds="Word, PowerPoint, RTF, and OpenDocument text and presentations."
      plan={plan}
      nextStep={nextStep}
      // A PDF is a different thing from the file it was made from: comparing
      // their sizes would say nothing.
      showSizes={false}
    />
  );
}
