import type { AddonPrograms } from './addons';
import type { DataFiles } from './data-packs';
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
  /**
   * Where the data files this tool reads are (installed, and shipped with
   * the app), present only for tools that read any. Looked up when the task
   * starts, like `addons`.
   */
  data?: DataFiles;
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
  /**
   * `relDir`: the folder the file was found in, relative to the parent of the
   * folder that was added ('' or unset for a file added on its own).
   */
  inputs: { jobId: string; inputPath: string; relDir?: string }[];
}

export type EngineTask = SingleTask | AggregateTask;

export type Outcome =
  | {
      status: 'done';
      outputBytes: number;
      code?: ResultCode;
      detail?: string;
      warning?: boolean;
      /** Aggregate tasks: a note to show on some inputs' rows. */
      notes?: { jobId: string; detail: string }[];
      /**
       * `file-or-folder` tools: the folder written instead of the planned file
       * (`folderPathFor` of it). Any other path is ignored.
       */
      outputPath?: string;
    }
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
  /**
   * A command-line engine started (or ended) on behalf of this task.
   * `program`: its file name ("ffmpeg.exe"), for the resource monitor.
   */
  | { type: 'child'; taskId: string; pid: number; running: boolean; program?: string }
  | { type: 'result'; taskId: string; outcome: Outcome };

export const CANCELLED: Outcome = { status: 'failed', code: 'cancelled', detail: 'Cancelled' };
