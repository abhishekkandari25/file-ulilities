import { Lock } from 'lucide-react';
import { useMemo } from 'react';
import { FILE_NAME_PART } from '@shared/output-rules';
import { pdfMergeManifest } from '@shared/tools/pdf-merge';
import { plural, type BatchSituation, type NextStep, type RunPlan } from '../../components/batch';
import { ToolWorkspace } from '../../components/ToolWorkspace';
import { Field, TextField } from '../../components/ui';
import { countByCode, useQueueStore } from '../../store/queue';
import { useToolOptions } from '../../store/settings';
import { registerPresenter } from '../look';

registerPresenter('pdf-merge', (job) => {
  if (job.status === 'processing') return { label: 'Merging' };
  if (job.status === 'done') return { label: 'Merged' };
  switch (job.code) {
    case 'password-protected':
      return { label: 'Locked', tone: 'needs-you', icon: Lock };
    case 'restricted':
      return { label: 'Restricted', tone: 'needs-you', icon: Lock };
    default:
      return undefined;
  }
});

const isFileName = (value: string): boolean => {
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 120 && FILE_NAME_PART.test(trimmed);
};

const startLabel = ({ startable }: BatchSituation): string =>
  startable < 2 ? 'Merge' : `Merge ${startable} PDFs`;

/** "it" or "them", for a sentence about `count` files. */
const them = (count: number): string => (count === 1 ? 'it' : 'them');

const nextStep = ({ stats, active }: BatchSituation): NextStep | null => {
  if (stats.total === 0 || active) return null;
  // A row that failed stays out of the next merge until it is tried again.
  const locked = countByCode(stats, 'password-protected');
  if (locked > 0) {
    return {
      tone: 'warn',
      text: `${plural(locked, 'PDF has', 'PDFs have')} a password and will be left out. Remove it with Unlock (on the left), then add the unlocked copy.`,
    };
  }
  const restricted = countByCode(stats, 'restricted');
  if (restricted > 0) {
    return {
      tone: 'warn',
      text: `${plural(restricted, 'PDF is', 'PDFs are')} restricted and will be left out. Remove the restriction with Unlock (on the left), then add the unlocked copy.`,
    };
  }
  const unreadable = stats.failed + stats.skipped;
  if (unreadable > 0) {
    return {
      tone: 'warn',
      text: `${plural(unreadable, 'PDF')} could not be read and will be left out. Remove ${them(unreadable)} from the list, or add a working copy.`,
    };
  }
  return null;
};

/** The Merge tab of the PDF page: every PDF in the list, as one. */
export function PdfMergeWorkspace() {
  const [options, setOptions] = useToolOptions(pdfMergeManifest);
  // The rows that would go into the merge: what is waiting, and an earlier
  // result's inputs, which are merged again.
  const going = useQueueStore((state) => {
    const queue = state.tools['pdf-merge'];
    let count = 0;
    for (const id of queue.order) {
      const status = queue.jobs[id]?.status;
      if (status === 'queued' || status === 'done') count += 1;
    }
    return count;
  });
  const left = useQueueStore((state) => state.tools['pdf-merge'].order.length) - going;

  const plan = useMemo<RunPlan>(
    () => ({
      blocker:
        going !== 1
          ? null
          : left > 0
            ? 'Only one PDF in the list can go in, and a merge needs two. Add another PDF.'
            : 'Add at least one more PDF to merge.',
    }),
    [going, left],
  );

  return (
    <ToolWorkspace
      tool={pdfMergeManifest}
      options={options}
      optionsPanel={
        <div className="flex flex-col gap-2">
          <Field label="File name">
            <TextField
              label="Merged PDF file name"
              value={options.fileName}
              validate={isFileName}
              onCommit={(fileName) => setOptions({ ...options, fileName: fileName.trim() })}
              className="w-48"
            />
            <span className="text-[12px] text-muted">.pdf</span>
          </Field>
          <p className="text-[12px] text-faint">
            Every page of each PDF, in the order shown below. Drag a row by its handle to reorder,
            or sort the list. The originals are left as they are.
          </p>
        </div>
      }
      startLabel={startLabel}
      dropHint="PDFs or folders"
      plan={plan}
      nextStep={nextStep}
      orderLabel="Order"
    />
  );
}
