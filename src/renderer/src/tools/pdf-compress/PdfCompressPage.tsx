import { Equal, Lock, Signature } from 'lucide-react';
import { useEffect, useId, useMemo } from 'react';
import { create } from 'zustand';
import {
  PDF_COMPRESS_LEVELS,
  pdfCompressManifest,
  type PdfCompressLevel,
} from '@shared/tools/pdf-compress';
import { PageHeader } from '../../app/PageHeader';
import { plural, type BatchSituation, type NextStep, type RunPlan } from '../../components/batch';
import { ToolWorkspace } from '../../components/ToolWorkspace';
import { Checkbox, cx } from '../../components/ui';
import { countByCode, useQueueStore } from '../../store/queue';
import { useToolOptions } from '../../store/settings';
import { registerPresenter } from '../look';

registerPresenter('pdf-compress', (job) => {
  if (job.status === 'processing') return { label: 'Compressing' };
  if (job.status === 'done') return { label: 'Compressed' };
  switch (job.code) {
    case 'not-smaller':
      return { label: 'Not smaller', tone: 'nothing', icon: Equal };
    case 'password-protected':
      return { label: 'Locked', tone: 'needs-you', icon: Lock };
    case 'restricted':
      return { label: 'Restricted', tone: 'needs-you', icon: Lock };
    case 'signed':
      return { label: 'Signed', tone: 'needs-you', icon: Signature };
    default:
      return undefined;
  }
});

interface Level {
  name: string;
  /** What it is for, in three words. */
  promise: string;
  /** What it does to the file. */
  effect: string;
}

const LEVELS: Record<PdfCompressLevel, Level> = {
  light: {
    name: 'Light',
    promise: 'Nothing visible changes',
    effect: 'Re-packs the file. Best when it is mostly text; the saving is often small.',
  },
  medium: {
    name: 'Medium',
    promise: 'Good for sharing',
    effect: 'Also shrinks pictures to 150 dpi. Still fine on screen and for everyday printing.',
  },
  aggressive: {
    name: 'Aggressive',
    promise: 'Smallest file',
    effect: 'Pictures at 100 dpi and visibly softer. For email and upload limits.',
  },
};

const RANK: Record<PdfCompressLevel, number> = { light: 0, medium: 1, aggressive: 2 };
const isLevel = (value: string): value is PdfCompressLevel =>
  (PDF_COMPRESS_LEVELS as readonly string[]).includes(value);

/**
 * "Include signed PDFs" is asked for each time, never remembered: it breaks
 * signatures, so it must not stay on from some earlier day.
 */
const useSignedSwitch = create<{
  on: boolean;
  /** A signed file has turned up in this list, so the switch is on show. */
  offered: boolean;
  set(on: boolean): void;
  offer(): void;
  reset(): void;
}>((set) => ({
  on: false,
  offered: false,
  set: (on) => set({ on }),
  offer: () => set({ offered: true }),
  reset: () => set({ on: false, offered: false }),
}));

/** Three choices, one of them marked as the usual one. No dials. */
function LevelCards({
  value,
  onChange,
}: {
  value: PdfCompressLevel;
  onChange(level: PdfCompressLevel): void;
}) {
  const name = useId();
  return (
    <div
      role="radiogroup"
      aria-label="Compression level"
      className="grid max-w-4xl grid-cols-3 gap-2"
    >
      {PDF_COMPRESS_LEVELS.map((level) => {
        const { name: title, promise, effect } = LEVELS[level];
        const chosen = level === value;
        return (
          <label
            key={level}
            className={cx(
              'relative cursor-pointer rounded-lg border px-3 py-2 transition-colors',
              'has-focus-visible:outline-2 has-focus-visible:outline-offset-1 has-focus-visible:outline-accent',
              chosen ? 'border-accent bg-accent-soft' : 'border-line-strong hover:bg-sunken/60',
            )}
          >
            <input
              type="radio"
              name={name}
              value={level}
              checked={chosen}
              onChange={() => onChange(level)}
              className="sr-only"
            />
            <span className="flex items-center gap-2">
              <span
                aria-hidden
                className={cx(
                  'flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border',
                  chosen ? 'border-accent' : 'border-line-strong',
                )}
              >
                {chosen && <span className="h-1.5 w-1.5 rounded-full bg-accent" />}
              </span>
              <span className="text-[13px] font-semibold">{title}</span>
              <span className="truncate text-[12px] text-muted">{promise}</span>
              {level === pdfCompressManifest.defaults.level && (
                <span className="ml-auto shrink-0 rounded bg-panel px-1.5 py-px text-[10.5px] font-medium text-accent">
                  Recommended
                </span>
              )}
            </span>
            <span className="mt-1 block text-[12px] leading-snug text-muted">{effect}</span>
          </label>
        );
      })}
    </div>
  );
}

