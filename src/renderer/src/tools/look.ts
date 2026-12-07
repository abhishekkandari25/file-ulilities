import {
  Check,
  CircleAlert,
  Clock,
  LoaderCircle,
  SkipForward,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';
import type { Job, JobStatus } from '@shared/jobs';
import type { ToolId } from '@shared/tools';

/**
 * What a colour means to the user, not what state the code is in:
 * - `waiting`: nothing has happened yet
 * - `working`: being processed now
 * - `done`: finished as asked
 * - `nothing`: nothing needed doing (not an error, not the user's problem)
 * - `needs-you`: the user can do something about it
 * - `cannot`: it cannot be done
 */
export type Tone = 'waiting' | 'working' | 'done' | 'nothing' | 'needs-you' | 'cannot';

/** How one row's status reads: a word, a colour and an icon. Never colour alone. */
export interface Look {
  label: string;
  tone: Tone;
  icon: LucideIcon;
  spin?: boolean;
  /**
   * While processing: the tool cannot tell how far along a file is, so a bar
   * that moves without a percentage is shown instead of one that would sit still.
   */
  indeterminate?: boolean;
}

export const TONE_CLASS: Record<Tone, string> = {
  waiting: 'bg-sunken text-muted',
  working: 'bg-accent-soft text-accent',
  done: 'bg-ok-soft text-ok',
  nothing: 'bg-sunken text-muted',
  'needs-you': 'bg-warn-soft text-warn',
  cannot: 'bg-bad-soft text-bad',
};

const BY_STATUS: Record<JobStatus, Look> = {
  queued: { label: 'Queued', tone: 'waiting', icon: Clock },
  processing: { label: 'Processing', tone: 'working', icon: LoaderCircle, spin: true },
  done: { label: 'Done', tone: 'done', icon: Check },
  skipped: { label: 'Skipped', tone: 'needs-you', icon: SkipForward },
  failed: { label: 'Failed', tone: 'cannot', icon: CircleAlert },
};

/**
 * A tool's own words for some outcomes ("Unlocked", "Wrong password"…).
 * Returning nothing, or only some fields, keeps the general wording.
 */
export type Presenter = (job: Job) => Partial<Look> | undefined;

const presenters: Partial<Record<ToolId, Presenter>> = {};

/** Called once by each tool that wants its own status words. */
export function registerPresenter(toolId: ToolId, presenter: Presenter): void {
  presenters[toolId] = presenter;
}

export function lookOf(job: Job): Look {
  const general: Look =
    job.status === 'done' && job.warning
      ? { ...BY_STATUS.done, tone: 'needs-you', icon: TriangleAlert }
      : BY_STATUS[job.status];
  return { ...general, ...presenters[job.toolId]?.(job) };
}

/** The word for a status when counting rows, e.g. in the summary line. */
export function summaryWord(toolId: ToolId, sample: Job): string {
  return lookOf({ ...sample, toolId }).label.toLowerCase();
}
