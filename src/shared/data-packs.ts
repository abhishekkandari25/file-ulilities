/**
 * Data add-ons: files a tool reads, rather than programs it runs, offered
 * one by one from a pack (Tesseract's language data, one file per language).
 * The same files serve every operating system, so each has one pinned
 * download, not one per system.
 *
 * This file must stay free of runtime imports other than constants: it is
 * shared with the sandboxed window.
 */
export const DATA_PACK_IDS = ['tessdata'] as const;
export type DataPackId = (typeof DATA_PACK_IDS)[number];

/**
 * Where the installed files of each pack are: pack → item → absolute path.
 * Includes what ships with the app. Travels with every task of a tool that
 * reads them, looked up when the task starts.
 */
export type DataFiles = Partial<Record<DataPackId, Record<string, string>>>;

/** How an item came to be on this computer. */
export type DataItemSource =
  /** Ships inside the app; it cannot be removed. */
  | 'bundled'
  /** Downloaded by the app from its pinned address. */
  | 'download'
  /** A file the user fetched themselves. */
  | 'import';

export interface InstalledDataItem {
  source: DataItemSource;
  /**
   * True when the file matched the fingerprint pinned in the app (always,
   * for what ships with it). An imported file that did not is installed only
   * when the user says so.
   */
  verified: boolean;
  bytes: number;
}

/** What is happening to one item right now. */
export type DataItemActivity =
  | { phase: 'idle' }
  | { phase: 'downloading'; received: number; total: number }
  | { phase: 'checking' };

export interface DataItemState {
  /** Its code, which is also its file name without `.traineddata`. */
  code: string;
  /** Its name in words ("German"). */
  name: string;
  /** The pinned download, or null when none is offered (it can still be imported). */
  download: { bytes: number; sha256: string } | null;
  installed: InstalledDataItem | null;
  activity: DataItemActivity;
  /** The last thing that went wrong with it, in words. Cleared when something new starts. */
  error: string | null;
}

export interface DataPackState {
  id: DataPackId;
  /** Version of the data, as its makers date it. Null when no download is offered. */
  version: string | null;
  /** Host the downloads come from, shown before anything is fetched. Null when none is offered. */
  host: string | null;
  licence: string;
  /** In a stable order: the one that ships with the app first, then by name. */
  items: DataItemState[];
}

/** One item changed; pushed from the main process. */
export interface DataItemUpdate {
  pack: DataPackId;
  item: DataItemState;
}

/** Outcome of importing files: how many were installed, and what went wrong with the others. */
export type DataImportResult =
  | { ok: true; installed: string[]; problems: string[] }
  | { ok: false; cancelled: true }
  | { ok: false; cancelled: false; error: string };
