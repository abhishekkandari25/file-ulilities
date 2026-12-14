import { Ban, CircleSlash, Copy, KeyRound, LockKeyholeOpen, Puzzle } from 'lucide-react';
import { useEffect, useMemo } from 'react';
import type { OutputRules } from '@shared/output-rules';
import { unlockManifest } from '@shared/tools/unlock';
import { PageHeader } from '../../app/PageHeader';
import { plural, type BatchSituation, type NextStep, type RunPlan } from '../../components/batch';
import { ToolWorkspace } from '../../components/ToolWorkspace';
import { Checkbox } from '../../components/ui';
import { useAddonsStore } from '../../store/addons';
import { countByCode } from '../../store/queue';
import { useOutputRules, useToolOptions } from '../../store/settings';
import { registerPresenter } from '../look';
import { PasswordBoxes } from './PasswordBoxes';
import { passwordsOf, runTagOf, useUnlockSession, worthRetrying } from './session';

// What happened to a file, in the words of someone unlocking files. Amber
// means the user can do something about it; grey means nothing needed doing.
registerPresenter('unlock', (job) => {
  if (job.status === 'processing') return { label: 'Unlocking' };
  if (job.status === 'done') {
    return job.code === 'not-protected'
      ? { label: 'Copied', tone: 'nothing', icon: Copy }
      : { label: 'Unlocked', icon: LockKeyholeOpen };
  }
  switch (job.code) {
    case 'not-protected':
      return { label: 'Not locked', tone: 'nothing', icon: CircleSlash };
    case 'password-needed':
      return { label: 'Needs password', tone: 'needs-you', icon: KeyRound };
    case 'wrong-password':
      return { label: 'Wrong password', tone: 'needs-you', icon: KeyRound };
    case 'unsupported':
      return { label: 'Not supported', icon: Ban };
    case 'addon-missing':
      return { label: 'Needs add-on', tone: 'needs-you', icon: Puzzle };
    default:
      return undefined;
  }
});

const startLabel = ({ startable, retrying }: BatchSituation): string => {
  if (startable === 0) return 'Unlock';
  return retrying === startable
    ? `Try ${plural(startable, 'file')} again`
    : `Unlock ${plural(startable, 'file')}`;
};

/** Where the copies went, said the way the Output row is set. */
export function whereCopiesAre(rules: OutputRules, one: boolean): string {
  const originals = one ? 'the original' : 'the originals';
  switch (rules.mode) {
    case 'subfolder':
      return `in the "${rules.subfolderName}" folder next to ${originals}`;
    case 'beside':
      return `next to ${originals}`;
    case 'folder':
      return 'in the folder you chose';
  }
}

/** Unlock: remove a password the user knows from PDFs, Office files and archives. */
export function UnlockPage() {
  const [options, setOptions] = useToolOptions(unlockManifest);
  const [rules] = useOutputRules();
  // 7z and RAR archives are opened by an add-on, which may not be installed.
  const hasArchiveEngine = useAddonsStore((state) => Boolean(state.states['7zip']?.installed));
  const boxes = useUnlockSession((state) => state.boxes);
  const lastRun = useUnlockSession((state) => state.lastRun);
  const serial = useUnlockSession((state) => state.serial);
  const passwords = useMemo(() => passwordsOf(boxes), [boxes]);
  const tag = runTagOf(serial);
  const { copyUnprotected } = options;

  // The main process keeps the list for the workers. Sent shortly after each
  // change, so a password added while a batch runs applies to what follows.
  useEffect(() => {
    const timer = setTimeout(() => void window.api.secrets.set('unlock', passwords), 300);
    return () => clearTimeout(timer);
  }, [passwords]);

  const plan = useMemo<RunPlan>(
    () => ({
      tag,
      retryable: (job) =>
        worthRetrying(job, passwords, lastRun) ||
        (copyUnprotected && job.status === 'skipped' && job.code === 'not-protected') ||
        (hasArchiveEngine && job.code === 'addon-missing'),
      prepare: async () => {
        await window.api.secrets.set('unlock', passwords);
        useUnlockSession.getState().markRun(tag, passwords);
      },
    }),
    [tag, passwords, lastRun, copyUnprotected, hasArchiveEngine],
  );

  const nextStep = ({ stats, active, startable, retrying }: BatchSituation): NextStep | null => {
    if (stats.total === 0 || active) return null;
    const locked = countByCode(stats, 'wrong-password', 'password-needed');
    const wrong = countByCode(stats, 'wrong-password');

    if (locked > 0 && retrying > 0) {
      return {
        tone: 'info',
        text:
          locked === 1
            ? 'The file that is still locked will be tried with what you have typed now.'
            : `The ${locked} files that are still locked will be tried with what you have typed now.`,
      };
    }
    if (locked > 0 && wrong === 0) {
      return {
        tone: 'warn',
        text: `${plural(locked, 'file needs', 'files need')} a password. Type it above, then press Enter.`,
      };
    }
    if (locked > 0) {
      const what = stats.total === 1 ? 'this file' : plural(locked, 'file');
      return {
        tone: 'warn',
        text:
          passwords.length > 1
            ? `None of those passwords opened ${what}. Type another above, then press Enter.`
            : `That password did not open ${what}. Type another above, then press Enter.`,
      };
    }
    const needAddon = countByCode(stats, 'addon-missing');
    if (needAddon > 0 && !hasArchiveEngine) {
      return {
        tone: 'warn',
        text: `${plural(needAddon, 'archive needs', 'archives need')} the 7-Zip add-on, which opens 7z and RAR. Install it on the Add-Ons page, then come back and try again.`,
      };
    }
    if (startable > 0 && passwords.length === 0) {
      return {
        tone: 'info',
        text: 'No password typed yet. Files that need one will say so.',
      };
    }
    if (startable === 0 && stats.done > 0 && stats.failed === 0) {
      const one = stats.done === 1;
      return {
        tone: 'info',
        text: `${one ? 'The copy is' : 'The copies are'} ${whereCopiesAre(rules, one)}. ${
          one ? 'The original is unchanged.' : 'The originals are unchanged.'
        }`,
      };
    }
    return null;
  };

  return (
    <>
      <PageHeader
        title="Unlock"
        tour="unlock"
        subtitle="Makes an unlocked copy of files whose password you know, and lifts limits on editing. It never guesses a password."
      />
      <ToolWorkspace
        tool={unlockManifest}
        options={options}
        optionsPanel={(batch) => (
          <div className="flex flex-col gap-2">
            <PasswordBoxes session={useUnlockSession} toolId="unlock" onSubmit={batch.start} />
            <Checkbox
              checked={copyUnprotected}
              onChange={(checked) => setOptions({ ...options, copyUnprotected: checked })}
            >
              Also copy files that are not locked, so the output folder has the whole set
            </Checkbox>
          </div>
        )}
        startLabel={startLabel}
        dropHint="locked files or folders"
        kinds="PDF, Word, Excel, PowerPoint, ZIP, 7z and RAR"
        plan={plan}
        nextStep={nextStep}
        showSizes={false}
      />
    </>
  );
}
