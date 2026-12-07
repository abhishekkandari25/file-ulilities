import type { Job } from '@shared/jobs';
import { lookOf, TONE_CLASS } from '../tools/look';
import { cx } from './ui';

function ProgressBar({ value }: { value: number }) {
  const percent = Math.round(value * 100);
  return (
    <span
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      className="block h-1.5 min-w-10 flex-1 overflow-hidden rounded-full bg-sunken"
    >
      <span
        className="block h-full rounded-full bg-accent transition-[width]"
        style={{ width: `${percent}%` }}
      />
    </span>
  );
}

/** Work is going on, but how far along it is cannot be told: no percentage is claimed. */
function BusyBar({ label }: { label: string }) {
  return (
    <span
      role="progressbar"
      aria-label={label}
      aria-valuetext={label}
      className="block h-1.5 min-w-10 flex-1 overflow-hidden rounded-full bg-sunken"
    >
      <span className="slide-across block h-full w-1/3 rounded-full bg-accent" />
    </span>
  );
}

/**
 * A row's status: a pill with an icon and a word, then either the reason for
 * it or, while the file is being worked on, its progress. The reason gets the
 * room a separate progress column used to take.
 */
export function StatusBadge({ job }: { job: Job }) {
  const look = lookOf(job);
  const Icon = look.icon;
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span
        className={cx(
          'inline-flex h-5 shrink-0 items-center gap-1 rounded-full px-2 text-[11.5px] font-medium',
          TONE_CLASS[look.tone],
        )}
      >
        <Icon size={12} className={look.spin ? 'spin' : undefined} aria-hidden />
        {look.label}
      </span>
      {job.status === 'processing' ? (
        look.indeterminate ? (
          <BusyBar label={look.label} />
        ) : (
          <ProgressBar value={job.progress} />
        )
      ) : (
        job.detail && (
          <span className="truncate text-[12px] text-muted" title={job.detail}>
            {job.detail}
          </span>
        )
      )}
    </span>
  );
}
