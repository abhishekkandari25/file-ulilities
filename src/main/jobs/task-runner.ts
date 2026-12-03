import type { EngineTask, Outcome } from '@shared/engine-protocol';

export interface TaskEvents {
  onProgress(jobId: string, value: number): void;
  /** Called exactly once per task, including after an abort or a worker crash. */
  onResult(outcome: Outcome): void;
}

export interface TaskHandle {
  /** Ask the task to stop. `onResult` still fires once it has. */
  abort(): void;
}

/** What the job manager needs from whatever executes tasks. */
export interface TaskRunner {
  /** Maximum tasks in flight. */
  readonly size: number;
  /** Tasks currently in flight, including ones being aborted. */
  readonly busy: number;
  run(task: EngineTask, events: TaskEvents): TaskHandle;
  /** Stops everything. Resolves once nothing started by a task is left running. */
  shutdown(): void | Promise<void>;
}
