import type { AddonId } from '@shared/addons';
import type { EngineTask, Outcome } from '@shared/engine-protocol';
import type { ExecOptions, ExecResult } from './lib/exec';

/** Command-line engines shipped inside the app. */
export type BundledBinary = 'qpdf';

/** What a processor gets besides its task. */
export interface JobContext {
  signal: AbortSignal;
  /** Report progress (0..1) for one job. Throttled by the host. */
  progress(jobId: string, value: number): void;
  /**
   * Passwords the user supplied for this session, in the order to try them.
   * Never log them, never put them in an error or a result, and never pass
   * one as a command-line argument.
   */
  secrets: readonly string[];
  /** Absolute path of a bundled engine, or null when this build does not include it. */
  binary(name: BundledBinary): string | null;
  /**
   * The programs of an add-on (name → absolute path), or null when it is not
   * installed, or this tool does not use it.
   */
  addon(id: AddonId): Record<string, string> | null;
  /**
   * Runs a command-line engine to completion. The child is killed if the task
   * is aborted. A non-zero exit code is returned, not thrown.
   */
  exec(
    file: string,
    args: readonly string[],
    options?: Pick<ExecOptions, 'stdin' | 'maxOutputBytes' | 'cwd' | 'onStdout'>,
  ): Promise<ExecResult>;
}

/**
 * A tool's engine half. Runs inside a utility process, so it may block, use
 * native libraries, or crash without affecting the app.
 */
export type Processor = (task: EngineTask, ctx: JobContext) => Promise<Outcome>;
