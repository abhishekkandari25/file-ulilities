import type { AddonPrograms } from './addons';
import type { ResultCode } from './jobs';
import type { ToolId } from './tools/types';

interface TaskBase {
  taskId: string;
  toolId: ToolId;
  outputPath: string;
  options: unknown;
  /**
   * Session passwords, present only for tools that take them. They travel in
   * memory from the main process to the worker and nowhere else: a task must
   * never be logged or written to disk.
   */
  secrets?: string[];
  /**
   * Where the add-ons this tool uses are, present only for tools that use
   * any. Looked up when the task starts, so an add-on installed mid-batch
   * serves the files that follow.
   */
  addons?: AddonPrograms;
}

/** One input, one output. */
export interface SingleTask extends TaskBase {
  kind: 'single';
  jobId: string;
  inputPath: string;
}

/** Many inputs, one output (e.g. images → PDF). */
export interface AggregateTask extends TaskBase {
  kind: 'aggregate';
  inputs: { jobId: string; inputPath: string }[];
}

export type EngineTask = SingleTask | AggregateTask;

export type Outcome =
  | { status: 'done'; outputBytes: number; code?: ResultCode; detail?: string; warning?: boolean }
  | { status: 'skipped'; code: ResultCode; detail: string }
  | {
      status: 'failed';
      code: ResultCode;
      detail: string;
      /** Aggregate tasks: the input that caused the failure, when known. */
      jobId?: string;
    };

export type ToWorker = { type: 'run'; task: EngineTask } | { type: 'abort'; taskId: string };

export type FromWorker =
  | { type: 'ready' }
  | { type: 'progress'; taskId: string; jobId: string; value: number }
  /** A command-line engine started (or ended) on behalf of this task. */
  | { type: 'child'; taskId: string; pid: number; running: boolean }
  | { type: 'result'; taskId: string; outcome: Outcome };

export const CANCELLED: Outcome = { status: 'failed', code: 'cancelled', detail: 'Cancelled' };
