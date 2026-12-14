import { CircleSlash, Equal, FileSpreadsheet, Lock, Maximize2, ShieldAlert } from 'lucide-react';
import { useMemo } from 'react';
import { spreadsheetsManifest } from '@shared/tools/spreadsheets';
import { PageHeader } from '../../app/PageHeader';
import { plural, type BatchSituation, type NextStep, type RunPlan } from '../../components/batch';
import { ToolWorkspace } from '../../components/ToolWorkspace';
import { countByCode } from '../../store/queue';
import { useToolOptions } from '../../store/settings';
import { registerPresenter } from '../look';
import { SpreadsheetsOptionsPanel } from './SpreadsheetsOptionsPanel';

const extOf = (path: string): string => {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
};

registerPresenter('spreadsheets', (job) => {
  if (job.status === 'processing') return { label: 'Converting' };
  if (job.status === 'done') {
    // Saved in its own format: only the cleanups changed it.
    const cleaned = job.outputPath !== undefined && extOf(job.outputPath) === extOf(job.name);
    return { label: cleaned ? 'Cleaned' : 'Converted', icon: FileSpreadsheet };
  }
  switch (job.code) {
    case 'nothing-to-do':
      return { label: 'Nothing to do', tone: 'nothing', icon: Equal };
    case 'empty':
      return { label: 'Empty', tone: 'nothing', icon: CircleSlash };
    case 'too-large':
      return { label: 'Too large', tone: 'cannot', icon: Maximize2 };
    case 'password-protected':
      return { label: 'Locked', tone: 'needs-you', icon: Lock };
    case 'unsafe':
      return { label: 'Unsafe', tone: 'cannot', icon: ShieldAlert };
    default:
      return undefined;
  }
});

/** Left out because of the settings: worth another go once they change. */
const SETTLED_BY_OPTIONS = new Set(['nothing-to-do', 'empty', 'too-large']);

const startLabel = ({ startable, retrying }: BatchSituation): string => {
  if (startable === 0) return 'Convert';
  return retrying === startable
    ? `Try ${plural(startable, 'file')} again`
    : `Convert ${plural(startable, 'file')}`;
};

/** Spreadsheets: workbooks to CSV and back, with spaces, blank rows and duplicates cleaned up. */
export function SpreadsheetsPage() {
  const [options, setOptions] = useToolOptions(spreadsheetsManifest);
  const tag = useMemo(() => JSON.stringify(options), [options]);

  const plan = useMemo<RunPlan>(
    () => ({
      tag,
      retryable: (job) =>
        job.code !== undefined && SETTLED_BY_OPTIONS.has(job.code) && job.ranWith !== tag,
    }),
    [tag],
  );

  const nextStep = ({ stats, active, retrying }: BatchSituation): NextStep | null => {
    if (stats.total === 0 || active) return null;
    if (retrying > 0) {
      return {
        tone: 'info',
        text: `${plural(retrying, 'file')} left out earlier will be tried again with these settings.`,
      };
    }
    const locked = countByCode(stats, 'password-protected');
    if (locked > 0) {
      return {
        tone: 'warn',
        text: `${plural(locked, 'file has', 'files have')} a password. Remove it with Unlock (on the left), then convert the unlocked copy.`,
      };
    }
    const tooLarge = countByCode(stats, 'too-large');
    if (tooLarge > 0) {
      return {
        tone: 'warn',
        text: `${plural(tooLarge, 'file is', 'files are')} too large for this tool. ${tooLarge === 1 ? 'Its row says' : 'Each row says'} why.`,
      };
    }
    const unsafe = countByCode(stats, 'unsafe');
    if (unsafe > 0) {
      return {
        tone: 'warn',
        text: `${plural(unsafe, 'file was', 'files were')} not read, because ${unsafe === 1 ? 'it is' : 'they are'} built in a way no real workbook is. ${unsafe === 1 ? 'Its row says' : 'Each row says'} how.`,
      };
    }
    const nothing = countByCode(stats, 'nothing-to-do');
    if (nothing > 0) {
      return {
        tone: 'info',
        text: `${plural(nothing, 'file was', 'files were')} already ${options.format === 'csv' ? 'CSV' : '.xlsx'}, so there was nothing to do. Tick a cleanup to change ${nothing === 1 ? 'it' : 'them'}.`,
      };
    }
    const empty = countByCode(stats, 'empty');
    if (empty > 0) {
      return {
        tone: 'info',
        text: `${plural(empty, 'file holds', 'files hold')} nothing, so no copy was made.`,
      };
    }
    return null;
  };

  return (
    <>
      <PageHeader
        title="Spreadsheets"
        tour="spreadsheets"
        subtitle="Turn Excel workbooks into CSV and back, and clear out stray spaces, blank rows and duplicates, in bulk."
      />
      <ToolWorkspace
        tool={spreadsheetsManifest}
        options={options}
        optionsPanel={<SpreadsheetsOptionsPanel value={options} onChange={setOptions} />}
        startLabel={startLabel}
        dropHint="spreadsheets or folders"
        kinds="Excel workbooks (.xlsx, .xlsm, .xls) and CSV files."
        plan={plan}
        nextStep={nextStep}
      />
    </>
  );
}
