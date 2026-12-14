import { Eraser, FileCheck2, Lock, Signature } from 'lucide-react';
import { metadataManifest } from '@shared/tools/metadata';
import { PageHeader } from '../../app/PageHeader';
import { plural, type BatchSituation, type NextStep } from '../../components/batch';
import { ToolWorkspace } from '../../components/ToolWorkspace';
import { countByCode, useQueueStore } from '../../store/queue';
import { useOutputRules } from '../../store/settings';
import { registerPresenter } from '../look';
import { whereCopiesAre } from '../unlock/UnlockPage';

registerPresenter('metadata', (job) => {
  if (job.status === 'processing') return { label: 'Cleaning' };
  // A copy whose comments still name people is a warning, which keeps its own tone and icon.
  if (job.status === 'done')
    return job.warning ? { label: 'Cleaned' } : { label: 'Cleaned', icon: Eraser };
  switch (job.code) {
    case 'nothing-to-do':
      return { label: 'Nothing to remove', tone: 'nothing', icon: FileCheck2 };
    case 'password-protected':
      return { label: 'Locked', tone: 'needs-you', icon: Lock };
    case 'signed':
      return { label: 'Signed', tone: 'needs-you', icon: Signature };
    default:
      return undefined;
  }
});

const REMOVED = [
  'PDFs: title, author, subject, keywords, the programs that made the file, its dates, and its XMP metadata.',
  'Word, Excel and PowerPoint: author, who saved it last, company, manager, title, template, editing time, dates, and custom properties.',
];

const KEPT = [
  'Everything on the pages, sheets and slides, exactly as it was.',
  'Comments and tracked changes, with the names on them: a row says so when a file has any. Remove those in Word, Excel or PowerPoint.',
  'The limits on printing and copying that a PDF has.',
];

function MetadataNote() {
  return (
    <div className="grid max-w-5xl gap-x-8 gap-y-2 text-[13px] md:grid-cols-2" role="note">
      <div>
        <h2 className="text-[12px] font-medium text-muted">Taken out of the copy</h2>
        <ul className="mt-1 list-disc space-y-0.5 pl-4.5">
          {REMOVED.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </div>
      <div>
        <h2 className="text-[12px] font-medium text-muted">Left as it is</h2>
        <ul className="mt-1 list-disc space-y-0.5 pl-4.5">
          {KEPT.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </div>
      <p className="text-[12px] text-faint md:col-span-2">
        For photos, use Images: its copies carry no camera details and no location.
      </p>
    </div>
  );
}

const startLabel = ({ startable, retrying }: BatchSituation): string => {
  if (startable === 0) return 'Remove metadata';
  return retrying === startable
    ? `Try ${plural(startable, 'file')} again`
    : `Clean ${plural(startable, 'file')}`;
};

/** Remove metadata: copies of PDFs and Office files that say nothing about who made them. */
export function MetadataPage() {
  const [rules] = useOutputRules();
  // Copies that were made, but whose comments or tracked changes still name people.
  const named = useQueueStore((state) => {
    const queue = state.tools.metadata;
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
        text: `${plural(locked, 'file has', 'files have')} a password. Remove it with Unlock (on the left), then clean the unlocked copy.`,
      };
    }
    if (named > 0) {
      return {
        tone: 'warn',
        text: `${plural(named, 'copy still has', 'copies still have')} comments or tracked changes that name people. Remove those in Word, Excel or PowerPoint.`,
      };
    }
    const signed = countByCode(stats, 'signed');
    if (signed > 0) {
      return {
        tone: 'info',
        text: `${plural(signed, 'PDF is', 'PDFs are')} digitally signed, and a copy without its metadata would break the signature, so ${signed === 1 ? 'it was' : 'they were'} left as ${signed === 1 ? 'it is' : 'they are'}.`,
      };
    }
    const nothing = countByCode(stats, 'nothing-to-do');
    if (nothing > 0 && startable === 0 && stats.done === 0) {
      return {
        tone: 'info',
        text: `${plural(nothing, 'file')} had no metadata to remove, so no copy was made.`,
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
        title="Remove metadata"
        subtitle="Makes copies of PDFs and Office files without the author, company, dates and other details they carry about themselves."
        tour="metadata"
      />
      <ToolWorkspace
        tool={metadataManifest}
        options={{}}
        optionsPanel={<MetadataNote />}
        startLabel={startLabel}
        dropHint="PDFs, Office files or folders"
        kinds="PDF, and Word, Excel and PowerPoint files (.docx, .xlsx, .pptx)"
        nextStep={nextStep}
        showSizes={false}
      />
    </>
  );
}
