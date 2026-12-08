import type { ToolId } from './tools/types';

export type JobStatus = 'queued' | 'processing' | 'done' | 'skipped' | 'failed';

/** Machine-readable reason attached to a finished job. */
export type ResultCode =
  | 'ok'
  | 'best-effort'
  | 'not-smaller'
  | 'output-exists'
  | 'would-overwrite-input'
  | 'animated-unsupported'
  | 'unsupported'
  // Unlock
  | 'unlocked-without-password'
  | 'password-needed'
  | 'wrong-password'
  | 'not-protected'
  /** The file needs an add-on that is not installed. */
  | 'addon-missing'
  // PDF Compress
  | 'password-protected'
  | 'restricted'
  | 'signed'
  // PDF Pages
  /** The pages asked for leave nothing to do with this file. */
  | 'page-selection'
  // Video
  /** The cut starts after the end of the file. */
  | 'too-short'
  /** The size asked for cannot hold this much video. */
  | 'target-too-small'
  /** This copy of ffmpeg lacks an encoder or filter these settings need. */
  | 'encoder-missing'
  // Audio
  /** A video with no sound in it: there is nothing to take. */
  | 'no-sound'
  // Archives
  /** An archive that tries to write outside its folder, or lies about its size. */
  | 'unsafe'
  // Spreadsheets
  /** Already in the format asked for, and no cleanup asked for. */
  | 'nothing-to-do'
  /** No sheet holds anything. */
  | 'empty'
  /** Beyond what the tool reads (size, cells), or what Excel holds (rows, columns). */
  | 'too-large'
  // Make searchable
  /** Every page already has text that can be searched and copied. */
  | 'already-searchable'
  /** No text was found to add. */
  | 'no-text'
  // Any tool that drives a bundled command-line engine
  | 'engine-missing'
  | 'read-error'
  | 'write-error'
  | 'engine-crashed'
  | 'cancelled'
  | 'error';

export interface Job {
  id: string;
  toolId: ToolId;
  inputPath: string;
  /** File name with extension. */
  name: string;
  /** Folder path relative to the parent of a dropped folder; '' for loose files. */
  relDir: string;
  inputBytes: number;
  status: JobStatus;
  /** 0..1 */
  progress: number;
  outputPath?: string;
  outputBytes?: number;
  code?: ResultCode;
  /** Human-readable reason or note for the current status. */
  detail?: string;
  /** Done, but with a caveat worth showing (e.g. target size not reached). */
  warning?: boolean;
  /**
   * The tag of the run that last processed this file (see `batch.start`).
   * It lets a tool offer to try a file again only when something that could
   * change the result has changed since: another password, a stronger level.
   */
  ranWith?: string;
}

/**
 * - `idle`: nothing running
 * - `running`: dispatching queued items
 * - `pausing`: no new items start; in-flight items are finishing
 * - `paused`: nothing in flight, queued items wait for Resume
 */
export type BatchPhase = 'idle' | 'running' | 'pausing' | 'paused';

export interface BatchState {
  toolId: ToolId;
  phase: BatchPhase;
  /**
   * Aggregate tools: the single combined output of the last successful run,
   * with what the tool said about it, if anything ("Joined without re-encoding.").
   */
  result?: { outputPath: string; outputBytes: number; detail?: string };
  /** Batch-level error from the last run, if any. */
  error?: string;
  /**
   * Why a running batch has nothing started, when the reason is another tool:
   * it holds a slot the two share (see `ToolManifest.sharesSlot`). For a
   * per-file tool the next row in line says the same. Gone once this one starts.
   */
  waiting?: string;
}

/** Incremental queue change pushed from main to the renderer. */
export interface JobsUpdate {
  toolId: ToolId;
  /** Added or changed jobs, complete objects. */
  upserts: Job[];
  removed: string[];
  /** Present when the display order changed. */
  order?: string[];
}

export interface ToolSnapshot {
  jobs: Job[];
  batch: BatchState;
}

export type Snapshot = Record<ToolId, ToolSnapshot>;

export interface AddResult {
  added: number;
  duplicates: number;
  unsupported: number;
  /** True when the scan stopped at the file-count ceiling. */
  truncated: boolean;
  /** The app's own output folders found inside a scanned folder and left out. */
  skippedFolders: number;
}

/** Ways to re-order a whole queue at once. */
export const SORT_MODES = ['name-asc', 'name-desc', 'reverse'] as const;
export type SortMode = (typeof SORT_MODES)[number];

export type StartResult = { ok: true } | { ok: false; error: string };
