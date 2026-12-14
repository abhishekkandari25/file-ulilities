import { Ban, KeyRound, Lock, LockKeyhole } from 'lucide-react';
import { useMemo } from 'react';
import {
  protectManifest,
  protectPasswordProblem,
  zipPasswordProblem,
  type ZipEncryption,
} from '@shared/tools/protect';
import { PageHeader } from '../../app/PageHeader';
import { plural, type BatchSituation, type NextStep, type RunPlan } from '../../components/batch';
import { ToolWorkspace } from '../../components/ToolWorkspace';
import { Field, Select } from '../../components/ui';
import { countByCode, useQueueStore } from '../../store/queue';
import { useOutputRules, useToolOptions } from '../../store/settings';
import { registerPresenter } from '../look';
import { whereCopiesAre } from '../unlock/UnlockPage';
import { PasswordPair } from './PasswordPair';
import { useProtectSession } from './session';

// What happened to a file, in the words of someone protecting files. Amber
// means the user can do something about it; grey means nothing needed doing.
registerPresenter('protect', (job) => {
  if (job.status === 'processing') return { label: 'Protecting' };
  if (job.status === 'done') return { label: 'Protected', icon: LockKeyhole };
  switch (job.code) {
    case 'password-protected':
      return { label: 'Has a password', tone: 'nothing', icon: Lock };
    case 'restricted':
      return { label: 'Restricted', tone: 'needs-you', icon: Lock };
    case 'unsupported':
      return { label: 'Not supported', icon: Ban };
    case 'password-needed':
      return { label: 'Needs password', tone: 'needs-you', icon: KeyRound };
    default:
      return undefined;
  }
});

const ZIP_ENCRYPTION_OPTIONS: ReadonlyArray<{ value: ZipEncryption; label: string }> = [
  { value: 'aes-256', label: 'Strong (AES-256)' },
  { value: 'zipcrypto', label: 'Opens anywhere (weak)' },
];

const ZIP_ENCRYPTION_HINTS: Record<ZipEncryption, string> = {
  'aes-256':
    'Some unzip tools built into Windows and macOS cannot open it; 7-Zip, WinRAR and Keka can. File names inside stay readable.',
  zipcrypto:
    'Opens in nearly every unzip program, but the scheme is old and easily broken. File names inside stay readable.',
};

const startLabel = ({ startable, retrying }: BatchSituation): string => {
  if (startable === 0) return 'Protect';
  return retrying === startable
    ? `Try ${plural(startable, 'file')} again`
    : `Protect ${plural(startable, 'file')}`;
};

/** Why these two boxes cannot protect anything yet, or null when they can. */
function passwordBlocker(password: string, confirm: string): string | null {
  if (password === '') return 'Type a password above.';
  const problem = protectPasswordProblem(password);
  if (problem) return problem;
  if (confirm === '') return 'Type the password again, to be sure it is the one you meant.';
  if (confirm !== password) return 'The two passwords are not the same.';
  return null;
}

/** Protect: make password-protected copies of PDFs, Office files and ZIP archives. */
export function ProtectPage() {
  const [options, setOptions] = useToolOptions(protectManifest);
  const [rules] = useOutputRules();
  const password = useProtectSession((state) => state.password);
  const confirm = useProtectSession((state) => state.confirm);
  const running = useQueueStore((state) => state.tools.protect.batch.phase !== 'idle');
  // Whether a ZIP archive is among the files the main button would start.
  const zipWaiting = useQueueStore((state) => {
    const queue = state.tools.protect;
    return queue.order.some((id) => {
      const job = queue.jobs[id];
      return (
        job !== undefined &&
        /\.zip$/i.test(job.name) &&
        (job.status === 'queued' || job.code === 'password-needed')
      );
    });
  });
  // The full reason, and what to do, is shown under the password; the bar
  // beside the button has room for one short line.
  const zipProblem = zipWaiting ? zipPasswordProblem(password) : null;

  const plan = useMemo<RunPlan>(() => {
    const blocker =
      passwordBlocker(password, confirm) ??
      (zipProblem ? 'ZIP archives need a password of English letters, digits and symbols.' : null);
    return {
      retryable: (job) => job.code === 'password-needed',
      blocker,
      // The password reaches the workers only now, so a batch runs with the
      // one it was started with from its first file to its last.
      prepare: async () => {
        await window.api.secrets.set('protect', [password]);
      },
    };
  }, [password, confirm, zipProblem]);

  const nextStep = ({ stats, active, startable }: BatchSituation): NextStep | null => {
    if (stats.total === 0 || active) return null;
    const restricted = countByCode(stats, 'restricted');
    if (restricted > 0) {
      return {
        tone: 'warn',
        text: `${plural(restricted, 'PDF limits', 'PDFs limit')} printing or copying with a password of ${restricted === 1 ? 'its' : 'their'} own. Remove it with Unlock first, then protect the copy.`,
      };
    }
    const unsupported = countByCode(stats, 'unsupported');
    if (unsupported > 0) {
      return {
        tone: 'warn',
        text: `${plural(unsupported, 'file')} could not be given a password. ${unsupported === 1 ? 'Its row says' : 'Their rows say'} why.`,
      };
    }
    if (startable === 0 && stats.done > 0 && stats.failed === 0) {
      const one = stats.done === 1;
      return {
        tone: 'info',
        text: `${one ? 'The copy is' : 'The copies are'} ${whereCopiesAre(rules, one)}. Keep the password somewhere safe: without it, nobody can open ${one ? 'it' : 'them'}, not even this app.`,
      };
    }
    const already = countByCode(stats, 'password-protected');
    if (startable === 0 && already > 0 && already === stats.total) {
      return {
        tone: 'info',
        text:
          already === 1
            ? 'That file already has a password, so it was left as it is.'
            : 'Those files already have passwords, so they were left as they are.',
      };
    }
    return null;
  };

  return (
    <>
      <PageHeader
        title="Protect"
        tour="protect"
        subtitle="Puts a password on copies of PDFs, Word, Excel and PowerPoint files and ZIP archives. The originals are left as they are."
      />
      <ToolWorkspace
        tool={protectManifest}
        options={options}
        optionsPanel={(batch) => (
          <div className="flex flex-col gap-2.5">
            <PasswordPair onSubmit={batch.start} disabled={running} zipProblem={zipProblem} />
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Field label="ZIP archives">
                <Select
                  label="ZIP encryption"
                  value={options.zipEncryption}
                  options={ZIP_ENCRYPTION_OPTIONS}
                  disabled={running}
                  onChange={(zipEncryption) => setOptions({ ...options, zipEncryption })}
                />
              </Field>
              <span className="text-[12px] text-faint">
                {ZIP_ENCRYPTION_HINTS[options.zipEncryption]}
              </span>
            </div>
          </div>
        )}
        startLabel={startLabel}
        dropHint="files or folders to protect"
        kinds="PDF, Word, Excel, PowerPoint and ZIP"
        plan={plan}
        nextStep={nextStep}
        showSizes={false}
      />
    </>
  );
}
