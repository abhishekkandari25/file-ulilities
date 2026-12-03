import type { LinkKey } from './channels';
import type { AddResult, BatchState, JobsUpdate, Snapshot, SortMode, StartResult } from './jobs';
import type { OutputRules } from './output-rules';
import type { AddSecretResult } from './secrets';
import type { Settings, SettingsPatch } from './settings';
import type { ToolId } from './tools/types';

export interface AppInfo {
  name: string;
  version: string;
  platform: string;
  arch: string;
  packaged: boolean;
  versions: { electron: string; chrome: string; node: string };
}

/**
 * The complete surface the renderer can reach. Exposed as `window.api` by the
 * preload script; every call is validated again in the main process.
 */
export interface Api {
  /** Absolute path of a dropped file or folder ('' if it has none). */
  pathForFile(file: File): string;

  dialog: {
    /** Opens a file picker and queues the selection. null = cancelled. */
    addFiles(toolId: ToolId): Promise<AddResult | null>;
    addFolder(toolId: ToolId): Promise<AddResult | null>;
    pickOutputFolder(): Promise<string | null>;
  };

  queue: {
    snapshot(): Promise<Snapshot>;
    add(toolId: ToolId, paths: string[]): Promise<AddResult>;
    remove(toolId: ToolId, ids: string[]): Promise<void>;
    retry(toolId: ToolId, ids: string[]): Promise<void>;
    /** Re-queues every failed item, for instance after adding another password. */
    retryFailed(toolId: ToolId): Promise<void>;
    clearCompleted(toolId: ToolId): Promise<void>;
    clearAll(toolId: ToolId): Promise<void>;
    /** Moves a job to a position in the list (0 = first). Only while idle. */
    moveTo(toolId: ToolId, id: string, index: number): Promise<void>;
    sort(toolId: ToolId, mode: SortMode): Promise<void>;
  };

  batch: {
    start(toolId: ToolId, options: unknown, rules: OutputRules): Promise<StartResult>;
    pause(toolId: ToolId): Promise<void>;
    resume(toolId: ToolId): Promise<void>;
    cancel(toolId: ToolId): Promise<void>;
  };

  /** Output actions take job ids, never paths: main only opens what it wrote. */
  output: {
    reveal(toolId: ToolId, jobId: string): Promise<boolean>;
    open(toolId: ToolId, jobId: string): Promise<boolean>;
    revealResult(toolId: ToolId): Promise<boolean>;
  };

  /**
   * Session passwords. Write-only from the window: one can be added and the
   * list can be counted or cleared, but never read back. Held in memory in
   * the main process and gone when the app quits.
   */
  secrets: {
    add(toolId: ToolId, secret: string): Promise<AddSecretResult>;
    count(toolId: ToolId): Promise<number>;
    clear(toolId: ToolId): Promise<void>;
  };

  settings: {
    get(): Promise<Settings>;
    set(patch: SettingsPatch): Promise<Settings>;
  };

  app: {
    info(): Promise<AppInfo>;
    /** Opens a known project page in the system browser. */
    openLink(key: LinkKey): Promise<void>;
  };

  on: {
    jobsUpdate(listener: (update: JobsUpdate) => void): () => void;
    batchState(listener: (state: BatchState) => void): () => void;
  };
}