const startLabel = ({ startable }: BatchSituation): string =>
  startable === 0 ? 'Compress' : `Compress ${plural(startable, 'file')}`;

export function PdfCompressPage() {
  const [stored, setStored] = useToolOptions(pdfCompressManifest);
  const includeSigned = useSignedSwitch((state) => state.on);
  const setIncludeSigned = useSignedSwitch((state) => state.set);
  const { level } = stored;
  const options = useMemo(() => ({ level, includeSigned }), [level, includeSigned]);
  // Offered only once a signed file has turned up (most people never meet
  // one), then kept in view until the list is emptied, which also turns it off.
  const offered = useSignedSwitch((state) => state.offered);
  const hasSigned = useQueueStore((state) => {
    const queue = state.tools['pdf-compress'];
    return queue.order.some((id) => queue.jobs[id]?.code === 'signed');
  });
  const empty = useQueueStore((state) => state.tools['pdf-compress'].order.length === 0);
  useEffect(() => {
    if (hasSigned) useSignedSwitch.getState().offer();
  }, [hasSigned]);
  useEffect(() => {
    if (empty) useSignedSwitch.getState().reset();
  }, [empty]);

  const plan = useMemo<RunPlan>(
    () => ({
      tag: includeSigned ? `${level}+signed` : level,
      // A file left out earlier gets another go once the reason is gone.
      retryable: (job) => {
        switch (job.code) {
          case 'not-smaller': {
            const ranAt = (job.ranWith ?? '').split('+')[0] ?? '';
            return isLevel(ranAt) && RANK[level] > RANK[ranAt];
          }
          case 'signed':
            return includeSigned;
          case 'restricted':
            return level === 'light';
          default:
            return false;
        }
      },
    }),
    [level, includeSigned],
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
        text: `${plural(locked, 'file has', 'files have')} a password. Remove it with Unlock (on the left), then compress the copy.`,
      };
    }
    const signed = countByCode(stats, 'signed');
    if (signed > 0) {
      return {
        tone: 'warn',
        text: `${plural(signed, 'signed file was', 'signed files were')} left out. Tick "Include signed PDFs" above to compress ${signed === 1 ? 'it' : 'them'} anyway.`,
      };
    }
    const restricted = countByCode(stats, 'restricted');
    if (restricted > 0) {
      return {
        tone: 'warn',
        text: `${plural(restricted, 'file is', 'files are')} restricted. Choose Light, or remove the restriction with Unlock first.`,
      };
    }
    const same = countByCode(stats, 'not-smaller');
    if (same > 0) {
      return {
        tone: 'info',
        text:
          level === 'aggressive'
            ? `${plural(same, 'file')} could not be made smaller, so no copy was saved.`
            : `${plural(same, 'file')} did not get smaller at ${LEVELS[level].name}. A stronger level may help.`,
      };
    }
    return null;
  };

  return (
    <>
      <PageHeader
        title="PDF Compress"
        subtitle="Makes smaller copies of PDFs. A copy that would not be smaller is never saved."
      />
      <ToolWorkspace
        tool={pdfCompressManifest}
        options={options}
        optionsPanel={
          <div className="flex flex-col gap-2">
            <LevelCards
              value={level}
              onChange={(next) => setStored({ level: next, includeSigned: false })}
            />
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
              <p className="text-[12px] text-faint">
                Scans and PDFs full of photos shrink the most. Only pictures are changed; typed text
                stays exactly as it is.
              </p>
              {offered && (
                <Checkbox checked={includeSigned} onChange={setIncludeSigned}>
                  Include signed PDFs (the signature will not be valid in the copy)
                </Checkbox>
              )}
            </div>
          </div>
        }
        startLabel={startLabel}
        dropHint="PDFs or folders"
        plan={plan}
        nextStep={nextStep}
      />
    </>
  );
}
