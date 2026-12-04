import type { Job } from '@shared/jobs';
import type { QueueStats } from '../store/queue';

/**
 * How a tool wants its main button to behave beyond "run what is waiting".
 * Every part is optional; a tool with no plan gets a plain Start.
 */
export interface RunPlan {
  /**
   * Recorded on every file this run touches (`Job.ranWith`), so that a later
   * look at a row can tell what it was tried with.
   */
  tag?: string;
  /**
   * A finished row that is worth another go with the settings as they are
   * now: a new password was typed, a stronger level chosen. Such rows are
   * put back in the queue by the main button, so the user never has to hunt
   * for a retry control.
   */
  retryable?(job: Job): boolean;
  /**
   * Why nothing can start with these settings, for a reason outside the
   * options themselves (which `validate` covers): an add-on that cannot do
   * what they ask. Shown in place of the next step; null when nothing blocks.
   */
  blocker?: string | null;
  /** Runs just before the batch starts, e.g. to hand over the passwords. */
  prepare?(): Promise<void>;
}

/** What the batch bar knows when it asks a tool what to say. */
export interface BatchSituation {
  stats: QueueStats;
  /** True while a batch is running, pausing or paused. */
  active: boolean;
  /** Rows the main button would process now. */
  startable: number;
  /** Of those, the finished rows that would be tried again. */
  retrying: number;
}

/**
 * The one sentence beside the main button that says what to do next.
 * `warn` is for "this needs you"; `info` is for everything else.
 */
export interface NextStep {
  text: string;
  tone: 'info' | 'warn';
}

/** Handed to a tool's options panel so that it can start the batch (Enter in a field). */
export interface BatchControls {
  /** Does nothing when there is nothing to start. */
  start(): void;
}

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;
