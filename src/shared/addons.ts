/**
 * Add-ons: programs that are too large, or too differently licensed, to ship
 * inside the app, and that the user installs once if they want the tools that
 * need them.
 *
 * This file must stay free of runtime imports other than constants: it is
 * shared with the sandboxed window.
 */
export const ADDON_IDS = ['ffmpeg', '7zip', 'libreoffice'] as const;
export type AddonId = (typeof ADDON_IDS)[number];

/**
 * Where the programs of the installed add-ons are: add-on → program name →
 * absolute path. An add-on that is not installed is simply absent.
 */
export type AddonPrograms = Partial<Record<AddonId, Record<string, string>>>;

/** How an add-on came to be on this computer. */
export type AddonSource =
  /** Downloaded by the app from its pinned address. */
  | 'download'
  /** Unpacked from an archive the user fetched themselves. */
  | 'import'
  /** A program the user already had; the app only remembers where it is. */
  | 'own';

/** The one download the app is willing to make for an add-on on this computer. */
export interface AddonDownload {
  /** Version of the program inside, e.g. "9.1". */
  version: string;
  /** Host the file comes from, shown before anything is fetched. */
  host: string;
  fileName: string;
  bytes: number;
  /** Expected SHA-256 of the file, lower-case hex. It ships inside the app. */
  sha256: string;
}

/** What the Add-Ons page says about an add-on before anything is installed. */
export interface AddonInfo {
  id: AddonId;
  title: string;
  /** What it is for, in a sentence. */
  summary: string;
  /** Which tools use it, and for what, in a sentence. */
  usedBy: string;
  /** The programs it consists of, by name. */
  programs: readonly string[];
  licence: string;
  /** How its licence relates to this app's, in a sentence. */
  licenceNote: string;
  /** How to get it without this app, for systems with no download on offer. */
  ownHint: string;
  /** Absent when no download is offered for this operating system. */
  download: AddonDownload | null;
  /**
   * Set when the user's own copy is the only way to get it, on every system:
   * why there is nothing to download or import. The card says this instead.
   */
  ownOnly?: string;
}

export interface InstalledAddon {
  source: AddonSource;
  /** As the program itself reports it. */
  version: string;
  /**
   * True when the file it came from matched the fingerprint pinned in the
   * app. Never true for the user's own copy, which the app did not fetch.
   */
  verified: boolean;
  /** Where it is: the app's own folder for it, or the user's program. */
  location: string;
  /**
   * What it can do, as far as the tools need to know: for ffmpeg, the
   * encoders and filters of the Video tool's that it has. Null when that is
   * not known (not asked yet, or it did not say), or this add-on is not asked.
   */
  features: readonly string[] | null;
}

/** What is happening to an add-on right now. */
export type AddonActivity =
  | { phase: 'idle' }
  | { phase: 'downloading'; received: number; total: number }
  | { phase: 'checking' }
  | { phase: 'unpacking'; fraction: number }
  | { phase: 'testing' };

export interface AddonState {
  info: AddonInfo;
  installed: InstalledAddon | null;
  activity: AddonActivity;
  /** The last thing that went wrong, in words. Cleared when something new starts. */
  error: string | null;
  /**
   * A copy found on this computer (on the PATH, or where its installer puts
   * it) that could be used as it is. It has not been run: it is only run when
   * the user chooses it.
   */
  foundAt: string | null;
}

/** Outcome of an action the user started on an add-on. */
export type AddonResult =
  | { ok: true }
  /** Nothing was done because the user backed out (closed a picker, said no). */
  | { ok: false; cancelled: true }
  | { ok: false; cancelled: false; error: string };
