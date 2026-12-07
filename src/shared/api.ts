import type { AddonId, AddonResult, AddonState } from './addons';
import type { DataImportResult, DataItemUpdate, DataPackId, DataPackState } from './data-packs';
import type { LinkKey } from './channels';
import type { AddResult, BatchState, JobsUpdate, Snapshot, SortMode, StartResult } from './jobs';
import type { MonitorLevel, MonitorSnapshot } from './monitor';
import type { OutputRules } from './output-rules';
import type { Settings, SettingsPatch } from './settings';
import type { ToolId } from './tools/types';
import type { WatermarkOptions } from './tools/watermark';

/** SVG documents showing a watermark as it would be drawn. */
export interface WatermarkPreview {
  /** On an A4 page of a document. */
  document: string;
  /** On a landscape photo. */
  picture: string;
}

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
    /**
     * `runTag` is recorded on every file this run touches, so the window can
     * later tell what a file was tried with (which passwords, which level).
     */
    start(
      toolId: ToolId,
      options: unknown,
      rules: OutputRules,
      runTag?: string,
    ): Promise<StartResult>;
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
   * Session passwords. The window holds what the user typed and sends the
   * whole list whenever it changes; the main process keeps it in memory for
   * the workers. Nothing is ever saved, and it is gone when the app closes.
   */
  secrets: {
    /** Replaces the list. Resolves to how many passwords were kept. */
    set(toolId: ToolId, secrets: string[]): Promise<number>;
    clear(toolId: ToolId): Promise<void>;
  };

  /**
   * Optional programs the tools can use. The window only ever names an
   * add-on: addresses, files and folders are chosen in the main process.
   */
  addons: {
    list(): Promise<AddonState[]>;
    /** Fetches the pinned build. The only thing in the app that goes online. */
    download(id: AddonId): Promise<AddonResult>;
    cancel(id: AddonId): Promise<void>;
    /** Opens a picker for an archive fetched elsewhere, then installs it. */
    importArchive(id: AddonId): Promise<AddonResult>;
    /** Opens a picker for a program already on this computer, then uses it. */
    useOwn(id: AddonId): Promise<AddonResult>;
    /** Uses the copy the app found on this computer. */
    useFound(id: AddonId): Promise<AddonResult>;
    remove(id: AddonId): Promise<AddonResult>;
    reveal(id: AddonId): Promise<boolean>;
    /**
     * Data add-ons: files a tool reads, offered one by one (the languages text
     * can be read in). The window names a pack and an item's code, nothing else.
     */
    data: {
      list(): Promise<DataPackState[]>;
      /** Fetches the pinned file of one item. */
      download(pack: DataPackId, item: string): Promise<AddonResult>;
      cancel(pack: DataPackId, item: string): Promise<void>;
      /** Opens a picker for files fetched elsewhere, several at once, then installs them. */
      importFiles(pack: DataPackId): Promise<DataImportResult>;
      remove(pack: DataPackId, item: string): Promise<AddonResult>;
    };
  };

  settings: {
    get(): Promise<Settings>;
    set(patch: SettingsPatch): Promise<Settings>;
    /**
     * Saves changes not sent yet, waiting until the main process has them:
     * for the window's last moments, when an asynchronous call might never
     * arrive. True when they were taken.
     */
    flush(patch: SettingsPatch): boolean;
  };

  watermark: {
    /** The watermark on sample pages; null when its text cannot be drawn. */
    preview(options: WatermarkOptions): Promise<WatermarkPreview | null>;
  };

  app: {
    info(): Promise<AppInfo>;
    /** Opens a known project page in the system browser. */
    openLink(key: LinkKey): Promise<void>;
  };

  /**
   * How much of the computer the app is using. Readings are taken only while
   * the window asks for them and can be seen, kept in memory for a minute, and
   * never stored or sent anywhere. They arrive through `on.monitorSnapshot`.
   */
  monitor: {
    watch(level: MonitorLevel): Promise<void>;
  };

  on: {
    jobsUpdate(listener: (update: JobsUpdate) => void): () => void;
    batchState(listener: (state: BatchState) => void): () => void;
    addonState(listener: (state: AddonState) => void): () => void;
    dataItem(listener: (update: DataItemUpdate) => void): () => void;
    monitorSnapshot(listener: (snapshot: MonitorSnapshot) => void): () => void;
  };
}
