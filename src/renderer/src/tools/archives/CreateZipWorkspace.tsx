import { FileArchive } from 'lucide-react';
import { FILE_NAME_PART } from '@shared/output-rules';
import { archiveCreateManifest } from '@shared/tools/archives';
import { plural, type BatchSituation, type NextStep } from '../../components/batch';
import { ToolWorkspace } from '../../components/ToolWorkspace';
import { Field, TextField } from '../../components/ui';
import { useToolOptions } from '../../store/settings';
import { registerPresenter } from '../look';

registerPresenter('archive-create', (job) => {
  if (job.status === 'processing') return { label: 'Zipping' };
  if (job.status === 'done') return { label: 'Zipped', icon: FileArchive };
  return undefined;
});

const isFileName = (value: string): boolean => {
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 120 && FILE_NAME_PART.test(trimmed);
};

const startLabel = ({ startable }: BatchSituation): string =>
  startable === 0 ? 'Create ZIP' : `Zip ${plural(startable, 'file')}`;

const nextStep = ({ stats, active }: BatchSituation): NextStep | null => {
  if (stats.total === 0 || active) return null;
  // A row that failed stays out of the next ZIP until it is tried again.
  const unreadable = stats.failed + stats.skipped;
  if (unreadable > 0) {
    return {
      tone: 'warn',
      text: `${plural(unreadable, 'file')} could not be read and will be left out. Remove ${
        unreadable === 1 ? 'it' : 'them'
      } from the list, or add ${unreadable === 1 ? 'it' : 'them'} again.`,
    };
  }
  return null;
};

/** The Create ZIP tab: every file in the list, as one ZIP archive. */
export function CreateZipWorkspace() {
  const [options, setOptions] = useToolOptions(archiveCreateManifest);
  return (
    <ToolWorkspace
      tool={archiveCreateManifest}
      options={options}
      optionsPanel={
        <div className="flex flex-col gap-2">
          <Field label="File name">
            <TextField
              label="ZIP file name"
              value={options.fileName}
              validate={isFileName}
              onCommit={(fileName) => setOptions({ ...options, fileName: fileName.trim() })}
              className="w-48"
            />
            <span className="text-[12px] text-muted">.zip</span>
          </Field>
          <p className="text-[12px] text-faint">
            A folder you add keeps its folders inside the ZIP; files added on their own go at the
            top. Pictures, videos and other files that are compressed already are stored as they
            are. The originals are left as they are.
          </p>
        </div>
      }
      startLabel={startLabel}
      dropHint="files or folders"
      kinds="Any kind of file"
      nextStep={nextStep}
      orderLabel="Order"
    />
  );
}
