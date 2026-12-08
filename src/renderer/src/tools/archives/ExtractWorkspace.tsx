import { Ban, FolderOpen, KeyRound, Lock, Puzzle, ShieldAlert } from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { archiveExtractManifest } from '@shared/tools/archives';
import { plural, type BatchSituation, type NextStep, type RunPlan } from '../../components/batch';
import { ToolWorkspace } from '../../components/ToolWorkspace';
import { useAddonsStore } from '../../store/addons';
import { countByCode } from '../../store/queue';
import { useOutputRules } from '../../store/settings';
import { registerPresenter } from '../look';
import { PasswordBoxes } from '../unlock/PasswordBoxes';
import { createPasswordSession, passwordsOf, runTagOf, worthRetrying } from '../unlock/session';
import { whereCopiesAre } from '../unlock/UnlockPage';

/** The passwords typed here: in memory only, and never tried by another tool. */
const useExtractSession = createPasswordSession();

registerPresenter('archive-extract', (job) => {
  if (job.status === 'processing') return { label: 'Extracting' };
  if (job.status === 'done') return { label: 'Extracted', icon: FolderOpen };
  switch (job.code) {
    case 'password-needed':
      return { label: 'Locked', tone: 'needs-you', icon: Lock };
    case 'wrong-password':
      return { label: 'Wrong password', tone: 'needs-you', icon: KeyRound };
    case 'unsafe':
      return { label: 'Unsafe', tone: 'cannot', icon: ShieldAlert };
    case 'unsupported':
      return { label: 'Not supported', icon: Ban };
    case 'addon-missing':
      return { label: 'Needs add-on', tone: 'needs-you', icon: Puzzle };
    default:
      return undefined;
  }
});

const startLabel = ({ startable, retrying }: BatchSituation): string => {
  if (startable === 0) return 'Extract';
  return retrying === startable
    ? `Try ${plural(startable, 'archive')} again`
    : `Extract ${plural(startable, 'archive')}`;
};

/** The Extract tab: each archive into a folder of its own. */
export function ExtractWorkspace() {
  const [rules] = useOutputRules();
  // Everything but ZIP is opened by an add-on, which may not be installed.
  const hasArchiveEngine = useAddonsStore((state) => Boolean(state.states['7zip']?.installed));
  const boxes = useExtractSession((state) => state.boxes);
  const lastRun = useExtractSession((state) => state.lastRun);
  const serial = useExtractSession((state) => state.serial);
  const passwords = useMemo(() => passwordsOf(boxes), [boxes]);
  const tag = runTagOf(serial);

  // The main process keeps the list for the workers. Sent shortly after each
  // change, so a password added while a batch runs applies to what follows.
  useEffect(() => {
    const timer = setTimeout(() => void window.api.secrets.set('archive-extract', passwords), 300);
    return () => clearTimeout(timer);
  }, [passwords]);

  const plan = useMemo<RunPlan>(
    () => ({
      tag,
      retryable: (job) =>
        worthRetrying(job, passwords, lastRun) ||
        (hasArchiveEngine && job.code === 'addon-missing'),
      prepare: async () => {
        await window.api.secrets.set('archive-extract', passwords);
        useExtractSession.getState().markRun(tag, passwords);
      },
    }),
    [tag, passwords, lastRun, hasArchiveEngine],
  );

  const nextStep = ({ stats, active, startable, retrying }: BatchSituation): NextStep | null => {
    if (stats.total === 0 || active) return null;
    const locked = countByCode(stats, 'wrong-password', 'password-needed');
    const wrong = countByCode(stats, 'wrong-password');
    const needAddon = countByCode(stats, 'addon-missing');
    // Every row that needed the add-on is tried again once it is installed;
    // the other retries are locked archives, for a password typed since.
    const addonRetries = hasArchiveEngine ? needAddon : 0;
    const lockedRetries = retrying - addonRetries;

    if (lockedRetries > 0) {
      return {
        tone: 'info',
        text:
          lockedRetries === 1
            ? 'The archive that is still locked will be tried with what you have typed now.'
            : `The ${lockedRetries} archives that are still locked will be tried with what you have typed now.`,
      };
    }
    if (addonRetries > 0) {
      return {
        tone: 'info',
        text: `${plural(addonRetries, 'archive')} left out earlier will be opened with the 7-Zip add-on.`,
      };
    }
    if (locked > 0 && wrong === 0) {
      return {
        tone: 'warn',
        text: `${plural(locked, 'archive needs', 'archives need')} a password. Type it above, then press Enter.`,
      };
    }
    if (locked > 0) {
      const what = stats.total === 1 ? 'this archive' : plural(locked, 'archive');
      return {
        tone: 'warn',
        text:
          passwords.length > 1
            ? `None of those passwords opened ${what}. Type another above, then press Enter.`
            : `That password did not open ${what}. Type another above, then press Enter.`,
      };
    }
    if (needAddon > 0 && !hasArchiveEngine) {
      return {
        tone: 'warn',
        text: `${plural(needAddon, 'archive needs', 'archives need')} the 7-Zip add-on, which opens 7z, RAR and other archives. Install it on the Add-Ons page, then come back and try again.`,
      };
    }
    const unsafe = countByCode(stats, 'unsafe');
    if (unsafe > 0) {
      return {
        tone: 'warn',
        text: `${plural(unsafe, 'archive was', 'archives were')} not unpacked, because unpacking could harm other files. The row says why.`,
      };
    }
    if (startable === 0 && stats.done > 0 && stats.failed === 0) {
      const one = stats.done === 1;
      return {
        tone: 'info',
        text: `Each archive is in a folder named after it, ${whereCopiesAre(rules, one)}. ${
          one ? 'The archive is unchanged.' : 'The archives are unchanged.'
        }`,
      };
    }
    return null;
  };

  return (
    <ToolWorkspace
      tool={archiveExtractManifest}
      options={{}}
      optionsPanel={(batch) => (
        <div className="flex flex-col gap-2">
          <PasswordBoxes
            session={useExtractSession}
            toolId="archive-extract"
            onSubmit={batch.start}
            // Most archives have no password: nothing needs typing to start.
            autoFocus={false}
            placeholder="If an archive has one"
          />
          <p className="text-[12px] text-faint">
            Each archive is unpacked into a new folder named after it. ZIP opens as it is; 7z, RAR,
            TAR and the others need the 7-Zip add-on. An archive with a password is unpacked when
            every file in it opens with a password typed above. An archive with files that would
            land outside its folder, or with links, is not unpacked at all.
          </p>
        </div>
      )}
      startLabel={startLabel}
      dropHint="archives or folders"
      kinds="ZIP, 7z, RAR, TAR, GZ, BZ2, XZ, ZST, ISO, CAB and more"
      plan={plan}
      nextStep={nextStep}
      // Unpacking always makes more; how much more says nothing.
      showSizes={false}
    />
  );
}
